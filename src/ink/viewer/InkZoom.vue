<script setup lang="ts">
/*
 * 全屏放大看一页手写（InkViewer 打开它，放在 body 下面）。
 * - 双指缩放、单指拖动；电脑上滚轮（触控板双指捏合）缩放、按住拖动；双击（双点）在原大和放大之间切换
 * - 键盘：+ / - 缩放，0 恢复，方向键移动，Esc 关掉；Tab 只在这一层里转
 * - 胶带照样点一下揭开、再点一下盖上（和文章里那一份同步）
 * - 能点的区域（links）照样能点：发出 link，InkViewer 先关掉全屏再交给宿主。和胶带叠着时点的是胶带
 * 放大靠改 SVG 的 viewBox：浏览器每次都按屏幕大小重新画，放多大都是清楚的，也不用画整页那么大的图。
 * SVG 还没加载出来（或者加载失败）时先用位图看。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Eye from 'lucide-vue-next/dist/esm/icons/eye.js'
import EyeOff from 'lucide-vue-next/dist/esm/icons/eye-off.js'
import Minus from 'lucide-vue-next/dist/esm/icons/minus.js'
import Plus from 'lucide-vue-next/dist/esm/icons/plus.js'
import X from 'lucide-vue-next/dist/esm/icons/x.js'
import { applyTapes, instanceOf, tapeAt, type InkSvg } from './svg'
import { expandHitBoxes, hitBoxIndex, linkLabel, MIN_HIT, percentBox, safeLinkUrl, type ViewerLink } from './links'
import './tapes.css'

const props = defineProps<{
  /** 检查过的 SVG；null 时用位图 */
  source: InkSvg | null
  /** 位图地址（已经带网站前缀） */
  preview: string
  width: number
  height: number
  label: string
  tapes: string[]
  revealed: string[]
  /** 能点的区域（页面单位，InkViewer 已经挑过能用的） */
  links?: ViewerLink[]
}>()
const emit = defineEmits<{ toggle: [id: string]; all: []; close: []; link: [target: { page?: string; url?: string }] }>()

const root = ref<HTMLElement>()
const stage = ref<HTMLElement>()
const host = ref<HTMLElement>()
const sheet = ref<HTMLElement>()
const linkLayer = ref<HTMLElement>()
const closeBtn = ref<HTMLButtonElement>()
const percent = ref(100)
const atMin = ref(true)
const atMax = ref(false)
const allOpen = computed(() => props.tapes.length > 0 && props.tapes.every((id) => props.revealed.includes(id)))

/** 最多放大到「整页放进屏幕」的几倍 */
const MAX = 8
/** 页面四周留的空：上面是工具栏 */
const INSET = { top: 64, right: 16, bottom: 16, left: 16 }

let svgEl: SVGSVGElement | null = null
/** 页面大小（页面单位） */
let W = 1
let H = 1
/** 舞台大小（像素） */
let sw = 1
let sh = 1
/** 每个页面单位多少像素；整页放进屏幕时是 fit */
let s = 1
let fit = 1
/** 页面左上角在舞台上的位置（像素） */
let x = 0
let y = 0

function area() {
  return {
    x: INSET.left,
    y: INSET.top,
    w: Math.max(40, sw - INSET.left - INSET.right),
    h: Math.max(40, sh - INSET.top - INSET.bottom)
  }
}

function measure() {
  const r = stage.value?.getBoundingClientRect()
  sw = Math.max(1, r?.width ?? window.innerWidth)
  sh = Math.max(1, r?.height ?? window.innerHeight)
  const a = area()
  fit = Math.min(a.w / W, a.h / H)
}

/** 缩放不超出范围；页面比屏幕小的方向居中，比屏幕大的方向不让边上露出空白 */
function clampView() {
  s = Math.min(Math.max(s, fit), fit * MAX)
  const a = area()
  const pw = W * s
  const ph = H * s
  x = pw <= a.w ? a.x + (a.w - pw) / 2 : Math.min(a.x, Math.max(a.x + a.w - pw, x))
  y = ph <= a.h ? a.y + (a.h - ph) / 2 : Math.min(a.y, Math.max(a.y + a.h - ph, y))
}

