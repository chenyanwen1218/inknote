/*
 * 把存着的 InkDoc 变成给人看的东西：给 InkViewer 的 SVG（胶带能点、放大不糊）、一张位图（SVG 出来之前先显示）、
 * 一张小缩略图（页面目录、编辑器里的页面列表用）。
 * 图片存在 IndexedDB 里，没有网站上的地址，所以 SVG 里的图片直接写成 base64（见 ink/viewer/svg.ts 里的 INLINE_IMAGE）；
 * 导入 PDF 的背景图也画在 SVG 里、位图里（只在这台设备上显示，导出的 PDF 里才有它）。
 */
import { isLocalBackground, type InkDoc, type InkImageResolver } from '@/ink/types'
import { renderSvg } from '@/ink/core/render'
import { renderRaster } from '@/ink/core/export'

/** SVG 出来之前、画完之前先显示的一张透明的小图（免得 InkViewer 去取一个不存在的地址） */
export const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/** 预览图多宽（像素）：够清楚，又不会占太多内存 */
const PREVIEW_WIDTH = 900
/** 缩略图多宽 */
const THUMB_WIDTH = 168

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result))
    fr.onerror = () => reject(fr.error ?? new Error('图片读不出来'))
    fr.readAsDataURL(blob)
  })
}

/** data:image/... 里能用的类型 */
function inlineType(blob: Blob): string {
  const t = blob.type
  return /^image\/(webp|jpe?g|png|gif)$/.test(t) ? t : 'image/png'
}

async function dataUrlOf(resolve: InkImageResolver, src: string): Promise<string | null> {
  try {
    const blob = await resolve(src)
    if (!blob) return null
    const typed = blob.type ? blob : new Blob([blob], { type: inlineType(blob) })
    return await toDataUrl(typed)
  } catch {
    return null
  }
}

/**
 * 整页的 SVG 文字。页里插的图片写成 base64；有背景图（导入 PDF 的页）时，图铺在纸的颜色上面、笔迹下面。
 * 图片在这台设备上找不到时画成一个灰框（笔迹照样显示）
 */
export async function pageSvg(doc: InkDoc, resolve: InkImageResolver, title?: string): Promise<string> {
  let svg = renderSvg(doc, { title })
  // 背景图：插在纸和内容之间
  const bg = doc.paper.image
  if (isLocalBackground(bg)) {
    const data = await dataUrlOf(resolve, bg)
    if (data) {
      const image = `<image href="${data}" x="0" y="0" width="${doc.width}" height="${doc.height}" preserveAspectRatio="none"/>`
      const at = svg.indexOf('<g class="ink-content">')
      svg = at >= 0 ? svg.slice(0, at) + image + svg.slice(at) : svg
    }
  }
  // 页里插的图片：/ink/images/… 换成 base64
  const srcs = [...new Set([...svg.matchAll(/<image href="([^"]+)"/g)].map((m) => m[1]))].filter((s) => s.startsWith('/ink/images/'))
  for (const src of srcs) {
    const data = await dataUrlOf(resolve, src)
    svg = svg.split(`<image href="${src}"`).join(data ? `<image href="${data}"` : `<image href="" data-missing="1"`)
  }
  return svg
}

/** SVG 文字 → 能交给 InkViewer 的地址（用完记得 URL.revokeObjectURL） */
export function svgUrl(svg: string): string {
  return URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
}

/** 整页的位图：SVG 出来之前先显示它，SVG 取不到时一直显示它。背景图、图片都画在里面 */
export async function pagePreview(doc: InkDoc, resolve: InkImageResolver, width = PREVIEW_WIDTH): Promise<Blob> {
  return (await renderRaster(doc, { width, resolveImage: resolve, withBackground: true })).blob
}

/** 小缩略图：页面目录、编辑器里的页面列表用 */
export async function pageThumb(doc: InkDoc, resolve: InkImageResolver): Promise<Blob> {
  return (await renderRaster(doc, { width: THUMB_WIDTH, resolveImage: resolve, withBackground: true })).blob
}

/** 一页显示要用的三样东西 */
export interface PageAssets {
  /** InkViewer 的 svg */
  svg: string
  /** InkViewer 的 preview（blob: 地址） */
  preview: string
  /** 缩略图（blob: 地址）。交给缩略图的缓存管着（components/notebooks/thumbs.ts），release() 不收它 */
  thumb: string
  /** 放掉 svg 和 preview（换页、关掉页面时调） */
  release: () => void
}

/**
 * 把一页画成 svg、preview、thumb 三个地址。release() 收回 svg 和 preview。
 * iPad 上一次只画一页：画布画完马上释放（core/export.ts 里已经做了）。
 * wantThumb=false 时不画缩略图（thumb 是 ''）：重新画一页时缩略图早就有了，不用再画一遍
 */
export async function renderPageAssets(doc: InkDoc, resolve: InkImageResolver, title?: string, wantThumb = true): Promise<PageAssets> {
  const urls: string[] = []
  const keep = (blob: Blob) => {
    const u = URL.createObjectURL(blob)
    urls.push(u)
    return u
  }
  const release = () => {
    for (const u of urls) URL.revokeObjectURL(u)
    urls.length = 0
  }
  try {
    // 先画位图（快，先看到东西），再做 SVG（清楚，胶带能点）
    const preview = keep(await pagePreview(doc, resolve))
    const thumb = wantThumb ? URL.createObjectURL(await pageThumb(doc, resolve)) : ''
    const svg = svgUrl(await pageSvg(doc, resolve, title))
    urls.push(svg)
    return { svg, preview, thumb, release }
  } catch (e) {
    release()
    throw e
  }
}
