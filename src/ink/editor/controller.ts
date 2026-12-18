/*
 * 编辑器的「大脑」：现在这一页、视图（放多大、放在哪）、选中的东西、撤销记录，
 * 以及什么时候重画哪一块。笔、手指、鼠标的输入在 input.ts，各个工具的操作在 ops.ts，
 * 界面（InkEditor.vue 和它的子组件）只负责按钮，按了以后调这里的方法。
 */
import { isProxy, reactive, toRaw, watch } from 'vue'
import type { ImageItem, InkDoc, InkFontId, InkImageResolver, InkImageStore, InkItem, Paper, TextItem } from '../types'
import { randomInkId } from '../core/doc'
import { loadInkImages } from '../core/export'
import { hitTest, transformItem, translate } from '../core/geometry'
import { isDarkColor, layerOf, paperFill, TEXT_LINE_HEIGHT } from '../core/render'
import { HIGHLIGHTER_OPACITY, strokePathData } from '../core/stroke'
import { ensureFont, fontsUsedBy } from '../fonts'
import { createHistory } from './history'
import { linkIndexAt, linkTarget, type LinkTarget } from './links'
import { BaseLayer, LiveLayer, boundsFor, paintItem, resetBoundsCache, strokePath, type Scene } from './layers'
import { adaptToPaper } from './palette'
import {
  applyImagePreset,
  imageWidthPct,
  isStretched,
  resizeImageToPct,
  restoreAspect,
  rotateImage90,
  straighten,
  TEXT_SIZE_MAX,
  TEXT_SIZE_MIN,
  type ImagePresetId
} from './sizing'
import { prepareImage } from './image'
import { SpeechInput, joinSpeech, speechRecognition, type SpeechLang } from './speech'
import {
  boxFromRect,
  clipboardCount,
  getClipboard,
  rotateHandle,
  screenBounds,
  screenCorners,
  setClipboard,
  transformBox,
  type Box
} from './selection'
import { currentColor, currentSize, useInkSettings, type InkSettings, type ToolId } from './tools'
import { clamp, expand, intersect, now, overlaps, r1, rectOfPoints, union, type Rect } from './util'
import { clampView, fitView, sameView, screenToPage, type View } from './view'
import type { Op, Gesture } from './ops'
import type { Guides } from './sizing'

export interface EditorHooks {
  emit(doc: InkDoc): void
  close(): void
  /** 让文字框得到焦点（要在点按的事件里同步调用，iPad 才会弹出键盘） */
  focusText(): void
  blurText(): void
  /** 文字框的内容被程序改了（语音输入说出来的字）：把 textarea 和高度同步一下 */
  syncTextBox(): void
  /** 关掉打开着的小菜单；关掉了返回 true */
  closePopups(): boolean
  resolveImage: InkImageResolver
  storeImage: InkImageStore
  /** 手指点了一下页面上能点的区域（InkDoc.links） */
  link(target: LinkTarget): void
}

/** 正在编辑的文字框（页面单位） */
export interface TextEdit {
  id: string
  isNew: boolean
  x: number
  y: number
  width: number
  fontSize: number
  color: string
  text: string
  /** 字体，不写是黑体 */
  font?: InkFontId
}

export interface SelectionUi {
  count: number
  /** 选中框在屏幕上的外接矩形（画板坐标） */
  rect: Rect
  /** 换颜色时用哪一组颜色；全是图片时是 null（不能换颜色） */
  palette: 'ink' | 'highlighter' | 'tape' | null
  /** 正在拖动（拖的时候不显示菜单） */
  dragging: boolean
  /**
   * 只选中了一张图片、或者选中的都是文字框：菜单里多一块调大小（文字还有字体）。
   * 图片：宽是页面宽度的百分之几、转了多少度、是不是被拉变形了；文字：第一个文字框的字号和字体
   */
  single: { type: 'image'; pct: number; rotation: number; stretched: boolean } | { type: 'text'; fontSize: number; font: InkFontId } | null
}

const ACCENT = '#e0357c'
/** 吸附线的颜色 */
const GUIDE = '#ff4f9a'

export class EditorController {
  settings: InkSettings = useInkSettings()
  history = createHistory()
  hooks: EditorHooks
  doc: InkDoc
  view: View = { zoom: 1, x: 0, y: 0 }
  fitZoom = 1

  stage: HTMLElement | null = null
  sheet: HTMLElement | null = null
  base: BaseLayer | null = null
  live: LiveLayer | null = null
  stageW = 0
  stageH = 0
  stageLeft = 0
  stageTop = 0
  dpr = 1

  scene: Scene
  images = new Map<string, CanvasImageSource>()
  loadingImages = new Set<string>()

  sel: { ids: Set<string>; box: Box; rotatable: boolean } | null = null
  op: Op | null = null
  gesture: Gesture | null = null
  touches = new Map<number, { x: number; y: number; x0: number; y0: number }>()
  /** 被当成手掌的触摸：抬起来之前都不理 */
  ignored = new Set<number>()
  penDown = false
  lastPenUp = 0
  /** 上一次看到笔悬在屏幕上方（没碰到屏幕）的时间 */
  lastPenHover = 0
  /** Mac 触控板正在捏合缩放（Safari 的手势事件） */
  trackpadPinch = false
  pasteCount = 0
  destroyed = false

  /* 下一帧要做的事 */
  raf = 0
  needFull = false
  needFollow = false
  needLive = false
  dirty: Rect | null = null
  /** 页面正在被手势拖动、缩放（这时不整张重画） */
  gestureActive = false
  viewChanged = false
  wheelTimer = 0
  toastTimer = 0
  /** 手势进行中上一次重画底图的时间 */
  lastGestureRender = 0

  /** 测速用 */
  stats = { fullMs: 0, dirtyMs: 0, liveMs: 0, frames: 0, lastLiveAt: 0 }

  /** 界面要显示的状态 */
  ui = reactive({
    sel: null as SelectionUi | null,
    paste: null as { sx: number; sy: number; px: number; py: number } | null,
    text: null as TextEdit | null,
    /** 视图变了就加一（文字框、菜单跟着挪） */
    viewTick: 0,
    toast: '',
    busy: false,
    /** 现在的纸（纸的菜单里显示选中了哪个；有背景图时 image 有值） */
    paper: { kind: 'grid', color: '#ffffff' } as Paper,
    /** 这一页有几块能点的区域（纸的菜单里有的话才显示「显示可点的区域」） */
    linkCount: 0,
    /** 用虚线框标出能点的区域（只在这次编辑里，默认不标） */
    showLinks: false,
    /** 刚点了的那块区域闪一下（页面单位）；n 每次加一，同一块连点也重新闪 */
    flash: null as { x: number; y: number; width: number; height: number; n: number } | null,
    /** 正在下载的字体（字体按钮上显示「正在下载字体…」） */
    fontLoading: null as InkFontId | null,
    /** 正在拖滑块（菜单先不跟着框挪，免得滑块从手指下面跑掉） */
    live: false,
    /** 语音输入：正在听什么、要显示的提示 */
    speech: {
      /** 正在听 */
      listening: false,
      /** 还在猜的字（浅色的预览） */
      interim: '',
      /** 出错或者不支持时的一句话 */
      error: ''
    }
  })