let frame = 0
function schedule() {
  if (!frame) frame = requestAnimationFrame(draw)
}
const r3 = (n: number) => Math.round(n * 1000) / 1000
function draw() {
  frame = 0
  if (!svgEl) return
  svgEl.setAttribute('viewBox', `${r3(-x / s)} ${r3(-y / s)} ${r3(sw / s)} ${r3(sh / s)}`)
  for (const el of [sheet.value, linkLayer.value]) {
    if (!el) continue
    el.style.transform = `translate(${x}px, ${y}px)`
    el.style.width = `${W * s}px`
    el.style.height = `${H * s}px`
  }
  scaleTick.value = s
  percent.value = Math.round((s / fit) * 100)
  atMin.value = s <= fit * 1.001
  atMax.value = s >= fit * MAX * 0.999
}

/** 以舞台上的 (px, py) 为中心缩放 factor 倍 */
function zoomAt(factor: number, px: number, py: number) {
  const next = Math.min(Math.max(s * factor, fit), fit * MAX)
  const k = next / s
  x = px - (px - x) * k
  y = py - (py - y) * k
  s = next
  clampView()
  schedule()
}
function zoomBy(factor: number) {
  const a = area()
  zoomAt(factor, a.x + a.w / 2, a.y + a.h / 2)
}
function reset() {
  s = fit
  clampView()
  schedule()
}

/** 没有 SVG 时：把位图包成一个 SVG，缩放的办法一样 */
function rasterSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg') as SVGSVGElement
  const img = document.createElementNS(ns, 'image')
  img.setAttribute('href', props.preview)
  img.setAttribute('width', String(props.width))
  img.setAttribute('height', String(props.height))
  img.setAttribute('preserveAspectRatio', 'none')
  svg.append(img)
  svg.setAttribute('class', 'ink-svg')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', props.label)
  return svg
}

/** 放进 SVG（或者从位图换成 SVG）：保持现在看的位置和放大倍数 */
function mountSvg() {
  if (!host.value) return
  const src = props.source
  const el = src ? instanceOf(src, props.label) : rasterSvg()
  const nextW = src ? src.width : props.width || 1
  const nextH = src ? src.height : props.height || 1
  const had = !!svgEl
  const z = had ? s / fit : 1
  // 屏幕中间对着页面上的哪一点（按页面宽高的比例记）
  const cx = had ? (sw / 2 - x) / s / W : 0.5
  const cy = had ? (sh / 2 - y) / s / H : 0.5
  el.setAttribute('preserveAspectRatio', 'none')
  el.classList.add('ink-zoom__svg')
  applyTapes(el, new Set(props.revealed))
  host.value.replaceChildren(el)
  svgEl = el
  W = nextW
  H = nextH
  measure()
  s = fit * z
  x = sw / 2 - cx * W * s
  y = sh / 2 - cy * H * s
  clampView()
  draw()
}

watch(() => props.source, mountSvg)
watch(
  () => props.revealed,
  (list) => applyTapes(svgEl, new Set(list))
)

/* ---------- 手势 ---------- */

interface Pt {
  x: number
  y: number
}
const pts = new Map<number, Pt>()
let pan: { x: number; y: number; vx: number; vy: number } | null = null
let pinch: { d: number; s: number; px: number; py: number } | null = null
/** 按下的那一下：判断是不是「点了一下」 */
let press: { id: number; x: number; y: number; t: number } | null = null
let moved = false
let lastTap: { x: number; y: number; t: number } | null = null

function local(e: PointerEvent | WheelEvent | MouseEvent): Pt {
  const r = stage.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

function startPan(p: Pt) {
  pan = { x: p.x, y: p.y, vx: x, vy: y }
}

function startPinch() {
  const [a, b] = [...pts.values()]
  const mx = (a.x + b.x) / 2
  const my = (a.y + b.y) / 2
  // 两指中间对着的页面上的点，缩放时一直跟着两指中间走
  pinch = { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), s, px: (mx - x) / s, py: (my - y) / s }
  pan = null
}

function onDown(e: PointerEvent) {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  // 鼠标按下时不选中文字、不拖出图片
  if (e.pointerType === 'mouse') e.preventDefault()
  // 焦点留在这一层里（读屏软件、Tab 都还在全屏里）
  if (document.activeElement !== stage.value && !tapeAt(e.target)) stage.value?.focus({ preventScroll: true })
  try {
    stage.value?.setPointerCapture(e.pointerId)
  } catch {}
  const p = local(e)
  pts.set(e.pointerId, p)
  if (pts.size === 1) {
    press = { id: e.pointerId, x: p.x, y: p.y, t: performance.now() }
    moved = false
    startPan(p)
  } else if (pts.size === 2) {
    press = null
    startPinch()
  }
}

