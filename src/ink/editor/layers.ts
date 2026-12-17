/*
 * 编辑器的两层画布：
 * - 底图（BaseLayer）：已经画好的东西。只在内容变了的时候重画，而且只重画变了的那一块；
 *   拖动、缩放页面的过程中不重画，用 CSS 把上次画好的图挪过去、放大缩小，手势结束后再按新的大小画清楚。
 * - 浮层（LiveLayer）：正在画的这一笔、套索的圈、选中框、橡皮的圈。每一帧清空重画，内容很少，很快。
 *
 * 为了快：每一笔的轮廓（Path2D）、每样东西的范围、按层排好的顺序都缓存起来。
 * 东西改的时候都是换成新对象，旧对象不会再变，所以用 WeakMap 按对象缓存，不用操心过期。
 */
import type { InkDoc, InkItem, StrokeItem } from '../types'
import { drawPaper, drawPaperImage, drawItem, sortByLayer } from '../core/render'
import { strokePathData } from '../core/stroke'
import { itemBounds } from '../core/geometry'
import type { View } from './view'
import { expand, intersect, overlaps, union, type Rect } from './util'

const unionRect = (a: Rect, b: Rect) => union(a, b)!

/** 编辑器里胶带的不透明度：能看见下面写了什么 */
export const TAPE_ALPHA = 0.55
/** 点开（揭开）的胶带只留一点影子 */
export const TAPE_REVEALED_ALPHA = 0.12

/** 底图最多多少个像素（约 48MB 显存）。放得很大时只画屏幕附近，再大就降低清晰度 */
const BASE_BUDGET = 12_000_000
/** 浮层最多多少个像素 */
const LIVE_BUDGET = 9_000_000

/* ---------- 缓存 ---------- */

const pathCache = new WeakMap<StrokeItem, Path2D>()

/** 画好的一笔的轮廓（选中时描边用；路径字符串 core 已经缓存了，这里缓存 Path2D） */
export function strokePath(it: StrokeItem): Path2D {
  let p = pathCache.get(it)
  if (!p) {
    p = new Path2D(strokePathData(it, true))
    pathCache.set(it, p)
  }
  return p
}

let boundsCache = new WeakMap<InkItem, Rect>()

/** 字体下载好以后文字的排版变了：忘掉算过的范围，下次重新算 */
export function resetBoundsCache() {
  boundsCache = new WeakMap()
}

/**
 * 一样东西在页面上占的范围，四周多留一点（抗锯齿的边、文字的笔画可能伸出行框一点），重画时不会留下边角。
 * core 的 itemBounds 已经按画出来的样子算（笔迹按轮廓，图片、胶带按转过的四边形，文字按排好的版）
 */
export function boundsFor(it: InkItem): Rect {
  let r = boundsCache.get(it)
  if (!r) {
    r = expand(itemBounds(it), it.type === 'text' ? it.fontSize * 0.15 + 1.5 : 1.5)
    boundsCache.set(it, r)
  }
  return r
}

const sortedCache = new WeakMap<InkItem[], InkItem[]>()

/** 按画的顺序排好（同一个数组只排一次） */
export function sortedItems(items: InkItem[]): InkItem[] {
  let s = sortedCache.get(items)
  if (!s) {
    s = sortByLayer(items)
    sortedCache.set(items, s)
  }
  return s
}

/* ---------- 画东西 ---------- */

/** 底图上画什么 */
export interface Scene {
  /** 纸和页面大小（里面的 items 不用） */
  doc: InkDoc
  /** 现在底图上的东西（擦除的过程中是擦到一半的样子） */
  items: InkItem[]
  /** 不画这些：正在拖动的、正在编辑的文字框 */
  skip: Set<string>
  /** 点开了的胶带（只在这次编辑里，不保存） */
  reveal: Set<string>
  images: Map<string, CanvasImageSource>
}

/**
 * 画一样东西。scale：页面单位 → 画布像素（画布现在的变换之上再乘）。
 * 交给 core 的 drawItem（笔迹的路径它按对象缓存了）；编辑器里胶带画得半透明，点开的更淡
 */
export function paintItem(ctx: CanvasRenderingContext2D, it: InkItem, scale: number, scene: Pick<Scene, 'reveal' | 'images'>) {
  drawItem(ctx, it, {
    scale,
    images: scene.images,
    tapeOpacity: it.type === 'tape' ? (scene.reveal.has(it.id) ? TAPE_REVEALED_ALPHA : TAPE_ALPHA) : 1
  })
}

/* ---------- 底图 ---------- */

interface Rendered {
  /** 画的时候的视图 */
  view: View
  /** 画布盖住的范围（画板坐标，CSS 像素，整数） */
  rect: Rect
  /** 画布像素 / CSS 像素 */
  ratio: number
}