  /** 换一页就加一：背景图加载回来时看看还是不是那一页 */
  pageSeq = 0
  /** 这一页已经说过「背景图不在这台设备上」了 */
  bgNoticed = false
  flashTimer = 0
  /** 语音输入（第一次用时才建起来） */
  private speechInput: SpeechInput | null = null
  /** 这次打开编辑器说过隐私提示了 */
  private speechNoticed = false
  /** 文字框没了就停语音输入（commit、换页都会走这里） */
  private stopSpeechWatch: (() => void) | null = null
  private onPageHide = () => this.stopSpeech()
  private onVisibility = () => {
    if (document.visibilityState !== 'visible') this.stopSpeech()
  }

  constructor(input: InkDoc, hooks: EditorHooks) {
    const doc = rawDoc(input)
    this.doc = doc
    this.hooks = hooks
    this.scene = { doc, items: doc.items, skip: new Set(), reveal: new Set(), images: this.images }
    this.ui.paper = { ...doc.paper }
    this.ui.linkCount = doc.links?.length ?? 0
    this.stopSpeechWatch = watch(
      () => this.ui.text,
      (v) => {
        // 文字框写完、被关掉了：语音输入没有地方接字，停下来
        if (!v) this.stopSpeech()
      }
    )
  }

  /* ---------- 挂上、卸下 ---------- */

  mount(stage: HTMLElement, sheet: HTMLElement, base: HTMLCanvasElement, live: HTMLCanvasElement) {
    this.stage = stage
    this.sheet = sheet
    this.base = new BaseLayer(base)
    this.live = new LiveLayer(live)
    sheet.style.background = paperFill(this.doc.paper)
    this.adaptInkToPaper(this.doc.paper)
    this.measure()
    this.fit()
    this.ensureImages()
    this.prepareFonts(fontsUsedBy(this.doc))
    // 切到别的页面、浏览器切走：语音输入自己停下来
    document.addEventListener('visibilitychange', this.onVisibility)
    window.addEventListener('pagehide', this.onPageHide)
  }

  /**
   * 深色的纸上墨黑看不见、浅色的纸上月白看不见：打开、换页、换纸时，
   * 笔、形状、文字现在用的要是鲜艳那排的颜色，换成这种纸上的版本（墨黑 ↔ 月白，深粉 ↔ 亮粉……）。
   * 只换工具上记着的颜色，已经写好的字不动；柔和色、自己调的颜色也不动
   */
  adaptInkToPaper(paper: Paper) {
    const dark = isDarkColor(paperFill(paper))
    for (const key of ['fountain', 'ball', 'brush', 'shape', 'text'] as const) {
      const m = this.settings.memory[key]
      const next = adaptToPaper(m.color, dark)
      if (next !== m.color) m.color = next
    }
    if (this.ui.text) this.ui.text.color = adaptToPaper(this.ui.text.color, dark)
  }

  /** 纸是不是深色的（顶栏显示哪一版颜色） */
  get darkPaper(): boolean {
    return isDarkColor(paperFill(this.ui.paper))
  }

  destroy() {
    this.destroyed = true
    if (this.raf) cancelAnimationFrame(this.raf)
    clearTimeout(this.wheelTimer)
    clearTimeout(this.toastTimer)
    clearTimeout(this.flashTimer)
    if (this.op?.kind === 'stroke') clearTimeout(this.op.holdTimer)
    document.removeEventListener('visibilitychange', this.onVisibility)
    window.removeEventListener('pagehide', this.onPageHide)
    this.stopSpeechWatch?.()
    this.stopSpeechWatch = null
    this.stopSpeech()
    // Safari 不会马上放掉画布占的内存，把大小设成 0 它才放
    for (const c of [this.base?.canvas, this.live?.canvas]) {
      if (!c) continue
      c.width = 0
      c.height = 0
    }
    this.images.clear()
  }

  /** 只量画板的位置（每次按下时量一次，顶栏高度变了也不会错位） */
  measurePos() {
    const r = this.stage?.getBoundingClientRect()
    if (!r) return
    this.stageLeft = r.left
    this.stageTop = r.top
  }

  /** 画板最下面被 iPad 底部横条（主屏幕指示条）占掉的高度：整页放进屏幕时让开它 */
  safeBottom = 0

  /** 量一下画板的大小和位置 */
  measure() {
    const el = this.stage
    if (!el) return
    const r = el.getBoundingClientRect()
    this.stageW = r.width
    this.stageH = r.height
    this.stageLeft = r.left
    this.stageTop = r.top
    this.dpr = Math.min(window.devicePixelRatio || 1, 3)
    const wrap = el.parentElement
    this.safeBottom = wrap ? parseFloat(getComputedStyle(wrap).paddingBottom) || 0 : 0
    this.live?.resize(r.width, r.height, this.dpr)
    this.fitZoom = this.fitted().zoom
  }

  /** 整页放进屏幕时的视图（下面让开底部横条） */
  fitted(): View {
    return fitView(this.doc.width, this.doc.height, this.stageW, this.stageH - this.safeBottom)
  }

  /** 窗口大小变了（转屏、分屏） */
  onResize() {
    const oldW = this.stageW
    const oldH = this.stageH
    this.measure()
    if (!this.stageW || !this.stageH) return
    const turned = oldW > oldH !== this.stageW > this.stageH
    // 宽度变了很多或者转了屏：重新整页放进屏幕；只是高度变了一点（地址栏收起）：保持现在的大小
    if (!oldW || turned || Math.abs(this.stageW - oldW) > 40) this.fit()
    else this.setView(this.view, false)
  }

  /* ---------- 视图 ---------- */

  get minZoom() {
    return this.fitZoom * 0.5
  }
  get maxZoom() {
    return Math.max(this.fitZoom * 10, 3)
  }

  /** 整页放进屏幕 */
  fit() {
    if (!this.stageW) return
    const v = this.fitted()
    this.fitZoom = v.zoom
    this.setView(v, false)
  }

  /** 画板下面被软键盘盖住了多高（CSS 像素）。这时页面能多往上挪一些，正在写的文字框才露得出来 */
  bottomInset = 0

  setBottomInset(px: number) {
    const v = Math.max(0, Math.min(Math.round(px), this.stageH - 80))
    if (v === this.bottomInset) return
    this.bottomInset = v
    this.setView(this.view, false)
  }

  /** 正在写的文字框（高 heightPx 屏幕像素）被键盘挡住、跑到上面去了：把页面挪一挪 */
  ensureTextVisible(heightPx: number) {
    const t = this.ui.text
    if (!t || !this.stageH) return
    const v = this.view
    const top = t.y * v.zoom + v.y
    const limit = this.stageH - this.bottomInset - 16
    if (top + heightPx > limit) this.setView({ ...v, y: v.y - Math.min(top + heightPx - limit, top - 8) }, false)
    else if (top < 8) this.setView({ ...v, y: v.y + 8 - top }, false)
  }

