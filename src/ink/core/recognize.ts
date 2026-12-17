/*
 * 形状识别：一笔画完、笔停住不动时调用，认得出是直线、箭头、矩形、椭圆、三角形、多边形，
 * 就返回规整的图形，认不出返回 null。宁可认不出，也不要把字认成形状。
 *
 * 做法（阈值都按这一笔自己的大小算，和编辑器的缩放无关）：
 * 1. 去掉开头、末尾停住时抖出来的一团点，再去掉挨得太近的点（手抖）。
 * 2. 没封口的：整笔够直 → 直线；前面一段直线、末尾一个两边对称、往回张开的 V → 箭头
 *    （先画箭头再画杆也认得）。别的（字、对勾、折线、弧线）都认不出。
 * 3. 封口的（首尾离得近，或者画过头又回到起点）：沿着这一圈均匀取点，
 *    找拐角（方向突然变的地方）拟合多边形，同时拟合椭圆，哪个贴得更紧用哪个；都贴不紧就认不出。
 * 4. 规整：接近横平竖直的摆正，接近正方形的变正方形，接近圆的变圆。坐标保留 1 位小数。
 */
import type { ShapeItem } from '../types'

type Pt = { x: number; y: number }
/** 一条直线：过 (cx, cy)，方向是单位向量 (dx, dy) */
type Line = { cx: number; cy: number; dx: number; dy: number }

/** 识别用的阈值（长度是页面单位，A4 竖版一页宽 1000） */
export const RECOGNIZE_LIMITS = {
  /** 直线、箭头的杆至少多长（短的对勾、汉字的一横不算） */
  minLine: 60,
  /** 封口的图形，长边至少多长（比横线纸上的字大，免得把 o、0、口 认成圆和方框） */
  minClosed: 48,
  /** 直线、箭头的方向离横平竖直不到几度就摆正 */
  snapLineDeg: 8,
  /** 矩形、椭圆、三角形、多边形的边离横平竖直不到几度就摆正 */
  snapShapeDeg: 10,
  /** 矩形长宽相差不到长边的几分之几就变正方形 */
  squareRatio: 0.12,
  /** 椭圆短半径 / 长半径大于多少就变圆 */
  circleRatio: 0.85
}
const LIM = RECOGNIZE_LIMITS
const DEG = 180 / Math.PI

/** 调试用：diagnoseStroke 打开时，记下每一步为什么没通过 */
let trace: string[] | null = null
function note(...a: unknown[]) {
  if (trace) trace.push(a.map((v) => (typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : String(v))).join(' '))
}

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y)
const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx
const r1 = (n: number) => Math.round(n * 10) / 10

function bounds(p: Pt[]) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const q of p) {
    if (q.x < minX) minX = q.x
    if (q.x > maxX) maxX = q.x
    if (q.y < minY) minY = q.y
    if (q.y > maxY) maxY = q.y
  }
  return { w: maxX - minX, h: maxY - minY }
}

/** 每个点到起点的路程 */
function runLengths(p: Pt[]): number[] {
  const run = [0]
  for (let i = 1; i < p.length; i++) run.push(run[i - 1] + dist(p[i - 1], p[i]))
  return run
}

/** 沿着线走 s 远的那个点（run 是 runLengths 的结果） */
function pointAt(p: Pt[], run: number[], s: number): Pt {
  let i = 1
  while (i < p.length - 1 && run[i] < s) i++
  const t = (s - run[i - 1]) / (run[i] - run[i - 1] || 1)
  return { x: p[i - 1].x + (p[i].x - p[i - 1].x) * t, y: p[i - 1].y + (p[i].y - p[i - 1].y) * t }
}

/** 沿着线均匀取 n 个点。closed：首尾连起来算一圈（不重复起点） */
function resample(p: Pt[], n: number, closed = false): Pt[] {
  const pts = closed ? [...p, p[0]] : p
  const total = runLengths(pts)[pts.length - 1]
  if (!total) return Array.from({ length: n }, () => ({ ...p[0] }))
  const step = total / (closed ? n : n - 1)
  const out: Pt[] = [{ ...pts[0] }]
  let prev = pts[0]
  let need = step
  let i = 1
  while (out.length < n && i < pts.length) {
    const d = dist(prev, pts[i])
    if (d >= need && d > 0) {
      const t = need / d
      prev = { x: prev.x + (pts[i].x - prev.x) * t, y: prev.y + (pts[i].y - prev.y) * t }
      out.push(prev)
      need = step
    } else {
      need -= d
      prev = pts[i]
      i++
    }
  }
  while (out.length < n) out.push({ ...pts[pts.length - 1] })
  return out
}

/** 一串点最贴近的直线（主成分） */
function fitLine(p: Pt[]): Line {
  let cx = 0
  let cy = 0
  for (const q of p) {
    cx += q.x
    cy += q.y
  }
  cx /= p.length
  cy /= p.length
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const q of p) {
    const dx = q.x - cx
    const dy = q.y - cy
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  return { cx, cy, dx: Math.cos(a), dy: Math.sin(a) }
}
const offLine = (l: Line, q: Pt) => Math.abs(cross(q.x - l.cx, q.y - l.cy, l.dx, l.dy))
function project(l: Line, q: Pt): Pt {
  const t = (q.x - l.cx) * l.dx + (q.y - l.cy) * l.dy
  return { x: l.cx + l.dx * t, y: l.cy + l.dy * t }
}

