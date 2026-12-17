/*
 * 位置和形状的计算：范围、点中了没有、套索圈住了哪些、移动缩放旋转、局部擦除。
 * 都按画出来的样子算：笔迹按压感算出的轮廓，形状按描边，图片和胶带按转过的四边形，文字框按排好版的高度。
 * 不要改导出的函数名和参数；可以加新的导出。
 */
import type { InkItem, ShapeItem, StrokeItem } from '../types'
import { randomInkId } from './doc'
import { layoutText, shapePolylines, tapeCorners } from './render'
import { strokeBounds, strokeOutline } from './stroke'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** 仿射变换 [a, b, c, d, e, f]：x' = a·x + c·y + e，y' = b·x + d·y + f（和 canvas 的 setTransform 一样） */
export type Matrix = [number, number, number, number, number, number]

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

export function translate(dx: number, dy: number): Matrix {
  return [1, 0, 0, 1, dx, dy]
}
/** 以 (cx, cy) 为中心缩放 */
export function scaleAround(s: number, cx: number, cy: number): Matrix {
  return [s, 0, 0, s, cx - s * cx, cy - s * cy]
}
/** 以 (cx, cy) 为中心旋转（角度） */
export function rotateAround(deg: number, cx: number, cy: number): Matrix {
  const r = (deg * Math.PI) / 180
  const cos = Math.cos(r)
  const sin = Math.sin(r)
  return [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy]
}
/** 先做 m1 再做 m2 */
export function multiply(m1: Matrix, m2: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = m1
  const [a2, b2, c2, d2, e2, f2] = m2
  return [a2 * a1 + c2 * b1, b2 * a1 + d2 * b1, a2 * c1 + c2 * d1, b2 * c1 + d2 * d1, a2 * e1 + c2 * f1 + e2, b2 * e1 + d2 * f1 + f2]
}
export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}
/** 反过来的变换（例如把屏幕上的点换回页面坐标）；变换压扁成一条线时返回 null */
export function invert(m: Matrix): Matrix | null {
  const [a, b, c, d, e, f] = m
  const det = a * d - b * c
  if (!det || !Number.isFinite(det)) return null
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
}

/* ---------- 小工具 ---------- */

const r1 = (n: number) => Math.round(n * 10) / 10
const r2 = (n: number) => Math.round(n * 100) / 100
/** 角度换到 [-180, 180) */
const normDeg = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180

function boundsOfPoints(xy: number[], step: number, pad = 0): Rect {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i + 1 < xy.length; i += step) {
    minX = Math.min(minX, xy[i])
    maxX = Math.max(maxX, xy[i])
    minY = Math.min(minY, xy[i + 1])
    maxY = Math.max(maxY, xy[i + 1])
  }
  if (minX === Infinity) return { x: 0, y: 0, width: 0, height: 0 }
  return { x: minX - pad, y: minY - pad, width: maxX - minX + pad * 2, height: maxY - minY + pad * 2 }
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1
  const dy = y2 - y1
  const len2 = dx * dx + dy * dy
  const t = len2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2)) : 0
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

/** 点到折线的最近距离（closed：首尾也连起来） */
function distToPolyline(px: number, py: number, pts: number[], closed: boolean): number {
  const n = pts.length - (pts.length % 2)
  if (n < 2) return Infinity
  if (n === 2) return Math.hypot(px - pts[0], py - pts[1])
  let best = Infinity
  const last = closed ? n : n - 2
  for (let i = 0; i < last; i += 2) {
    const j = (i + 2) % n
    const d = distToSegment(px, py, pts[i], pts[i + 1], pts[j], pts[j + 1])
    if (d < best) best = d
  }
  return best
}

const flatCache = new WeakMap<number[][], number[]>()
/** [[x, y], ...] 换成 [x, y, x, y, ...]（画完的笔迹轮廓是缓存的同一个数组，换好的也缓存） */
function flat(outline: number[][]): number[] {
  const c = flatCache.get(outline)
  if (c) return c
  const out = new Array<number>(outline.length * 2)
  for (let i = 0; i < outline.length; i++) {
    out[i * 2] = outline[i][0]
    out[i * 2 + 1] = outline[i][1]
  }
  flatCache.set(outline, out)
  return out
}

