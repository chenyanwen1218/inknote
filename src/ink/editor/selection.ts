/*
 * 选中框：套索圈住（或者点中）的东西外面的框，可以拖动、拉角缩放、转动。
 * 框记成「中心 + 宽高 + 角度」，转过以后框跟着转，不会突然变大。
 * 还有一个剪贴板：复制的东西放在内存里，换一页、关掉再打开编辑器都还在（刷新网页就没了）。
 */
import { ref } from 'vue'
import type { InkItem } from '../types'
import type { Matrix } from '../core/geometry'
import { pageToScreen, type View } from './view'
import type { Rect } from './util'

export interface Box {
  cx: number
  cy: number
  w: number
  h: number
  /** 角度（度），顺时针 */
  angle: number
}

/** 拉哪里：转动、四个角、框里面（拖动） */
export type Handle = 'rotate' | 'nw' | 'ne' | 'se' | 'sw' | 'move'

export const CORNERS = ['nw', 'ne', 'se', 'sw'] as const
type Corner = (typeof CORNERS)[number]

/** 转动的把手离框上边多远（屏幕像素） */
export const ROTATE_GAP = 30
/** 把手能点中的半径（屏幕像素，手指也好点） */
const HANDLE_HIT = 22

export function boxFromRect(r: Rect): Box {
  return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: r.width, h: r.height, angle: 0 }
}

/** 框上的一点：u、v 是 -1 ~ 1（-1, -1 是左上角） */
export function boxPoint(b: Box, u: number, v: number): [number, number] {
  const a = (b.angle * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  const x = (u * b.w) / 2
  const y = (v * b.h) / 2
  return [b.cx + x * cos - y * sin, b.cy + x * sin + y * cos]
}

const CORNER_UV: Record<Corner, [number, number]> = { nw: [-1, -1], ne: [1, -1], se: [1, 1], sw: [-1, 1] }
const OPPOSITE: Record<Corner, Corner> = { nw: 'se', ne: 'sw', se: 'nw', sw: 'ne' }

export function cornerPoint(b: Box, c: Corner): [number, number] {
  const [u, v] = CORNER_UV[c]
  return boxPoint(b, u, v)
}
export function oppositeCorner(b: Box, c: Corner): [number, number] {
  return cornerPoint(b, OPPOSITE[c])
}

/** 四个角在屏幕上的位置（左上、右上、右下、左下） */
export function screenCorners(b: Box, view: View): [number, number][] {
  return CORNERS.map((c) => pageToScreen(view, ...cornerPoint(b, c)))
}

/** 转动把手在屏幕上的位置：框上边中点再往外 ROTATE_GAP */
export function rotateHandle(b: Box, view: View): { at: [number, number]; base: [number, number] } {
  const [tx, ty] = pageToScreen(view, ...boxPoint(b, 0, -1))
  const a = (b.angle * Math.PI) / 180
  // 框的「上方」方向
  const ux = Math.sin(a)
  const uy = -Math.cos(a)
  return { at: [tx + ux * ROTATE_GAP, ty + uy * ROTATE_GAP], base: [tx, ty] }
}

/** 屏幕上 (sx, sy) 点中了框的哪里（rotatable：有没有转动把手） */
export function hitHandle(b: Box, view: View, sx: number, sy: number, rotatable = true): Handle | null {
  const r = rotateHandle(b, view).at
  if (rotatable && Math.hypot(sx - r[0], sy - r[1]) <= HANDLE_HIT) return 'rotate'
  const pts = screenCorners(b, view)
  for (let i = 0; i < 4; i++) if (Math.hypot(sx - pts[i][0], sy - pts[i][1]) <= HANDLE_HIT) return CORNERS[i]
  // 框里面（四周多留 10 像素，小东西也好拖）
  const a = (-b.angle * Math.PI) / 180
  const px = (sx - view.x) / view.zoom - b.cx
  const py = (sy - view.y) / view.zoom - b.cy
  const lx = px * Math.cos(a) - py * Math.sin(a)
  const ly = px * Math.sin(a) + py * Math.cos(a)
  const m = 10 / view.zoom
  if (Math.abs(lx) <= b.w / 2 + m && Math.abs(ly) <= b.h / 2 + m) return 'move'
  return null
}

/** 框套上变换 m 以后的样子（s：缩放倍数，rot：转了多少度） */
export function transformBox(b: Box, m: Matrix, s: number, rot: number): Box {
  const cx = m[0] * b.cx + m[2] * b.cy + m[4]
  const cy = m[1] * b.cx + m[3] * b.cy + m[5]
  return { cx, cy, w: b.w * s, h: b.h * s, angle: b.angle + rot }
}

/** 框在屏幕上的外接矩形（放菜单用） */
export function screenBounds(b: Box, view: View): Rect {
  const pts = screenCorners(b, view)
  const r = rotateHandle(b, view).at
  pts.push(r)
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/* ---------- 剪贴板 ---------- */

let clipboard: InkItem[] = []
/** 剪贴板里有几样东西（界面上显示「粘贴」用） */
export const clipboardCount = ref(0)

export function setClipboard(items: InkItem[]) {
  clipboard = items.slice()
  clipboardCount.value = clipboard.length
}

export function getClipboard(): InkItem[] {
  return clipboard
}