function onMove(e: PointerEvent) {
  if (!pts.has(e.pointerId)) return
  const p = local(e)
  pts.set(e.pointerId, p)
  if (pinch && pts.size >= 2) {
    const [a, b] = [...pts.values()]
    const mx = (a.x + b.x) / 2
    const my = (a.y + b.y) / 2
    s = Math.min(Math.max(pinch.s * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d), fit), fit * MAX)
    x = mx - pinch.px * s
    y = my - pinch.py * s
    clampView()
    schedule()
    return
  }
  if (!pan) return
  const dx = p.x - pan.x
  const dy = p.y - pan.y
  if (!moved && Math.hypot(dx, dy) > 6) moved = true
  if (!moved) return
  x = pan.vx + dx
  y = pan.vy + dy
  clampView()
  schedule()
}

function onUp(e: PointerEvent) {
  if (!pts.has(e.pointerId)) return
  const p = local(e)
  pts.delete(e.pointerId)
  try {
    stage.value?.releasePointerCapture(e.pointerId)
  } catch {}
  if (pinch && pts.size < 2) {
    pinch = null
    // 抬起一根手指：剩下那根接着拖
    const rest = [...pts.values()][0]
    if (rest) startPan(rest)
    moved = true
    return
  }
  if (pts.size) return
  pan = null
  const tap = press && press.id === e.pointerId && !moved && performance.now() - press.t < 500
  press = null
  if (tap && e.type === 'pointerup') onTap(e, p)
}

function onTap(e: PointerEvent, p: Pt) {
  const id = tapeAt(document.elementFromPoint(e.clientX, e.clientY))
  if (id) {
    lastTap = null
    emit('toggle', id)
    return
  }
  // 能点的区域：按坐标算（舞台抓着指针，按钮自己收不到点击）
  const hit = hitBoxIndex(linkBoxes.value, (p.x - x) / s, (p.y - y) / s)
  if (hit >= 0) {
    lastTap = null
    openLink(linkList.value[hit])
    return
  }
  const now = performance.now()
  if (lastTap && now - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) {
    lastTap = null
    if (s > fit * 1.05) reset()
    else zoomAt(2.5, p.x, p.y)
    return
  }
  lastTap = { x: p.x, y: p.y, t: now }
}

/**
 * Mac 上的 Safari：触控板双指捏合不发滚轮，发 gesturestart / gesturechange（scale 是相对开始时的倍数）。
 * iPad 上手指捏合也会发这些，那时已经按指针事件缩放了，这里不管（有手指按着就跳过）
 */
let gesture: { s: number; px: number; py: number } | null = null
function onGestureStart(e: Event) {
  e.preventDefault()
  if (pts.size) return
  const g = e as Event & { clientX?: number; clientY?: number }
  const r = stage.value!.getBoundingClientRect()
  const a = area()
  gesture = { s, px: g.clientX !== undefined ? g.clientX - r.left : a.x + a.w / 2, py: g.clientY !== undefined ? g.clientY - r.top : a.y + a.h / 2 }
}
function onGestureChange(e: Event) {
  e.preventDefault()
  const scale = (e as Event & { scale?: number }).scale
  if (!gesture || pts.size || !scale) return
  zoomAt((gesture.s * scale) / s, gesture.px, gesture.py)
}
function onGestureEnd(e: Event) {
  e.preventDefault()
  gesture = null
}

function onWheel(e: WheelEvent) {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1
  // 触控板双指捏合时浏览器发的是按着 Ctrl 的滚轮，幅度小，乘得多一些
  const k = e.ctrlKey ? 0.01 : 0.0018
  const p = local(e)
  zoomAt(Math.exp(-e.deltaY * unit * k), p.x, p.y)
}

/* ---------- 能点的区域 ---------- */

/** 放大倍数变了就跟着变（触屏上能点的地方至少 44 像素，按现在的大小换算） */
const scaleTick = ref(1)
const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
const linkList = computed(() => props.links ?? [])
const linkBoxes = computed(() => {
  const list = linkList.value
  if (!list.length) return []
  const pw = props.width || 1
  const ph = props.height || 1
  return coarse ? expandHitBoxes(list, MIN_HIT / scaleTick.value, pw, ph) : list
})
const linkItems = computed(() => linkList.value.map((l, i) => ({ link: l, label: linkLabel(l), style: percentBox(linkBoxes.value[i], props.width || 1, props.height || 1) })))

function openLink(l: ViewerLink | undefined) {
  if (!l) return
  if (typeof l.page === 'string' && l.page) emit('link', { page: l.page })
  else {
    const url = safeLinkUrl(l.url)
    if (url) emit('link', { url })
  }
}

/* ---------- 键盘 ---------- */

const FOCUSABLE = 'button:not([disabled]), [tabindex="0"]'