/** 图片、文字框、胶带这种「转过的长方形」：中心、两个方向的单位向量、半宽、半高 */
interface Box {
  cx: number
  cy: number
  ux: number
  uy: number
  hw: number
  hh: number
}

function boxOf(item: InkItem): Box | null {
  switch (item.type) {
    case 'image': {
      const r = ((item.rotation ?? 0) * Math.PI) / 180
      return { cx: item.x + item.width / 2, cy: item.y + item.height / 2, ux: Math.cos(r), uy: Math.sin(r), hw: item.width / 2, hh: item.height / 2 }
    }
    case 'text': {
      const h = layoutText(item).height
      return { cx: item.x + item.width / 2, cy: item.y + h / 2, ux: 1, uy: 0, hw: item.width / 2, hh: h / 2 }
    }
    case 'tape': {
      const dx = item.x2 - item.x1
      const dy = item.y2 - item.y1
      const len = Math.hypot(dx, dy)
      return { cx: (item.x1 + item.x2) / 2, cy: (item.y1 + item.y2) / 2, ux: len ? dx / len : 1, uy: len ? dy / len : 0, hw: len / 2, hh: item.width / 2 }
    }
  }
  return null
}

/** 长方形的四个角 [x, y, ...] */
function boxCorners(b: Box): number[] {
  const out: number[] = []
  for (const [su, sv] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1]
  ]) {
    out.push(b.cx + su * b.hw * b.ux - sv * b.hh * b.uy, b.cy + su * b.hw * b.uy + sv * b.hh * b.ux)
  }
  return out
}

/** 点到长方形的距离（在里面是 0） */
function distToBox(b: Box, x: number, y: number): number {
  const dx = x - b.cx
  const dy = y - b.cy
  const u = Math.abs(dx * b.ux + dy * b.uy) - b.hw
  const v = Math.abs(-dx * b.uy + dy * b.ux) - b.hh
  return Math.hypot(Math.max(0, u), Math.max(0, v))
}

/* ---------- 范围 ---------- */

/** 一样东西占的范围（页面单位，没旋转的外框，包括线的粗细） */
export function itemBounds(item: InkItem): Rect {
  switch (item.type) {
    case 'stroke': {
      const b = strokeBounds(item)
      return b.width || b.height ? b : boundsOfPoints(item.points, 3, item.size / 2)
    }
    case 'shape': {
      const pts: number[] = []
      for (const line of shapePolylines(item)) pts.push(...line.points)
      return boundsOfPoints(pts, 2, item.size / 2)
    }
    default: {
      const b = boxOf(item)
      return b ? boundsOfPoints(boxCorners(b), 2) : { x: 0, y: 0, width: 0, height: 0 }
    }
  }
}

