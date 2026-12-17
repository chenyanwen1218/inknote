/*
 * 导出 PDF：把笔记本的一页页（连同背景图、笔迹）画成图，包成一个 PDF，页签、目录的链接也带上，
 * 这样导出的 PDF 在别的笔记软件里（GoodNotes 之类）还是能点着跳页。
 * 不依赖 PDF 库，自己写 PDF 文件（每页一张 JPEG 加链接，见 pdf-writer.ts）。
 *
 * 函数名和参数是定好的，笔记本按这个来调，不要改。
 * 只在浏览器里用。
 *
 * 内存：一页一页地画，画完一页马上把画布缩成 0、把这页用到的图片关掉，同一时间只有一张画布。
 * 1600 宽的 A4 竖版一页画布大约 1600 × 2263 × 4 ≈ 14.5 MB；存下来的 JPEG 每页几百 KB，留到最后拼成文件。
 */
import type { InkDoc, InkImageResolver } from '../types'
import { loadInkImages, renderJpeg } from '../core/export'
import { planPdfPages, writePdf, type PdfPageSpec } from './pdf-writer'

export interface PdfPageInput {
  /** 这一页的 id（别的页的 links.page 指向它） */
  id: string
  doc: InkDoc
}

export interface ExportPdfOptions {
  title?: string
  /** 把背景图（导入的 PDF 页面）画进去，默认 true。图在这台设备上找不到的页，就只有纸的颜色 */
  includeBackground?: boolean
  /** 每页位图的宽（像素，默认 1600） */
  imageWidth?: number
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}

/** 每页位图最宽多少（iPad 上的 Safari 画布太大会画不出来） */
const MAX_WIDTH = 2000
const MIN_WIDTH = 200
/** 一张画布最多多少像素（约 24 MB 内存）；特别长的页按这个缩小宽度 */
const MAX_PIXELS = 6_000_000

/** 这一页画多宽：按要的宽，限制在 200 ~ 2000，太长的页再缩小，免得画布太大 */
export function pdfImageWidth(doc: Pick<InkDoc, 'width' | 'height'>, want = 1600): number {
  let w = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(Number.isFinite(want) ? want : 1600)))
  const ratio = doc.height / doc.width
  if (w * w * ratio > MAX_PIXELS) w = Math.max(1, Math.floor(Math.sqrt(MAX_PIXELS / ratio)))
  return w
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('导出 PDF 取消了。', 'AbortError')
}

/** 让浏览器喘口气（进度条能刷新，Safari 也有机会回收上一页的画布） */
const breathe = () => new Promise<void>((r) => setTimeout(r, 0))

/**
 * 导出成 PDF 文件的内容。pages 按页的顺序；doc.links 里 page 指向的 id 在 pages 里找，
 * 找得到的做成 PDF 内部链接，找不到的丢掉；url 的做成网址链接。
 * resolveImage：页面里插的图片和背景图（local:<名字>）都从它来
 */
export async function exportPdf(pages: PdfPageInput[], resolveImage: InkImageResolver, opts: ExportPdfOptions = {}): Promise<Blob> {
  if (!pages.length) throw new Error('笔记本里还没有页面，导不出 PDF。')
  checkAbort(opts.signal)
  const withBackground = opts.includeBackground !== false
  const plan = planPdfPages(pages)
  const specs: PdfPageSpec[] = []
  const total = pages.length
  for (let i = 0; i < total; i++) {
    checkAbort(opts.signal)
    const doc = pages[i].doc
    const width = pdfImageWidth(doc, opts.imageWidth ?? 1600)
    const height = Math.max(1, Math.round((doc.height / doc.width) * width))
    const images = await loadInkImages(doc, resolveImage, { background: withBackground })
    let jpeg: Blob
    try {
      checkAbort(opts.signal)
      jpeg = await renderJpeg(doc, { width, images, withBackground })
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e
      throw new Error(`第 ${i + 1} 页画不出来：${(e as Error)?.message || e}`)
    } finally {
      for (const img of images.values()) if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) img.close()
      images.clear()
    }
    specs.push({ ...plan[i], jpeg, pixelWidth: width, pixelHeight: height })
    opts.onProgress?.(i + 1, total)
    await breathe()
  }
  checkAbort(opts.signal)
  return new Blob(writePdf(specs, { title: opts.title, creationDate: new Date() }) as BlobPart[], { type: 'application/pdf' })
}