  /** gesture：手势进行中（只挪图，不重画） */
  setView(v: View, gesture: boolean) {
    const z = clamp(v.zoom, this.minZoom, this.maxZoom)
    // 下面被键盘或者底部横条挡住的部分不算（页面的下边缘停在它们上面）
    const availH = this.stageH - Math.max(this.bottomInset, this.safeBottom)
    const next = clampView({ zoom: z, x: v.x, y: v.y }, this.doc.width, this.doc.height, this.stageW, availH)
    const changed = !sameView(next, this.view)
    this.view = next
    if (changed) this.viewChanged = true
    if (gesture) {
      this.gestureActive = true
      this.needFollow = true
    } else {
      this.gestureActive = false
      this.needFull = true
    }
    this.needLive = true
    this.schedule()
  }

  /** 手势结束：缩得比整页还小就弹回整页，然后按新的大小画清楚 */
  endGestureView() {
    clearTimeout(this.wheelTimer)
    if (this.view.zoom < this.fitZoom * 0.98) this.setView(this.fitted(), false)
    else this.setView(this.view, false)
  }

  /** 屏幕上看得到的页面范围（页面单位） */
  visiblePageRect(): Rect {
    const [x0, y0] = screenToPage(this.view, 0, 0)
    const [x1, y1] = screenToPage(this.view, this.stageW, this.stageH)
    const page = { x: 0, y: 0, width: this.doc.width, height: this.doc.height }
    return intersect(page, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }) ?? page
  }

  /* ---------- 每一帧 ---------- */

  schedule() {
    if (!this.raf && !this.destroyed) this.raf = requestAnimationFrame(this.frame)
  }

  addDirty(r: Rect | null) {
    if (!r) return
    this.dirty = union(this.dirty, r)
    this.schedule()
  }

  frame = () => {
    this.raf = 0
    if (this.destroyed || !this.base || !this.live) return
    this.stats.frames++
    if (this.needFull && !this.gestureActive) {
      this.needFull = false
      this.needFollow = false
      this.dirty = null
      this.base.render(this.scene, this.view, this.stageW, this.stageH, this.dpr)
      this.stats.fullMs = this.base.lastFullMs
      this.placeSheet()
    } else {
      if (this.needFollow) {
        this.needFollow = false
        // 拖得远了，上次画好的那张图盖不住屏幕：按现在的位置重画一张（最多每 100 毫秒一次），不会露出空白
        const t = now()
        if (this.base.uncovered(this.view, this.stageW, this.stageH) && t - this.lastGestureRender > 100) {
          this.lastGestureRender = t
          this.dirty = null
          this.base.render(this.scene, this.view, this.stageW, this.stageH, this.dpr)
          this.stats.fullMs = this.base.lastFullMs
        } else this.base.follow(this.view)
        this.placeSheet()
      }
      if (this.dirty) {
        const t0 = now()
        const d = this.dirty
        this.dirty = null
        this.base.paint(this.scene, d)
        this.stats.dirtyMs = now() - t0
      }
    }
    if (this.viewChanged) {
      this.viewChanged = false
      this.ui.viewTick++
      this.syncSelUi()
      if (this.ui.paste) this.ui.paste = null
    }
    if (this.needLive) {
      this.needLive = false
      const t0 = now()
      this.drawLive()
      this.stats.liveMs = now() - t0
      this.stats.lastLiveAt = t0
    }
  }

  placeSheet() {
    const s = this.sheet?.style
    if (!s) return
    const v = this.view
    s.transform = `translate(${v.x}px, ${v.y}px)`
    s.width = `${this.doc.width * v.zoom}px`
    s.height = `${this.doc.height * v.zoom}px`
  }

  /** 页面上的矩形 → 画板上的矩形（CSS 像素） */
  toScreenRect(r: Rect): Rect {
    const v = this.view
    return { x: r.x * v.zoom + v.x, y: r.y * v.zoom + v.y, width: r.width * v.zoom, height: r.height * v.zoom }
  }

  /**
   * 浮层：正在画的笔、套索、橡皮、胶带、选中框。
   * 每画一样都记下画到的范围（L.mark），下一帧只清那一块
   */
  drawLive() {
    const L = this.live!
    L.clear()
    const ctx = L.ctx
    const v = this.view
    const op = this.op
    if (this.sel) {
      const moving = op?.kind === 'transform' && op.moved
      if (moving) {
        // 跟着手画：直接套上变换，不用每一帧都算新的笔迹。
        // 文字框没有角度，转动时只挪位置，所以文字按放下以后真正的样子画
        let texts: InkItem[] | null = null
        L.pageSpace(v, op.m)
        for (const it of op.originals) {
          if (it.type === 'text') (texts ??= []).push(it)
          else paintItem(ctx, it, 1, this.scene)
        }
        if (texts) {
          L.pageSpace(v)
          for (const it of texts) {
            const moved = transformItem(it, op.m)
            paintItem(ctx, moved, 1, this.scene)
            // 转动时文字不跟着转，可能超出转过的框：它画到的地方也要记下，下一帧才清得掉
            L.mark(this.toScreenRect(boundsFor(moved)))
          }
        }
      } else {
        // 选中的笔迹描一圈淡淡的粉色
        L.pageSpace(v)
        ctx.strokeStyle = 'rgba(224, 80, 138, 0.42)'
        ctx.lineWidth = 3 / v.zoom
        ctx.lineJoin = 'round'
        for (const it of this.doc.items) {
          if (!this.sel.ids.has(it.id)) continue
          if (it.type === 'stroke') ctx.stroke(strokePath(it))
        }
      }
      const box = moving ? transformBox(op.box0, op.m, op.s, op.rot) : this.sel.box
      L.screenSpace()
      if (moving && op.guides) this.drawGuides(ctx, op.guides)
      this.drawBox(ctx, box, this.sel.rotatable && !(moving && op.handle !== 'rotate'))
      // 框外面还有把手；拖动时东西本身可能比框大一点（笔迹的粗细），多留一些
      L.mark(expand(screenBounds(box, v), 16 + (moving ? 8 * v.zoom : 0)))
    }
    if (!op) return
    if (op.kind === 'stroke') {
      L.pageSpace(v)
      if (op.snapped) {
        paintItem(ctx, op.snapped, 1, this.scene)
        L.mark(this.toScreenRect(boundsFor(op.snapped)))
      } else {
        // 还没记下的最新一点、浏览器猜的下一两个点也画上（只在浮层上），笔尖跟得更紧
        const extra = op.tail || op.predicted ? [...(op.tail ?? []), ...(op.predicted ?? [])] : null
        const pts = extra ? op.item.points.concat(extra) : op.item.points
        const live = pts === op.item.points ? op.item : { ...op.item, points: pts }
        ctx.fillStyle = op.item.color
        ctx.globalAlpha = op.item.pen === 'highlighter' ? HIGHLIGHTER_OPACITY : 1
        ctx.fill(new Path2D(strokePathData(live, false)))
        ctx.globalAlpha = 1
        // 正在画的这一笔还在变：按点的范围算，不进缓存
        const r = rectOfPoints3(pts)
        if (r) L.mark(this.toScreenRect(expand(r, op.item.size + 2)))
      }
    } else if (op.kind === 'lasso') {
      L.screenSpace()
      const p = op.screen
      if (p.length < 4) return
      ctx.beginPath()
      ctx.moveTo(p[0], p[1])
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1])
      ctx.fillStyle = 'rgba(224, 80, 138, 0.07)'
      ctx.fill()
      ctx.setLineDash([6, 5])
      ctx.lineWidth = 1.6
      ctx.strokeStyle = ACCENT
      ctx.stroke()
      ctx.setLineDash([])
      const r = rectOfPoints(p)
      if (r) L.mark(expand(r, 3))
    } else if (op.kind === 'erase') {
      L.screenSpace()
      const rad = currentSize(this.settings, 'eraser')
      ctx.beginPath()
      ctx.arc(op.sx, op.sy, rad, 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.35)'
      ctx.fill()
      ctx.lineWidth = 1.5
      ctx.strokeStyle = 'rgba(64, 35, 52, 0.55)'
      ctx.stroke()
      L.mark({ x: op.sx - rad - 2, y: op.sy - rad - 2, width: rad * 2 + 4, height: rad * 2 + 4 })
    } else if (op.kind === 'tape' && op.item) {
      L.pageSpace(v)
      paintItem(ctx, op.item, 1, this.scene)
      L.mark(this.toScreenRect(boundsFor(op.item)))
    }
  }

  /** 吸上了的页边、中线：细细的一条线，从页面这头画到那头 */
  drawGuides(ctx: CanvasRenderingContext2D, g: Guides) {
    const v = this.view
    const L = this.live!
    const top = v.y
    const bottom = this.doc.height * v.zoom + v.y
    const left = v.x
    const right = this.doc.width * v.zoom + v.x
    ctx.lineWidth = 1
    ctx.strokeStyle = GUIDE
    ctx.setLineDash([])
    for (const x of g.x) {
      const sx = Math.round(x * v.zoom + v.x) + 0.5
      ctx.beginPath()
      ctx.moveTo(sx, top)
      ctx.lineTo(sx, bottom)
      ctx.stroke()
      L.mark({ x: sx - 2, y: top, width: 4, height: bottom - top })
    }
    for (const y of g.y) {
      const sy = Math.round(y * v.zoom + v.y) + 0.5
      ctx.beginPath()
      ctx.moveTo(left, sy)
      ctx.lineTo(right, sy)
      ctx.stroke()
      L.mark({ x: left, y: sy - 2, width: right - left, height: 4 })
    }
  }

  drawBox(ctx: CanvasRenderingContext2D, box: Box, showRotate: boolean) {
    const v = this.view
    const pts = screenCorners(box, v)
    ctx.beginPath()
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.closePath()
    ctx.setLineDash([6, 5])
    ctx.lineWidth = 1.5
    ctx.strokeStyle = ACCENT
    ctx.stroke()
    ctx.setLineDash([])
    const dot = (x: number, y: number, r: number) => {
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fillStyle = '#ffffff'
      ctx.fill()
      ctx.lineWidth = 2
      ctx.strokeStyle = ACCENT
      ctx.stroke()
    }
    if (showRotate) {
      const { at, base } = rotateHandle(box, v)
      ctx.beginPath()
      ctx.moveTo(base[0], base[1])
      ctx.lineTo(at[0], at[1])
      ctx.lineWidth = 1.5
      ctx.strokeStyle = ACCENT
      ctx.stroke()
      dot(at[0], at[1], 9)
      // 把手里画一个小小的转动箭头
      ctx.beginPath()
      ctx.arc(at[0], at[1], 4, -Math.PI * 0.9, Math.PI * 0.45)
      ctx.lineWidth = 1.6
      ctx.stroke()
    }
    for (const [x, y] of pts) dot(x, y, 7)
  }

  /* ---------- 改动这一页 ---------- */

  /** 换成 next（不进撤销记录）。dirty：要重画的范围；不给就自己比较前后哪里变了 */
  apply(next: InkDoc, dirty?: Rect | 'full' | 'none') {
    const prev = this.doc
    this.doc = next
    this.scene.doc = next
    this.scene.items = next.items
    if (prev.width !== next.width || prev.height !== next.height) {
      this.measure()
      this.fit()
    } else if (dirty === 'full' || prev.paper.kind !== next.paper.kind || prev.paper.color !== next.paper.color || prev.paper.image !== next.paper.image) {
      this.needFull = true
      this.schedule()
    } else if (dirty !== 'none') {
      this.addDirty(dirty ?? diffRect(prev.items, next.items))
    }
    if (this.sheet && prev.paper.color !== next.paper.color) this.sheet.style.background = paperFill(next.paper)
    if (prev.paper !== next.paper) this.ui.paper = { ...next.paper }
    if (prev.links !== next.links) this.ui.linkCount = next.links?.length ?? 0
    if (isDarkColor(paperFill(prev.paper)) !== isDarkColor(paperFill(next.paper))) this.adaptInkToPaper(next.paper)
    this.ensureImages()
    if (this.sel) this.pruneSelection()
    this.needLive = true
    this.schedule()
  }

  /** 做完一步：进撤销记录，通知宿主 */
  commit(next: InkDoc, dirty?: Rect | 'full' | 'none') {
    this.history.push(this.doc)
    this.apply(next, dirty)
    this.hooks.emit(next)
  }

  addItems(items: InkItem[]) {
    if (!items.length) return
    let r: Rect | null = null
    for (const it of items) r = union(r, boundsFor(it))
    this.commit({ ...this.doc, items: [...this.doc.items, ...items] }, r ?? undefined)
  }

  /** 宿主传进来的是不是编辑器现在这一页（宿主用 ref 存着时传回来的是响应式的包装） */
  isCurrent(doc: InkDoc): boolean {
    return doc === this.doc || toRaw(doc) === this.doc
  }

  /**
   * 宿主换了内容（不是编辑器自己发出去的那个对象，例如宿主拷了一份再传回来）。
   * 正在画的一笔、正在拖的东西接着做，做完加在新的内容上；擦到一半的是按旧内容擦的，放弃
   */
  external(input: InkDoc) {
    if (this.isCurrent(input)) return
    if (this.op?.kind === 'erase') this.cancelOp()
    this.apply(rawDoc(input))
    this.prepareFonts(fontsUsedBy(this.doc))
  }

  /** 换到另一页 */
  switchPage(input: InkDoc) {
    const doc = rawDoc(input)
    this.cancelOp()
    this.gesture = null
    this.touches.clear()
    // 换页时还没写完的文字框：宿主那边已经换成新的一页了，不能再发出去，丢掉
    if (this.ui.text) {
      this.ui.text = null
      this.hooks.blurText()
    }
    this.scene.skip.clear()
    this.scene.reveal.clear()
    this.sel = null
    this.ui.sel = null
    this.ui.paste = null
    this.history.reset()
    this.liveBase = null
    this.pageSeq++
    this.bgNoticed = false
    this.ui.flash = null
    // 别的页用不到的图片先放掉（剪贴板里的留着；新的一页的背景图也留着）
    const keep = new Set<string>()
    for (const it of [...doc.items, ...getClipboard()]) if (it.type === 'image') keep.add(it.src)
    if (doc.paper.image) keep.add(doc.paper.image)
    for (const src of [...this.images.keys()]) if (!keep.has(src)) this.images.delete(src)
    this.loadingImages.clear()
    const prev = this.doc
    this.doc = doc
    this.scene.doc = doc
    this.scene.items = doc.items
    if (this.sheet) this.sheet.style.background = paperFill(doc.paper)
    this.ui.paper = { ...doc.paper }
    this.ui.linkCount = doc.links?.length ?? 0
    this.adaptInkToPaper(doc.paper)
    if (prev.width !== doc.width || prev.height !== doc.height) this.measure()
    this.fit()
    this.ensureImages()
    this.prepareFonts(fontsUsedBy(doc))
  }

  undo(fromGesture = false) {
    if (this.op) return
    this.commitText()
    const prev = this.history.undo(this.doc)
    if (!prev) {
      if (fromGesture) this.toast('没有可以撤销的了')
      return
    }
    // 发出去的总是新的对象（里面的东西和数组照旧共用，它们不会再变）
    const d = { ...prev }
    this.deselect()
    this.apply(d)
    this.hooks.emit(d)
    if (fromGesture) this.toast('撤销了一步')
  }

  redo(fromGesture = false) {
    if (this.op) return
    this.commitText()
    const next = this.history.redo(this.doc)
    if (!next) {
      if (fromGesture) this.toast('没有可以重做的了')
      return
    }
    const d = { ...next }
    this.deselect()
    this.apply(d)
    this.hooks.emit(d)
    if (fromGesture) this.toast('重做了一步')
  }

  /** 换纸（纸的菜单里点了样式或者颜色）。有背景图的话一起去掉（撤销能拿回来） */
  setPaper(patch: Partial<Paper>) {
    const cur = this.doc.paper
    const { image: _drop, ...paper } = { ...cur, ...patch }
    if (!cur.image && paper.kind === cur.kind && paper.color === cur.color) return
    this.commit({ ...this.doc, paper }, 'full')
    if (cur.image) this.toast('换了纸，去掉了背景图')
  }

  /** 去掉背景图，纸的样式和颜色不变 */
  removeBackground() {
    const cur = this.doc.paper
    if (!cur.image) return
    const { image: _drop, ...paper } = cur
    this.commit({ ...this.doc, paper }, 'full')
    this.toast('去掉了背景图，撤销可以拿回来')
  }

  /**
   * 背景图（Paper.image，local:<名字>）还没加载的，去加载：好了整页重画；
   * 这台设备上找不到（或者太慢、出错）就只显示纸的颜色，每一页提醒一次。不等它，先画别的
   */
  ensureBackground() {
    const src = this.doc.paper.image
    if (!src || this.images.has(src) || this.loadingImages.has(src)) return
    this.loadingImages.add(src)
    const seq = this.pageSeq
    loadInkImages({ ...this.doc, items: [] }, this.hooks.resolveImage, { background: true })
      .catch(() => new Map<string, CanvasImageSource>())
      .then((map) => {
        if (this.destroyed) return
        const img = map.get(src)
        if (img) {
          this.images.set(src, img)
          if (this.doc.paper.image === src) {
            this.needFull = true
            this.schedule()
          }
        } else if (seq === this.pageSeq && this.doc.paper.image === src && !this.bgNoticed) {
          // 失败的留在 loadingImages 里，这一页不再反复去找；换页时清掉，下次再试
          this.bgNoticed = true
          this.toast('这页的背景图不在这台设备上', 3200)
        }
      })
  }

  /* ---------- 能点的区域 ---------- */

  /**
   * 手指点在 (sx, sy)（画板坐标）：点中了能点的区域就发给宿主，返回 true。
   * 正在画、正在拖、正在写字时不算
   */
  tapLink(sx: number, sy: number): boolean {
    const links = this.doc.links
    if (!links?.length || this.op || this.ui.text) return false
    const [px, py] = this.toPage(sx, sy)
    const i = linkIndexAt(links, px, py, 6 / this.view.zoom)
    if (i < 0) return false
    const target = linkTarget(links[i])
    if (!target) return false
    this.flashLink(links[i])
    this.hooks.link(target)
    return true
  }

  /** 点中的那块闪一下（不想看动画的人不闪） */
  flashLink(r: { x: number; y: number; width: number; height: number }) {
    if (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches) return
    this.ui.flash = { x: r.x, y: r.y, width: r.width, height: r.height, n: (this.ui.flash?.n ?? 0) + 1 }
    clearTimeout(this.flashTimer)
    this.flashTimer = window.setTimeout(() => (this.ui.flash = null), 250)
  }

  /** 图片还没加载的，去加载（加载好了重画那一块） */
  ensureImages() {
    this.ensureBackground()
    const missing = this.doc.items.filter(
      (it): it is ImageItem => it.type === 'image' && !this.images.has(it.src) && !this.loadingImages.has(it.src)
    )
    if (!missing.length) return
    for (const it of missing) this.loadingImages.add(it.src)
    loadInkImages({ ...this.doc, items: missing }, this.hooks.resolveImage).then((map) => {
      if (this.destroyed) return
      for (const [src, img] of map) this.images.set(src, img)
      for (const it of this.doc.items) if (it.type === 'image' && map.has(it.src)) this.addDirty(boundsFor(it))
    })
  }

  toast(msg: string, ms = 2200) {
    this.ui.toast = msg
    clearTimeout(this.toastTimer)
    this.toastTimer = window.setTimeout(() => (this.ui.toast = ''), ms)
  }

  /** 点了「完成」或者按了 Esc */
  requestClose() {
    this.commitText()
    this.finishOp()
    this.hooks.close()
  }

  /** 换工具 */
  setTool(tool: ToolId) {
    this.commitText()
    if (this.op) this.finishOp()
    if (tool !== 'lasso') this.deselect()
    this.ui.paste = null
    this.settings.tool = tool
  }

  /* ---------- 操作：由 ops.ts 填进来 ---------- */

  /** 把进行到一半的操作做完（例如换工具、关编辑器的时候） */
  finishOp() {
    this.endOp?.(false)
  }
  /** 放弃进行到一半的操作 */
  cancelOp() {
    this.endOp?.(true)
  }
  endOp: ((cancel: boolean) => void) | null = null

  /* ---------- 选中 ---------- */

  selectedItems(): InkItem[] {
    const ids = this.sel?.ids
    return ids ? this.doc.items.filter((it) => ids.has(it.id)) : []
  }

  select(ids: string[]) {
    const set = new Set(ids)
    const items = this.doc.items.filter((it) => set.has(it.id))
    if (!items.length) return this.deselect()
    let box: Box
    if (items.length === 1 && items[0].type === 'image') {
      const it = items[0]
      box = { cx: it.x + it.width / 2, cy: it.y + it.height / 2, w: it.width, h: it.height, angle: it.rotation ?? 0 }
    } else {
      let r: Rect | null = null
      for (const it of items) r = union(r, boundsFor(it))
      box = boxFromRect(expand(r!, 4 / this.view.zoom))
    }
    // 只有文字框时不能转（文字框没有角度）
    this.sel = { ids: set, box, rotatable: items.some((it) => it.type !== 'text') }
    this.ui.paste = null
    this.syncSelUi()
    this.needLive = true
    this.schedule()
  }

  deselect() {
    if (!this.sel && !this.ui.sel) return
    this.sel = null
    this.ui.sel = null
    this.needLive = true
    this.schedule()
  }

  /** 内容变了以后：选中的东西没了就不再选中它 */
  pruneSelection() {
    const sel = this.sel
    if (!sel) return
    const alive = new Set(this.doc.items.map((it) => it.id))
    for (const id of [...sel.ids]) if (!alive.has(id)) sel.ids.delete(id)
    if (!sel.ids.size) this.deselect()
    else this.syncSelUi()
  }

  syncSelUi() {
    const sel = this.sel
    if (!sel) {
      this.ui.sel = null
      return
    }
    const items = this.selectedItems()
    const colorable = items.filter((it) => it.type !== 'image')
    let palette: SelectionUi['palette'] = null
    if (colorable.length) {
      if (colorable.every((it) => it.type === 'tape')) palette = 'tape'
      else if (colorable.every((it) => it.type === 'stroke' && it.pen === 'highlighter')) palette = 'highlighter'
      else palette = 'ink'
    }
    let single: SelectionUi['single'] = null
    if (items.length === 1 && items[0].type === 'image') {
      const it = items[0]
      single = { type: 'image', pct: imageWidthPct(it, this.doc), rotation: it.rotation ?? 0, stretched: isStretched(it, this.naturalAspect(it.src)) }
    } else if (items.length && items.every((it) => it.type === 'text')) {
      const it = items[0] as TextItem
      single = { type: 'text', fontSize: it.fontSize, font: it.font ?? 'sans' }
    }
    this.ui.sel = {
      count: items.length,
      rect: screenBounds(sel.box, this.view),
      palette,
      dragging: this.op?.kind === 'transform' && this.op.moved,
      single
    }
  }

  deleteSelection() {
    const sel = this.sel
    if (!sel) return
    const r = this.selectionDirty()
    this.deselect()
    this.commit({ ...this.doc, items: this.doc.items.filter((it) => !sel.ids.has(it.id)) }, r ?? undefined)
  }

  copySelection() {
    const items = this.selectedItems()
    if (!items.length) return
    setClipboard(items)
    this.pasteCount = 0
    this.toast(`复制了 ${items.length} 样东西，可以粘贴到这一页或者别的页`)
  }

  recolorSelection(color: string) {
    const sel = this.sel
    if (!sel) return
    const items = this.doc.items.map((it) => (sel.ids.has(it.id) && it.type !== 'image' && it.color !== color ? { ...it, color } : it))
    this.commit({ ...this.doc, items }, this.selectionDirty() ?? undefined)
  }

  selectionDirty(): Rect | null {
    let r: Rect | null = null
    for (const it of this.selectedItems()) r = union(r, boundsFor(it))
    return r
  }

  /** 粘贴：at 给了就放在那一点，不给就放在原来的位置旁边（看不到原来的位置就放在屏幕中间） */
  paste(at: { px: number; py: number } | null) {
    const clip = getClipboard()
    if (!clip.length) return
    this.commitText()
    let b: Rect | null = null
    for (const it of clip) b = union(b, boundsFor(it))
    if (!b) return
    const vis = this.visiblePageRect()
    let dx: number
    let dy: number
    if (at) {
      dx = at.px - (b.x + b.width / 2)
      dy = at.py - (b.y + b.height / 2)
    } else {
      this.pasteCount++
      const off = 24 * this.pasteCount
      const moved = { ...b, x: b.x + off, y: b.y + off }
      if (overlaps(moved, vis)) {
        dx = off
        dy = off
      } else {
        dx = vis.x + vis.width / 2 - (b.x + b.width / 2)
        dy = vis.y + vis.height / 2 - (b.y + b.height / 2)
      }
    }
    // 不要贴到纸外面
    dx = clamp(b.x + dx, 0, Math.max(0, this.doc.width - b.width)) - b.x
    dy = clamp(b.y + dy, 0, Math.max(0, this.doc.height - b.height)) - b.y
    const m = translate(r1(dx), r1(dy))
    const items = clip.map((it) => transformItem({ ...it, id: randomInkId() }, m))
    this.ui.paste = null
    if (this.settings.tool !== 'lasso') this.setTool('lasso')
    this.addItems(items)
    this.select(items.map((it) => it.id))
  }

  /* ---------- 调大小、换字体（选中菜单里的按钮） ---------- */

  /** 滑块拖动期间：开始拖时的那一页（拖完只记一步撤销） */
  liveBase: InkDoc | null = null

  /** 开始拖滑块 */
  beginLive() {
    if (!this.liveBase) this.liveBase = this.doc
    this.ui.live = true
  }

  /** 滑块松手：拖动期间的改动合成一步撤销，再通知宿主 */
  endLive() {
    const base = this.liveBase
    this.liveBase = null
    this.ui.live = false
    if (base && base !== this.doc) {
      this.history.push(base)
      this.hooks.emit(this.doc)
    }
  }

  /** 改选中的东西（fn 返回 null 表示不改这一样）。live：拖滑块的中途，先不进撤销记录 */
  updateSelected(fn: (it: InkItem) => InkItem | null, live = false) {
    const sel = this.sel
    if (!sel) return
    const before = this.selectionDirty()
    let changed = false
    const items = this.doc.items.map((it) => {
      if (!sel.ids.has(it.id)) return it
      const n = fn(it)
      if (!n || n === it) return it
      changed = true
      return n
    })
    if (!changed) return
    const next = { ...this.doc, items }
    let after: Rect | null = null
    for (const it of items) if (sel.ids.has(it.id)) after = union(after, boundsFor(it))
    const dirty = union(before, after) ?? undefined
    if (live && this.liveBase) this.apply(next, dirty)
    else this.commit(next, dirty)
    // 框按改过的样子重新算
    this.select([...sel.ids])
  }

  /** 选中的那张图片 */
  selectedImage(): ImageItem | null {
    const items = this.selectedItems()
    return items.length === 1 && items[0].type === 'image' ? items[0] : null
  }

  /** 原图的宽高比（宽 / 高）；图片还没加载好返回 null */
  naturalAspect(src: string): number | null {
    const img = this.images.get(src) as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number } | undefined
    if (!img) return null
    const w = img.naturalWidth || Number(img.width) || 0
    const h = img.naturalHeight || Number(img.height) || 0
    return w > 0 && h > 0 ? w / h : null
  }

  private updateImage(fn: (it: ImageItem) => ImageItem, live = false) {
    if (!this.selectedImage()) return
    this.updateSelected((it) => (it.type === 'image' ? fn(it) : null), live)
  }

  /** 图片按一档大小：小、中、大、铺满宽度 */
  imagePreset(id: ImagePresetId) {
    this.updateImage((it) => applyImagePreset(it, id, this.doc))
  }

  /** 图片的宽换成页面宽度的 pct%（滑块、加减按钮） */
  imageWidth(pct: number, live = false) {
    this.updateImage((it) => resizeImageToPct(it, pct, this.doc), live)
  }

  rotateImage() {
    this.updateImage((it) => rotateImage90(it))
  }

  straightenImage() {
    this.updateImage((it) => straighten(it))
  }

  /** 恢复原图的宽高比（被拉变形了的图片） */
  restoreImageAspect() {
    const img = this.selectedImage()
    const k = img && this.naturalAspect(img.src)
    if (!k) return
    this.updateImage((it) => restoreAspect(it, k, this.doc))
  }

  /** 文字的字号：正在写的文字框、或者选中的文字框 */
  setTextSize(size: number, live = false) {
    const fs = Math.round(clamp(size, TEXT_SIZE_MIN, TEXT_SIZE_MAX))
    if (this.ui.text) {
      this.ui.text.fontSize = fs
      return
    }
    this.updateSelected((it) => {
      if (it.type !== 'text' || it.fontSize === fs) return null
      // 文字框至少有一个字宽，太窄的跟着变宽一点（不超出页面）
      const width = r1(Math.min(Math.max(it.width, fs * 1.2), Math.max(it.width, this.doc.width - it.x)))
      return { ...it, fontSize: fs, width }
    }, live)
  }

  /**
   * 换字体：记成文字工具下次用的字体；正在写的文字框、选中的文字框也换成它（一步撤销）。
   * 网页字体用到才下载：下载期间字体按钮上显示「正在下载字体…」，下载好了重画
   */
  setFont(font: InkFontId) {
    this.settings.font = font
    let sample = ''
    if (this.ui.text) {
      const t = this.ui.text
      if (font === 'sans') delete t.font
      else t.font = font
      sample = t.text
    } else if (this.sel) {
      this.updateSelected((it) => {
        if (it.type !== 'text' || (it.font ?? 'sans') === font) return null
        sample += it.text
        const { font: _drop, ...rest } = it
        return font !== 'sans' ? { ...rest, font } : rest
      })
    }
    if (font === 'sans') return
    this.ui.fontLoading = font
    void this.prepareFonts(new Map([[font, sample]]), true).then(() => {
      if (this.ui.fontLoading === font) this.ui.fontLoading = null
    })
  }

  /** 已经让浏览器去下载的字（字体 + 字），同样的字不再等第二次 */
  fontAsked = new Set<string>()
  /** 说过「字体没下载下来」了（只说一次） */
  fontFailNoticed = false

  /**
   * 让 list 里的字体（字体 → 用到的字）能用：下载好以后忘掉排好的版、整页重画（canvas 不会自己等字体）。
   * force：就算没有新的字也走一遍（第一次选这个字体时写进它的 CSS）
   */
  prepareFonts(list: Map<InkFontId, string>, force = false): Promise<void> {
    const todo: [InkFontId, string][] = []
    for (const [id, text] of list) {
      if (!id || id === 'sans') continue
      const chars = [...new Set([...text.replace(/\s+/g, '')])].filter((ch) => !this.fontAsked.has(`${id}\u0000${ch}`))
      if (!chars.length && !force) continue
      for (const ch of chars) this.fontAsked.add(`${id}\u0000${ch}`)
      todo.push([id, chars.join('')])
    }
    if (!todo.length) return Promise.resolve()
    return Promise.all(
      todo.map(([id, text]) =>
        ensureFont(id, text).then((ok) => {
          if (ok) return
          // 没下载下来：下次再试；先用备用字体
          for (const ch of text) this.fontAsked.delete(`${id}\u0000${ch}`)
          if (!this.fontFailNoticed && !this.destroyed) {
            this.fontFailNoticed = true
            this.toast('字体没下载下来，先用备用字体，联网后再试', 3600)
          }
        })
      )
    ).then(() => {
      if (this.destroyed) return
      resetBoundsCache()
      this.needFull = true
      if (this.sel && !this.op) this.select([...this.sel.ids])
      this.needLive = true
      this.schedule()
    })
  }

  /* ---------- 文字框 ---------- */

  startTextEdit(item: TextItem | null, px = 0, py = 0) {
    const s = this.settings
    if (item) {
      this.ui.text = {
        id: item.id,
        isNew: false,
        x: item.x,
        y: item.y,
        width: item.width,
        fontSize: item.fontSize,
        color: item.color,
        text: item.text,
        ...(item.font ? { font: item.font } : {})
      }
      this.scene.skip.add(item.id)
      this.addDirty(boundsFor(item))
    } else {
      const fontSize = currentSize(s, 'text')
      const width = clamp(Math.min(440, this.doc.width - px - 16), Math.min(120, this.doc.width), this.doc.width)
      const lh = fontSize * TEXT_LINE_HEIGHT
      this.ui.text = {
        id: randomInkId(),
        isNew: true,
        x: clamp(px, 0, this.doc.width - width),
        y: clamp(py - lh / 2, 0, Math.max(0, this.doc.height - lh)),
        width,
        fontSize,
        color: currentColor(s, 'text'),
        text: '',
        ...(s.font !== 'sans' ? { font: s.font } : {})
      }
    }
    this.hooks.focusText()
    // 网页字体先写进页面（文字框里打的字浏览器会自己去下载）
    if (this.ui.text?.font) void ensureFont(this.ui.text.font)
  }

  /** 写完了（点了别处、按了 Esc、失去焦点）：存进这一页 */
  commitText() {
    const t = this.ui.text
    if (!t) return
    this.ui.text = null
    this.scene.skip.delete(t.id)
    const old = this.doc.items.find((it): it is TextItem => it.id === t.id && it.type === 'text')
    const text = t.text.replace(/\s+$/u, '')
    if (!text.trim()) {
      if (old) this.commit({ ...this.doc, items: this.doc.items.filter((it) => it !== old) }, boundsFor(old))
      return
    }
    const font = t.font && t.font !== 'sans' ? t.font : undefined
    const item: TextItem = { type: 'text', id: t.id, x: r1(t.x), y: r1(t.y), width: r1(t.width), text, color: t.color, fontSize: t.fontSize, ...(font ? { font } : {}) }
    // 用到的字要下载好，画到画布上才是这个字体（下载好以后再重画一遍）
    if (font) this.prepareFonts(new Map([[font, text]]))
    if (
      old &&
      old.x === item.x &&
      old.y === item.y &&
      old.width === item.width &&
      old.text === item.text &&
      old.color === item.color &&
      old.fontSize === item.fontSize &&
      (old.font ?? undefined) === font
    ) {
      this.addDirty(boundsFor(old))
      return
    }
    if (old) this.commit({ ...this.doc, items: this.doc.items.map((it) => (it === old ? item : it)) }, union(boundsFor(old), boundsFor(item)) ?? undefined)
    else this.addItems([item])
  }

  /* ---------- 语音输入 ---------- */

  /** 这个浏览器支持语音输入吗（不支持就不显示按钮，只显示一句说明） */
  get speechSupported(): boolean {
    return typeof window !== 'undefined' && !!speechRecognition(window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown })
  }

  private speech(): SpeechInput {
    this.speechInput ??= new SpeechInput(
      {
        final: (text) => {
          const t = this.ui.text
          if (!t) return
          t.text = joinSpeech(t.text, text)
          this.hooks.syncTextBox()
        },
        interim: (text) => {
          this.ui.speech.interim = text
        },
        error: (text) => {
          this.ui.speech.error = text
        },
        change: (on) => {
          this.ui.speech.listening = on
          if (!on) this.ui.speech.interim = ''
        }
      },
      () => (typeof window === 'undefined' ? null : speechRecognition(window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }))
    )
    return this.speechInput
  }

  /**
   * 点语音按钮：正在听就停；没在听就对着文字框听。
   * 没在写文字框时：套索选中了一个文字框就先编辑它，用文字工具就新建一个（放在屏幕中间偏上），然后开始听
   */
  toggleSpeech() {
    const s = this.speech()
    if (s.listening) {
      s.stop()
      return
    }
    if (!this.ui.text) {
      const single = this.ui.sel?.single
      const item = single?.type === 'text' ? (this.selectedItems().find((it): it is TextItem => it.type === 'text') ?? null) : null
      if (item) this.startTextEdit(item)
      else if (this.settings.tool === 'text') {
        const vis = this.visiblePageRect()
        this.startTextEdit(null, vis.x + vis.width * 0.2, vis.y + vis.height * 0.2)
      } else return
    }
    this.ui.speech.error = ''
    this.ui.speech.interim = ''
    if (!this.speechNoticed) {
      this.speechNoticed = true
      this.toast('语音由浏览器的服务商（苹果 / 谷歌 / 微软）转成文字，只把文字写进这一页，不会保存录音', 4200)
    }
    s.start(this.settings.speechLang)
  }

  /** 停止听（Esc、换页、切走页面都走这里） */
  stopSpeech() {
    if (this.speechInput?.listening) this.speechInput.stop()
    this.ui.speech.interim = ''
  }

  /** 换语言：正在听的话换成新的语言接着听 */
  setSpeechLang(lang: SpeechLang) {
    if (this.settings.speechLang === lang) return
    this.settings.speechLang = lang
    this.ui.speech.error = ''
    if (this.speechInput?.listening) {
      this.speechInput.stop()
      this.speechInput.start(lang)
    }
  }

  /* ---------- 图片 ---------- */

  async insertImage(file: File) {
    if (this.ui.busy) return
    this.commitText()
    this.ui.busy = true
    this.toast('正在处理图片…', 60_000)
    try {
      const img = await prepareImage(file)
      const src = await this.hooks.storeImage(img.blob, { width: img.width, height: img.height })
      if (this.destroyed) return
      this.images.set(src, img.bitmap)
      // 放在屏幕中间，最大占看得到的范围的六成
      const vis = this.visiblePageRect()
      const k = Math.min(1, (vis.width * 0.6) / img.width, (vis.height * 0.6) / img.height)
      const w = r1(img.width * k)
      const h = r1(img.height * k)
      const item: ImageItem = {
        type: 'image',
        id: randomInkId(),
        src,
        x: r1(vis.x + (vis.width - w) / 2),
        y: r1(vis.y + (vis.height - h) / 2),
        width: w,
        height: h
      }
      this.setTool('lasso')
      this.addItems([item])
      this.select([item.id])
      this.toast('图片放好了：拖动它挪位置，拉四个角调大小，拉上面的圆点转动', 3200)
    } catch (e) {
      this.toast(`图片没能插入：${e instanceof Error ? e.message : String(e)}`, 4000)
    } finally {
      this.ui.busy = false
    }
  }

  /* ---------- 坐标 ---------- */

  toStage(e: { clientX: number; clientY: number }): [number, number] {
    return [e.clientX - this.stageLeft, e.clientY - this.stageTop]
  }

  toPage(sx: number, sy: number): [number, number] {
    return screenToPage(this.view, sx, sy)
  }

  /** 页面上 (px, py) 最上面的那样东西（filter 挑类型） */
  topItemAt(px: number, py: number, tol: number, filter: (it: InkItem) => boolean): InkItem | null {
    const items = this.doc.items
    // 后画的在上面：从后往前找，胶带最上，然后笔迹、文字、荧光笔、图片
    const order = [4, 3, 2, 1, 0]
    for (const layer of order) {
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i]
        if (layerIndex(it) !== layer || !filter(it)) continue
        const b = boundsFor(it)
        if (px < b.x - tol || px > b.x + b.width + tol || py < b.y - tol || py > b.y + b.height + tol) continue
        if (hitTest(it, px, py, tol)) return it
      }
    }
    return null
  }
}