/** 一批东西合起来的范围；空的返回 null */
export function boundsOf(items: InkItem[]): Rect | null {
  if (!items.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const it of items) {
    const b = itemBounds(it)
    minX = Math.min(minX, b.x)
    minY = Math.min(minY, b.y)
    maxX = Math.max(maxX, b.x + b.width)
    maxY = Math.max(maxY, b.y + b.height)
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/* ---------- 点中 ---------- */

/**
 * 点在不在多边形里（polygon：[x, y, x, y, ...]，首尾自动连起来）。
 * 按绕数算：自己交叉的圈（例如套索画成 8 字、笔迹的轮廓拐回来盖住自己）里面也算在里面。
 */
export function pointInPolygon(x: number, y: number, polygon: number[]): boolean {
  const n = polygon.length - (polygon.length % 2)
  if (n < 6) return false
  let wn = 0
  for (let i = 0; i < n; i += 2) {
    const x1 = polygon[i]
    const y1 = polygon[i + 1]
    const j = (i + 2) % n
    const x2 = polygon[j]
    const y2 = polygon[j + 1]
    const side = (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1)
    if (y1 <= y) {
      if (y2 > y && side > 0) wn++
    } else if (y2 <= y && side < 0) wn--
  }
  return wn !== 0
}

/** (x, y) 是不是点中了这样东西（tolerance：允许偏差多少页面单位） */
export function hitTest(item: InkItem, x: number, y: number, tolerance: number): boolean {
  const tol = Math.max(0, tolerance)
  const b = itemBounds(item)
  if (x < b.x - tol || x > b.x + b.width + tol || y < b.y - tol || y > b.y + b.height + tol) return false
  switch (item.type) {
    case 'stroke': {
      const outline = strokeOutline(item)
      if (outline.length < 3) {
        // 没有轮廓（不该发生）：按中线算
        return distToPolyline(x, y, item.points.filter((_, i) => i % 3 !== 2), false) <= tol + item.size / 2
      }
      const poly = flat(outline)
      return pointInPolygon(x, y, poly) || distToPolyline(x, y, poly, true) <= tol
    }
    case 'shape': {
      const reach = tol + item.size / 2
      const lines = shapePolylines(item)
      for (const line of lines) if (distToPolyline(x, y, line.points, line.closed) <= reach) return true
      // 填了颜色的封闭图形，点里面也算
      return !!item.fill && lines[0].closed && pointInPolygon(x, y, lines[0].points)
    }
    default: {
      const box = boxOf(item)
      return !!box && distToBox(box, x, y) <= tol
    }
  }
}

/* ---------- 套索 ---------- */

/** 折线有多大比例（按长度）在多边形里 */
function fractionInside(pts: number[], closed: boolean, polygon: number[]): number {
  const n = pts.length - (pts.length % 2)
  if (n < 2) return 0
  if (n === 2) return pointInPolygon(pts[0], pts[1], polygon) ? 1 : 0
  let inside = 0
  let total = 0
  const last = closed ? n : n - 2
  for (let i = 0; i < last; i += 2) {
    const j = (i + 2) % n
    const len = Math.hypot(pts[j] - pts[i], pts[j + 1] - pts[i + 1])
    total += len
    if (pointInPolygon((pts[i] + pts[j]) / 2, (pts[i + 1] + pts[j + 1]) / 2, polygon)) inside += len
  }
  // 所有点都挤在一处（一个点）
  if (!total) return pointInPolygon(pts[0], pts[1], polygon) ? 1 : 0
  return inside / total
}

/** 长方形有多大比例（按面积，6×6 个采样点）在多边形里 */
function boxFractionInside(b: Box, polygon: number[]): number {
  const N = 6
  let inside = 0
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const u = ((i + 0.5) / N) * 2 - 1
      const v = ((j + 0.5) / N) * 2 - 1
      const px = b.cx + u * b.hw * b.ux - v * b.hh * b.uy
      const py = b.cy + u * b.hw * b.uy + v * b.hh * b.ux
      if (pointInPolygon(px, py, polygon)) inside++
    }
  }
  return inside / (N * N)
}

/**
 * 套索圈住了哪些东西（返回 id）：一样东西有一大半（超过一半）在圈里就算圈住。
 * 笔迹、形状按线的长度算，图片、文字框、胶带按面积算。
 */
export function itemsInLasso(items: InkItem[], polygon: number[]): string[] {
  const out: string[] = []
  if (polygon.length < 6) return out
  const lb = boundsOfPoints(polygon, 2)
  for (const it of items) {
    const b = itemBounds(it)
    // 和套索的外框都不挨着的，一定不在里面
    if (b.x > lb.x + lb.width || b.x + b.width < lb.x || b.y > lb.y + lb.height || b.y + b.height < lb.y) continue
    let f: number
    if (it.type === 'stroke') {
      const centerline: number[] = []
      for (let i = 0; i + 1 < it.points.length; i += 3) centerline.push(it.points[i], it.points[i + 1])
      f = fractionInside(centerline, false, polygon)
    } else if (it.type === 'shape') {
      let inside = 0
      let total = 0
      for (const line of shapePolylines(it)) {
        const len = polylineLength(line.points, line.closed)
        inside += fractionInside(line.points, line.closed, polygon) * len
        total += len
      }
      f = total ? inside / total : 0
    } else {
      const box = boxOf(it)
      f = box ? boxFractionInside(box, polygon) : 0
    }
    if (f > 0.5) out.push(it.id)
  }
  return out
}