/**
 * 在 window 上（捕获阶段）听：点了画面以后焦点可能落到 body 上，这时按键也要管用；
 * 用到的键不再往下传，页面自己的快捷键（例如笔记本翻页）不会跟着动
 */
function onKey(e: KeyboardEvent) {
  if (e.isComposing) return
  const handled = handleKey(e)
  if (handled) {
    e.preventDefault()
    e.stopPropagation()
  }
}

/** 处理一个按键，用到了返回 true */
function handleKey(e: KeyboardEvent): boolean {
  if (e.key === 'Escape') {
    emit('close')
    return true
  }
  if (e.key === 'Tab') {
    const list = [...(root.value?.querySelectorAll<HTMLElement | SVGElement>(FOCUSABLE) ?? [])].filter(
      (el) => el.getClientRects().length > 0
    )
    if (!list.length) return true
    const first = list[0]
    const last = list[list.length - 1]
    const active = document.activeElement
    const inside = !!active && !!root.value?.contains(active) && active !== stage.value
    if (e.shiftKey && (active === first || !inside)) last.focus()
    else if (!e.shiftKey && (active === last || !inside)) first.focus()
    // 在中间：交给浏览器往下一个走（不拦）
    else return false
    return true
  }
  const tape = tapeAt(e.target)
  if (tape && (e.key === 'Enter' || e.key === ' ')) {
    if (!e.repeat) emit('toggle', tape)
    return true
  }
  // 焦点在按钮上时回车、空格是按按钮
  if (e.ctrlKey || e.metaKey || e.altKey) return false
  const step = 60
  const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }
  if (e.key === '+' || e.key === '=') zoomBy(1.25)
  else if (e.key === '-' || e.key === '_') zoomBy(0.8)
  else if (e.key === '0') reset()
  else if (moves[e.key]) {
    x += moves[e.key][0]
    y += moves[e.key][1]
    clampView()
    schedule()
  } else return false
  return true
}

/* ---------- 打开、关掉 ---------- */

let prevOverflow = ''
let resizeObserver: ResizeObserver | null = null

function onResize() {
  if (!svgEl) return
  const z = s / fit
  const cx = (sw / 2 - x) / s
  const cy = (sh / 2 - y) / s
  measure()
  s = fit * z
  x = sw / 2 - cx * s
  y = sh / 2 - cy * s
  clampView()
  schedule()
}

onMounted(async () => {
  prevOverflow = document.documentElement.style.overflow
  document.documentElement.style.overflow = 'hidden'
  window.addEventListener('keydown', onKey, true)
  mountSvg()
  if (typeof ResizeObserver !== 'undefined' && stage.value) {
    resizeObserver = new ResizeObserver(onResize)
    resizeObserver.observe(stage.value)
  } else window.addEventListener('resize', onResize)
  await nextTick()
  closeBtn.value?.focus({ preventScroll: true })
})

onBeforeUnmount(() => {
  document.documentElement.style.overflow = prevOverflow
  window.removeEventListener('keydown', onKey, true)
  resizeObserver?.disconnect()
  window.removeEventListener('resize', onResize)
  if (frame) cancelAnimationFrame(frame)
})
</script>

