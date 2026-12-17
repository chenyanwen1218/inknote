/*
 * 调图片、文字框大小的计算（不碰浏览器，Node 里也能测）：
 * - 图片按页面宽度的几成放大缩小（小 25%、中 50%、大 75%、铺满宽度），宽高比不变；
 * - 图片最小 40 个页面单位，最大页面的 3 倍；
 * - 恢复原比例、转 90°、摆正；
 * - 拖动、拉角时贴到页边、页边距和中线上（吸附）。
 * 「宽度」都按图片在页面上实际占的宽（转过的图片按外接框算），和滑块上显示的百分比一致。
 */
import type { ImageItem } from '../types'
import type { Box } from './selection'
import type { Rect } from './util'

/** 铺满宽度时两边留的页边距（页面单位） */
export const PAGE_MARGIN = 40
/** 图片最短的边不小于这个（页面单位） */
export const MIN_IMAGE = 40
/** 图片不大于页面的几倍 */
export const MAX_IMAGE_PAGES = 3
/** 滑块的范围：页面宽度的 5% ~ 150% */
export const WIDTH_PCT_MIN = 5
export const WIDTH_PCT_MAX = 150

/** 图片大小的几档：页面宽度的几成；fill 是铺满宽度（两边留页边距） */
export const IMAGE_PRESETS = [
  { id: 'small', name: '小', frac: 0.25 },
  { id: 'medium', name: '中', frac: 0.5 },
  { id: 'large', name: '大', frac: 0.75 },
  { id: 'fill', name: '铺满宽度', frac: 1 }
] as const
export type ImagePresetId = (typeof IMAGE_PRESETS)[number]['id']

/** 文字的几档字号（页面单位） */
export const TEXT_PRESETS = [
  { name: '小', size: 28 },
  { name: '中', size: 40 },
  { name: '大', size: 64 },
  { name: '特大', size: 96 }
] as const
export const TEXT_SIZE_MIN = 12
export const TEXT_SIZE_MAX = 200

export interface PageSize {
  width: number
  height: number
}

const r1 = (n: number) => Math.round(n * 10) / 10
const clampN = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

/** 转过 deg 度的 w × h 方框，外接框有多宽、多高 */
export function rotatedExtent(w: number, h: number, deg = 0): { w: number; h: number } {
  const a = (deg * Math.PI) / 180
  const c = Math.abs(Math.cos(a))
  const s = Math.abs(Math.sin(a))
  return { w: w * c + h * s, h: w * s + h * c }
}

/** 图片在页面上占的宽（外接框），是页面宽度的百分之几（取整） */
export function imageWidthPct(it: Pick<ImageItem, 'width' | 'height' | 'rotation'>, page: PageSize): number {
  return Math.round((rotatedExtent(it.width, it.height, it.rotation).w / page.width) * 100)
}

/** 放大缩小 k 倍时，k 能取的范围（最短边不小于 MIN_IMAGE，不超过页面的 MAX_IMAGE_PAGES 倍） */
export function scaleLimits(w: number, h: number, page: PageSize): { min: number; max: number } {
  const min = MIN_IMAGE / Math.max(1e-6, Math.min(w, h))
  const max = Math.min((MAX_IMAGE_PAGES * page.width) / Math.max(1e-6, w), (MAX_IMAGE_PAGES * page.height) / Math.max(1e-6, h))
  return { min: Math.min(min, max), max }
}

/** 大小夹在范围里（宽高比不变） */
export function clampImageSize(w: number, h: number, page: PageSize): { width: number; height: number } {
  const { min, max } = scaleLimits(w, h, page)
  const k = clampN(1, min, max)
  return { width: w * k, height: h * k }
}

/**
 * 中心在 (cx, cy)、外接框 ew × eh 的东西：放得下的话挪进页面里，放不下的那个方向放在页面正中
 */
function keepOnPage(cx: number, cy: number, ew: number, eh: number, page: PageSize): [number, number] {
  const x = ew <= page.width ? clampN(cx, ew / 2, page.width - ew / 2) : page.width / 2
  const y = eh <= page.height ? clampN(cy, eh / 2, page.height - eh / 2) : page.height / 2
  return [x, y]
}

/** 图片换成 width × height（以中心为准），返回新的图片（坐标保留 1 位小数） */
function resized<T extends ImageItem>(it: T, width: number, height: number, cx: number, cy: number): T {
  return { ...it, x: r1(cx - width / 2), y: r1(cy - height / 2), width: r1(width), height: r1(height) }
}

/**
 * 图片的宽（外接框）变成页面宽度的 pct%，宽高比不变，中心不动（放得下就不超出页面）。
 * 夹在最小、最大的范围里
 */
export function resizeImageToPct<T extends ImageItem>(it: T, pct: number, page: PageSize, keepInside = true): T {
  const ext = rotatedExtent(it.width, it.height, it.rotation)
  const target = (clampN(pct, WIDTH_PCT_MIN, WIDTH_PCT_MAX) / 100) * page.width
  const { min, max } = scaleLimits(it.width, it.height, page)
  const k = clampN(target / Math.max(1e-6, ext.w), min, max)
  const w = it.width * k
  const h = it.height * k
  let cx = it.x + it.width / 2
  let cy = it.y + it.height / 2
  if (keepInside) [cx, cy] = keepOnPage(cx, cy, ext.w * k, ext.h * k, page)
  return resized(it, w, h, cx, cy)
}

