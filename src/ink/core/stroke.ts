/*
 * 一笔的样子：用 perfect-freehand 按压感算出笔画的轮廓（一个多边形），SVG 和 canvas 都用这个轮廓画。
 * 「手写核心」模块负责调各支笔的手感，不要改函数名和参数。
 *
 * 笔画画完以后就不再改（擦除、移动都会换成新的对象），所以轮廓和路径按对象缓存，编辑器反复重画时不用重算。
 */
import { getStroke } from 'perfect-freehand'
import type { PenKind, StrokeItem } from '../types'

/** 荧光笔的透明度（颜色本身不带透明度，画的时候统一加） */
export const HIGHLIGHTER_OPACITY = 0.35

/** 各支笔的手感 */
interface PenFeel {
  /** 压感对粗细的影响，0 是完全不变，越大越明显 */
  thinning: number
  /** 轮廓上相邻两点至少隔多远（笔粗的几倍），越大轮廓越圆滑、点越少 */
  smoothing: number
  /** 跟手程度：越大越顺滑，但拐角会被削圆一点 */
  streamline: number
  /**
   * 压力曲线 p^gamma。iPad 上 Apple Pencil 平常写字的压力大约 0.2 ~ 0.4，
   * gamma 小于 1 把它抬到 0.5 附近（就是设定的粗细），按重了变粗，轻了变细
   */
  gamma: number
  /** 起笔、收笔收尖的长度（笔粗的几倍），0 是不收尖 */
  taperStart: number
  taperEnd: number
  /** 圆头（true）还是平头（false） */
  cap: boolean
}

const PENS: Record<PenKind, PenFeel> = {
  // 钢笔：压感明显，轻写细、重按粗，大约是设定粗细的 0.7 ~ 1.65 倍
  fountain: { thinning: 0.65, smoothing: 0.5, streamline: 0.35, gamma: 0.6, taperStart: 0, taperEnd: 0, cap: true },
  // 圆珠笔：粗细几乎不变（0.9 ~ 1.2 倍）
  ball: { thinning: 0.18, smoothing: 0.5, streamline: 0.35, gamma: 0.6, taperStart: 0, taperEnd: 0, cap: true },
  // 毛笔（软笔）：压感很强（0.5 ~ 1.9 倍），轻轻落笔、轻轻提笔的地方收成尖
  brush: { thinning: 0.88, smoothing: 0.55, streamline: 0.42, gamma: 0.7, taperStart: 3, taperEnd: 4, cap: true },
  // 荧光笔：粗细不变，平头，画的时候半透明、在其他笔迹下面
  highlighter: { thinning: 0, smoothing: 0.6, streamline: 0.5, gamma: 1, taperStart: 0, taperEnd: 0, cap: false }
}

/** 这支笔的压感是不是够明显，值得在没有压感时（鼠标、手指）按速度模拟 */
const SIMULATE_MIN_THINNING = 0.3

/** [x, y, 压力, x, y, 压力, ...] → [[x, y, 压力], ...] */
export function toPointTriples(points: number[]): [number, number, number][] {
  const out: [number, number, number][] = []
  for (let i = 0; i + 2 < points.length; i += 3) out.push([points[i], points[i + 1], points[i + 2]])
  return out
}

/**
 * 压力都一样（鼠标总是 0.5，有的设备手指也是）就当作没有压感。
 * 只有一个点的也算没有压感。
 */
export function hasRealPressure(points: number[]): boolean {
  let min = Infinity
  let max = -Infinity
  for (let i = 2; i < points.length; i += 3) {
    const p = points[i]
    if (p < min) min = p
    if (p > max) max = p
  }
  return max - min > 0.02
}