function distToSegment(q: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2)) : 0
  return Math.hypot(q.x - (a.x + t * dx), q.y - (a.y + t * dy))
}
/** 点到一串线段（closed：首尾也连上）的最近距离 */
function distToPath(q: Pt, p: Pt[], closed: boolean): number {
  let best = Infinity
  for (let i = 1; i < p.length; i++) best = Math.min(best, distToSegment(q, p[i - 1], p[i]))
  if (closed && p.length > 2) best = Math.min(best, distToSegment(q, p[p.length - 1], p[0]))
  return best
}

/**
 * 读出这一笔的点，去掉开头、末尾停住时抖出来的一团点，再去掉挨得太近的点。
 * 停住的一团点会让路程变长，直线也显得不直，所以要先去掉。
 */
export function cleanStrokePoints(points: number[]): Pt[] {
  const raw: Pt[] = []
  for (let i = 0; i + 1 < points.length; i += 3) {
    const x = points[i]
    const y = points[i + 1]
    if (Number.isFinite(x) && Number.isFinite(y)) raw.push({ x, y })
  }
  if (raw.length < 3) return raw
  const b = bounds(raw)
  const diag = Math.hypot(b.w, b.h)
  const still = Math.min(8, Math.max(2, diag * 0.03))
  const last = raw[raw.length - 1]
  let end = raw.length - 1
  while (end > 0 && dist(raw[end - 1], last) <= still) end--
  let start = 0
  while (start < end - 1 && dist(raw[start + 1], raw[0]) <= still) start++
  const gap = Math.max(0.5, diag * 0.006)
  const out: Pt[] = [raw[0]]
  for (let i = start + 1; i <= end; i++) if (i === end || dist(raw[i], out[out.length - 1]) >= gap) out.push(raw[i])
  return out
}

/** 方向离横平竖直不到 deg 度就摆正（绕中点转，长度不变） */
function snapSegment(a: Pt, b: Pt, deg: number): [Pt, Pt] {
  const ang = Math.atan2(b.y - a.y, b.x - a.x) * DEG
  const m = ((ang % 90) + 90) % 90
  if (Math.min(m, 90 - m) > deg) return [a, b]
  const half = dist(a, b) / 2
  const cx = (a.x + b.x) / 2
  const cy = (a.y + b.y) / 2
  const t = (Math.round(ang / 90) * 90) / DEG
  const ux = Math.round(Math.cos(t))
  const uy = Math.round(Math.sin(t))
  return [
    { x: cx - ux * half, y: cy - uy * half },
    { x: cx + ux * half, y: cy + uy * half }
  ]
}

/* ---------- 没封口的：直线、箭头 ---------- */

/** 均匀取 n 个点、和前后的点平均一下，再量路程（手抖不会把路程拉长） */
function smoothedLength(p: Pt[], n: number): number {
  const q = resample(p, n)
  const s = q.map((v, i) => (i === 0 || i === n - 1 ? v : { x: (q[i - 1].x + 2 * v.x + q[i + 1].x) / 4, y: (q[i - 1].y + 2 * v.y + q[i + 1].y) / 4 }))
  return runLengths(s)[n - 1]
}

/** 整笔够直：返回两头（投到拟合的直线上） */
function asLine(p: Pt[]): [Pt, Pt] | null {
  const a = p[0]
  const b = p[p.length - 1]
  const chord = dist(a, b)
  if (chord < LIM.minLine) return null
  // 路程比两头的距离长太多：来回画、波浪线、弯的（大约每 4 个单位取一个点来量）
  const ratio = smoothedLength(p, Math.max(16, Math.min(64, Math.round(chord / 4)))) / chord
  if (ratio > 1.08) return note('不是直线：路程 / 两头距离', ratio), null
  const q = resample(p, 48)
  const l = fitLine(q)
  let max = 0
  let sum = 0
  for (const v of q) {
    const d = offLine(l, v)
    max = Math.max(max, d)
    sum += d * d
  }
  if (max > chord * 0.05 || Math.sqrt(sum / q.length) > chord * 0.025) return note('不是直线：偏离', max / chord, Math.sqrt(sum / q.length) / chord), null
  // 波浪线：在拟合的直线两边来回穿了好几次（每次都偏出去最远距离的一半以上），而且偏得看得出来
  if (max > chord * 0.025) {
    let side = 0
    let flips = 0
    for (const v of q) {
      const s = cross(l.dx, l.dy, v.x - l.cx, v.y - l.cy)
      if (Math.abs(s) < max * 0.5) continue
      if (side && Math.sign(s) !== side) flips++
      side = Math.sign(s)
    }
    if (flips >= 4) return note('不是直线：波浪', flips), null
  }
  return [project(l, a), project(l, b)]
}

/** q[0..j] 够不够直：拟合一条直线，点离线都不超过 tol 倍长度，路程不超过两头距离的 1.08 倍 */
function straightPrefix(q: Pt[], run: number[], j: number, tol: number): Line | null {
  const chord = dist(q[0], q[j])
  if (chord < LIM.minLine || run[j] > chord * 1.08) return null
  const l = fitLine(q.slice(0, j + 1))
  for (let i = 0; i <= j; i++) if (offLine(l, q[i]) > chord * tol) return null
  return l
}

