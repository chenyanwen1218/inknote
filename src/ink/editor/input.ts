/*
 * 笔、手指、鼠标、滚轮、键盘的输入。
 * - Apple Pencil（pointerType 'pen'）：用压感画。见过笔以后手指就不再画，只用来移动和缩放（防手掌误触）
 * - 手指：一指拖动页面，两指捏合缩放、拖动，两指点一下撤销，三指点一下重做；
 *   「用手指画」打开时（没有笔的设备）一指用当前工具
 * - 写字时手掌碰到屏幕：不理（笔按着、刚抬起、悬在屏幕上方时碰到的触摸，接触面很大的触摸，都当成手掌）；
 *   手掌比笔先碰到、把页面挪了一点：挪回去
 * - 鼠标左键用当前工具，中键拖动页面；滚轮上下左右移动，按住 Ctrl（Mac 上 ⌘）滚动是缩放
 */
import type { EditorController } from './controller'
import { beginPan, beginToolOp, endOp, fingerTap, moveOp, TAP_SLOP, type Gesture } from './ops'
import { isTap } from './links'
import { clipboardCount, hitHandle } from './selection'
import { clamp, now } from './util'
import { sameView, zoomAt } from './view'

/** 抬笔后这么短的时间里落下的触摸当成手掌（毫秒） */
const AFTER_PEN_MS = 150
/** 接触面比这个大的当成手掌（CSS 像素，浏览器给了接触面大小才有用） */
const PALM_SIZE = 90
/** 两指、三指点一下：几根手指放下的时间最多差多少（毫秒） */
const MULTI_TAP_SPREAD_MS = 150
/** 笔悬在屏幕上方以后这么短的时间里落下的触摸当成手掌（毫秒） */
const PEN_HOVER_MS = 200

/** Safari 的手势事件（Mac 触控板双指捏合时发这个，不发 Ctrl + 滚轮） */
interface SafariGestureEvent extends UIEvent {
  scale: number
  clientX?: number
  clientY?: number
}

export function attachInput(c: EditorController, stage: HTMLElement): () => void {
  c.endOp = (cancel) => endOp(c, cancel)
  const down = (e: PointerEvent) => pointerDown(c, e, stage)
  const move = (e: PointerEvent) => pointerMove(c, e)
  const up = (e: PointerEvent) => pointerUp(c, e, false)
  const cancel = (e: PointerEvent) => pointerUp(c, e, true)
  const wheel = (e: WheelEvent) => onWheel(c, e)
  // iPad 上光有 touch-action: none 还不够：Safari 会把笔当成「随手写」（Scribble）、长按出放大镜、选中文字，
  // 在 touchstart、touchmove 里 preventDefault 才能全部挡住（不影响 pointer 事件）
  const prevent = (e: Event) => {
    if (e.cancelable) e.preventDefault()
  }
  // Mac 上的 Safari：触控板捏合缩放。iPad 上两指捏合也会发这个事件，那边用 pointer 事件处理，这里不管
  const trackpad = typeof navigator !== 'undefined' && !navigator.maxTouchPoints
  let pinch0: { zoom: number; x: number; y: number } | null = null
  const gStart = (e: Event) => {
    e.preventDefault()
    if (!trackpad || c.op || c.gesture) return
    c.measurePos()
    pinch0 = { ...c.view }
    c.trackpadPinch = true
  }
  const gChange = (e: Event) => {
    e.preventDefault()
    const g = e as SafariGestureEvent
    if (!pinch0 || !Number.isFinite(g.scale)) return
    const [sx, sy] = Number.isFinite(g.clientX) ? c.toStage(g as unknown as MouseEvent) : [c.stageW / 2, c.stageH / 2]
    c.setView(zoomAt(pinch0, clamp(pinch0.zoom * g.scale, c.minZoom, c.maxZoom), sx, sy), true)
  }
  const gEnd = (e: Event) => {
    e.preventDefault()
    if (!pinch0) return
    pinch0 = null
    c.trackpadPinch = false
    c.endGestureView()
  }
  stage.addEventListener('pointerdown', down)
  stage.addEventListener('pointermove', move)
  stage.addEventListener('pointerup', up)
  stage.addEventListener('pointercancel', cancel)
  stage.addEventListener('wheel', wheel, { passive: false })
  stage.addEventListener('touchstart', prevent, { passive: false })
  stage.addEventListener('touchmove', prevent, { passive: false })
  stage.addEventListener('contextmenu', prevent)
  stage.addEventListener('dblclick', prevent)
  stage.addEventListener('gesturestart', gStart)
  stage.addEventListener('gesturechange', gChange)
  stage.addEventListener('gestureend', gEnd)
  return () => {
    stage.removeEventListener('pointerdown', down)
    stage.removeEventListener('pointermove', move)
    stage.removeEventListener('pointerup', up)
    stage.removeEventListener('pointercancel', cancel)
    stage.removeEventListener('wheel', wheel)
    stage.removeEventListener('touchstart', prevent)
    stage.removeEventListener('touchmove', prevent)
    stage.removeEventListener('contextmenu', prevent)
    stage.removeEventListener('dblclick', prevent)
    stage.removeEventListener('gesturestart', gStart)
    stage.removeEventListener('gesturechange', gChange)
    stage.removeEventListener('gestureend', gEnd)
  }
}

