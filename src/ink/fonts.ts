/*
 * 文字框的网页字体：用到哪套才下载哪套。只在浏览器里用。
 *
 * - 字体的 CSS 用 ?inline 读成文字，第一次用到时写进 <head>（不进全站共用的样式文件，没用到手写文字的页面一点不多下载）。
 *   CSS 里字体是按字切成的小块（unicode-range），浏览器只下载页面上用到的字所在的那几块。
 * - 楷体用的是网站标题的霞鹜文楷，网站本来就带着，这里只是等它下载好。
 * - 画到 canvas 上（编辑器、导出图片和 PDF）之前要先 ensureFont：canvas 不会等字体，没下载好就画出来的是后备字体。
 *   下载好以后会调 bumpFontEpoch()，文字排版的缓存跟着失效，下次排版按真正的字体量行宽。
 */
import type { InkDoc, InkFontId } from './types'
import { INK_FONTS, bumpFontEpoch, fontInfoOf, isInkFontId } from './core/font-table'

/** 每套字体的 CSS（只读 400 字重，按字切块的那份；.woff 备用格式在构建时去掉了，见 config.mts） */
const CSS: Partial<Record<InkFontId, () => Promise<{ default: string }>>> = {
  longcang: () => import('@fontsource/long-cang/400.css?inline'),
  mashan: () => import('@fontsource/ma-shan-zheng/400.css?inline'),
  xing: () => import('@fontsource/zhi-mang-xing/400.css?inline'),
  kuaile: () => import('@fontsource/zcool-kuaile/400.css?inline')
}

const injected = new Map<InkFontId, Promise<void>>()

function inject(id: InkFontId): Promise<void> {
  const load = CSS[id]
  if (!load || typeof document === 'undefined') return Promise.resolve()
  let p = injected.get(id)
  if (!p) {
    p = load().then(({ default: css }) => {
      const style = document.createElement('style')
      style.setAttribute('data-ink-font', id)
      style.textContent = css
      document.head.appendChild(style)
    })
    // 下载失败（断网）下次再试
    p.catch(() => injected.delete(id))
    injected.set(id, p)
  }
  return p
}

/**
 * 让这套字体能用：写进字体的 CSS，再等 sample 里那些字所在的字体块下载好。
 * 失败（断网等）不抛出，只是这次会用后备字体；返回 true 表示字体真的好了。
 * sample 不写就只等 CSS 写进去（网页上显示 SVG 时够了，浏览器自己会按需下载）
 */
export async function ensureFont(id: InkFontId | undefined, sample = ''): Promise<boolean> {
  if (!id || !isInkFontId(id) || typeof document === 'undefined') return true
  const info = fontInfoOf(id)
  try {
    await inject(id)
    if (info.family && sample && document.fonts?.load) {
      // 只试 sample 里不重复的字，太多时取前 400 个，免得一次发太多请求
      const chars = [...new Set([...sample.replace(/\s+/g, '')])].slice(0, 400).join('')
      if (chars) await document.fonts.load(`32px "${info.family}"`, chars)
    }
    bumpFontEpoch()
    return true
  } catch {
    return false
  }
}

/** 一页手写里用到的字体（黑体不算）和每套字体用到的字 */
export function fontsUsedBy(doc: Pick<InkDoc, 'items'>): Map<InkFontId, string> {
  const out = new Map<InkFontId, string>()
  for (const it of doc.items) {
    if (it.type !== 'text' || !it.font || it.font === 'sans' || !isInkFontId(it.font)) continue
    out.set(it.font, (out.get(it.font) ?? '') + it.text)
  }
  return out
}

/** 画这一页之前调：把用到的字体都准备好 */
export async function ensureFontsForDoc(doc: Pick<InkDoc, 'items'>): Promise<void> {
  if (typeof document === 'undefined') return
  await Promise.all([...fontsUsedBy(doc)].map(([id, text]) => ensureFont(id, text)))
}

/** 网页上显示的 SVG 里用到的字体（文字上写着 data-font）：把它们的 CSS 写进页面，浏览器会按需下载 */
export function ensureFontsInSvg(root: Element | null | undefined): void {
  if (!root || typeof document === 'undefined') return
  const ids = new Set<string>()
  root.querySelectorAll('text[data-font]').forEach((t) => ids.add(t.getAttribute('data-font') ?? ''))
  for (const id of ids) if (isInkFontId(id)) void ensureFont(id)
}

export { INK_FONTS }
