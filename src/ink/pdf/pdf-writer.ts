/*
 * 一个很小的 PDF 写入器：每页铺一张整页的 JPEG，再加上能点的链接（跳页、打开网址），文档信息里写上标题。
 * 不依赖任何库，Node（测试）和浏览器里都能用。
 * 输出的是一段段的 Uint8Array 和 Blob（每页的 JPEG 原样放进去，不复制），交给 new Blob(parts) 拼起来，
 * 100 页的笔记本也不用先拼成一个很大的 ArrayBuffer。
 *
 * 对象编号：1 目录（Catalog），2 页树（Pages），3 文档信息（Info），
 * 之后每页依次是：页、内容流、图片，再跟着这一页的链接。
 */
import type { InkDoc, InkLink } from '../types'

/** 导出的 PDF 每页都是这么宽（A4 的宽，单位 pt），高按这一页自己的比例 */
export const PDF_PAGE_WIDTH = 595.28

export interface PdfLinkSpec {
  /** PDF 坐标（单位 pt，原点在左下角）：[左, 下, 右, 上] */
  rect: [number, number, number, number]
  /** 跳到第几页（从 0 开始） */
  page?: number
  /** 打开的网址（只认 http、https） */
  url?: string
}

export interface PdfPageSpec {
  /** 页面大小（pt） */
  width: number
  height: number
  /** 整页的 JPEG：Blob 或者字节 */
  jpeg: Blob | Uint8Array
  /** JPEG 的像素大小 */
  pixelWidth: number
  pixelHeight: number
  links?: PdfLinkSpec[]
}

export interface PdfWriteOptions {
  title?: string
  /** 创建时间；不写就不带（同样的内容每次导出的文件一模一样） */
  creationDate?: Date
}

const enc = new TextEncoder()

/** 数字写成 PDF 里的样子：最多两位小数，不用科学计数法 */
export function pdfNum(n: number): string {
  if (!Number.isFinite(n)) return '0'
  const r = Math.round(n * 100) / 100
  if (Object.is(r, -0) || r === 0) return '0'
  return r.toFixed(2).replace(/\.?0+$/, '')
}

/** 文字写成 UTF-16BE 的十六进制字符串（开头带 FEFF），中文、表情都不会坏 */
export function pdfTextHex(s: string): string {
  let out = 'FEFF'
  for (let i = 0; i < s.length; i++) out += s.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')
  return `<${out}>`
}

/** 只有 ASCII 的字符串写成 (...)：反斜杠、括号转义，看不见的字符写成八进制 */
export function pdfAsciiString(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    const ch = s[i]
    if (ch === '\\' || ch === '(' || ch === ')') out += '\\' + ch
    else if (c < 0x20 || c > 0x7e) out += '\\' + (c & 0xff).toString(8).padStart(3, '0')
    else out += ch
  }
  return `(${out})`
}

/** 网址整理成能放进 PDF 的样子：只认 http、https，非 ASCII 的字转成 %xx；不对的返回 null */
export function safePdfUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null
  try {
    const u = new URL(url.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const href = u.href
    // URL 已经把路径里的中文转成 %xx 了，这里再兜一下底，保证全是 ASCII
    return href.replace(/[^\x21-\x7e]/g, (ch) => encodeURIComponent(ch))
  } catch {
    return null
  }
}

function pdfDate(d: Date): string {
  const p = (n: number, l = 2) => String(Math.abs(n)).padStart(l, '0')
  const off = -d.getTimezoneOffset()
  const tz = off === 0 ? 'Z' : `${off > 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}'${p(Math.abs(off) % 60)}'`
  return `D:${p(d.getFullYear(), 4)}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${tz}`
}

/**
 * 把页面单位的一块区域（左上角为原点）换成 PDF 坐标（左下角为原点，y 倒过来），裁到页面里面。
 * 裁完没有面积的返回 null
 */