/* ---------- 笔和鼠标 ---------- */

function pointerDown(c: EditorController, e: PointerEvent, stage: HTMLElement) {
  c.measurePos()
  if (e.pointerType === 'touch') return touchDown(c, e)
  e.preventDefault()
  const source = e.pointerType === 'pen' ? 'pen' : 'mouse'
  if (source === 'pen') {
    notePen(c)
    c.penDown = true
    rejectTouches(c)
  }
  if (c.op) return
  if (source === 'mouse' && e.button === 1) {
    capture(stage, e)
    beginPan(c, e)
    return
  }
  if (source === 'mouse' && e.button !== 0) return
  capture(stage, e)
  beginToolOp(c, e, source)
}

function capture(stage: HTMLElement, e: PointerEvent) {
  try {
    stage.setPointerCapture(e.pointerId)
  } catch {
    /* 有的浏览器在模拟事件时抓不住，不影响 */
  }
}

function pointerMove(c: EditorController, e: PointerEvent) {
  if (e.pointerType === 'touch') return touchMove(c, e)
  // 笔悬在屏幕上方（新的 iPad 和笔才有）：笔马上要落下了，这时碰到屏幕的多半是手掌
  if (e.pointerType === 'pen' && !e.buttons) c.lastPenHover = now()
  if (c.op && c.op.id === e.pointerId) {
    e.preventDefault()
    moveOp(c, e)
  }
}

function pointerUp(c: EditorController, e: PointerEvent, cancelled: boolean) {
  if (e.pointerType === 'touch') return touchUp(c, e, cancelled)
  if (e.pointerType === 'pen') {
    c.penDown = false
    c.lastPenUp = now()
  }
  const op = c.op
  if (!op || op.id !== e.pointerId) return
  // 被系统打断（pointercancel）：已经画了、擦了、拖了的留着，别的不要
  endOp(c, cancelled && !(op.kind === 'stroke' || op.kind === 'erase' || op.kind === 'transform'))
}

/** 用上笔了：以后手指不画 */
function notePen(c: EditorController) {
  const s = c.settings
  if (!s.penSeen) s.penSeen = true
  if (s.fingerDraw) {
    s.fingerDraw = false
    c.toast('用笔写的时候，手指只用来移动和缩放，手掌放在屏幕上也不会画出线', 3600)
  }
}

/** 笔落下：现在屏幕上的触摸都是手掌，不理它们 */
function rejectTouches(c: EditorController) {
  const g = c.gesture
  if (g) {
    if (g.kind === 'op') c.cancelOp()
    else if (c.gestureActive || !sameView(c.view, g.startView)) {
      // 手掌比笔先碰到屏幕、把页面挪了：刚开始不久的话挪回去
      if (now() - g.t0 < 700) c.setView(g.startView, false)
      else c.endGestureView()
    }
    c.gesture = null
  }
  for (const id of c.touches.keys()) c.ignored.add(id)
  c.touches.clear()
}

/* ---------- 手指 ---------- */

function isPalm(e: PointerEvent): boolean {
  return Math.max(e.width || 0, e.height || 0) > PALM_SIZE
}

function newGesture(c: EditorController, sx: number, sy: number): Gesture {
  return {
    kind: 'pending',
    t0: now(),
    startView: { ...c.view },
    maxCount: 1,
    lastDownAt: now(),
    moved: false,
    ax: sx,
    ay: sy,
    panView: { ...c.view },
    ids: [],
    d0: 1,
    mx0: 0,
    my0: 0,
    pinchView: { ...c.view }
  }
}