/** 压力先平滑一下（Pencil 的读数有一点抖），再按笔的压力曲线换算 */
function preparePressure(points: number[], gamma: number): [number, number, number][] {
  const n = Math.floor(points.length / 3)
  const raw = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    const p = points[i * 3 + 2]
    raw[i] = Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0.5
  }
  // 按下、抬起那一下有的浏览器报压力 0，编辑器会记成默认的 0.5，笔头笔尾就鼓出一个包：换成旁边的值
  if (n > 2) {
    if (raw[0] === 0.5) raw[0] = raw[1]
    if (raw[n - 1] === 0.5) raw[n - 1] = raw[n - 2]
  }
  const out: [number, number, number][] = new Array(n)
  for (let i = 0; i < n; i++) {
    // 权重 1 2 3 2 1 的滑动平均
    let sum = 0
    let w = 0
    for (let k = -2; k <= 2; k++) {
      const j = i + k
      if (j < 0 || j >= n) continue
      const wk = 3 - Math.abs(k)
      sum += raw[j] * wk
      w += wk
    }
    const p = sum / w
    out[i] = [points[i * 3], points[i * 3 + 1], gamma === 1 ? p : p ** gamma]
  }
  return out
}

function pathLength(points: number[]): number {
  let len = 0
  for (let i = 3; i + 1 < points.length; i += 3) len += Math.hypot(points[i] - points[i - 3], points[i + 1] - points[i - 2])
  return len
}

function computeOutline(item: Pick<StrokeItem, 'pen' | 'size' | 'points'>, last: boolean): number[][] {
  const o = PENS[item.pen] ?? PENS.fountain
  const size = item.size > 0 ? item.size : 1
  // 没有压感（鼠标、手指）：压感明显的笔按速度模拟；别的笔就按设定的粗细画（不套 Pencil 的压力曲线）。
  // 只有一两个点（点一下）的不模拟，就按记下的压力画一个点
  const real = hasRealPressure(item.points)
  const simulate = !real && o.thinning >= SIMULATE_MIN_THINNING && item.points.length > 6
  const input = simulate ? toPointTriples(item.points) : preparePressure(item.points, real ? o.gamma : 1)
  if (!input.length) return []
  // 收尖不超过这一笔的三分之一，短短的一点（例如「、」）也看得见
  const len = o.taperStart || o.taperEnd ? pathLength(item.points) : 0
  // perfect-freehand 起笔时要先走过一个笔粗才开始记点，记下的长度多算了大约一个笔粗，起笔的收尖要补上这一截
  let taperStart = o.taperStart ? Math.min(size * (o.taperStart + 1), len * 0.3) : 0
  let taperEnd = o.taperEnd ? Math.min(size * o.taperEnd, len * 0.4) : 0
  if (real && (taperStart || taperEnd)) {
    // 有压感时，哪一头是轻轻落笔、轻轻提笔的才收尖；被橡皮擦断的断口压力和中间一样，就是圆头
    taperStart *= taperFactor(input, 0)
    taperEnd *= taperFactor(input, input.length - 1)
  }
  return getStroke(input, {
    size,
    thinning: o.thinning,
    smoothing: o.smoothing,
    streamline: o.streamline,
    simulatePressure: simulate,
    last,
    start: { cap: o.cap, taper: taperStart > 0.5 ? taperStart : 0, easing: smoothstep },
    end: { cap: o.cap, taper: taperEnd > 0.5 ? taperEnd : 0, easing: smoothstep }
  })
}

/** 收尖的快慢：两头慢、中间快，笔尖细细的一段，再圆滑地变到正常粗细 */
const smoothstep = (t: number) => t * t * (3 - 2 * t)

/**
 * 这一头收尖收多少（0 ~ 1）：头上的压力不到整笔平均的一半就全收，和平均差不多就不收。
 * 头上的压力取最靠头的 3 个点的平均。
 */
function taperFactor(input: [number, number, number][], at: number): number {
  let sum = 0
  for (const p of input) sum += p[2]
  const mean = sum / input.length
  if (mean <= 0) return 1
  const k = at === 0 ? 1 : -1
  let end = 0
  let n = 0
  for (let i = at; n < 3 && i >= 0 && i < input.length; i += k, n++) end += input[i][2]
  const ratio = end / n / mean
  return Math.min(1, Math.max(0, (1 - ratio) / 0.5))
}