/** 按一档大小（小、中、大、铺满宽度）。铺满宽度：两边各留 PAGE_MARGIN，左右居中 */
export function applyImagePreset<T extends ImageItem>(it: T, id: ImagePresetId, page: PageSize): T {
  if (id === 'fill') {
    const ext = rotatedExtent(it.width, it.height, it.rotation)
    const k0 = (page.width - PAGE_MARGIN * 2) / Math.max(1e-6, ext.w)
    const { min, max } = scaleLimits(it.width, it.height, page)
    const k = clampN(k0, min, max)
    const cy = it.y + it.height / 2
    const [, y] = keepOnPage(page.width / 2, cy, ext.w * k, ext.h * k, page)
    return resized(it, it.width * k, it.height * k, page.width / 2, y)
  }
  const p = IMAGE_PRESETS.find((x) => x.id === id)!
  return resizeImageToPct(it, p.frac * 100, page)
}

/** 宽高比差多少算「被拉变形了」（1%） */
const ASPECT_TOLERANCE = 0.01

/** 图片现在的宽高比和原图（natural：原图的宽 / 高）差得多不多 */
export function isStretched(it: Pick<ImageItem, 'width' | 'height'>, natural: number | null | undefined): boolean {
  if (!natural || !isFinite(natural) || natural <= 0 || it.height <= 0) return false
  return Math.abs(it.width / it.height / natural - 1) > ASPECT_TOLERANCE
}

/** 恢复原图的宽高比：面积不变，中心不动，夹在大小范围里 */
export function restoreAspect<T extends ImageItem>(it: T, natural: number, page: PageSize): T {
  const area = it.width * it.height
  let w = Math.sqrt(area * natural)
  let h = w / natural
  ;({ width: w, height: h } = clampImageSize(w, h, page))
  return resized(it, w, h, it.x + it.width / 2, it.y + it.height / 2)
}

/** 角度换成 0 ~ 360（不含 360），保留 1 位小数 */
export function normalizeDeg(deg: number): number {
  const d = r1(((deg % 360) + 360) % 360)
  return d >= 360 ? 0 : d
}

/** 顺时针转 90°（以中心为轴） */
export function rotateImage90<T extends ImageItem>(it: T): T {
  return withRotation(it, normalizeDeg((it.rotation ?? 0) + 90))
}

/** 摆正（角度回到 0） */
export function straighten<T extends ImageItem>(it: T): T {
  return withRotation(it, 0)
}

function withRotation<T extends ImageItem>(it: T, deg: number): T {
  const { rotation: _drop, ...rest } = it
  return (deg ? { ...rest, rotation: deg } : rest) as T
}

/* ---------- 吸附 ---------- */

/** 竖着的吸附线（x）：页面左右边、页边距、中线 */
export function snapLinesX(page: PageSize): number[] {
  return [0, PAGE_MARGIN, page.width / 2, page.width - PAGE_MARGIN, page.width]
}
export function snapLinesY(page: PageSize): number[] {
  return [0, PAGE_MARGIN, page.height / 2, page.height - PAGE_MARGIN, page.height]
}

/** 吸上了的线（页面单位），拖动时画出来 */
export interface Guides {
  x: number[]
  y: number[]
}

/** values 里哪一个离 lines 里的哪条线最近（不超过 tol）：返回要挪的距离和那条线 */
function nearest(values: number[], lines: number[], tol: number): { d: number; line: number } | null {
  let best: { d: number; line: number } | null = null
  for (const v of values)
    for (const l of lines) {
      const d = l - v
      if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line: l }
    }
  return best
}

/** 框转过以后的外接矩形 */
export function boxAabb(b: Box): Rect {
  const e = rotatedExtent(b.w, b.h, b.angle)
  return { x: b.cx - e.w / 2, y: b.cy - e.h / 2, width: e.w, height: e.h }
}

/**
 * 拖动：r 是挪了以后的外接矩形。左边、中间、右边（上、中、下）离吸附线不到 tol 就贴上去。
 * 返回还要再挪多少，和吸上了的线
 */
export function snapMove(r: Rect, page: PageSize, tol: number): { dx: number; dy: number; guides: Guides } {
  const nx = nearest([r.x, r.x + r.width / 2, r.x + r.width], snapLinesX(page), tol)
  const ny = nearest([r.y, r.y + r.height / 2, r.y + r.height], snapLinesY(page), tol)
  return { dx: nx?.d ?? 0, dy: ny?.d ?? 0, guides: { x: nx ? [nx.line] : [], y: ny ? [ny.line] : [] } }
}

/**
 * 拉角缩放（框没转过）：以 (ax, ay) 为中心放大 s 倍，拉着的角在 (kx, ky)，框的中心在 (cx, cy)（都是放大前）。
 * 放大以后拉着的角、或者中心离吸附线不到 tol，就把 s 改成正好贴上的那个。
 * 返回新的 s 和吸上了的线
 */
export function snapScale(
  s: number,
  a: [number, number],
  k: [number, number],
  c: [number, number],
  page: PageSize,
  tol: number
): { s: number; guides: Guides } {
  let best: { s: number; dist: number; axis: 'x' | 'y'; line: number } | null = null
  const axes: ['x' | 'y', number, number[]][] = [
    ['x', 0, snapLinesX(page)],
    ['y', 1, snapLinesY(page)]
  ]
  for (const [axis, i, lines] of axes) {
    for (const p of [k, c]) {
      const span = p[i] - a[i]
      if (Math.abs(span) < 1e-6) continue
      const pos = a[i] + s * span
      for (const l of lines) {
        const dist = Math.abs(l - pos)
        if (dist > tol || (best && dist >= best.dist)) continue
        const ns = (l - a[i]) / span
        if (ns > 0) best = { s: ns, dist, axis, line: l }
      }
    }
  }
  if (!best) return { s, guides: { x: [], y: [] } }
  return { s: best.s, guides: { x: best.axis === 'x' ? [best.line] : [], y: best.axis === 'y' ? [best.line] : [] } }
}