export function toPdfRect(link: Pick<InkLink, 'x' | 'y' | 'width' | 'height'>, doc: Pick<InkDoc, 'width' | 'height'>, pageWidth = PDF_PAGE_WIDTH): [number, number, number, number] | null {
  const s = pageWidth / doc.width
  const pageHeight = doc.height * s
  const vals = [link.x, link.y, link.width, link.height]
  if (!vals.every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  const clampX = (v: number) => Math.min(pageWidth, Math.max(0, v))
  const clampY = (v: number) => Math.min(pageHeight, Math.max(0, v))
  const x0 = clampX(Math.min(link.x, link.x + link.width) * s)
  const x1 = clampX(Math.max(link.x, link.x + link.width) * s)
  const top = Math.min(link.y, link.y + link.height) * s
  const bottom = Math.max(link.y, link.y + link.height) * s
  const y0 = clampY(pageHeight - bottom)
  const y1 = clampY(pageHeight - top)
  if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return null
  return [x0, y0, x1, y1]
}

/** 一页的 PDF 大小：宽固定 595.28 pt，高按这一页的比例 */
export function pdfPageSize(doc: Pick<InkDoc, 'width' | 'height'>): { width: number; height: number } {
  return { width: PDF_PAGE_WIDTH, height: (doc.height / doc.width) * PDF_PAGE_WIDTH }
}

/**
 * 每一页的大小和链接：links.page 换成页的序号（找不到那一页的丢掉），url 只留 http、https。
 * 不画图，Node 里也能用（测试用它）
 */
export function planPdfPages(pages: { id: string; doc: Pick<InkDoc, 'width' | 'height' | 'links'> }[]): { width: number; height: number; links: PdfLinkSpec[] }[] {
  const index = new Map<string, number>()
  pages.forEach((p, i) => {
    if (!index.has(p.id)) index.set(p.id, i)
  })
  return pages.map((p) => {
    const size = pdfPageSize(p.doc)
    const links: PdfLinkSpec[] = []
    for (const l of p.doc.links ?? []) {
      if (!l || typeof l !== 'object') continue
      const rect = toPdfRect(l, p.doc, size.width)
      if (!rect) continue
      if (typeof l.page === 'string') {
        const to = index.get(l.page)
        if (to !== undefined) links.push({ rect, page: to })
      } else if (l.url !== undefined) {
        const url = safePdfUrl(l.url)
        if (url) links.push({ rect, url })
      }
    }
    return { ...size, links }
  })
}

/**
 * 写 PDF：返回一段段的内容，new Blob(parts, { type: 'application/pdf' }) 就是文件。
 * 页面里的链接 page 指向不存在的页、url 不是 http/https 的都丢掉
 */
export function writePdf(pages: PdfPageSpec[], opts: PdfWriteOptions = {}): (Uint8Array | Blob)[] {
  if (!pages.length) throw new Error('没有页面，导不出 PDF。')
  const parts: (Uint8Array | Blob)[] = []
  let offset = 0
  const offsets: number[] = [] // offsets[对象编号]
  const push = (part: Uint8Array | Blob) => {
    parts.push(part)
    offset += part instanceof Uint8Array ? part.byteLength : part.size
  }
  const text = (s: string) => push(enc.encode(s))
  const obj = (num: number, body: string) => {
    offsets[num] = offset
    text(`${num} 0 obj\n${body}\nendobj\n`)
  }

  // 先排好每页的对象编号，链接要指向后面的页
  type Planned = { page: number; content: number; image: number; annots: number[]; links: PdfLinkSpec[] }
  let next = 4
  const plan: Planned[] = pages.map((p) => {
    const links = (p.links ?? []).filter((l) => (typeof l.page === 'number' && l.page >= 0 && l.page < pages.length && Number.isInteger(l.page)) || (l.page === undefined && safePdfUrl(l.url)))
    const page = next++
    const content = next++
    const image = next++
    const annots = links.map(() => next++)
    return { page, content, image, annots, links }
  })
  const size = next

  // 头：版本号，第二行几个大于 127 的字节，告诉别的程序这是二进制文件
  push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]))

  obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  obj(2, `<< /Type /Pages /Kids [${plan.map((p) => `${p.page} 0 R`).join(' ')}] /Count ${pages.length} >>`)
  let info = '<< /Producer (blog ink notebook)'
  if (opts.title) info += ` /Title ${pdfTextHex(opts.title)}`
  if (opts.creationDate && !Number.isNaN(opts.creationDate.getTime())) info += ` /CreationDate ${pdfAsciiString(pdfDate(opts.creationDate))}`
  obj(3, info + ' >>')

  pages.forEach((p, i) => {
    const pl = plan[i]
    const w = pdfNum(p.width)
    const h = pdfNum(p.height)
    const annots = pl.annots.length ? ` /Annots [${pl.annots.map((n) => `${n} 0 R`).join(' ')}]` : ''
    obj(pl.page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${pl.image} 0 R >> >> /Contents ${pl.content} 0 R${annots} >>`)

    const stream = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`
    obj(pl.content, `<< /Length ${enc.encode(stream).byteLength} >>\nstream\n${stream}\nendstream`)

    const len = p.jpeg instanceof Uint8Array ? p.jpeg.byteLength : p.jpeg.size
    offsets[pl.image] = offset
    text(`${pl.image} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${Math.round(p.pixelWidth)} /Height ${Math.round(p.pixelHeight)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${len} >>\nstream\n`)
    push(p.jpeg)
    text('\nendstream\nendobj\n')

    pl.links.forEach((l, k) => {
      const rect = l.rect.map(pdfNum).join(' ')
      const action = typeof l.page === 'number' ? `/Dest [${plan[l.page].page} 0 R /Fit]` : `/A << /S /URI /URI ${pdfAsciiString(safePdfUrl(l.url) as string)} >>`
      obj(pl.annots[k], `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Border [0 0 0] ${action} >>`)
    })
  })

  // 交叉引用表：每一行正好 20 个字节
  const xref = offset
  let table = `xref\n0 ${size}\n0000000000 65535 f\r\n`
  for (let n = 1; n < size; n++) table += `${String(offsets[n]).padStart(10, '0')} 00000 n\r\n`
  text(table)
  text(`trailer\n<< /Size ${size} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return parts
}
