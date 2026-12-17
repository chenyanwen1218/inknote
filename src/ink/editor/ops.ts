/*
 * 各个工具按下、移动、抬起时做什么：画一笔、擦、套索、贴胶带、拖动选中的东西、点一下。
 * 按下时 beginToolOp 开始一个操作（controller.op），移动时 moveOp，抬起时 endOp。
 * 笔和鼠标、手指都走这里（手指只在「用手指画」打开时，或者拖选中框时）。
 */
import type { InkItem, PenKind, ShapeItem, StrokeItem, TapeItem, TextItem } from '../types'
import { randomInkId } from '../core/doc'
import { eraseFromStroke, hitTest, itemsInLasso, rotateAround, scaleAround, transformItem, translate, type Matrix } from '../core/geometry'
import { recognizeShape } from '../core/recognize'
import type { EditorController } from './controller'
import { boundsFor } from './layers'
import { TAP_SLOP } from './links'
import { clipboardCount, cornerPoint, hitHandle, oppositeCorner, transformBox, type Box, type Handle } from './selection'
import { currentColor, currentSize, type ToolKey } from './tools'
import { boxAabb, scaleLimits, snapMove, snapScale, type Guides } from './sizing'

/** 拖动、拉角时离页边、中线多近（屏幕像素）就吸上去 */
const SNAP_PX = 8
import { circleHitsRect, clamp, now, r1, r2, union, type Rect } from './util'
import type { View } from './view'

export type Source = 'pen' | 'mouse' | 'touch'

interface OpBase {
  /** pointerId */
  id: number
  source: Source
  t0: number
}

export interface StrokeOp extends OpBase {
  kind: 'stroke'
  tool: 'pen' | 'highlighter' | 'shape'
  /** 正在画的这一笔（还没发出去，points 一直往后加） */
  item: StrokeItem
  lastSX: number
  lastSY: number
  /** 笔停住不动的起点：离开它超过 HOLD_SLOP 就重新计时 */
  anchorSX: number
  anchorSY: number
  holdTimer: number
  /** 停住以后认出来的形状（抬笔时用它代替这一笔） */
  snapped: InkItem | null
  /** 走了多远（屏幕像素） */
  len: number
  /**
   * 浏览器猜的笔接下来会到哪里（getPredictedEvents）。只画在浮层上让笔尖跟得更紧，不存进这一笔；
   * 下一次移动时换成真的点
   */
  predicted: number[] | null
  /**
   * 离上一个记下的点还不到 1 个页面单位的最新一点 [x, y, 压力]：先不记（点太密 JSON 会变大），
   * 但浮层上画到它（笔尖不落后），抬笔时作为最后一点记下
   */
  tail: number[] | null
}

export interface EraseOp extends OpBase {
  kind: 'erase'
  /** 擦到一半的样子 */
  items: InkItem[]
  changed: boolean
  px: number
  py: number
  sx: number
  sy: number
}

export interface LassoOp extends OpBase {
  kind: 'lasso'
  /** 圈（页面坐标） */
  poly: number[]
  /** 圈（屏幕坐标，画浮层用） */
  screen: number[]
  len: number
  sx0: number
  sy0: number
}

export interface TapeOp extends OpBase {
  kind: 'tape'
  x1: number
  y1: number
  sx0: number
  sy0: number
  len: number
  item: TapeItem | null
}

export interface TransformOp extends OpBase {
  kind: 'transform'
  handle: Handle
  px0: number
  py0: number
  sx0: number
  sy0: number
  box0: Box
  originals: InkItem[]
  m: Matrix
  s: number
  rot: number
  moved: boolean
  /** 选中的有图片或者文字框：拖动、拉角时贴到页边距和中线上 */
  snap: boolean
  /** 只选中了一张图片：放大缩小的范围（最小 40，最大页面的 3 倍） */
  limits: { min: number; max: number } | null
  /** 吸上了的线（拖的时候画出来） */
  guides: Guides | null
}

export interface TapOp extends OpBase {
  kind: 'tap'
  sx0: number
  sy0: number
  moved: boolean
  /** 这一下只是用来结束文字编辑的 */
  consumed: boolean
}