/* ---------- 缓存 ---------- */

interface Cached {
  points: number[]
  n: number
  pen: PenKind
  size: number
  outline: number[][]
  path?: string
  bounds?: { x: number; y: number; width: number; height: number }
}

const cache = new WeakMap<object, Cached>()

/**
 * 画完的一笔的缓存（同一个对象、同一个 points 数组、点数没变就直接用）。
 * 正在画的一笔会一直加点，点数变了就重算；要改已经有的点，请换一个新的 points 数组（或者新的对象）
 */
function cachedStroke(item: Pick<StrokeItem, 'pen' | 'size' | 'points'>): Cached {
  const c = cache.get(item)
  if (c && c.points === item.points && c.n === item.points.length && c.pen === item.pen && c.size === item.size) return c
  const fresh: Cached = { points: item.points, n: item.points.length, pen: item.pen, size: item.size, outline: computeOutline(item, true) }
  cache.set(item, fresh)
  return fresh
}

/**
 * 一笔的轮廓。last：这一笔已经画完了（画完的笔尾会收得更好看）。
 * 返回多边形的顶点 [[x, y], ...]，页面单位。画完的（last 为 true）会缓存，不要改返回的数组。
 */
export function strokeOutline(item: Pick<StrokeItem, 'pen' | 'size' | 'points'>, last = true): number[][] {
  return last ? cachedStroke(item).outline : computeOutline(item, false)
}

/** 一笔实际占的范围（按轮廓算，包括压感变粗的地方），页面单位 */
export function strokeBounds(item: Pick<StrokeItem, 'pen' | 'size' | 'points'>): { x: number; y: number; width: number; height: number } {
  const c = cachedStroke(item)
  if (!c.bounds) {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const [x, y] of c.outline) {
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    c.bounds = minX === Infinity ? { x: 0, y: 0, width: 0, height: 0 } : { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  }
  // 拷一份给出去，缓存里的不会被改掉
  return { ...c.bounds }
}

/* ---------- 轮廓 → SVG 路径 ---------- */

/** 以 0.1 为单位的整数 → 最短的写法：12 → 1.2，5 → .5，-5 → -.5，30 → 3 */
export function tenthsToString(v: number): string {
  const a = v < 0 ? -v : v
  const int = Math.floor(a / 10)
  const frac = a % 10
  const s = frac ? (int ? `${int}.${frac}` : `.${frac}`) : `${int}`
  return v < 0 ? '-' + s : s
}

/**
 * 拼路径用的小工具：数字之间能省的空格都省掉（负号、第二个小数点本身就能分开两个数）。
 * 数字都是以 0.1 为单位的整数。
 */
export class PathWriter {
  private out = ''
  private lastNum = ''
  cmd(c: string) {
    this.out += c
    this.lastNum = ''
  }
  num(tenths: number) {
    const s = tenthsToString(tenths)
    if (this.lastNum && s[0] !== '-' && !(s[0] === '.' && this.lastNum.includes('.'))) this.out += ' '
    this.out += s
    this.lastNum = s
  }
  pair(x: number, y: number) {
    this.num(x)
    this.num(y)
  }
  toString() {
    return this.out
  }
}

/** 轮廓简化的容差（页面单位）：去掉偏离不到 0.1 的点，放大看也看不出，路径能小一半 */
const SIMPLIFY_TOLERANCE = 0.1

/** 闭合多边形的简化（Douglas–Peucker）：保留偏离超过 tol 的点 */
function simplifyClosed(pts: number[][], tol: number): number[][] {
  const n = pts.length
  if (n < 5) return pts
  const keep = new Uint8Array(n)
  // 从第一个点和离它最远的点切成两半，分别简化
  let far = 0
  let farD = -1
  for (let i = 1; i < n; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2
    if (d > farD) {
      farD = d
      far = i
    }
  }
  keep[0] = keep[far] = 1
  const stack: number[] = [0, far, far, n]
  const tol2 = tol * tol
  while (stack.length) {
    const b = stack.pop()!
    const a = stack.pop()!
    const [ax, ay] = pts[a]
    const [bx, by] = pts[b % n]
    const dx = bx - ax
    const dy = by - ay
    const l2 = dx * dx + dy * dy
    let best = -1
    let bi = -1
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] - ax
      const py = pts[i][1] - ay
      const t = l2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0
      const d = (px - t * dx) ** 2 + (py - t * dy) ** 2
      if (d > best) {
        best = d
        bi = i
      }
    }
    if (best > tol2) {
      keep[bi] = 1
      stack.push(a, bi, bi, b)
    }
  }
  const out: number[][] = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i])
  return out
}