function polylineLength(pts: number[], closed: boolean): number {
  const n = pts.length - (pts.length % 2)
  let len = 0
  const last = closed ? n : n - 2
  for (let i = 0; i < last; i += 2) {
    const j = (i + 2) % n
    len += Math.hypot(pts[j] - pts[i], pts[j + 1] - pts[i + 1])
  }
  return len
}

/* ---------- 移动、缩放、旋转 ---------- */

/** 变换的缩放倍数（等比例缩放时就是倍数） */
function scaleOf(m: Matrix): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
}
function rotationOf(m: Matrix): number {
  return (Math.atan2(m[1], m[0]) * 180) / Math.PI
}

/**
 * 移动、缩放、旋转一样东西，返回新的（id 不变）。只支持等比例缩放和旋转（不支持镜像和拉伸）。
 * 坐标保留 1 位小数，粗细、字号保留 2 位。
 * 文字框没有旋转：转的时候文字框的中心跟着转，文字本身保持横着。
 */
export function transformItem<T extends InkItem>(item: T, m: Matrix): T {
  const s = scaleOf(m)
  const rot = rotationOf(m)
  const it = item as InkItem
  let out: InkItem
  switch (it.type) {
    case 'stroke': {
      const p = it.points.slice()
      for (let i = 0; i + 1 < p.length; i += 3) {
        const [x, y] = apply(m, p[i], p[i + 1])
        p[i] = r1(x)
        p[i + 1] = r1(y)
      }
      out = { ...it, points: p, size: r2(it.size * s) }
      break
    }
    case 'shape': {
      if (it.shape === 'ellipse') {
        const [cx, cy, rx, ry, r = 0] = it.points
        const [ncx, ncy] = apply(m, cx, cy)
        out = { ...it, points: [r1(ncx), r1(ncy), r1(rx * s), r1(ry * s), r2(normDeg(r + rot))], size: r2(it.size * s) }
        break
      }
      const p = it.points.slice()
      for (let i = 0; i + 1 < p.length; i += 2) {
        const [x, y] = apply(m, p[i], p[i + 1])
        p[i] = r1(x)
        p[i + 1] = r1(y)
      }
      out = { ...it, points: p, size: r2(it.size * s) }
      break
    }
    case 'image': {
      const [cx, cy] = apply(m, it.x + it.width / 2, it.y + it.height / 2)
      const w = it.width * s
      const h = it.height * s
      const rotation = r2(normDeg((it.rotation ?? 0) + rot))
      const next = { ...it, x: r1(cx - w / 2), y: r1(cy - h / 2), width: r1(w), height: r1(h) }
      if (rotation) next.rotation = rotation
      else delete next.rotation
      out = next
      break
    }
    case 'text': {
      const h = layoutText(it).height
      const [cx, cy] = apply(m, it.x + it.width / 2, it.y + h / 2)
      const w = it.width * s
      out = { ...it, x: r1(cx - w / 2), y: r1(cy - (h * s) / 2), width: r1(w), fontSize: r2(it.fontSize * s) }
      break
    }
    case 'tape': {
      const [x1, y1] = apply(m, it.x1, it.y1)
      const [x2, y2] = apply(m, it.x2, it.y2)
      out = { ...it, x1: r1(x1), y1: r1(y1), x2: r1(x2), y2: r1(y2), width: r1(it.width * s) }
      break
    }
    default:
      return item
  }
  return out as T
}

/* ---------- 局部擦除 ---------- */

/**
 * 局部擦除：橡皮是以 (x, y) 为圆心、半径 radius 的圆。
 * 返回这一笔剩下的几段（擦断了就是两段，全擦掉就是空的，没碰到就原样返回 [item]，还是同一个对象）。
 * 断口切在橡皮的圆边上（在线段和圆相交的地方补一个点），压力按两头插值。
 * 第一段沿用原来的 id，新分出来的段用新的 id。
 */