/**
 * 箭头：从开头起最长的一段直线是杆，杆的最前面是箭头尖，后面是箭头。
 * 箭头要有两个翼，往回张开（两个翼夹角 25° ~ 130°，两个翼的中线和杆差不到 30°），长短差不多，大小在杆长的 6% ~ 60%；
 * 画完一个翼要回到尖附近（A→尖→翼→尖→翼），或者两个翼连起来再回到尖（A→尖→翼→翼→尖）；
 * 箭头里的点都要贴着两个翼和翼尖的连线。返回杆的起点和箭头尖。
 */
function asArrow(p: Pt[]): [Pt, Pt] | null {
  const q = resample(p, 128)
  const n = q.length
  // 量路程时先和前后的点平均一下，免得手抖把路程拉长
  const run = runLengths(q.map((v, i) => (i === 0 || i === n - 1 ? v : { x: (q[i - 1].x + 2 * v.x + q[i + 1].x) / 4, y: (q[i - 1].y + 2 * v.y + q[i + 1].y) / 4 })))
  let tip = -1
  let shaft: Line | null = null
  for (let j = n - 8; j >= 24 && !shaft; j--) {
    shaft = straightPrefix(q, run, j, 0.045)
    if (shaft) tip = j
  }
  if (!shaft) return null
  const A = project(shaft, q[0])
  const E = project(shaft, q[tip])
  const len0 = dist(A, E)
  let ux = (E.x - A.x) / len0
  let uy = (E.y - A.y) / len0
  // 箭头尖：沿着杆最靠前的点。量出来的直线段可能差一点才到尖，也可能多算了一小段往回的翼，
  // 所以在直线段里、和直线段后面接着往前又贴着杆的点里一起找
  const ahead = (i: number) => (q[i].x - A.x) * ux + (q[i].y - A.y) * uy
  let bi = 0
  for (let i = 0; i <= tip; i++) if (ahead(i) > ahead(bi)) bi = i
  for (let i = tip + 1; i < n; i++) {
    if (offLine(shaft, q[i]) > len0 * 0.04 || ahead(i) < ahead(bi) - len0 * 0.03) break
    if (ahead(i) > ahead(bi)) bi = i
  }
  if (n - bi < 8) return null
  // 杆按起点到尖重新拟合一次
  shaft = fitLine(q.slice(0, bi + 1))
  const A2 = project(shaft, q[0])
  const B = q[bi]
  const S = dist(A2, project(shaft, B))
  if (S < LIM.minLine) return null
  ux = (project(shaft, B).x - A2.x) / S
  uy = (project(shaft, B).y - A2.y) / S
  // 两个翼尖：离尖够远的点里（至少是最远的一半），从尖看过去、和杆往回的方向夹角最大和最小的两个点。
  // 用夹角而不是「在杆的哪一边」，杆的方向量得差几度也没关系
  const angOf = (i: number) => Math.atan2(cross(-ux, -uy, q[i].x - B.x, q[i].y - B.y), -(q[i].x - B.x) * ux - (q[i].y - B.y) * uy) * DEG
  let dmax = 0
  for (let i = bi + 1; i < n; i++) dmax = Math.max(dmax, dist(q[i], B))
  let wi = -1
  let wj = -1
  for (let i = bi + 1; i < n; i++) {
    if (dist(q[i], B) < dmax * 0.45) continue
    if (wi < 0 || angOf(i) > angOf(wi)) wi = i
    if (wj < 0 || angOf(i) < angOf(wj)) wj = i
  }
  if (wi < 0) return null
  // 翼尖是那个方向附近（差 15° 以内）离尖最远的点（夹角最大的点可能在翼的半中间）
  const amax = angOf(wi)
  const amin = angOf(wj)
  for (let i = bi + 1; i < n; i++) {
    if (angOf(i) >= amax - 15 && dist(q[i], B) > dist(q[wi], B)) wi = i
    if (angOf(i) <= amin + 15 && dist(q[i], B) > dist(q[wj], B)) wj = i
  }
  const lo = Math.min(dist(q[wi], B), dist(q[wj], B))
  const hi = Math.max(dist(q[wi], B), dist(q[wj], B))
  const avg = (lo + hi) / 2
  const headLen = run[n - 1] - run[bi]
  // 两个翼的夹角、两个翼的中线和杆（往回的方向）的夹角
  const opening = angOf(wi) - angOf(wj)
  const skew = Math.abs(angOf(wi) + angOf(wj)) / 2
  note('箭头：杆', S, '翼', lo / S, hi / S, '张开', opening, '歪', skew, '箭头路程', headLen / avg)
  if (lo < S * 0.06 || hi > S * 0.6 || lo < hi * 0.5) return null
  // 张开 25° ~ 130°，两个翼的中线和杆差不到 30°，每个翼和杆最多 80°
  if (opening < 25 || opening > 130 || skew > 30 || angOf(wi) > 80 || angOf(wj) < -80) return null
  if (headLen < avg * 2.3 || headLen > avg * 4.5) return null
  // 画完第一个翼以后，要回到尖附近
  let back = false
  for (let i = Math.min(wi, wj); i < n && !back; i++) if (dist(q[i], B) <= avg * 0.5) back = true
  if (!back) return note('箭头：画完一个翼没有回到尖'), null
  for (let i = bi; i < n; i++) {
    const d = Math.min(distToSegment(q[i], B, q[wi]), distToSegment(q[i], B, q[wj]), distToSegment(q[i], q[wi], q[wj]))
    if (d > avg * 0.35) return note('箭头：有点不在翼上', d / avg), null
  }
  return [A2, project(shaft, B)]
}