export interface PanOp extends OpBase {
  kind: 'pan'
  sx0: number
  sy0: number
  view0: View
}

export type Op = StrokeOp | EraseOp | LassoOp | TapeOp | TransformOp | TapOp | PanOp

/** 手指的手势 */
export interface Gesture {
  /** pending：刚放下还没动；op：这根手指在用工具（画、拖选中框） */
  kind: 'pending' | 'pan' | 'pinch' | 'op'
  t0: number
  /** 手势开始时的视图（手掌误碰时挪回去） */
  startView: View
  /** 最多同时几根手指（两指点一下撤销，三指重做） */
  maxCount: number
  /** 最后一根手指放下的时间：几根手指要差不多同时放下才算两指、三指点一下（手掌乱碰的不算） */
  lastDownAt: number
  moved: boolean
  ax: number
  ay: number
  panView: View
  ids: number[]
  d0: number
  mx0: number
  my0: number
  pinchView: View
}

/** 笔停住多久算「按住」（毫秒） */
export const HOLD_MS = 450
/** 停住时允许晃动多少（屏幕像素） */
export const HOLD_SLOP = 3
/** 动了多少就不算「点一下」（屏幕像素）：和手指点能点的区域用同一个数（links.ts） */
export { TAP_SLOP }
/** 两个点离多近就不记（屏幕像素） */
const MIN_STEP = 0.6
/** 记下的点之间至少隔多远（页面单位）：再密画出来也看不出区别，只会让文件变大 */
const MIN_PAGE_STEP = 1
/** 太短的线不认形状（屏幕像素） */
const MIN_SHAPE_LEN = 14

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/* ---------- 输入的小工具 ---------- */

export function coalesced(e: PointerEvent): PointerEvent[] {
  if (typeof e.getCoalescedEvents === 'function') {
    const list = e.getCoalescedEvents()
    if (list && list.length) return list
  }
  return [e]
}

function pressureOf(e: PointerEvent, source: Source): number {
  if (source !== 'pen') return 0.5
  const p = e.pressure
  return p > 0 ? r2(clamp(p, 0.02, 1)) : 0.5
}

/* ---------- 开始 ---------- */

export function beginToolOp(c: EditorController, e: PointerEvent, source: Source) {
  const [sx, sy] = c.toStage(e)
  const [px, py] = c.toPage(sx, sy)
  const base: OpBase = { id: e.pointerId, source, t0: now() }
  c.ui.paste = null
  if (c.ui.text) {
    // 正在写文字：点一下别处只是结束编辑
    c.commitText()
    c.hooks.blurText()
    c.op = { ...base, kind: 'tap', sx0: sx, sy0: sy, moved: false, consumed: true }
    return
  }
  if (c.sel) {
    const h = hitHandle(c.sel.box, c.view, sx, sy, c.sel.rotatable)
    if (h) {
      const originals = c.selectedItems()
      const one = originals.length === 1 && originals[0].type === 'image' ? originals[0] : null
      c.op = {
        ...base,
        kind: 'transform',
        handle: h,
        px0: px,
        py0: py,
        sx0: sx,
        sy0: sy,
        box0: { ...c.sel.box },
        originals,
        m: IDENTITY,
        s: 1,
        rot: 0,
        moved: false,
        snap: originals.some((it) => it.type === 'image' || it.type === 'text'),
        limits: one ? scaleLimits(one.width, one.height, c.doc) : null,
        guides: null
      }
      return
    }
    c.deselect()
  }
  const s = c.settings
  switch (s.tool) {
    case 'pen':
    case 'highlighter':
    case 'shape': {
      const key: ToolKey = s.tool === 'pen' ? s.pen : s.tool
      const pen: PenKind = s.tool === 'pen' ? s.pen : s.tool === 'highlighter' ? 'highlighter' : 'ball'
      const op: StrokeOp = {
        ...base,
        kind: 'stroke',
        tool: s.tool,
        item: { type: 'stroke', id: randomInkId(), pen, color: currentColor(s, key), size: currentSize(s, key), points: [r1(px), r1(py), pressureOf(e, source)] },
        lastSX: sx,
        lastSY: sy,
        anchorSX: sx,
        anchorSY: sy,
        holdTimer: 0,
        snapped: null,
        len: 0,
        predicted: null,
        tail: null
      }
      c.op = op
      armHold(c, op)
      break
    }
    case 'eraser': {
      const op: EraseOp = { ...base, kind: 'erase', items: c.doc.items, changed: false, px, py, sx, sy }
      c.op = op
      eraseAt(c, op, px, py)
      break
    }
    case 'lasso':
      c.op = { ...base, kind: 'lasso', poly: [px, py], screen: [sx, sy], len: 0, sx0: sx, sy0: sy }
      break
    case 'tape':
      c.op = { ...base, kind: 'tape', x1: px, y1: py, sx0: sx, sy0: sy, len: 0, item: null }
      break
    case 'text':
      c.op = { ...base, kind: 'tap', sx0: sx, sy0: sy, moved: false, consumed: false }
      break
  }
  c.needLive = true
  c.schedule()
}