<template>
  <div ref="root" class="ink-zoom" role="dialog" aria-modal="true" :aria-label="`放大看：${label}`">
    <div class="ink-zoom__bar">
      <span class="ink-zoom__title">{{ label }}</span>
      <button v-if="tapes.length" type="button" class="ink-zoom__btn" @click="emit('all')">
        <component :is="allOpen ? EyeOff : Eye" :size="16" aria-hidden="true" />
        <span>{{ allOpen ? '全部盖上' : '全部揭开' }}</span>
      </button>
      <div class="ink-zoom__scale" role="group" aria-label="缩放">
        <button type="button" class="ink-zoom__icon" aria-label="缩小" title="缩小（-）" :disabled="atMin" @click="zoomBy(1 / 1.5)">
          <Minus :size="18" aria-hidden="true" />
        </button>
        <button type="button" class="ink-zoom__pct" :title="'恢复原大（0）'" :aria-label="`现在 ${percent}%，恢复原大`" @click="reset">
          {{ percent }}%
        </button>
        <button type="button" class="ink-zoom__icon" aria-label="放大" title="放大（+）" :disabled="atMax" @click="zoomBy(1.5)">
          <Plus :size="18" aria-hidden="true" />
        </button>
      </div>
      <button ref="closeBtn" type="button" class="ink-zoom__icon ink-zoom__close" aria-label="关闭" title="关闭（Esc）" @click="emit('close')">
        <X :size="20" aria-hidden="true" />
      </button>
    </div>
    <div
      ref="stage"
      class="ink-zoom__stage"
      tabindex="-1"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @wheel.prevent="onWheel"
      @gesturestart="onGestureStart"
      @gesturechange="onGestureChange"
      @gestureend="onGestureEnd"
      @dblclick.prevent
    >
      <div ref="sheet" class="ink-zoom__sheet" aria-hidden="true" />
      <div ref="host" class="ink-zoom__host" />
      <!-- 能点的区域：手指、鼠标点按坐标算（见 onTap），这些按钮给键盘和读屏软件用 -->
      <div v-if="linkItems.length" ref="linkLayer" class="ink-zoom__links">
        <button
          v-for="(it, i) in linkItems"
          :key="i"
          type="button"
          class="ink-zoom__link"
          :style="it.style"
          :aria-label="it.label"
          @click="openLink(it.link)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.ink-zoom {
  position: fixed;
  inset: 0;
  /* 整层都不让浏览器自己缩放、滚动页面（工具栏上捏合也不会把整个网页放大） */
  touch-action: none;
  /* 盖过网站的一切：手写编辑器是 1000，笔记本的页面列表和发布弹窗是 1005 ~ 1020 */
  z-index: 1100;
  background: color-mix(in srgb, var(--blog-bg, #fdf3f6) 96%, #000);
  color: var(--blog-text, #402334);
  overscroll-behavior: contain;
}
.dark .ink-zoom {
  background: #12070d;
}
.ink-zoom__stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  touch-action: none;
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}
.ink-zoom__stage:active {
  cursor: grabbing;
}
.ink-zoom__stage:focus {
  outline: none;
}
.ink-zoom__sheet {
  position: absolute;
  top: 0;
  left: 0;
  border-radius: 2px;
  background: #fff;
  box-shadow: 0 2px 6px rgba(40, 16, 30, 0.12), 0 18px 48px rgba(40, 16, 30, 0.18);
  pointer-events: none;
  transform-origin: 0 0;
}
.dark .ink-zoom__sheet {
  box-shadow: 0 0 0 1px rgba(255, 235, 245, 0.08), 0 20px 56px rgba(0, 0, 0, 0.6);
}
.ink-zoom__host {
  position: absolute;
  inset: 0;
}
.ink-zoom__links {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}
.ink-zoom__link {
  position: absolute;
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  pointer-events: none;
}
.ink-zoom__link:focus-visible {
  outline: 2px solid var(--blog-accent, #a43163);
  outline-offset: 1px;
  background: rgba(224, 80, 138, 0.1);
}
.ink-zoom__host :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}

.ink-zoom__bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 56px;
  padding: 0 10px 0 16px;
  padding-top: env(safe-area-inset-top, 0px);
  box-sizing: content-box;
  background: color-mix(in srgb, var(--blog-card, #fffcfd) 88%, transparent);
  border-bottom: 1px solid var(--blog-border, rgba(64, 35, 52, 0.1));
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
}
.ink-zoom__title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 15px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.ink-zoom__btn,
.ink-zoom__icon,
.ink-zoom__pct {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 40px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
.ink-zoom__btn {
  padding: 0 12px;
  background: var(--blog-accent-soft, rgba(164, 49, 99, 0.12));
  color: var(--blog-accent, #a43163);
  font-weight: 600;
}
.ink-zoom__icon {
  width: 40px;
}
.ink-zoom__pct {
  min-width: 56px;
  padding: 0 4px;
  font-variant-numeric: tabular-nums;
}
.ink-zoom__scale {
  display: flex;
  align-items: center;
}
.ink-zoom__btn:hover,
.ink-zoom__icon:hover:not(:disabled),
.ink-zoom__pct:hover {
  background: var(--blog-accent-soft, rgba(164, 49, 99, 0.12));
}
.ink-zoom__icon:disabled {
  opacity: 0.35;
  cursor: default;
}
.ink-zoom__btn:focus-visible,
.ink-zoom__icon:focus-visible,
.ink-zoom__pct:focus-visible {
  outline: 2px solid var(--blog-accent, #a43163);
  outline-offset: 1px;
}
.ink-zoom__close {
  margin-left: 2px;
}

/* 手机上窄：标题让出地方，缩放用双指 */
@media (max-width: 560px) {
  .ink-zoom__title {
    font-size: 14px;
  }
  .ink-zoom__pct {
    display: none;
  }
  .ink-zoom__btn {
    padding: 0 10px;
  }
}
</style>