function touchDown(c: EditorController, e: PointerEvent) {
  const id = e.pointerId
  const t = now()
  if (c.penDown || t - c.lastPenUp < AFTER_PEN_MS || t - c.lastPenHover < PEN_HOVER_MS || isPalm(e)) {
    c.ignored.add(id)
    return
  }
  const [sx, sy] = c.toStage(e)
  c.touches.set(id, { x: sx, y: sy, x0: sx, y0: sy })
  const n = c.touches.size
  if (n === 1) {
    const g = newGesture(c, sx, sy)
    c.gesture = g
    if (c.op || c.ui.text) return
    const onSel = c.sel && hitHandle(c.sel.box, c.view, sx, sy, c.sel.rotatable)
    // 手指按在选中框上：拖动它；「用手指画」开着：手指用当前工具（文字工具还是点一下）
    if (onSel || (c.settings.fingerDraw && c.settings.tool !== 'text')) {
      g.kind = 'op'
      beginToolOp(c, e, 'touch')
    }
    return
  }
  const g = c.gesture
  if (!g) return
  g.maxCount = Math.max(g.maxCount, n)
  g.lastDownAt = now()
  if (g.kind === 'op') {
    // 第二根手指放下来：其实是想缩放、拖动页面。刚开始画的那一笔不要了（画了一阵的留着）
    const op = c.op
    if (op?.kind === 'stroke' && now() - op.t0 > 400 && op.len > 30) c.finishOp()
    else c.cancelOp()
  }
  startPinch(c, g)
}

function startPinch(c: EditorController, g: Gesture) {
  const pts = [...c.touches.entries()].slice(0, 2)
  if (pts.length < 2) return
  const [[ia, a], [ib, b]] = pts
  g.kind = 'pinch'
  g.ids = [ia, ib]
  g.d0 = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  g.mx0 = (a.x + b.x) / 2
  g.my0 = (a.y + b.y) / 2
  g.pinchView = { ...c.view }
}

function touchMove(c: EditorController, e: PointerEvent) {
  const id = e.pointerId
  if (c.ignored.has(id)) return
  const t = c.touches.get(id)
  if (!t) return
  const g = c.gesture
  const [sx, sy] = c.toStage(e)
  t.x = sx
  t.y = sy
  if (!g) return
  if (g.kind === 'op') {
    if (c.op && c.op.id === id) moveOp(c, e)
    return
  }
  if (!g.moved && Math.hypot(sx - t.x0, sy - t.y0) > TAP_SLOP) g.moved = true
  if (g.kind === 'pending') {
    if (!g.moved) return
    g.kind = 'pan'
    g.ax = sx
    g.ay = sy
    g.panView = { ...c.view }
  }
  if (g.kind === 'pan') {
    c.setView({ zoom: g.panView.zoom, x: g.panView.x + sx - g.ax, y: g.panView.y + sy - g.ay }, true)
  } else if (g.kind === 'pinch') {
    const a = c.touches.get(g.ids[0])
    const b = c.touches.get(g.ids[1])
    if (!a || !b) return
    const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
    const mx = (a.x + b.x) / 2
    const my = (a.y + b.y) / 2
    const pv = g.pinchView
    const zoom = clamp((pv.zoom * d) / g.d0, c.minZoom, c.maxZoom)
    // 两指中点下面的那一点跟着手指走
    const px = (g.mx0 - pv.x) / pv.zoom
    const py = (g.my0 - pv.y) / pv.zoom
    c.setView({ zoom, x: mx - px * zoom, y: my - py * zoom }, true)
  }
}