/* ---------- 封口的：多边形、椭圆 ---------- */

interface Loop {
  /** 一圈的点（画过头的部分去掉了，首尾的错位摊平了） */
  pts: Pt[]
  /** 首尾之间留了缝（不是画过头） */
  gap: boolean
}

/** 沿着长轴、短轴方向各有多长（和方向无关，斜着画也一样） */
function extents(p: Pt[]): [number, number] {
  const l = fitLine(p)
  let u0 = Infinity
  let u1 = -Infinity
  let v0 = Infinity
  let v1 = -Infinity
  for (const q of p) {
    const u = (q.x - l.cx) * l.dx + (q.y - l.cy) * l.dy
    const v = cross(l.dx, l.dy, q.x - l.cx, q.y - l.cy)
    u0 = Math.min(u0, u)
    u1 = Math.max(u1, u)
    v0 = Math.min(v0, v)
    v1 = Math.max(v1, v)
  }
  return [u1 - u0, v1 - v0]
}

/**
 * 找出封口的那一圈。首尾离得近就是一圈；画过头了（结尾又沿着开头画了一段），
 * 或者开头多画了一小段，就把多出来的去掉。多出来的部分要贴着这一圈（6、9、a 的尾巴不算），
 * 也不能太长（绕两圈的螺旋不算）。口子太大（C 形、U 形）不算封口。
 */
function closedLoop(p: Pt[]): Loop | null {
  const n = p.length
  if (n < 8) return null
  const run = runLengths(p)
  const L = run[n - 1]
  let k = n - 1
  let dk = Infinity
  for (let i = n - 1; i > 0 && run[i] >= 0.55 * L; i--) {
    const d = dist(p[i], p[0])
    if (d < dk) [dk, k] = [d, i]
  }
  let m = 0
  let dm = Infinity
  for (let i = 0; i < n - 1 && run[i] <= 0.45 * L; i++) {
    const d = dist(p[i], p[n - 1])
    if (d < dm) [dm, m] = [d, i]
  }
  const [s, e, gapLen] = dm < dk ? [m, n - 1, dm] : [0, k, dk]
  const loop = p.slice(s, e + 1)
  const per = run[e] - run[s]
  if (loop.length < 8 || per < 0.75 * L) return null
  const [big, small] = extents(loop)
  if (gapLen > per * 0.13 || gapLen > small * 0.5) return note('没封口：缝 / 一圈', gapLen / per, '缝 / 短边', gapLen / small), null
  // 画过头的部分是沿着这一圈开头重描的（开头多画的部分沿着结尾）：a、d、q 的竖沿着圈的另一边，不算
  const lr0 = runLengths(loop)
  const head = loop.filter((_, i) => lr0[i] <= per * 0.3)
  const tail = loop.filter((_, i) => lr0[i] >= per * 0.7)
  for (let i = 0; i < n; i++) {
    if (i > e && distToPath(p[i], head, false) > big * 0.15) return note('画过头的部分不是沿着开头描的'), null
    if (i < s && distToPath(p[i], tail, false) > big * 0.15) return note('开头多画的部分不是沿着结尾描的'), null
  }
  if (L - per < per * 0.02) return { pts: loop, gap: true }
  // 画过头了：两遍之间垂直于起笔走向的错位平摊到整圈上，免得接口处多出一个假拐角
  const lr = runLengths(loop)
  const ahead = pointAt(loop, lr, per * 0.03)
  const tl = dist(ahead, loop[0]) || 1
  const tx = (ahead.x - loop[0].x) / tl
  const ty = (ahead.y - loop[0].y) / tl
  const last = loop[loop.length - 1]
  const dx = loop[0].x - last.x
  const dy = loop[0].y - last.y
  const along = dx * tx + dy * ty
  const px = dx - along * tx
  const py = dy - along * ty
  return { pts: loop.map((q, i) => ({ x: q.x + (px * lr[i]) / per, y: q.y + (py * lr[i]) / per })), gap: false }
}

function signedArea(p: Pt[]): number {
  let a = 0
  for (let i = 0; i < p.length; i++) {
    const q = p[i]
    const r = p[(i + 1) % p.length]
    a += q.x * r.y - r.x * q.y
  }
  return a / 2
}

/**
 * 留了缝的一圈，拟合多边形前先补上缝里的拐角：顺着结尾、开头的走向各延长，交点就是藏在缝里的拐角。
 * 两个走向差不多（缝在一条边的中间），或者交点离得太远，就直接首尾连上。
 */
