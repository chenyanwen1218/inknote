/*
 * 发布前把一页手写导出成要提交的文件：
 * - json：能接着改的原始数据
 * - svg：网站上显示用（矢量，放大也清楚；胶带在里面，网站上点一下揭开）
 * - preview：整页的位图，长边 1600（RSS、写作台里预览、SVG 加载出来之前先显示它；胶带盖着）
 * - thumb：小缩略图，宽 360（笔记本的页面列表用；胶带盖着）
 * 位图优先 WebP；iPad 上的 Safari 不能把画布存成 WebP（会悄悄给一张 PNG），这时用 JPEG。ext 按真正存成的格式写。
 * 只在浏览器里用。接口由协调者定，「手写核心」模块可以改实现，不要改函数名和参数。
 */
import type { InkDoc, InkImageResolver } from '../types'
import { drawDoc, renderSvg } from './render'
import { ensureFontsForDoc } from '../fonts'

export interface InkRaster {
  blob: Blob
  ext: 'webp' | 'jpg' | 'png'
  width: number
  height: number
}

export interface InkExport {
  json: string
  svg: string
  preview: InkRaster
  thumb: InkRaster
}

/** 一张图片最多等多久（网不好时不至于一直卡在导出上） */
const IMAGE_TIMEOUT = 20000

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

/**
 * 用 <img> 加载一个地址。都带上 crossOrigin（blob:、data: 不用）：网上的图片（例如 raw.githubusercontent.com）
 * 这样画到画布上以后才能导出；同一个网站的图片带上也没关系。不让跨域用的图片会加载失败，画成灰框，不会弄坏整张导出
 */
function loadImg(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    if (!/^(blob|data):/i.test(url)) img.crossOrigin = 'anonymous'
    img.decoding = 'async'
    img.onload = () => {
      // decode() 能等到图片真正解码好，Safari 上直接画刚 load 的大图偶尔是空白
      if (typeof img.decode === 'function') img.decode().then(() => resolve(img), () => resolve(img))
      else resolve(img)
    }
    img.onerror = () => reject(new Error('图片加载不了'))
    img.src = url
  })
}

async function blobToImage(blob: Blob): Promise<CanvasImageSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob)
    } catch {
      /* 有的浏览器不认这个格式的 ImageBitmap，退回到 <img> */
    }
  }
  const url = URL.createObjectURL(blob)
  try {
    return await loadImg(url)
  } finally {
    // 图片已经解码好了，地址可以收回
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
}

/**
 * 把这一页用到的图片都加载好，给 drawDoc 用（键是 ImageItem.src）。加载不了的跳过（画成灰框）。
 * background 为 true 时，背景图（Paper.image，键是 local:<名字>）也加载；默认不加载，免得发布用的图里带上它
 */
export async function loadInkImages(
  doc: InkDoc,
  resolveImage: InkImageResolver,
  opts: { background?: boolean } = {}
): Promise<Map<string, CanvasImageSource>> {
  const map = new Map<string, CanvasImageSource>()
  const srcs = [...new Set(doc.items.filter((it) => it.type === 'image').map((it) => (it as { src: string }).src))]
  if (opts.background && doc.paper.image) srcs.push(doc.paper.image)
  await Promise.all(
    srcs.map(async (src) => {
      try {
        const got = await withTimeout(resolveImage(src), IMAGE_TIMEOUT)
        if (!got) return
        map.set(src, await withTimeout(typeof got === 'string' ? loadImg(got) : blobToImage(got), IMAGE_TIMEOUT))
      } catch {
        /* 加载不了：画一个灰框 */
      }
    })
  )
  return map
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas

/** 主线程上用普通的 canvas（各浏览器的 toBlob 最可靠），在 Worker 里才用 OffscreenCanvas */
function canvasOf(w: number, h: number): AnyCanvas {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    return c
  }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  throw new Error('浏览器画不了图（canvas 不能用）。')
}

async function encode(canvas: AnyCanvas, type: string, quality: number): Promise<Blob | null> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality }).catch(() => null)
  return new Promise((resolve) => {
    try {
      ;(canvas as HTMLCanvasElement).toBlob((b) => resolve(b), type, quality)
    } catch {
      resolve(null)
    }
  })
}

let webpOk: Promise<boolean> | undefined
/** 这个浏览器能不能把画布存成 WebP（只试一次：1×1 的小图，不支持的浏览器会给出 PNG） */
export function canEncodeWebp(): Promise<boolean> {
  webpOk ??= (async () => {
    try {
      const b = await encode(canvasOf(1, 1), 'image/webp', 0.8)
      return b?.type === 'image/webp'
    } catch {
      return false
    }
  })()
  return webpOk
}