function touchUp(c: EditorController, e: PointerEvent, cancelled: boolean) {
  const id = e.pointerId
  if (c.ignored.delete(id)) return
  const t = c.touches.get(id)
  if (!t) return
  c.touches.delete(id)
  const g = c.gesture
  if (!g) return
  if (g.kind === 'op') {
    const op = c.op
    if (op && op.id === id) endOp(c, cancelled && !(op.kind === 'stroke' || op.kind === 'erase' || op.kind === 'transform'))
    if (!c.touches.size) c.gesture = null
    return
  }
  if (!c.touches.size) {
    c.gesture = null
    // 挪了超过 TAP_SLOP 就是拖（g.moved），时间长了是按住：都不算点一下（见 links.ts 的 isTap）
    const tap = isTap(g.moved ? Infinity : 0, now() - g.t0, cancelled)
    if (tap) {
      // 点的时候手指抖了一点点、页面跟着动了：放回去
      if (!sameView(c.view, g.startView)) c.setView(g.startView, false)
      else if (c.gestureActive) c.endGestureView()
      // 两指、三指要差不多同时放下才算（手掌一块一块地碰到屏幕不算）；正在写文字时不算（文字框自己有撤销）
      const together = g.lastDownAt - g.t0 < MULTI_TAP_SPREAD_MS && !c.ui.text
      if (g.maxCount === 2) {
        if (together) c.undo(true)
      } else if (g.maxCount >= 3) {
        if (together) c.redo(true)
      } else fingerTap(c, t.x0, t.y0)
      return
    }
    if (c.gestureActive) c.endGestureView()
    return
  }
  if (g.kind === 'pinch') {
    if (c.touches.size >= 2) startPinch(c, g)
    else {
      // 只剩一根手指：接着拖
      const r = [...c.touches.values()][0]
      g.kind = 'pan'
      g.ax = r.x
      g.ay = r.y
      g.panView = { ...c.view }
    }
  }
}

/* ---------- 滚轮 ---------- */

function onWheel(c: EditorController, e: WheelEvent) {
  e.preventDefault()
  // Mac 上的 Safari 捏合触控板时已经按手势事件缩放了，同时来的 Ctrl + 滚轮不再算一次
  if (c.op || c.gesture || (c.trackpadPinch && (e.ctrlKey || e.metaKey))) return
  c.measurePos()
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? c.stageH : 1
  let dx = e.deltaX * unit
  let dy = e.deltaY * unit
  const v = c.view
  if (e.ctrlKey || e.metaKey) {
    // 按住 Ctrl 滚动、触控板双指捏合：以鼠标所在的点为中心缩放
    const [sx, sy] = c.toStage(e)
    const zoom = clamp(v.zoom * Math.exp(-clamp(dy, -100, 100) * 0.0025), c.minZoom, c.maxZoom)
    c.setView(zoomAt(v, zoom, sx, sy), true)
  } else {
    if (e.shiftKey && !dx) {
      dx = dy
      dy = 0
    }
    c.setView({ zoom: v.zoom, x: v.x - dx, y: v.y - dy }, true)
  }
  clearTimeout(c.wheelTimer)
  c.wheelTimer = window.setTimeout(() => c.endGestureView(), 180)
}

/* ---------- 键盘 ---------- */

/**
 * 整个窗口的按键（编辑器开着时）。root：编辑器最外层。
 * 焦点在编辑器外面（宿主盖在上面的弹窗）、或者宿主已经处理过（preventDefault）的按键不管
 */
export function onKeyDown(c: EditorController, e: KeyboardEvent, root: HTMLElement | null) {
  if (e.defaultPrevented) return
  const target = e.target as HTMLElement | null
  if (root && target && target !== document.body && target !== document.documentElement && !root.contains(target)) return
  const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
  if (e.key === 'Escape') {
    // 正在听语音：先停下来（文字框留着，字还接在后面）；再按一次才是写完文字框
    if (c.ui.speech.listening) {
      e.preventDefault()
      c.stopSpeech()
      return
    }
    // 先关小的：文字框 → 小菜单 → 进行中的操作 → 选中 → 最后才关编辑器
    if (c.ui.text) {
      e.preventDefault()
      c.commitText()
      c.hooks.blurText()
      return
    }
    if (c.hooks.closePopups()) {
      e.preventDefault()
      return
    }
    if (c.op) {
      c.cancelOp()
      return
    }
    if (c.sel || c.ui.paste) {
      c.deselect()
      c.ui.paste = null
      return
    }
    if (typing) return
    e.preventDefault()
    c.requestClose()
    return
  }
  if (typing || e.isComposing) return
  const mod = e.ctrlKey || e.metaKey
  const k = e.key.toLowerCase()
  if (mod && k === 'z') {
    e.preventDefault()
    if (e.shiftKey) c.redo()
    else c.undo()
  } else if (mod && k === 'y') {
    e.preventDefault()
    c.redo()
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && c.sel) {
    e.preventDefault()
    c.deleteSelection()
  } else if (mod && k === 'c' && c.sel) {
    e.preventDefault()
    c.copySelection()
  } else if (mod && k === 'v' && clipboardCount.value) {
    e.preventDefault()
    c.paste(null)
  }
}