function closeGap(loop: Pt[]): Pt[] {
  const run = runLengths(loop)
  const per = run[run.length - 1]
  const a0 = loop[0]
  const a1 = pointAt(loop, run, per * 0.04)
  const b0 = loop[loop.length - 1]
  const b1 = pointAt(loop, run, per * 0.96)
  const l1 = dist(b0, b1)
  const l2 = dist(a1, a0)
  if (!l1 || !l2) return loop
  const u1x = (b0.x - b1.x) / l1
  const u1y = (b0.y - b1.y) / l1
  const u2x = (a1.x - a0.x) / l2
  const u2y = (a1.y - a0.y) / l2
  const den = cross(u1x, u1y, u2x, u2y)
  const turn = Math.atan2(den, u1x * u2x + u1y * u2y) * DEG
  // 转的方向要和整圈一样（凸出去的拐角）
  if (Math.abs(turn) < 20 || Math.sign(turn) !== Math.sign(signedArea(loop))) return loop
  const wx = a0.x - b0.x
  const wy = a0.y - b0.y
  const t = cross(wx, wy, u2x, u2y) / den
  const s = cross(u1x, u1y, wx, wy) / den
  const g = Math.hypot(wx, wy)
  const far = g * 2.5 + per * 0.02
  if (t < -0.2 * g || s < -0.2 * g || t > far || s > far) return loop
  return [...loop, { x: b0.x + u1x * t, y: b0.y + u1y * t }]
}

/** 一圈点做平滑（前后各 h 个点按远近加权平均），去掉手抖，找拐角时用 */
function smoothLoop(q: Pt[], h: number): Pt[] {
  const n = q.length
  return q.map((_, i) => {
    let x = 0
    let y = 0
    let w = 0
    for (let j = -h; j <= h; j++) {
      const k = h + 1 - Math.abs(j)
      const p = q[(i + j + n) % n]
      x += p.x * k
      y += p.y * k
      w += k
    }
    return { x: x / w, y: y / w }
  })
}

/** 第 i 个点处方向转了多少（弧度，带正负）：从 i-w 到 i 的方向，转到 i 到 i+w 的方向 */
function turnAt(q: Pt[], i: number, w: number): number {
  const n = q.length
  const a = q[(i - w + n) % n]
  const b = q[i]
  const c = q[(i + w) % n]
  const x1 = b.x - a.x
  const y1 = b.y - a.y
  const x2 = c.x - b.x
  const y2 = c.y - b.y
  return Math.atan2(cross(x1, y1, x2, y2), x1 * x2 + y1 * y2)
}

/** 绕了几圈（方向转过的角度加起来，除以 360°）：一圈是 ±1，8 字是 0 */
function turningNumber(q: Pt[]): number {
  let total = 0
  for (let i = 0; i < q.length; i++) total += turnAt(q, i, 1)
  return Math.round(total / (2 * Math.PI))
}

/** 解小的线性方程组（高斯消元），解不出返回 null */
function solve(M: number[][], r: number[]): number[] | null {
  const n = r.length
  const a = M.map((row, i) => [...row, r[i]])
  for (let c = 0; c < n; c++) {
    let piv = c
    for (let i = c + 1; i < n; i++) if (Math.abs(a[i][c]) > Math.abs(a[piv][c])) piv = i
    if (Math.abs(a[piv][c]) < 1e-12) return null
    ;[a[c], a[piv]] = [a[piv], a[c]]
    for (let i = 0; i < n; i++) {
      if (i === c) continue
      const f = a[i][c] / a[c][c]
      for (let j = c; j <= n; j++) a[i][j] -= f * a[c][j]
    }
  }
  return a.map((row, i) => row[n] / row[i])
}

interface EllipseFit {
  cx: number
  cy: number
  rx: number
  ry: number
  /** rx 那根轴的方向（度） */
  angle: number
  /** 点离椭圆的平均距离、最大距离（除以平均半径） */
  err: number
  maxErr: number
}

/** 拟合椭圆：主成分定方向，再在这个方向上拟合 A·u² + B·v² + C·u + D·v = 1（顺便修正中心） */
function fitEllipse(q: Pt[]): EllipseFit | null {
  const l = fitLine(q)
  const uv = q.map((p) => {
    const x = p.x - l.cx
    const y = p.y - l.cy
    return [x * l.dx + y * l.dy, cross(l.dx, l.dy, x, y)]
  })
  const M = [0, 0, 0, 0].map(() => [0, 0, 0, 0])
  const r = [0, 0, 0, 0]
  for (const [u, v] of uv) {
    const f = [u * u, v * v, u, v]
    for (let i = 0; i < 4; i++) {
      r[i] += f[i]
      for (let j = 0; j < 4; j++) M[i][j] += f[i] * f[j]
    }
  }
  const sol = solve(M, r)
  if (!sol) return null
  const [A, B, C, D] = sol
  if (!(A > 0 && B > 0)) return null
  const u0 = -C / (2 * A)
  const v0 = -D / (2 * B)
  const G = 1 + A * u0 * u0 + B * v0 * v0
  if (!(G > 0)) return null
  const rx = Math.sqrt(G / A)
  const ry = Math.sqrt(G / B)
  const mean = (rx + ry) / 2
  let sum = 0
  let max = 0
  for (const [u, v] of uv) {
    const du = u - u0
    const dv = v - v0
    const rho = Math.hypot(du / rx, dv / ry)
    // 点离椭圆的距离：沿着到中心的方向量（不是最短距离，但扁得不厉害时差不多）
    const d = rho ? Math.hypot(du, dv) * Math.abs(1 - 1 / rho) : mean
    sum += d
    max = Math.max(max, d)
  }
  return {
    cx: l.cx + u0 * l.dx - v0 * l.dy,
    cy: l.cy + u0 * l.dy + v0 * l.dx,
    rx,
    ry,
    angle: Math.atan2(l.dy, l.dx) * DEG,
    err: sum / uv.length / mean,
    maxErr: max / mean
  }
}

