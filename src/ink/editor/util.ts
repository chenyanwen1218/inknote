/*
 * 编辑器里用到的小工具：矩形的合并、相交、扩大，数值夹在范围里。
 * 矩形都是 { x, y, width, height }，用页面单位还是屏幕像素由调用的地方决定。
 */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

/** 两个矩形合起来的范围（a 可以是 null） */
export function union(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b
  if (!b) return a
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
}

/** 两个矩形重叠的部分，不重叠返回 null */
export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const r = Math.min(a.x + a.width, b.x + b.width)
  const bt = Math.min(a.y + a.height, b.y + b.height)
  if (r <= x || bt <= y) return null
  return { x, y, width: r - x, height: bt - y }
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/** 四周各扩大 dx、dy */
export function expand(r: Rect, dx: number, dy = dx): Rect {
  return { x: r.x - dx, y: r.y - dy, width: r.width + dx * 2, height: r.height + dy * 2 }
}

/** 一串点 [x, y, x, y, ...] 的范围 */
export function rectOfPoints(xy: number[]): Rect | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i + 1 < xy.length; i += 2) {
    if (xy[i] < minX) minX = xy[i]
    if (xy[i] > maxX) maxX = xy[i]
    if (xy[i + 1] < minY) minY = xy[i + 1]
    if (xy[i + 1] > maxY) maxY = xy[i + 1]
  }
  if (minX === Infinity) return null
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/** 圆和矩形有没有碰到 */
export function circleHitsRect(cx: number, cy: number, r: number, b: Rect): boolean {
  const nx = clamp(cx, b.x, b.x + b.width)
  const ny = clamp(cy, b.y, b.y + b.height)
  return (cx - nx) ** 2 + (cy - ny) ** 2 <= r * r
}

export const r1 = (n: number) => Math.round(n * 10) / 10
export const r2 = (n: number) => Math.round(n * 100) / 100

export const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