/**
 * 多边形顶点 → SVG 路径。经过相邻两点的中点、以顶点为控制点连成平滑的二次曲线（首尾也平滑地接上）。
 * 为了文件小：先去掉几乎在一条线上的点；用相对坐标，数字精确到 0.1。
 * 顶点先对齐到 0.2 的格子，中点就正好落在 0.1 上，二次曲线的控制点（T 命令是由上一个控制点对称出来的）也就没有误差累积。
 */
export function outlineToPath(outline: number[][]): string {
  // 换成以 0.1 为单位的偶数整数，去掉重复的点
  const xs: number[] = []
  const ys: number[] = []
  for (const p of simplifyClosed(outline, SIMPLIFY_TOLERANCE)) {
    const x = 2 * Math.round(p[0] * 5)
    const y = 2 * Math.round(p[1] * 5)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const k = xs.length - 1
    if (k >= 0 && xs[k] === x && ys[k] === y) continue
    xs.push(x)
    ys.push(y)
  }
  while (xs.length > 1 && xs[0] === xs[xs.length - 1] && ys[0] === ys[ys.length - 1]) {
    xs.pop()
    ys.pop()
  }
  const n = xs.length
  if (n < 2) return ''
  const w = new PathWriter()
  if (n < 3) {
    // 两个点：画一个细细的四边形，免得什么都看不见
    w.cmd('M')
    w.pair(xs[0], ys[0])
    w.cmd('l')
    w.pair(xs[1] - xs[0], ys[1] - ys[0])
    w.cmd('z')
    return w.toString()
  }
  // 起点：最后一个顶点和第一个顶点的中点
  let cx = (xs[n - 1] + xs[0]) / 2
  let cy = (ys[n - 1] + ys[0]) / 2
  w.cmd('M')
  w.pair(cx, cy)
  // 第一段用 q 写出控制点（第一个顶点），之后都用 t
  const mx = (xs[0] + xs[1]) / 2
  const my = (ys[0] + ys[1]) / 2
  w.cmd('q')
  w.pair(xs[0] - cx, ys[0] - cy)
  w.pair(mx - cx, my - cy)
  cx = mx
  cy = my
  w.cmd('t')
  for (let i = 1; i < n; i++) {
    const j = (i + 1) % n
    const ex = (xs[i] + xs[j]) / 2
    const ey = (ys[i] + ys[j]) / 2
    w.pair(ex - cx, ey - cy)
    cx = ex
    cy = ey
  }
  w.cmd('z')
  return w.toString()
}

/** 一笔的 SVG 路径（canvas 上用 new Path2D(这个字符串) 画）。画完的会缓存 */
export function strokePathData(item: Pick<StrokeItem, 'pen' | 'size' | 'points'>, last = true): string {
  if (!last) return outlineToPath(computeOutline(item, false))
  const c = cachedStroke(item)
  if (c.path === undefined) c.path = outlineToPath(c.outline)
  return c.path
}