interface PolygonFit {
  vertices: Pt[]
  /** 点离多边形边的平均距离（除以平均半径） */
  err: number
  /** 最不直的那条边：点离拟合直线的均方根距离，除以边长 */
  sideRms: number
  /** 各个拐角附近方向转过的角度加起来（度）：真的多边形接近 360，圆上抖出来的假拐角加起来少得多 */
  cornerSum: number
}

/** 拐角：平滑后的一圈上（每圈 128 个点），前后各隔 3 个点量方向，转了 24° 以上、又是附近转得最多的点 */
const CORNER_DEG = 24
const CORNER_W = 3

interface Side extends Line {
  /** 点离直线的均方根距离 */
  rms: number
  /** 两头拐角之间的距离 */
  len: number
}

/** 第 a 个点到第 b 个点（绕圈）之间的一条边：去掉两头各 trim，拟合直线，方向朝着画的方向 */
function fitSide(q: Pt[], a: number, b: number, trim = 0.15): Side {
  const n = q.length
  const span = (b - a + n) % n || n
  const cut = Math.max(1, Math.round(span * trim))
  let pts: Pt[] = []
  for (let t = cut; t <= span - cut; t++) pts.push(q[(a + t) % n])
  if (pts.length < 2) pts = [q[a], q[b % n]]
  const l = fitLine(pts)
  const ex = q[b % n].x - q[a].x
  const ey = q[b % n].y - q[a].y
  if (l.dx * ex + l.dy * ey < 0) {
    l.dx = -l.dx
    l.dy = -l.dy
  }
  let sum = 0
  for (const p of pts) sum += offLine(l, p) ** 2
  return { ...l, rms: Math.sqrt(sum / pts.length), len: Math.hypot(ex, ey) }
}

/** 两条边之间转了多少度（dir 是整圈绕的方向，凸的拐角是正的） */
const sideTurn = (s1: Side, s2: Side, dir: number) => Math.atan2(cross(s1.dx, s1.dy, s2.dx, s2.dy), s1.dx * s2.dx + s1.dy * s2.dy) * dir * DEG

/**
 * 拟合多边形（凸的，3 ~ 8 条边）：在平滑过的一圈（sm）上找拐角，去掉假的拐角，
 * 再用原来的点（q）给每条边拟合一条直线，相邻两条直线的交点是顶点
 */
function fitPolygon(q: Pt[], sm: Pt[], dir: number): PolygonFit | null {
  const n = q.length
  const turn = sm.map((_, i) => turnAt(sm, i, CORNER_W) * dir * DEG)
  // 往反方向急转：凹进去的形状（爱心、星星），或者乱画的
  for (let i = 0; i < n; i++) if (turn[i] <= -CORNER_DEG) return note('多边形：有凹进去的地方', i, turn[i]), null
  let corners: number[] = []
  for (let i = 0; i < n; i++) {
    if (turn[i] < CORNER_DEG) continue
    let top = true
    for (let j = 1; j <= CORNER_W && top; j++) if (turn[(i - j + n) % n] >= turn[i] || turn[(i + j) % n] > turn[i]) top = false
    if (top) corners.push(i)
  }
  if (corners.length > 12) return note('多边形：拐角太多', corners.length), null
  let sides: Side[] = []
  for (;;) {
    const k = corners.length
    if (k < 3) return note('多边形：拐角不到 3 个'), null
    sides = corners.map((c, j) => fitSide(q, c, corners[(j + 1) % k]))
    let drop = -1
    // 太短的边（不到 7 个点，约一圈的 5%）：两头的拐角去掉转得少的那个
    for (let j = 0; j < k && drop < 0; j++) {
      const a = corners[j]
      const b = corners[(j + 1) % k]
      if ((b - a + n) % n < 7) drop = turn[a] < turn[b] ? j : (j + 1) % k
    }
    // 拐角两边的直线只差不到 20°，或者两条边合起来也很直：这个拐角是假的，去掉最不像的那个
    if (drop < 0) {
      let best = Infinity
      for (let j = 0; j < k; j++) {
        let score = sideTurn(sides[(j - 1 + k) % k], sides[j], dir)
        if (score >= 20) {
          const both = fitSide(q, corners[(j - 1 + k) % k], corners[(j + 1) % k], 0.1)
          score = both.rms / Math.max(1, both.len) < 0.015 ? 20 : Infinity
        }
        if (score < best) [best, drop] = [score, j]
      }
    }
    if (drop < 0) break
    corners = corners.filter((_, j) => j !== drop)
  }
  const k = corners.length
  if (k > 8) return note('多边形：边太多', k), null
  const vertices: Pt[] = []
  for (let j = 0; j < k; j++) {
    const s1 = sides[(j - 1 + k) % k]
    const s2 = sides[j]
    if (sideTurn(s1, s2, dir) > 155) return note('多边形：有太尖的角'), null
    const t = cross(s2.cx - s1.cx, s2.cy - s1.cy, s2.dx, s2.dy) / cross(s1.dx, s1.dy, s2.dx, s2.dy)
    vertices.push({ x: s1.cx + s1.dx * t, y: s1.cy + s1.dy * t })
  }
  const meanSide = sides.reduce((s, l) => s + l.len, 0) / k
  if (vertices.some((v, j) => !(dist(v, q[corners[j]]) <= meanSide * 0.3))) return note('多边形：顶点离拐角太远', Math.max(...vertices.map((v, j) => dist(v, q[corners[j]]) / meanSide))), null
  let cx = 0
  let cy = 0
  for (const p of q) {
    cx += p.x / n
    cy += p.y / n
  }
  const R = q.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / n
  let sum = 0
  for (const p of q) sum += distToPath(p, vertices, true)
  // 拐角附近转了多少：比较拐角前、后稍远处的走向（画得圆的拐角也能算全），不跨过相邻的拐角
  let cornerSum = 0
  const at = (i: number) => sm[((i % n) + n) % n]
  for (let j = 0; j < k; j++) {
    const c = corners[j]
    const before = (c - corners[(j - 1 + k) % k] + n) % n
    const after = (corners[(j + 1) % k] - c + n) % n
    const w = Math.max(2, Math.min(4, Math.floor(Math.min(before, after) / 2) - 2))
    const a1 = at(c - w - 3)
    const a2 = at(c - w)
    const b1 = at(c + w)
    const b2 = at(c + w + 3)
    const x1 = a2.x - a1.x
    const y1 = a2.y - a1.y
    const x2 = b2.x - b1.x
    const y2 = b2.y - b1.y
    cornerSum += Math.atan2(cross(x1, y1, x2, y2), x1 * x2 + y1 * y2) * dir * DEG
  }
  return { vertices, err: sum / n / R, sideRms: Math.max(...sides.map((l) => l.rms / l.len)), cornerSum }
}

