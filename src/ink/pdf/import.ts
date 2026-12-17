/*
 * 导入 PDF：把一个 PDF 的每一页变成一张背景图，并读出页面上能点的区域（页签、目录）。
 * 用 pdfjs-dist（装的是 4.10.38，用它的 legacy 版本，老一点的 Safari 也能用）；
 * 它的代码和 worker 有 1.7 MB，所以只在点「导入 PDF」时才下载（动态 import，见 pdfjs-load.ts），平时不会进任何页面。
 *
 * 函数名和参数是定好的，笔记本按这个来调，不要改。
 * 只在浏览器里用。
 */
import { canEncodeWebp } from '../core/export'
import { loadPdfjs, type Pdfjs } from './pdfjs-load'
import {
  contentKey,
  dominantColor,
  looksLikePdf,
  pageUnitSize,
  pickTitle,
  rasterSize,
  rectToPageUnits,
  safeHttpUrl,
  PAGE_UNIT_WIDTH,
  type Transform
} from './pdfjs-helpers'

/** 页面上一块能点的区域（页面单位，宽度按 1000 算，左上角为原点） */
export interface ImportedLink {
  x: number
  y: number
  width: number
  height: number
  /** 跳到 PDF 的第几页（从 0 开始）；PDF 里指向别处的目标认不出来就不写，整块丢掉 */
  toIndex?: number
  /** 打开的网址（只认 http、https） */
  url?: string
}

export interface ImportedPdfPage {
  /** 第几页，从 0 开始 */
  index: number
  /** 页面大小（页面单位）：宽 1000，高按这一页的比例 */
  width: number
  height: number
  /** 这一页画出来的图 */
  background: Blob
  backgroundExt: 'webp' | 'jpg'
  /** 图的内容算出来的名字（小写字母、数字，最长 40 个字），内容相同的页名字相同，放进背景图存放处时共用一张 */
  backgroundKey: string
  /** 背景图的像素大小 */
  backgroundWidth: number
  backgroundHeight: number
  /** 页面的主色 '#rrggbb'（拿整页平均出来的，偏向大面积的底色）：背景图没了、没发布时，纸就是这个颜色 */
  color: string
  links: ImportedLink[]
}

export interface ImportedPdf {
  /** 文件名去掉 .pdf，或者 PDF 自己写的标题 */
  title: string
  pages: ImportedPdfPage[]
}

export interface ImportPdfOptions {
  /** 进度：处理完几页 / 一共几页 */
  onProgress?: (done: number, total: number) => void
  /** 随时可以取消；取消了抛出 DOMException('AbortError') */
  signal?: AbortSignal
  /** 最多导入多少页，超过的话抛出带中文说明的 Error（默认 200） */
  maxPages?: number
  /** 背景图的宽（像素，默认 1400）；高按比例。手机、iPad 上画布有大小限制，不要太大 */
  backgroundWidth?: number
}

/** 每页最多留这么多块能点的区域 */
const MAX_LINKS_PER_PAGE = 300
const JPEG_QUALITY = 0.85
const WEBP_QUALITY = 0.85
/** 算主色时把整页缩成这么小 */
const COLOR_SAMPLE = 32

function abortError(): DOMException {
  return new DOMException('导入已取消。', 'AbortError')
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError()
}

/** pdf.js 的错误 → 给人看的中文 */
function friendlyError(e: unknown): Error {
  const name = (e as Error)?.name
  if (name === 'AbortError') return e as Error
  if (name === 'PasswordException') return new Error('这个 PDF 加了密码，打不开。请先在别的软件里去掉密码再导入。')
  if (name === 'InvalidPDFException') return new Error('这个文件不是 PDF，或者已经坏了，读不出来。')
  if (name === 'MissingPDFException' || name === 'UnexpectedResponseException') return new Error('没读到这个 PDF 文件，请重新选一次。')
  if (/fake worker|dynamically imported module|Failed to fetch|Importing a module script failed/i.test(String((e as Error)?.message))) {
    return new Error('读 PDF 用的程序没下载下来，请检查网络后再试。')
  }
  const msg = (e as Error)?.message
  return new Error('这个 PDF 读不出来，可能已经坏了' + (msg && /[一-鿿]/.test(msg) ? `：${msg}` : '。'))
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  let c: HTMLCanvasElement | null = null
  try {
    c = document.createElement('canvas')
    c.width = w
    c.height = h
  } catch {
    c = null
  }
  // 画布太大时 Safari 不报错，只是 getContext 拿不到或者宽高变成 0
  if (!c || c.width !== w || c.height !== h) throw new Error('浏览器建不了画图用的画布，可能是内存不够了。请关掉别的网页再试。')
  return c
}