export class BaseLayer {
  readonly canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  rendered: Rendered | null = null
  /** 上一次完整重画用了多少毫秒（调试、测速用） */
  lastFullMs = 0
  /** 页面大小（页面单位），render 时记下 */
  private docW = 0
  private docH = 0

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: true })!
  }

  /** 按新的视图整张重画：先决定画多大一块、多清楚，再画 */
  render(scene: Scene, view: View, stageW: number, stageH: number, dpr: number) {
    const t0 = performance.now()
    const doc = scene.doc
    this.docW = doc.width
    this.docH = doc.height
    const page: Rect = { x: view.x, y: view.y, width: doc.width * view.zoom, height: doc.height * view.zoom }
    const visible = intersect(page, { x: 0, y: 0, width: stageW, height: stageH })
    const c = this.canvas
    if (!visible) {
      c.style.display = 'none'
      this.rendered = { view, rect: { x: 0, y: 0, width: 0, height: 0 }, ratio: dpr }
      return
    }
    c.style.display = ''
    // 尽量多画一圈屏幕外面的（拖动时旁边的内容也能看到），超出预算就少画一些
    let rect = visible
    for (const m of [0.5, 0.25, 0]) {
      const r = intersect(page, expand(visible, stageW * m, stageH * m)) ?? visible
      rect = r
      if (r.width * r.height * dpr * dpr <= BASE_BUDGET) break
    }
    let ratio = dpr
    if (rect.width * rect.height * ratio * ratio > BASE_BUDGET) ratio = Math.sqrt(BASE_BUDGET / (rect.width * rect.height))
    const x0 = Math.floor(rect.x)
    const y0 = Math.floor(rect.y)
    const cssW = Math.max(1, Math.ceil(rect.x + rect.width) - x0)
    const cssH = Math.max(1, Math.ceil(rect.y + rect.height) - y0)
    const pw = Math.max(1, Math.round(cssW * ratio))
    const ph = Math.max(1, Math.round(cssH * ratio))
    if (c.width !== pw || c.height !== ph) {
      c.width = pw
      c.height = ph
    }
    const s = c.style
    s.left = `${x0}px`
    s.top = `${y0}px`
    s.width = `${cssW}px`
    s.height = `${cssH}px`
    s.transform = ''
    this.rendered = { view: { ...view }, rect: { x: x0, y: y0, width: cssW, height: cssH }, ratio: pw / cssW }
    this.paint(scene, null)
    this.lastFullMs = performance.now() - t0
  }

  /** 重画页面上 dirty 这一块（页面单位）；null 是整张 */
  paint(scene: Scene, dirty: Rect | null) {
    const r = this.rendered
    if (!r || !r.rect.width) return
    const ctx = this.ctx
    const ratio = r.ratio
    const z = r.view.zoom
    const s = z * ratio
    const tx = (r.view.x - r.rect.x) * ratio
    const ty = (r.view.y - r.rect.y) * ratio
    // 这张画布盖住的页面范围（页面单位）
    const cover: Rect = { x: (r.rect.x - r.view.x) / z, y: (r.rect.y - r.view.y) / z, width: r.rect.width / z, height: r.rect.height / z }
    let area: Rect | null = cover
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    if (dirty) {
      area = intersect(cover, dirty)
      if (!area) {
        ctx.restore()
        return
      }
      // 换成画布像素，向外取整，边上不会留下半个像素的缝
      const dx0 = Math.max(0, Math.floor(area.x * s + tx) - 1)
      const dy0 = Math.max(0, Math.floor(area.y * s + ty) - 1)
      const dx1 = Math.min(this.canvas.width, Math.ceil((area.x + area.width) * s + tx) + 1)
      const dy1 = Math.min(this.canvas.height, Math.ceil((area.y + area.height) * s + ty) + 1)
      ctx.beginPath()
      ctx.rect(dx0, dy0, dx1 - dx0, dy1 - dy0)
      ctx.clip()
      ctx.clearRect(dx0, dy0, dx1 - dx0, dy1 - dy0)
      // 剪出来的范围比 area 大一点点，挑要画的东西时也按大一点的算
      area = { x: (dx0 - tx) / s, y: (dy0 - ty) / s, width: (dx1 - dx0) / s, height: (dy1 - dy0) / s }
    } else {
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    }
    ctx.setTransform(1, 0, 0, 1, tx, ty)
    drawPaper(ctx, scene.doc, s)
    // 导入的 PDF 页面（背景图）铺在纸上、笔迹下面；还没加载好（或者这台设备上没有）就只有纸
    drawPaperImage(ctx, scene.doc, s, scene.images)
    for (const it of sortedItems(scene.items)) {
      if (scene.skip.has(it.id)) continue
      if (!overlaps(boundsFor(it), area)) continue
      paintItem(ctx, it, s, scene)
    }
    ctx.restore()
  }

  /**
   * 按新视图挪过去以后，屏幕上有没有一块页面没画到（会露出空白）。
   * 只在没有缩放（只是拖动）的时候才算：缩放时整张图跟着放大缩小，一样盖得住；
   * 而且缩放到一半就按半清楚的大小重画不划算
   */
  uncovered(view: View, stageW: number, stageH: number): boolean {
    const r = this.rendered
    if (!r || Math.abs(view.zoom - r.view.zoom) > 1e-6) return false
    // 画好的那一块挪到了哪里
    const dx = view.x - r.view.x
    const dy = view.y - r.view.y
    const have: Rect = { x: r.rect.x + dx, y: r.rect.y + dy, width: r.rect.width, height: r.rect.height }
    // 屏幕上应该有页面的地方
    const docW = this.docW * view.zoom
    const docH = this.docH * view.zoom
    const need = intersect({ x: view.x, y: view.y, width: docW, height: docH }, { x: 0, y: 0, width: stageW, height: stageH })
    if (!need) return false
    return need.x < have.x - 0.5 || need.y < have.y - 0.5 || need.x + need.width > have.x + have.width + 0.5 || need.y + need.height > have.y + have.height + 0.5
  }

  /** 手势进行中：不重画，用 CSS 把上次画好的图挪到新视图的位置 */
  follow(view: View) {
    const r = this.rendered
    if (!r) return
    const k = view.zoom / r.view.zoom
    const tx = (r.rect.x - r.view.x) * k + view.x - r.rect.x
    const ty = (r.rect.y - r.view.y) * k + view.y - r.rect.y
    this.canvas.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`
  }
}

/* ---------- 浮层 ---------- */

export class LiveLayer {
  readonly canvas: HTMLCanvasElement
  readonly ctx: CanvasRenderingContext2D
  ratio = 1
  width = 0
  height = 0
  /** 上一帧画了东西（没画东西就不用清空） */
  dirty = false
  /**
   * 上一帧画到了哪里（画板坐标，CSS 像素）。下一帧只清这一块：
   * 浏览器只重新合成画布上改过的地方，整张清空的话每一帧都要重画满屏，iPad 上笔会慢半拍
   */
  private drawn: Rect | null = null
  private full = false

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')!
  }

  /** 记下这一帧画到的范围（画板坐标，CSS 像素）；不知道范围就传 null，下一帧整张清 */
  mark(r: Rect | null) {
    if (!r) this.full = true
    else this.drawn = this.drawn ? unionRect(this.drawn, r) : r
  }

  resize(w: number, h: number, dpr: number) {
    this.width = w
    this.height = h
    let ratio = dpr
    if (w * h * ratio * ratio > LIVE_BUDGET) ratio = Math.sqrt(LIVE_BUDGET / (w * h))
    this.ratio = ratio
    const pw = Math.max(1, Math.round(w * ratio))
    const ph = Math.max(1, Math.round(h * ratio))
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw
      this.canvas.height = ph
    }
    this.canvas.style.width = `${w}px`
    this.canvas.style.height = `${h}px`
    this.dirty = true
    this.full = true
  }

  clear() {
    if (!this.dirty) return
    const ctx = this.ctx
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    const d = this.drawn
    if (this.full || !d) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    else {
      const k = this.ratio
      const x0 = Math.max(0, Math.floor((d.x - 3) * k))
      const y0 = Math.max(0, Math.floor((d.y - 3) * k))
      const x1 = Math.min(this.canvas.width, Math.ceil((d.x + d.width + 3) * k))
      const y1 = Math.min(this.canvas.height, Math.ceil((d.y + d.height + 3) * k))
      if (x1 > x0 && y1 > y0) ctx.clearRect(x0, y0, x1 - x0, y1 - y0)
    }
    this.drawn = null
    this.full = false
    this.dirty = false
  }

  /** 接下来按页面坐标画（m：再先做一个页面上的变换，拖动选中的东西时用） */
  pageSpace(view: View, m?: readonly number[]) {
    const s = this.ratio * view.zoom
    const tx = this.ratio * view.x
    const ty = this.ratio * view.y
    if (m) this.ctx.setTransform(s * m[0], s * m[1], s * m[2], s * m[3], s * m[4] + tx, s * m[5] + ty)
    else this.ctx.setTransform(s, 0, 0, s, tx, ty)
    this.dirty = true
  }

  /** 接下来按画板坐标（CSS 像素）画 */
  screenSpace() {
    this.ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0)
    this.dirty = true
  }
}