/** 鼠标中键拖动页面 */
export function beginPan(c: EditorController, e: PointerEvent) {
  const [sx, sy] = c.toStage(e)
  c.op = { id: e.pointerId, source: 'mouse', t0: now(), kind: 'pan', sx0: sx, sy0: sy, view0: { ...c.view } }
}

/* ---------- 移动 ---------- */

export function moveOp(c: EditorController, e: PointerEvent) {
  const op = c.op
  if (!op || op.id !== e.pointerId) return
  switch (op.kind) {
    case 'stroke':
      return moveStroke(c, op, e)
    case 'erase':
      return moveErase(c, op, e)
    case 'lasso':
      return moveLasso(c, op, e)
    case 'tape':
      return moveTape(c, op, e)
    case 'transform':
      return moveTransform(c, op, e)
    case 'tap': {
      const [sx, sy] = c.toStage(e)
      if (Math.hypot(sx - op.sx0, sy - op.sy0) > TAP_SLOP) op.moved = true
      return
    }
    case 'pan': {
      const [sx, sy] = c.toStage(e)
      c.setView({ zoom: op.view0.zoom, x: op.view0.x + sx - op.sx0, y: op.view0.y + sy - op.sy0 }, true)
      return
    }
  }
}

function moveStroke(c: EditorController, op: StrokeOp, e: PointerEvent) {
  const pts = op.item.points
  // 两点至少隔 1 个页面单位（缩小看时按屏幕上 0.6 像素算，也不会更密）
  const minStep = Math.max(MIN_PAGE_STEP, MIN_STEP / c.view.zoom)
  for (const ev of coalesced(e)) {
    const [sx, sy] = c.toStage(ev)
    const ds = Math.hypot(sx - op.lastSX, sy - op.lastSY)
    if (ds < MIN_STEP) continue
    op.len += ds
    op.lastSX = sx
    op.lastSY = sy
    const [px, py] = c.toPage(sx, sy)
    const p = pressureOf(ev, op.source)
    const n = pts.length
    if (Math.hypot(px - pts[n - 3], py - pts[n - 2]) >= minStep) {
      pts.push(r1(px), r1(py), p)
      op.tail = null
    } else op.tail = [r1(px), r1(py), p]
  }
  op.predicted = predictedPoints(c, e, op)
  const fromAnchor = Math.hypot(op.lastSX - op.anchorSX, op.lastSY - op.anchorSY)
  if (op.snapped) {
    // 认出形状以后又接着写：不要形状了，还是手写
    if (fromAnchor > 10) {
      op.snapped = null
      op.anchorSX = op.lastSX
      op.anchorSY = op.lastSY
      armHold(c, op)
    }
  } else if (fromAnchor > HOLD_SLOP) {
    op.anchorSX = op.lastSX
    op.anchorSY = op.lastSY
    armHold(c, op)
  }
  c.needLive = true
  c.schedule()
}