/** 整页画成位图，宽 width 像素（高按比例），胶带盖着 */
export async function renderRaster(
  doc: InkDoc,
  opts: {
    width: number
    resolveImage?: InkImageResolver
    images?: Map<string, CanvasImageSource>
    /** 把背景图（导入的 PDF 页面）也画进去。只有导出 PDF 这类留在自己设备上的用法才传 true；发布用的位图不要 */
    withBackground?: boolean
  }
): Promise<InkRaster> {
  // 文字框用了网页字体的话，先等它下载好：canvas 不会等字体，没好就画出来的是后备字体
  await ensureFontsForDoc(doc)
  // 高按没取整的宽算，长边正好是要的数（例如竖版 A4 的预览图高正好 1600）
  const w = Math.max(1, Math.round(opts.width))
  const h = Math.max(1, Math.round((doc.height / doc.width) * opts.width))
  const images = opts.images ?? (opts.resolveImage ? await loadInkImages(doc, opts.resolveImage, { background: opts.withBackground }) : new Map())
  const canvas = canvasOf(w, h)
  try {
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
    if (!ctx) throw new Error('浏览器画不了图（canvas 不能用）。')
    // 取整以后横竖的比例差一点点，按大的那个画，纸铺满整张图（JPEG 边上不会有黑线）
    drawDoc(ctx, doc, { scale: Math.max(w / doc.width, h / doc.height), images, tapeOpacity: 1, background: !!opts.withBackground })
    if (await canEncodeWebp()) {
      const webp = await encode(canvas, 'image/webp', 0.86)
      if (webp?.type === 'image/webp') return { blob: webp, ext: 'webp', width: w, height: h }
    }
    // 纸总是不透明的，存成 JPEG 不会有黑底
    const jpg = await encode(canvas, 'image/jpeg', 0.88)
    if (jpg?.type === 'image/jpeg') return { blob: jpg, ext: 'jpg', width: w, height: h }
    const png = await encode(canvas, 'image/png', 1)
    if (!png) throw new Error('浏览器没能把手写存成图片。')
    return { blob: png, ext: 'png', width: w, height: h }
  } finally {
    // iPad 上画布占的内存要等回收才释放，先把它缩成 0
    canvas.width = 0
    canvas.height = 0
  }
}

/**
 * 整页画成 JPEG（导出 PDF 用：PDF 里只能直接放 JPEG），宽 width 像素（高按比例），胶带盖着。
 * 和 renderRaster 画法一样，只是不管浏览器能不能存 WebP，总是给 JPEG
 */
export async function renderJpeg(
  doc: InkDoc,
  opts: {
    width: number
    resolveImage?: InkImageResolver
    images?: Map<string, CanvasImageSource>
    /** 把背景图（导入的 PDF 页面）也画进去 */
    withBackground?: boolean
    /** JPEG 的质量 0 ~ 1，默认 0.88 */
    quality?: number
  }
): Promise<Blob> {
  // 文字框用了网页字体的话，先等它下载好：canvas 不会等字体，没好就画出来的是后备字体
  await ensureFontsForDoc(doc)
  const w = Math.max(1, Math.round(opts.width))
  const h = Math.max(1, Math.round((doc.height / doc.width) * opts.width))
  const own = !opts.images && !!opts.resolveImage
  const images = opts.images ?? (opts.resolveImage ? await loadInkImages(doc, opts.resolveImage, { background: opts.withBackground }) : new Map())
  const canvas = canvasOf(w, h)
  try {
    // 不透明的画布：先铺白，纸再盖上去，JPEG 不会有黑底
    const ctx = canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
    if (!ctx) throw new Error('浏览器画不了图（canvas 不能用）。')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    drawDoc(ctx, doc, { scale: Math.max(w / doc.width, h / doc.height), images, tapeOpacity: 1, background: !!opts.withBackground })
    const jpg = await encode(canvas, 'image/jpeg', opts.quality ?? 0.88)
    if (!jpg || jpg.type !== 'image/jpeg') throw new Error('浏览器没能把这一页存成 JPEG（可能是页面太大、内存不够）。')
    return jpg
  } finally {
    canvas.width = 0
    canvas.height = 0
    if (own) for (const img of images.values()) if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) img.close()
  }
}

/** 导出发布要用的全部文件 */
export async function exportInk(
  doc: InkDoc,
  opts: { resolveImage: InkImageResolver; title?: string; previewMax?: number; thumbWidth?: number }
): Promise<InkExport> {
  // 文字框用了网页字体的话，先等它下载好：canvas 不会等字体，没好就画出来的是后备字体
  await ensureFontsForDoc(doc)
  const images = await loadInkImages(doc, opts.resolveImage)
  const max = opts.previewMax ?? 1600
  const previewWidth = doc.width >= doc.height ? max : (max * doc.width) / doc.height
  // 一张一张画，iPad 上同时占的内存少一些
  const preview = await renderRaster(doc, { width: previewWidth, images })
  const thumb = await renderRaster(doc, { width: opts.thumbWidth ?? 360, images })
  for (const img of images.values()) if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) img.close()
  return { json: JSON.stringify(doc), svg: renderSvg(doc, { title: opts.title }), preview, thumb }
}