/** 四个角都接近直角（差不到 18°）就是矩形：摆正方向、接近正方形的变正方形。不像矩形返回 null */
function regularRect(v: Pt[]): Pt[] | null {
  for (let i = 0; i < 4; i++) {
    const a = v[(i + 3) % 4]
    const b = v[i]
    const c = v[(i + 1) % 4]
    const ang = Math.abs(Math.atan2(cross(a.x - b.x, a.y - b.y, c.x - b.x, c.y - b.y), (a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y))) * DEG
    if (Math.abs(ang - 90) > 18) return null
  }
  // 方向：四条边的方向按 90° 取平均（角度乘 4 再平均），长的边算得多一些
  let sx = 0
  let sy = 0
  for (let i = 0; i < 4; i++) {
    const a = v[i]
    const b = v[(i + 1) % 4]
    const w = dist(a, b)
    const ang = Math.atan2(b.y - a.y, b.x - a.x)
    sx += w * Math.cos(4 * ang)
    sy += w * Math.sin(4 * ang)
  }
  let th = Math.atan2(sy, sx) / 4
  if (Math.abs(th * DEG) <= LIM.snapShapeDeg) th = 0
  const cos = Math.cos(th)
  const sin = Math.sin(th)
  // 转到矩形自己的方向上，左右上下各取两个顶点的平均
  const us = v.map((p) => p.x * cos + p.y * sin).sort((a, b) => a - b)
  const vs = v.map((p) => -p.x * sin + p.y * cos).sort((a, b) => a - b)
  let [l, r] = [(us[0] + us[1]) / 2, (us[2] + us[3]) / 2]
  let [t, b] = [(vs[0] + vs[1]) / 2, (vs[2] + vs[3]) / 2]
  const w = r - l
  const h = b - t
  if (Math.min(w, h) < Math.max(w, h) * 0.08) return null
  if (Math.abs(w - h) <= Math.max(w, h) * LIM.squareRatio) {
    const side = (w + h) / 2
    const cu = (l + r) / 2
    const cv = (t + b) / 2
    ;[l, r, t, b] = [cu - side / 2, cu + side / 2, cv - side / 2, cv + side / 2]
  }
  return [
    [l, t],
    [r, t],
    [r, b],
    [l, b]
  ].map(([u, w2]) => ({ x: u * cos - w2 * sin, y: u * sin + w2 * cos }))
}

/** 三角形、多边形：离横平竖直不到几度的边摆正 */
function snapEdges(v: Pt[]): Pt[] {
  const out = v.map((p) => ({ ...p }))
  for (let i = 0; i < out.length; i++) {
    const a = out[i]
    const b = out[(i + 1) % out.length]
    const ang = Math.abs(Math.atan2(b.y - a.y, b.x - a.x) * DEG) % 180
    if (Math.min(ang, 180 - ang) <= LIM.snapShapeDeg) a.y = b.y = (a.y + b.y) / 2
    else if (Math.abs(ang - 90) <= LIM.snapShapeDeg) a.x = b.x = (a.x + b.x) / 2
  }
  return out
}