/** 浏览器猜的接下来的点（猜得太远的不要） */
function predictedPoints(c: EditorController, e: PointerEvent, op: StrokeOp): number[] | null {
  if (typeof e.getPredictedEvents !== 'function') return null
  let list: PointerEvent[]
  try {
    list = e.getPredictedEvents()
  } catch {
    return null
  }
  if (!list || !list.length) return null
  const out: number[] = []
  // 只要最近的两个、离笔尖 20 像素以内的：笔停下来时，猜过头的那一小截不会明显露在外面
  for (const ev of list.slice(0, 2)) {
    const [sx, sy] = c.toStage(ev)
    if (Math.hypot(sx - op.lastSX, sy - op.lastSY) > 20) break
    const [px, py] = c.toPage(sx, sy)
    out.push(r1(px), r1(py), pressureOf(ev, op.source))
  }
  return out.length ? out : null
}

/** 笔停住 HOLD_MS 不动：认一认是不是形状 */
function armHold(c: EditorController, op: StrokeOp) {
  clearTimeout(op.holdTimer)
  op.holdTimer = window.setTimeout(() => {
    if (c.op !== op || op.snapped || op.len < MIN_SHAPE_LEN) return
    const shape = recognize(op)
    if (!shape) return
    op.snapped = shape
    c.needLive = true
    c.schedule()
  }, HOLD_MS)
}

function recognize(op: StrokeOp): InkItem | null {
  let shape: Omit<ShapeItem, 'id'> | null = null
  try {
    shape = recognizeShape(op.item.points, { color: op.item.color, size: op.item.size })
  } catch {
    return null
  }
  if (!shape) return null
  if (op.item.pen === 'highlighter') return highlighterFromShape(shape, op.item)
  return { color: op.item.color, size: op.item.size, ...shape, id: op.item.id } as ShapeItem
}

/** 荧光笔认出的形状还是用荧光笔画（半透明、在字下面）：沿着形状的边取点 */
function highlighterFromShape(shape: Omit<ShapeItem, 'id'>, item: StrokeItem): StrokeItem {
  const p = shape.points
  let poly: number[]
  if (shape.shape === 'ellipse') {
    const [cx, cy, rx, ry, rot = 0] = p
    const a = (rot * Math.PI) / 180
    poly = []
    for (let i = 0; i <= 48; i++) {
      const t = (i / 48) * Math.PI * 2
      const x = Math.cos(t) * rx
      const y = Math.sin(t) * ry
      poly.push(cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a))
    }
  } else if (shape.shape === 'line' || shape.shape === 'arrow') poly = p.slice(0, 4)
  else poly = [...p, p[0], p[1]]
  const points: number[] = []
  for (let i = 0; i + 3 < poly.length; i += 2) {
    const [x1, y1, x2, y2] = [poly[i], poly[i + 1], poly[i + 2], poly[i + 3]]
    const n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 6))
    for (let k = 0; k < n; k++) points.push(r1(x1 + ((x2 - x1) * k) / n), r1(y1 + ((y2 - y1) * k) / n), 0.5)
  }
  points.push(r1(poly[poly.length - 2]), r1(poly[poly.length - 1]), 0.5)
  return { ...item, points }
}

function moveErase(c: EditorController, op: EraseOp, e: PointerEvent) {
  const r = currentSize(c.settings, 'eraser') / c.view.zoom
  for (const ev of coalesced(e)) {
    const [sx, sy] = c.toStage(ev)
    const [px, py] = c.toPage(sx, sy)
    // 移得快时中间补几个点，不会漏擦
    const steps = Math.max(1, Math.ceil(Math.hypot(px - op.px, py - op.py) / (r * 0.5)))
    for (let i = 1; i <= steps; i++) eraseAt(c, op, op.px + ((px - op.px) * i) / steps, op.py + ((py - op.py) * i) / steps)
    op.px = px
    op.py = py
    op.sx = sx
    op.sy = sy
  }
  c.needLive = true
  c.schedule()
}

/**
 * 橡皮不擦这些（要删就用套索选中再删）：在照片上、文字框上写了字，擦字的时候不会把照片、文字框一起擦掉。
 * 想让橡皮也能整个擦掉图片、文字框，把它们从这里去掉就行
 */
const ERASER_SKIPS: ReadonlySet<InkItem['type']> = new Set(['image', 'text'])