function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), type, quality)
    } catch {
      resolve(null)
    }
  })
}

/** 一页画好以后的主色：缩成 32×32 再分格子数 */
function colorOf(canvas: HTMLCanvasElement): string {
  let small: HTMLCanvasElement | null = null
  try {
    small = makeCanvas(COLOR_SAMPLE, COLOR_SAMPLE)
    const ctx = small.getContext('2d', { willReadFrequently: true })
    if (!ctx) return '#ffffff'
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'medium'
    ctx.drawImage(canvas, 0, 0, COLOR_SAMPLE, COLOR_SAMPLE)
    return dominantColor(ctx.getImageData(0, 0, COLOR_SAMPLE, COLOR_SAMPLE).data)
  } catch {
    return '#ffffff'
  } finally {
    if (small) small.width = small.height = 0
  }
}

/** 跳转目标 → 第几页；同一个目标只问 pdf.js 一次 */
function destResolver(pdfDoc: Pdfjs, pageCount: number) {
  const cache = new Map<string, Promise<number | undefined>>()
  const fromExplicit = async (dest: unknown): Promise<number | undefined> => {
    if (!Array.isArray(dest) || !dest.length) return undefined
    const ref = dest[0]
    let index: number | undefined
    if (Number.isInteger(ref)) index = ref as number // 有的 PDF 直接写页码（从 0 开始）
    else if (ref && typeof ref === 'object' && 'num' in ref) index = await pdfDoc.getPageIndex(ref)
    return index !== undefined && index >= 0 && index < pageCount ? index : undefined
  }
  return (dest: unknown): Promise<number | undefined> => {
    const id = typeof dest === 'string' ? 'n:' + dest : Array.isArray(dest) && dest[0] && typeof dest[0] === 'object' ? `r:${dest[0].num}:${dest[0].gen}` : null
    const work = async () => {
      try {
        if (typeof dest === 'string') return await fromExplicit(await pdfDoc.getDestination(dest))
        return await fromExplicit(dest)
      } catch {
        return undefined
      }
    }
    if (!id) return work()
    let p = cache.get(id)
    if (!p) cache.set(id, (p = work()))
    return p
  }
}

async function linksOf(
  page: Pdfjs,
  t: Transform,
  size: { width: number; height: number },
  resolve: (dest: unknown) => Promise<number | undefined>
): Promise<ImportedLink[]> {
  let annots: Pdfjs[] = []
  try {
    annots = await page.getAnnotations({ intent: 'display' })
  } catch {
    return []
  }
  const out: ImportedLink[] = []
  for (const a of annots) {
    if (out.length >= MAX_LINKS_PER_PAGE) break
    if (a?.subtype !== 'Link') continue
    const box = rectToPageUnits(a.rect, t, size)
    if (!box) continue
    if (a.dest !== undefined && a.dest !== null) {
      const toIndex = await resolve(a.dest)
      if (toIndex !== undefined) out.push({ ...box, toIndex })
      continue
    }
    const url = safeHttpUrl(a.url ?? a.unsafeUrl)
    if (url) out.push({ ...box, url })
  }
  return out
}

/**
 * 读一个 PDF。文件不是 PDF、加了密码、坏了的时候抛出 Error，message 是给人看的中文。
 * 一页一页处理，不把整个 PDF 的图都放在内存里（iPad 内存小）：每页画好以后转成 WebP（Safari 存不了就用 JPEG）再放进结果。
 */