/** 椭圆规整：接近圆的变圆，接近横平竖直的摆正。返回 [中心 x, 中心 y, 横半径, 竖半径, 旋转度数] */
function regularEllipse(e: EllipseFit): number[] {
  let { rx, ry, angle } = e
  if (ry > rx) {
    ;[rx, ry] = [ry, rx]
    angle += 90
  }
  angle = ((((angle + 90) % 180) + 180) % 180) - 90
  if (ry / rx >= LIM.circleRatio) {
    const r = (rx + ry) / 2
    return [e.cx, e.cy, r, r, 0]
  }
  if (Math.abs(angle) <= LIM.snapShapeDeg) angle = 0
  else if (Math.abs(angle) >= 90 - LIM.snapShapeDeg) {
    angle = 0
    ;[rx, ry] = [ry, rx]
  }
  return [e.cx, e.cy, rx, ry, angle]
}

type Recognized = { shape: ShapeItem['shape']; points: number[] }

/** 封口的一圈：均匀取 128 个点，数一数绕了几圈，拟合椭圆和多边形 */
function analyzeLoop(loop: Loop) {
  const qe = resample(loop.pts, 128, true)
  const sme = smoothLoop(qe, 3)
  const turns = turningNumber(resample(sme, 48, true))
  const ell = fitEllipse(qe)
  // 椭圆不会往反方向急转（云朵、爱心的尖凹进去）
  let dent = false
  if (Math.abs(turns) === 1) for (let i = 0; i < qe.length && !dent; i++) if (turnAt(sme, i, CORNER_W) * turns * DEG <= -CORNER_DEG) dent = true
  let poly: PolygonFit | null = null
  if (Math.abs(turns) === 1) {
    const qp = loop.gap ? resample(closeGap(loop.pts), 128, true) : qe
    poly = fitPolygon(qp, smoothLoop(qp, 3), turns)
  }
  const ellOk = !!ell && !dent && ell.err <= 0.07 && ell.maxErr <= 0.25 && Math.min(ell.rx, ell.ry) >= Math.max(ell.rx, ell.ry) * 0.15
  const polyOk = !!poly && poly.err <= 0.06 && poly.sideRms <= 0.05 && poly.cornerSum >= 290
  note('椭圆', ell?.err ?? '-', ell?.maxErr ?? '-', ellOk ? '行' : '不行', '多边形', poly?.vertices.length ?? '-', poly?.err ?? '-', poly?.sideRms ?? '-', poly?.cornerSum ?? '-', polyOk ? '行' : '不行')
  return { turns, ell, poly, ellOk, polyOk }
}

/** 封口的一圈：多边形和椭圆比一比，哪个贴得紧用哪个 */
function asClosed(loop: Loop): Recognized | null {
  const b = bounds(loop.pts)
  if (Math.max(b.w, b.h) < LIM.minClosed) return note('太小了', Math.max(b.w, b.h)), null
  const { turns, ell, poly, ellOk, polyOk } = analyzeLoop(loop)
  if (Math.abs(turns) !== 1) return note('不是绕一圈', turns), null
  if (poly && polyOk && (!ellOk || poly.err < ell!.err)) {
    const v = poly.vertices
    if (v.length === 4) {
      const rect = regularRect(v)
      if (rect) return { shape: 'rect', points: rect.flatMap((p) => [p.x, p.y]) }
    }
    return { shape: v.length === 3 ? 'triangle' : 'polygon', points: snapEdges(v).flatMap((p) => [p.x, p.y]) }
  }
  if (ell && ellOk) return { shape: 'ellipse', points: regularEllipse(ell) }
  return null
}

/** 认一笔是什么形状（还没保留小数，没填颜色粗细） */
export function classifyStroke(points: number[]): Recognized | null {
  const p = cleanStrokePoints(points)
  if (p.length < 3) return null
  const loop = closedLoop(p)
  if (loop) return asClosed(loop)
  const line = asLine(p)
  if (line) {
    const [a, b] = snapSegment(line[0], line[1], LIM.snapLineDeg)
    return { shape: 'line', points: [a.x, a.y, b.x, b.y] }
  }
  const arrow = asArrow(p) ?? asArrow([...p].reverse())
  if (arrow) {
    const [a, b] = snapSegment(arrow[0], arrow[1], LIM.snapLineDeg)
    return { shape: 'arrow', points: [a.x, a.y, b.x, b.y] }
  }
  return null
}

/** 调试用：认一笔，同时记下每一步的中间结果（为什么认成了这个、为什么没认出来） */
export function diagnoseStroke(points: number[]): { result: Recognized | null; steps: string[] } {
  trace = []
  try {
    return { result: classifyStroke(points), steps: trace }
  } finally {
    trace = null
  }
}

/**
 * points：这一笔的点 [x, y, 压力, ...]（页面单位）
 * 返回不带 id 的 ShapeItem，颜色和粗细由调用方填（style 里给的）
 */
export function recognizeShape(points: number[], style: { color: string; size: number }): Omit<ShapeItem, 'id'> | null {
  const got = classifyStroke(points)
  if (!got || got.points.some((n) => !Number.isFinite(n))) return null
  return { type: 'shape', shape: got.shape, color: style.color, size: style.size, points: got.points.map(r1) }
}