/** 橡皮在 (x, y)：局部擦除只擦笔迹碰到的那一段；形状、胶带整个擦掉 */
function eraseAt(c: EditorController, op: EraseOp, x: number, y: number) {
  const r = currentSize(c.settings, 'eraser') / c.view.zoom
  const partial = c.settings.eraserMode === 'partial'
  const items = op.items
  let out: InkItem[] | null = null
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    let repl: InkItem[] | null = null
    if (!ERASER_SKIPS.has(it.type)) {
      const b = boundsFor(it)
      if (circleHitsRect(x, y, r, b)) {
        if (it.type === 'stroke' && partial) {
          const parts = eraseFromStroke(it, x, y, r)
          if (!(parts.length === 1 && parts[0] === it)) repl = parts
        } else if (hitTest(it, x, y, r)) repl = []
        if (repl) c.addDirty(b)
      }
    }
    if (repl) {
      if (!out) out = items.slice(0, i)
      out.push(...repl)
    } else if (out) out.push(it)
  }
  if (out) {
    op.items = out
    op.changed = true
    c.scene.items = out
  }
}

function moveLasso(c: EditorController, op: LassoOp, e: PointerEvent) {
  for (const ev of coalesced(e)) {
    const [sx, sy] = c.toStage(ev)
    const n = op.screen.length
    const d = Math.hypot(sx - op.screen[n - 2], sy - op.screen[n - 1])
    if (d < 2) continue
    op.len += d
    op.screen.push(sx, sy)
    const [px, py] = c.toPage(sx, sy)
    op.poly.push(px, py)
  }
  c.needLive = true
  c.schedule()
}

function moveTape(c: EditorController, op: TapeOp, e: PointerEvent) {
  const [sx, sy] = c.toStage(e)
  let [px, py] = c.toPage(sx, sy)
  op.len = Math.hypot(sx - op.sx0, sy - op.sy0)
  // 差不多横着、竖着的时候吸正
  const dx = px - op.x1
  const dy = py - op.y1
  const a = Math.atan2(dy, dx)
  const near = Math.round(a / (Math.PI / 2)) * (Math.PI / 2)
  if (Math.abs(a - near) < (4 * Math.PI) / 180) {
    const len = Math.hypot(dx, dy)
    px = op.x1 + Math.cos(near) * len
    py = op.y1 + Math.sin(near) * len
  }
  const s = c.settings
  op.item =
    op.len < TAP_SLOP
      ? null
      : {
          type: 'tape',
          id: op.item?.id ?? randomInkId(),
          x1: r1(op.x1),
          y1: r1(op.y1),
          x2: r1(px),
          y2: r1(py),
          width: currentSize(s, 'tape'),
          color: currentColor(s, 'tape'),
          ...(s.tapePattern !== 'solid' ? { pattern: s.tapePattern } : {})
        }
  c.needLive = true
  c.schedule()
}