export async function importPdf(file: Blob, name = 'PDF', opts: ImportPdfOptions = {}): Promise<ImportedPdf> {
  const { signal, onProgress } = opts
  const maxPages = opts.maxPages ?? 200
  const wantWidth = opts.backgroundWidth ?? 1400
  checkAbort(signal)

  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer())
  if (!looksLikePdf(head)) throw new Error('这个文件不是 PDF。')

  let pdfjs: Pdfjs
  try {
    pdfjs = await loadPdfjs()
  } catch {
    throw new Error('读 PDF 用的程序没下载下来，请检查网络后再试。')
  }
  checkAbort(signal)

  const data = new Uint8Array(await file.arrayBuffer())
  const task = pdfjs.getDocument({
    data,
    // 不用 eval（网站的安全策略可能不允许），也不去网上找字体
    isEvalSupported: false,
    disableAutoFetch: true,
    stopAtErrors: false
  })
  const onAbort = () => void task.destroy()
  signal?.addEventListener('abort', onAbort)
  try {
    let pdfDoc: Pdfjs
    try {
      pdfDoc = await task.promise
    } catch (e) {
      checkAbort(signal)
      throw friendlyError(e)
    }
    checkAbort(signal)
    const total: number = pdfDoc.numPages
    if (!total) throw new Error('这个 PDF 里一页都没有。')
    if (total > maxPages) throw new Error(`这个 PDF 有 ${total} 页，太多了，最多只能导入 ${maxPages} 页。可以先拆成几个小一点的 PDF。`)

    let title = name
    try {
      const meta = await pdfDoc.getMetadata()
      title = pickTitle(meta?.info?.Title, name)
    } catch {
      title = pickTitle(undefined, name)
    }

    const webp = await canEncodeWebp()
    const resolve = destResolver(pdfDoc, total)
    const pages: ImportedPdfPage[] = []
    onProgress?.(0, total)

    for (let i = 0; i < total; i++) {
      checkAbort(signal)
      let page: Pdfjs
      try {
        page = await pdfDoc.getPage(i + 1)
      } catch (e) {
        checkAbort(signal)
        throw friendlyError(e)
      }
      let canvas: HTMLCanvasElement | null = null
      try {
        // 转好方向以后的大小（rotation 是 90、270 时宽高对调）
        const base = page.getViewport({ scale: 1 })
        const size = pageUnitSize(base.width, base.height)
        const unitVp = page.getViewport({ scale: PAGE_UNIT_WIDTH / base.width })
        const links = await linksOf(page, unitVp.transform as Transform, size, resolve)

        const px = rasterSize(wantWidth, base.height / base.width)
        canvas = makeCanvas(px.width, px.height)
        const ctx = canvas.getContext('2d', { alpha: false })
        if (!ctx) throw new Error('浏览器建不了画图用的画布，可能是内存不够了。请关掉别的网页再试。')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, px.width, px.height)
        const vp = page.getViewport({ scale: px.width / base.width })
        // 高是四舍五入出来的，竖着稍微拉一点点，正好铺满
        const sy = px.height / vp.height
        try {
          await page.render({
            canvasContext: ctx,
            viewport: vp,
            transform: Math.abs(sy - 1) > 1e-6 ? [1, 0, 0, sy, 0, 0] : undefined,
            background: '#ffffff'
          }).promise
        } catch (e) {
          checkAbort(signal)
          throw friendlyError(e)
        }
        checkAbort(signal)

        const color = colorOf(canvas)
        let blob: Blob | null = null
        let ext: 'webp' | 'jpg' = 'jpg'
        if (webp) {
          blob = await encode(canvas, 'image/webp', WEBP_QUALITY)
          if (blob?.type === 'image/webp') ext = 'webp'
          else blob = null
        }
        if (!blob) {
          blob = await encode(canvas, 'image/jpeg', JPEG_QUALITY)
          if (!blob) throw new Error('浏览器没能把 PDF 的页面存成图片，可能是内存不够了。请关掉别的网页再试。')
          ext = 'jpg'
        }
        const key = await contentKey(new Uint8Array(await blob.arrayBuffer()))
        pages.push({
          index: i,
          width: size.width,
          height: size.height,
          background: blob,
          backgroundExt: ext,
          backgroundKey: key,
          backgroundWidth: px.width,
          backgroundHeight: px.height,
          color,
          links
        })
      } finally {
        // iPad 上画布占的内存要等回收才释放，先把它缩成 0；pdf.js 也把这一页的缓存放掉
        if (canvas) canvas.width = canvas.height = 0
        try {
          page.cleanup()
        } catch {}
      }
      onProgress?.(i + 1, total)
    }
    return { title, pages }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    void task.destroy().catch?.(() => {})
  }
}
