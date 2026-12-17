/*
 * 视图：页面在屏幕上放多大、放在哪里。
 * 屏幕坐标 = 页面坐标 × zoom + (x, y)，屏幕坐标以画板（顶栏下面那块）的左上角为原点，单位是 CSS 像素。
 */
import { clamp } from './util'

export interface View {
  zoom: number
  x: number
  y: number
}

/** 页面四周留的空白（CSS 像素） */
export const FIT_PADDING = 16
/** 放大时页面边缘最多能离开屏幕边缘多远 */
const EDGE_MARGIN = 28

/** 整页放进屏幕 */
export function fitView(docW: number, docH: number, w: number, h: number, pad = FIT_PADDING): View {
  const zoom = Math.max(0.02, Math.min((w - pad * 2) / docW, (h - pad * 2) / docH))
  return { zoom, x: (w - docW * zoom) / 2, y: (h - docH * zoom) / 2 }
}

export function pageToScreen(v: View, px: number, py: number): [number, number] {
  return [px * v.zoom + v.x, py * v.zoom + v.y]
}

export function screenToPage(v: View, sx: number, sy: number): [number, number] {
  return [(sx - v.x) / v.zoom, (sy - v.y) / v.zoom]
}

/** 换成 zoom 倍，屏幕上 (sx, sy) 那一点下面的页面内容不动 */
export function zoomAt(v: View, zoom: number, sx: number, sy: number): View {
  const px = (sx - v.x) / v.zoom
  const py = (sy - v.y) / v.zoom
  return { zoom, x: sx - px * zoom, y: sy - py * zoom }
}

function axis(pos: number, size: number, avail: number): number {
  // 页面比屏幕窄：放在正中间；比屏幕宽：边缘最多离开屏幕边 EDGE_MARGIN
  if (size + EDGE_MARGIN * 2 <= avail) return (avail - size) / 2
  return clamp(pos, avail - size - EDGE_MARGIN, EDGE_MARGIN)
}

/** 不让页面跑出屏幕 */
export function clampView(v: View, docW: number, docH: number, w: number, h: number): View {
  return { zoom: v.zoom, x: axis(v.x, docW * v.zoom, w), y: axis(v.y, docH * v.zoom, h) }
}

export function sameView(a: View, b: View): boolean {
  return Math.abs(a.zoom - b.zoom) < 1e-6 && Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01
}