export function eraseFromStroke(item: StrokeItem, x: number, y: number, radius: number): StrokeItem[] {
  const p = item.points
  const n = Math.floor(p.length / 3)
  // 橡皮碰到墨水的边就算：圆心到中线的距离小于 半径 + 半个笔粗。
  // 圆头的笔，断口的圆头会往回伸出半个笔粗，墨水正好停在橡皮的圆边上；
  // 荧光笔是平头，断口不往回伸，只加四分之一个笔粗，免得擦出来的缺口比橡皮宽一大截
  const R = Math.max(0, radius) + (item.pen === 'highlighter' ? item.size / 4 : item.size / 2)
  const b = itemBounds(item)
  if (n === 0 || x + R < b.x || x - R > b.x + b.width || y + R < b.y || y - R > b.y + b.height) return [item]
  const R2 = R * R
  const inside = (i: number) => (p[i * 3] - x) ** 2 + (p[i * 3 + 1] - y) ** 2 < R2
  if (n === 1) return inside(0) ? [] : [item]

  const pieces: number[][] = []
  let cur: number[] = []
  let touched = false
  const pointAt = (i: number, t: number) => {
    const a = i * 3
    const c = a + 3
    cur.push(r1(p[a] + (p[c] - p[a]) * t), r1(p[a + 1] + (p[c + 1] - p[a + 1]) * t), r2(p[a + 2] + (p[c + 2] - p[a + 2]) * t))
  }
  const endPiece = () => {
    if (cur.length) pieces.push(cur)
    cur = []
  }
  if (!inside(0)) cur.push(p[0], p[1], p[2])
  else touched = true
  for (let i = 0; i + 1 < n; i++) {
    const ax = p[i * 3]
    const ay = p[i * 3 + 1]
    const dx = p[i * 3 + 3] - ax
    const dy = p[i * 3 + 4] - ay
    const inA = inside(i)
    const inB = inside(i + 1)
    // 线段和圆的交点：|A + t·D - C|² = R²
    const fx = ax - x
    const fy = ay - y
    const qa = dx * dx + dy * dy
    const qb = 2 * (fx * dx + fy * dy)
    const qc = fx * fx + fy * fy - R2
    const disc = qb * qb - 4 * qa * qc
    const sq = disc > 0 && qa > 0 ? Math.sqrt(disc) : 0
    const t1 = qa > 0 ? (-qb - sq) / (2 * qa) : 0
    const t2 = qa > 0 ? (-qb + sq) / (2 * qa) : 0
    if (!inA && !inB) {
      if (disc > 0 && qa > 0 && t1 > 0 && t2 < 1) {
        // 两头都在外面，中间穿过了橡皮：切成两段
        touched = true
        pointAt(i, t1)
        endPiece()
        pointAt(i, t2)
      }
      cur.push(p[i * 3 + 3], p[i * 3 + 4], p[i * 3 + 5])
    } else if (!inA && inB) {
      touched = true
      pointAt(i, Math.min(1, Math.max(0, t1)))
      endPiece()
    } else if (inA && !inB) {
      touched = true
      pointAt(i, Math.min(1, Math.max(0, t2)))
      cur.push(p[i * 3 + 3], p[i * 3 + 4], p[i * 3 + 5])
    } else {
      touched = true
    }
  }
  endPiece()
  if (!touched) return [item]
  // 太短的碎渣（比半个笔粗还短）不要了
  const minLen = item.size / 2
  const kept = pieces.filter((piece) => {
    let len = 0
    for (let i = 3; i + 1 < piece.length; i += 3) len += Math.hypot(piece[i] - piece[i - 3], piece[i + 1] - piece[i - 2])
    return piece.length >= 6 && len >= minLen
  })
  return kept.map((points, i) => ({ ...item, id: i === 0 ? item.id : randomInkId(), points }))
}