/* ---------- 小工具 ---------- */

function layerIndex(it: InkItem): number {
  return layerOf(it)
}

/**
 * 宿主传进来的可能是 Vue 的响应式对象（宿主用 ref 存着这一页）。
 * 编辑器里一律用原始对象：快，按对象缓存的笔迹轮廓也对得上
 */
export function rawDoc(doc: InkDoc): InkDoc {
  const d = toRaw(doc)
  const items = toRaw(d.items)
  let changed = items !== d.items
  let list = items
  for (let i = 0; i < items.length; i++) {
    if (isProxy(items[i])) {
      if (list === items) list = items.slice()
      list[i] = toRaw(items[i])
      changed = true
    }
  }
  const paper = toRaw(d.paper)
  if (paper !== d.paper) changed = true
  const links = d.links && toRaw(d.links)
  if (links !== d.links) changed = true
  return changed ? { ...d, paper, items: list, ...(links ? { links } : {}) } : d
}

/** 笔迹的点 [x, y, 压力, ...] 的范围 */
function rectOfPoints3(p: number[]): Rect | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i + 1 < p.length; i += 3) {
    if (p[i] < minX) minX = p[i]
    if (p[i] > maxX) maxX = p[i]
    if (p[i + 1] < minY) minY = p[i + 1]
    if (p[i + 1] > maxY) maxY = p[i + 1]
  }
  return minX === Infinity ? null : { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/** 前后两份内容里变了的东西占的范围 */
function diffRect(a: InkItem[], b: InkItem[]): Rect | null {
  if (a === b) return null
  let r: Rect | null = null
  const inB = new Set(b)
  for (const it of a) if (!inB.has(it)) r = union(r, boundsFor(it))
  const inA = new Set(a)
  for (const it of b) if (!inA.has(it)) r = union(r, boundsFor(it))
  return r
}

export { clipboardCount }
