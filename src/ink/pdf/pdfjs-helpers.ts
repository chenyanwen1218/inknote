/*
 * 导入 PDF 用到的几个小算法，不碰 pdf.js、canvas，Node 里也能测：
 * 页面大小、能点的区域换算成页面单位、页面主色、按图的内容起名字。
 */

/** 页面单位的宽：每一页都是 1000 宽，高按比例 */
export const PAGE_UNIT_WIDTH = 1000

/** pdf.js 的 viewport.transform：[a, b, c, d, e, f]，把 PDF 坐标（左下角为原点，y 向上）变成画面坐标（左上角为原点） */
export type Transform = [number, number, number, number, number, number]

/** 页面大小（页面单位）：width、height 是转好方向以后的页面大小（任何单位都行） */
export function pageUnitSize(width: number, height: number): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: PAGE_UNIT_WIDTH, height: Math.round(PAGE_UNIT_WIDTH * 1.414) }
  return { width: PAGE_UNIT_WIDTH, height: Math.max(1, Math.round((PAGE_UNIT_WIDTH * height) / width)) }
}

const round1 = (n: number) => Math.round(n * 10) / 10

/**
 * PDF 里一块区域的 rect [x1, y1, x2, y2] → 页面单位的 {x, y, width, height}。
 * transform 用宽度正好是 1000 的 viewport 的（已经包含翻转 y 和旋转），保留一位小数。
 * 大小是 0 或者完全在页面外面的返回 null；伸出页面的部分裁掉
 */
export function rectToPageUnits(
  rect: ArrayLike<number>,
  t: Transform,
  page: { width: number; height: number }
): { x: number; y: number; width: number; height: number } | null {
  if (!rect || rect.length < 4) return null
  const [x1, y1, x2, y2] = [rect[0], rect[1], rect[2], rect[3]]
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null
  const ap = (x: number, y: number) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]]
  const a = ap(x1, y1)
  const b = ap(x2, y2)
  const left = Math.max(0, Math.min(a[0], b[0]))
  const top = Math.max(0, Math.min(a[1], b[1]))
  const right = Math.min(page.width, Math.max(a[0], b[0]))
  const bottom = Math.min(page.height, Math.max(a[1], b[1]))
  const x = round1(left)
  const y = round1(top)
  const width = round1(right - left)
  const height = round1(bottom - top)
  if (!(width > 0) || !(height > 0)) return null
  return { x, y, width, height }
}

/** 只留 http、https 的网址，别的（mailto、javascript、file……）丢掉 */
export function safeHttpUrl(url: unknown): string | undefined {
  if (typeof url !== 'string' || !url) return undefined
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined
  } catch {
    return undefined
  }
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')

/**
 * 页面的主色 '#rrggbb'。pixels 是缩小以后（例如 32×32）的 RGBA 像素。
 * 把颜色分进 8×8×8 个格子，取像素最多的那个格子的平均色：大面积的底色赢，小字、细线不影响。
 * 透明的像素当白纸（pdf.js 画的页面底是白的）
 */
export function dominantColor(pixels: ArrayLike<number>): string {
  const count = new Uint32Array(512)
  const sum = new Float64Array(512 * 3)
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const a = pixels[i + 3] / 255
    // 半透明的按白底混合
    const r = pixels[i] * a + 255 * (1 - a)
    const g = pixels[i + 1] * a + 255 * (1 - a)
    const b = pixels[i + 2] * a + 255 * (1 - a)
    const k = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5)
    count[k]++
    sum[k * 3] += r
    sum[k * 3 + 1] += g
    sum[k * 3 + 2] += b
  }
  let best = -1
  for (let k = 0; k < 512; k++) if (count[k] && (best < 0 || count[k] > count[best])) best = k
  if (best < 0) return '#ffffff'
  const n = count[best]
  return '#' + hex2(sum[best * 3] / n) + hex2(sum[best * 3 + 1] / n) + hex2(sum[best * 3 + 2] / n)
}

/** 背景图名字的长度（十六进制，小写） */
export const KEY_LENGTH = 32

function toHex(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}

/** 没有 crypto.subtle 时（不是 https 打开的页面）用的简单哈希：四路 FNV-1a，凑出 32 个十六进制字 */
export function simpleHash(bytes: Uint8Array): string {
  const seeds = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b]
  let out = ''
  for (let s = 0; s < 4; s++) {
    let h = seeds[s] >>> 0
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i] + s
      h = Math.imul(h, 0x01000193) >>> 0
    }
    // 把长度也混进去
    h ^= bytes.length
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0
    out += h.toString(16).padStart(8, '0')
  }
  return out
}

/** 按内容起名字：SHA-256 的十六进制前 32 个字；内容一样名字就一样 */
export async function contentKey(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle
  if (subtle?.digest) {
    try {
      const d = await subtle.digest('SHA-256', bytes)
      return toHex(new Uint8Array(d)).slice(0, KEY_LENGTH)
    } catch {
      // 用下面的简单哈希
    }
  }
  return simpleHash(bytes)
}

/** 背景图的像素大小：宽 want，高按比例；太高时整体缩小，免得超过 iPad Safari 画布的限制 */
export function rasterSize(want: number, aspect: number): { width: number; height: number } {
  const MAX_SIDE = 4096
  const MAX_AREA = 4096 * 4096 * 0.5
  let w = Math.max(16, Math.min(MAX_SIDE, Math.round(want) || 1400))
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1.414
  let h = Math.round(w * a)
  if (h > MAX_SIDE) {
    w = Math.max(16, Math.floor(MAX_SIDE / a))
    h = Math.round(w * a)
  }
  if (w * h > MAX_AREA) {
    const s = Math.sqrt(MAX_AREA / (w * h))
    w = Math.max(16, Math.floor(w * s))
    h = Math.round(w * a)
  }
  return { width: w, height: Math.max(1, Math.min(MAX_SIDE, h)) }
}

/** 文件开头是不是 %PDF-（允许前面有一点别的字节，PDF 规范容许前 1024 个字节里出现） */
export function looksLikePdf(head: Uint8Array): boolean {
  const n = Math.min(head.length, 1024) - 5
  for (let i = 0; i <= n; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) return true
  }
  return false
}

/** 文件名去掉 .pdf 当标题；PDF 自己写了标题就用它的 */
export function pickTitle(metaTitle: unknown, name: string): string {
  const t = typeof metaTitle === 'string' ? metaTitle.replace(/\s+/g, ' ').trim() : ''
  if (t && !/^untitled$/i.test(t)) return t.slice(0, 200)
  const n = (name || '').replace(/\.pdf$/i, '').trim()
  return n || 'PDF'
}