function moveTransform(c: EditorController, op: TransformOp, e: PointerEvent) {
  const [sx, sy] = c.toStage(e)
  const [px, py] = c.toPage(sx, sy)
  if (!op.moved) {
    if (Math.hypot(sx - op.sx0, sy - op.sy0) < 3) return
    op.moved = true
    // 拖起来了：底图上先不画它们，浮层上跟着手画
    for (const it of op.originals) c.scene.skip.add(it.id)
    c.addDirty(c.selectionDirty())
    c.syncSelUi()
  }
  const b = op.box0
  const tol = SNAP_PX / c.view.zoom
  op.guides = null
  if (op.handle === 'move') {
    let dx = px - op.px0
    let dy = py - op.py0
    if (op.snap) {
      const sn = snapMove(boxAabb({ ...b, cx: b.cx + dx, cy: b.cy + dy }), c.doc, tol)
      dx += sn.dx
      dy += sn.dy
      op.guides = sn.guides
    }
    op.m = translate(dx, dy)
    op.s = 1
    op.rot = 0
  } else if (op.handle === 'rotate') {
    const a0 = Math.atan2(op.py0 - b.cy, op.px0 - b.cx)
    const a1 = Math.atan2(py - b.cy, px - b.cx)
    let deg = ((a1 - a0) * 180) / Math.PI
    // 转到 0°、45°、90°…… 附近时吸过去
    const total = b.angle + deg
    const snap = Math.round(total / 45) * 45
    if (Math.abs(total - snap) < 4) deg = snap - b.angle
    op.m = rotateAround(deg, b.cx, b.cy)
    op.rot = deg
    op.s = 1
  } else {
    // 拉角：以对面的角为中心等比例缩放
    const [ax, ay] = oppositeCorner(b, op.handle)
    const [kx, ky] = cornerPoint(b, op.handle)
    const vx = px + (kx - op.px0) - ax
    const vy = py + (ky - op.py0) - ay
    const dx0 = kx - ax
    const dy0 = ky - ay
    const len2 = dx0 * dx0 + dy0 * dy0 || 1
    const minS = Math.min(1, 12 / Math.max(1, Math.min(b.w, b.h)))
    let s = clamp((vx * dx0 + vy * dy0) / len2, minS, 30)
    // 没转过的框：拉着的角、中心贴到页边距和中线上
    if (op.snap && Math.abs(b.angle % 360) < 0.01) {
      const sn = snapScale(s, [ax, ay], [kx, ky], [b.cx, b.cy], c.doc, tol)
      if (sn.s >= minS && (!op.limits || (sn.s >= op.limits.min && sn.s <= op.limits.max))) {
        s = sn.s
        op.guides = sn.guides
      }
    }
    // 图片不小于 40、不大于页面的 3 倍
    if (op.limits) s = clamp(s, op.limits.min, op.limits.max)
    op.m = scaleAround(s, ax, ay)
    op.s = s
    op.rot = 0
  }
  c.needLive = true
  c.schedule()
}

/* ---------- 结束 ---------- */

/** 结束现在的操作。cancel：放弃（不保存） */
export function endOp(c: EditorController, cancel: boolean) {
  const op = c.op
  if (!op) return
  c.op = null
  c.needLive = true
  c.schedule()
  switch (op.kind) {
    case 'stroke': {
      clearTimeout(op.holdTimer)
      if (cancel) return
      // 笔最后停的地方总要记下（哪怕离上一点不到 1 个页面单位）
      if (op.tail) op.item.points.push(...op.tail)
      op.tail = null
      let item: InkItem = op.item
      if (op.snapped) item = op.snapped
      else if (op.tool === 'shape' && op.len >= MIN_SHAPE_LEN) item = recognize(op) ?? op.item
      c.addItems([item])
      return
    }
    case 'erase':
      if (!op.changed) return
      if (cancel) {
        c.scene.items = c.doc.items
        c.needFull = true
        return
      }
      c.commit({ ...c.doc, items: op.items }, 'none')
      return
    case 'lasso': {
      if (cancel) return
      if (op.len < TAP_SLOP) {
        lassoTap(c, op.sx0, op.sy0)
        return
      }
      const ids = itemsInLasso(c.doc.items, op.poly)
      if (ids.length) c.select(ids)
      return
    }
    case 'tape':
      if (cancel) return
      if (!op.item) tapeTap(c, op.sx0, op.sy0)
      else c.addItems([op.item])
      return
    case 'transform': {
      const sel = c.sel
      if (op.moved) for (const it of op.originals) c.scene.skip.delete(it.id)
      if (!op.moved || !sel || cancel) {
        if (op.moved) c.addDirty(c.selectionDirty())
        c.syncSelUi()
        return
      }
      const changed = new Map<string, InkItem>()
      for (const it of op.originals) changed.set(it.id, roundItem(transformItem(it, op.m)))
      let r: Rect | null = c.selectionDirty()
      for (const it of changed.values()) r = union(r, boundsFor(it))
      sel.box = transformBox(op.box0, op.m, op.s, op.rot)
      c.commit({ ...c.doc, items: c.doc.items.map((it) => changed.get(it.id) ?? it) }, r ?? undefined)
      c.syncSelUi()
      return
    }
    case 'tap':
      if (!cancel && !op.consumed && !op.moved) textTap(c, op.sx0, op.sy0)
      return
    case 'pan':
      c.endGestureView()
      return
  }
}

/* ---------- 点一下 ---------- */

/** 用套索点一下：点中了东西就选中它；点在空白处、剪贴板里有东西就问要不要粘贴 */
export function lassoTap(c: EditorController, sx: number, sy: number) {
  const [px, py] = c.toPage(sx, sy)
  const hit = c.topItemAt(px, py, 8 / c.view.zoom, () => true)
  if (hit) c.select([hit.id])
  else if (clipboardCount.value && px >= 0 && py >= 0 && px <= c.doc.width && py <= c.doc.height) c.ui.paste = { sx, sy, px, py }
}

/** 点一下胶带：揭开或者盖回去（只在这次编辑里，不保存）。点中了返回 true */
export function tapeTap(c: EditorController, sx: number, sy: number): boolean {
  const [px, py] = c.toPage(sx, sy)
  const hit = c.topItemAt(px, py, 4 / c.view.zoom, (it) => it.type === 'tape')
  if (!hit) return false
  if (c.scene.reveal.has(hit.id)) c.scene.reveal.delete(hit.id)
  else c.scene.reveal.add(hit.id)
  c.addDirty(boundsFor(hit))
  return true
}

/** 手指点一下（手指不画的时候）：文字工具新建、编辑文字框；套索选中；别的工具点胶带揭开 */
export function fingerTap(c: EditorController, sx: number, sy: number) {
  if (c.ui.text) {
    c.commitText()
    c.hooks.blurText()
    return
  }
  const tool = c.settings.tool
  if (tool === 'text') {
    // 点中文字框是改它；点在能点的区域上是跳过去；别的地方新建文字框
    const [px, py] = c.toPage(sx, sy)
    if (!c.topItemAt(px, py, 6 / c.view.zoom, (it) => it.type === 'text') && c.tapLink(sx, sy)) return
    return textTap(c, sx, sy)
  }
  if (tool === 'lasso') {
    // 选着东西时点一下只是取消选中，不跳走
    if (c.sel || c.ui.paste) {
      c.deselect()
      c.ui.paste = null
      return lassoTap(c, sx, sy)
    }
    const [px, py] = c.toPage(sx, sy)
    if (!c.topItemAt(px, py, 8 / c.view.zoom, () => true) && c.tapLink(sx, sy)) return
    return lassoTap(c, sx, sy)
  }
  c.ui.paste = null
  // 胶带在上面：点中胶带是揭开它，不跳走
  if (!tapeTap(c, sx, sy)) c.tapLink(sx, sy)
}

/** 用文字工具点一下：点中文字框就接着改，点在空白处新建一个 */
export function textTap(c: EditorController, sx: number, sy: number) {
  const [px, py] = c.toPage(sx, sy)
  if (px < 0 || py < 0 || px > c.doc.width || py > c.doc.height) return
  const hit = c.topItemAt(px, py, 6 / c.view.zoom, (it) => it.type === 'text') as TextItem | null
  c.startTextEdit(hit, px, py)
}

/* ---------- 小工具 ---------- */

/** 移动、缩放、旋转以后坐标保留 1 位小数（数据小一些） */
function roundItem<T extends InkItem>(it: T): T {
  switch (it.type) {
    case 'stroke': {
      const p = it.points.slice()
      for (let i = 0; i + 1 < p.length; i += 3) {
        p[i] = r1(p[i])
        p[i + 1] = r1(p[i + 1])
      }
      return { ...it, points: p, size: r2(it.size) }
    }
    case 'shape':
      return { ...it, points: it.points.map(r1), size: r2(it.size) }
    case 'image':
      return { ...it, x: r1(it.x), y: r1(it.y), width: r1(it.width), height: r1(it.height), ...(it.rotation ? { rotation: r1(it.rotation) } : {}) }
    case 'text':
      return { ...it, x: r1(it.x), y: r1(it.y), width: r1(it.width), fontSize: r1(it.fontSize) }
    case 'tape':
      return { ...it, x1: r1(it.x1), y1: r1(it.y1), x2: r1(it.x2), y2: r1(it.y2), width: r1(it.width) }
  }
  return it
}
