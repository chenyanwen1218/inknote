<script setup lang="ts">
/*
 * 手写编辑器：在 iPad 上用 Apple Pencil 写字画画（电脑上用鼠标也行）。
 * 笔记本和写作台按下面的用法来接：
 *
 *   <InkEditor
 *     v-model="doc"                 // InkDoc。每改完一步（画完一笔、擦完、撤销……）发一次 update:modelValue，值是新的对象
 *     :page-key="pageId"            // 换成另一页时改它：清掉选中和撤销记录，重新把整页放进屏幕
 *     :resolve-image="resolveImage" // ImageItem.src → Blob 或能直接显示的地址
 *     :store-image="storeImage"     // 插入图片时保存它，返回 ImageItem.src
 *     title="第 3 页"               // 顶部中间显示的标题
 *     @close="..."                  // 点了左上角「完成」，或者在电脑上按 Esc：宿主关掉编辑器、保存
 *     @link="onLink"                // 手指点了页面上能点的区域（InkDoc.links，导入 PDF 时的页签、目录）：
 *                                   // 参数 { page?: string; url?: string }，只有一个有值。编辑器自己不跳，宿主决定
 *                                   // （例如 page 是笔记本里另一页的 id 就翻过去；url 只会是 http、https）。
 *                                   // 只有手指点一下才算：笔和鼠标点下去是在写字，不会跳；拖动、正在写字、套索选着东西时也不算
 *   >
 *     <template #bar-end>宿主自己的按钮（例如翻页、加一页、发布），放在顶栏最右边</template>
 *   </InkEditor>
 *
 * 编辑器铺满整个屏幕，盖在网页最上面（z-index 1000），打开期间网页本身不滚动。
 * 背景图：doc.paper.image 是 'local:<名字>' 时，编辑器用 resolveImage('local:<名字>') 去拿图，铺在纸上、笔迹下面；
 * 拿不到就只显示纸的颜色，提醒一次「这页的背景图不在这台设备上」。在纸的菜单里换纸会去掉背景图（能撤销）。
 * doc.links 编辑器只读不改，发出去的每一份 doc 都原样带着。
 *
 * 打开时把 inkEditing（composables/useUi.ts）设为 true，关掉时设回 false。
 *
 * 里面怎么分的：controller.ts 管这一页的内容、视图、撤销和重画；input.ts 管笔、手指、鼠标、键盘；
 * ops.ts 是各个工具的操作；layers.ts 是两层画布；InkToolbar.vue 是顶上的两行按钮。
 * 样式在 editor.css（第一次打开时才加到页面上），这里不写 <style>。
 */
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { InkDoc, InkImageResolver, InkImageStore } from '../types'
import { TEXT_LINE_HEIGHT } from '../core/render'
import { fontStackOf } from '../core/font-table'
import { inkEditing } from '@/lib/flags'
import { EditorController } from './controller'
import { attachInput, onKeyDown } from './input'
import { icons } from './icons'
import { installInkEditorStyles } from './styles'
import { PAPER_COLORS, PAPER_KINDS, PEN_NAMES, TAPE_PATTERNS, paletteOf, toolKey, type DrawPen } from './tools'
import { pushRecent } from './palette'
import { clamp } from './util'
import InkToolbar from './InkToolbar.vue'
import InkPopover from './InkPopover.vue'
import InkSelectionMenu from './InkSelectionMenu.vue'
import InkColorPanel from './InkColorPanel.vue'
import InkFontStrip from './InkFontStrip.vue'
import InkSizeControls from './InkSizeControls.vue'
import type { InkFontId } from '../types'

const props = defineProps<{
  modelValue: InkDoc
  pageKey?: string
  resolveImage: InkImageResolver
  storeImage: InkImageStore
  title?: string
}>()
const emit = defineEmits<{
  'update:modelValue': [doc: InkDoc]
  close: []
  link: [target: { page?: string; url?: string }]
}>()

installInkEditorStyles()

const root = ref<HTMLElement | null>(null)
const stage = ref<HTMLElement | null>(null)
const sheet = ref<HTMLElement | null>(null)
const baseCanvas = ref<HTMLCanvasElement | null>(null)
const liveCanvas = ref<HTMLCanvasElement | null>(null)
const textarea = ref<HTMLTextAreaElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)

/** 打开着的小菜单：哪一个、挂在哪个按钮下面 */
const pop = ref<{ name: string; rect: DOMRect; anchor: HTMLElement } | null>(null)

const ctl = markRaw(
  new EditorController(props.modelValue, {
    emit: (doc) => emit('update:modelValue', doc),
    close: () => emit('close'),
    focusText,
    blurText: () => textarea.value?.blur(),
    closePopups: () => {
      if (!pop.value) return false
      closePop()
      return true
    },
    syncTextBox,
    resolveImage: (src) => props.resolveImage(src),
    storeImage: (blob, info) => props.storeImage(blob, info),
    link: (target) => emit('link', target)
  })
)
const ui = ctl.ui
const settings = ctl.settings

/* ---------- 窄屏 ---------- */

const narrow = ref(false)
let narrowQuery: MediaQueryList | null = null
const onNarrow = () => (narrow.value = !!narrowQuery?.matches)

/* ---------- 文字框 ---------- */

const textHeight = ref(0)

/** 文字框在画板上的位置（跟着缩放走） */
const textBox = computed(() => {
  const t = ui.text
  // 没在写字时不用跟着视图变（拖动、缩放页面的每一帧都不用重新渲染这里）
  if (!t) return null
  void ui.viewTick
  const v = ctl.view
  return { left: t.x * v.zoom + v.x, top: t.y * v.zoom + v.y, width: t.width * v.zoom, fontSize: t.fontSize * v.zoom }
})

function textStyleOf(b: { left: number; top: number; width: number; fontSize: number } | null, color: string, height: number, font?: string) {
  if (!b) return {}
  return {
    left: `${b.left}px`,
    top: `${b.top}px`,
    width: `${b.width}px`,
    height: `${Math.max(height, b.fontSize * TEXT_LINE_HEIGHT)}px`,
    fontSize: `${b.fontSize}px`,
    lineHeight: String(TEXT_LINE_HEIGHT),
    fontFamily: fontStackOf(font),
    color
  }
}

const textStyle = computed(() => textStyleOf(textBox.value, ui.text?.color ?? '#000', textHeight.value, ui.text?.font))
const frameStyle = computed(() => {
  const b = textBox.value
  if (!b) return {}
  const h = Math.max(textHeight.value, b.fontSize * TEXT_LINE_HEIGHT)
  return { left: `${b.left - 6}px`, top: `${b.top - 6}px`, width: `${b.width + 12}px`, height: `${h + 12}px` }
})

/** 文字框的高度跟着内容变 */
function fitTextHeight() {
  const el = textarea.value
  if (!el || !ui.text) return
  el.style.height = '0px'
  textHeight.value = el.scrollHeight
  el.style.height = `${Math.max(el.scrollHeight, (textBox.value?.fontSize ?? 16) * TEXT_LINE_HEIGHT)}px`
}

watch(
  () => [textBox.value?.width, textBox.value?.fontSize, ui.text?.text, ui.text?.font],
  () => nextTick(fitTextHeight)
)
// 换了字体：字体下载好以后行宽变了，再量一次高度
watch(
  () => ui.fontLoading,
  (v, old) => {
    if (old && !v) nextTick(fitTextHeight)
  }
)

/** 正在写的文字框上面浮着的字体、字号（上面放不下就放在下面） */
const textPanelEl = ref<HTMLElement | null>(null)
const textPanelH = ref(150)
const textPanelStyle = computed(() => {
  const b = textBox.value
  if (!b) return {}
  const h = Math.max(textHeight.value, b.fontSize * TEXT_LINE_HEIGHT)
  const ph = textPanelH.value
  const w = Math.min(ctl.stageW - 16, 380)
  let top = b.top - ph - 54
  if (top < 8) top = b.top + h + 18
  top = clamp(top, 8, Math.max(8, ctl.stageH - ctl.bottomInset - ph - 8))
  const left = clamp(b.left, 8, Math.max(8, ctl.stageW - w - 8))
  return { left: `${left}px`, top: `${top}px`, maxWidth: `${w}px` }
})
watch(
  () => !!ui.text,
  async (on) => {
    if (!on) return
    await nextTick()
    if (textPanelEl.value) textPanelH.value = textPanelEl.value.offsetHeight
  }
)

/**
 * 开始编辑文字框。iPad 上要在点按的那个事件里同步调 focus() 才会弹出键盘，
 * 所以这里不等 Vue 重新渲染，直接把位置、内容写到 textarea 上再聚焦
 */
function focusText() {
  const el = textarea.value
  const t = ui.text
  if (!el || !t) return
  const v = ctl.view
  const b = { left: t.x * v.zoom + v.x, top: t.y * v.zoom + v.y, width: t.width * v.zoom, fontSize: t.fontSize * v.zoom }
  Object.assign(el.style, textStyleOf(b, t.color, 0, t.font))
  el.classList.remove('is-idle')
  el.value = t.text
  el.focus({ preventScroll: true })
  const end = el.value.length
  el.setSelectionRange(end, end)
  nextTick(fitTextHeight)
}

function onTextInput(e: Event) {
  if (ui.text) ui.text.text = (e.target as HTMLTextAreaElement).value
}

/** 语音输入往文字框里接了新的字：textarea 的内容、光标、高度跟着变（光标放到最后，接着打接着说都在末尾） */
function syncTextBox() {
  const el = textarea.value
  const t = ui.text
  if (!el || !t) return
  el.value = t.text
  const end = el.value.length
  el.setSelectionRange(end, end)
  nextTick(fitTextHeight)
}

function onTextBlur() {
  // 拖动文字框的把手时也会短暂失去焦点（电脑上），拖完会再聚焦
  if (textDrag) return
  ctl.commitText()
}

/** 拖文字框的把手：move 挪位置，width 改宽度 */
let textDrag: { kind: 'move' | 'width'; id: number; sx: number; sy: number; x0: number; y0: number; w0: number } | null = null

function onHandleDown(kind: 'move' | 'width', e: PointerEvent) {
  const t = ui.text
  if (!t) return
  e.preventDefault()
  e.stopPropagation()
  ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  textDrag = { kind, id: e.pointerId, sx: e.clientX, sy: e.clientY, x0: t.x, y0: t.y, w0: t.width }
}

function onHandleMove(e: PointerEvent) {
  const d = textDrag
  const t = ui.text
  if (!d || !t || e.pointerId !== d.id) return
  const z = ctl.view.zoom
  const dx = (e.clientX - d.sx) / z
  const dy = (e.clientY - d.sy) / z
  const doc = ctl.doc
  if (d.kind === 'move') {
    t.x = clamp(d.x0 + dx, 0, Math.max(0, doc.width - t.width))
    t.y = clamp(d.y0 + dy, 0, Math.max(0, doc.height - t.fontSize))
  } else t.width = clamp(d.w0 + dx, Math.min(60, doc.width), doc.width - t.x)
}

function onHandleUp(e: PointerEvent) {
  if (!textDrag || e.pointerId !== textDrag.id) return
  textDrag = null
  textarea.value?.focus({ preventScroll: true })
}

/* ---------- 能点的区域 ---------- */

/** 页面单位的方框 → 画板上的位置（跟着缩放、拖动走） */
function screenBoxStyle(r: { x: number; y: number; width: number; height: number }) {
  const b = ctl.toScreenRect(r)
  return { left: `${b.x}px`, top: `${b.y}px`, width: `${b.width}px`, height: `${b.height}px` }
}

/** 打开了「显示可点的区域」时画虚线框的那些 */
const linkBoxes = computed(() => {
  if (!ui.showLinks || !ui.linkCount) return []
  void ui.viewTick
  return (ctl.doc.links ?? []).filter((l) => l.width > 0 && l.height > 0).map(screenBoxStyle)
})
const flashStyle = computed(() => {
  if (!ui.flash) return {}
  void ui.viewTick
  return screenBoxStyle(ui.flash)
})

/* ---------- 粘贴菜单 ---------- */

const pasteStyle = computed(() => {
  const p = ui.paste
  if (!p) return {}
  return { left: `${clamp(p.sx - 40, 8, ctl.stageW - 96)}px`, top: `${clamp(p.sy - 60, 8, ctl.stageH - 56)}px` }
})

/* ---------- 小菜单 ---------- */

function openPopover(name: string, anchor: HTMLElement) {
  if (pop.value?.name === name) return closePop()
  pop.value = { name, rect: anchor.getBoundingClientRect(), anchor }
}

function closePop(restoreFocus = true) {
  const p = pop.value
  pop.value = null
  if (restoreFocus && p && root.value?.contains(document.activeElement)) p.anchor.focus({ preventScroll: true })
}

/* ---------- 颜色、字体的小菜单 ---------- */

const colorKey = computed(() => toolKey(settings))
const colorRows = computed(() => {
  void ui.paper.color
  const k = colorKey.value
  return k && k !== 'eraser' ? paletteOf(k, ctl.darkPaper) : []
})

function pickColor(color: string, custom: boolean) {
  const k = colorKey.value
  if (!k) return
  settings.memory[k].color = color
  if (custom) settings.recentColors = pushRecent(settings.recentColors, color)
  if (k === 'text' && ui.text) ui.text.color = color
  closePop()
}

function pickFont(font: InkFontId) {
  ctl.setFont(font)
  closePop(false)
}

function pickPen(pen: DrawPen) {
  settings.pen = pen
  closePop()
}

/**
 * 在编辑器里任何地方按下：点在小菜单外面就关掉它（点在纸上只是关菜单，不会画出一笔）；
 * 正在写字时点了顶栏、宿主的按钮，先把文字存好
 */
function onRootPointerDown(e: PointerEvent) {
  const target = e.target as HTMLElement | null
  if (!target) return
  if (pop.value && !target.closest('.ink-pop') && !target.closest('[data-ink-pop-anchor]')) {
    closePop(false)
    if (stage.value?.contains(target)) {
      e.stopPropagation()
      e.preventDefault()
      return
    }
  }
  if (ui.text && !target.closest('[data-ink-keep-text]') && !stage.value?.contains(target) && !target.closest('.ink-text-ui')) {
    ctl.commitText()
    textarea.value?.blur()
  }
}

/* ---------- 图片 ---------- */

function pickImage() {
  ctl.commitText()
  fileInput.value?.click()
}

function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) ctl.insertImage(file)
}

/* ---------- 宿主换页、换内容 ---------- */

// 换页时宿主会同时换 modelValue 和 pageKey：放在一个 watch 里一起看，
// 先换页（清掉撤销记录、重新放进屏幕），不会先把新的一页当成「宿主改了这一页」处理
watch(
  () => [props.pageKey, props.modelValue] as const,
  ([key, doc], [oldKey]) => {
    if (key !== oldKey) {
      closePop(false)
      ctl.switchPage(doc)
    } else if (!ctl.isCurrent(doc)) ctl.external(doc)
  }
)

/* ---------- 键盘：Tab 只在编辑器里转 ---------- */

const TABBABLE = 'button:not([disabled]), [href], input:not([tabindex="-1"]), select, textarea:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'

/** 编辑器盖住了整个网页：Tab 走到最后一个按钮再按就回到第一个，不会跑到下面看不见的网页里 */
function trapTab(e: KeyboardEvent) {
  const el = root.value
  if (e.key !== 'Tab' || !el) return
  const list = [...el.querySelectorAll<HTMLElement>(TABBABLE)].filter((n) => n.getClientRects().length > 0)
  if (!list.length) return
  const first = list[0]
  const last = list[list.length - 1]
  const active = document.activeElement
  if (!active || !el.contains(active) || active === el) {
    e.preventDefault()
    ;(e.shiftKey ? last : first).focus()
  } else if (e.shiftKey && active === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && active === last) {
    e.preventDefault()
    first.focus()
  }
}

/* ---------- 软键盘挡住文字框 ---------- */

/** iPad、手机上弹出软键盘时，画板下面被盖住一块：记下来，正在写的文字框往上挪到看得见的地方 */
function onViewport() {
  const vv = window.visualViewport
  if (!vv) return
  ctl.measurePos()
  const visibleBottom = vv.offsetTop + vv.height
  ctl.setBottomInset(ui.text ? ctl.stageTop + ctl.stageH - visibleBottom : 0)
  if (ui.text) ctl.ensureTextVisible(Math.max(textHeight.value, (textBox.value?.fontSize ?? 16) * TEXT_LINE_HEIGHT))
}

watch(
  () => !!ui.text,
  (editing) => {
    if (!editing) ctl.setBottomInset(0)
    else nextTick(onViewport)
  }
)
watch(textHeight, () => {
  if (ui.text && ctl.bottomInset) onViewport()
})

/* ---------- 打开、关掉 ---------- */

let detachInput: (() => void) | null = null
let resizeObserver: ResizeObserver | null = null
let prevFocus: HTMLElement | null = null
const saved = { htmlOverflow: '', htmlOverscroll: '', bodyOverflow: '', viewport: null as string | null }

/**
 * 编辑器开着时改一下 <meta name="viewport">，关掉时改回去：
 * - maximum-scale=1：iPad、iPhone 上的 Safari 点进字号小于 16 像素的输入框时会自动把整个网页放大，放大了就缩不回来；
 *   加上它就不自动放大了（用手指缩放网页不受影响，编辑器也自己处理缩放）
 * - viewport-fit=cover：编辑器铺到刘海、底部横条下面，样式里用 safe-area-inset 让开它们
 */
function lockViewportZoom() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  if (!meta) return
  const content = meta.getAttribute('content') ?? ''
  saved.viewport = content
  const extra = [/maximum-scale/.test(content) ? '' : 'maximum-scale=1', /viewport-fit/.test(content) ? '' : 'viewport-fit=cover'].filter(Boolean)
  if (extra.length) meta.setAttribute('content', [content, ...extra].filter(Boolean).join(', '))
}

function unlockViewportZoom() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  if (meta && saved.viewport !== null) meta.setAttribute('content', saved.viewport)
  saved.viewport = null
}
const onKey = (e: KeyboardEvent) => {
  // 宿主自己盖在编辑器上面的弹窗（例如发布）里按的键，编辑器不管，Tab 也不拉回来
  const t = e.target as Node | null
  const outside = !!t && t !== document.body && t !== document.documentElement && !root.value?.contains(t)
  if (outside) return
  trapTab(e)
  onKeyDown(ctl, e, root.value)
}
// Safari 自己的双指缩放（缩放整个网页）：编辑器开着时不要
const stopGesture = (e: Event) => e.preventDefault()
const onWindowResize = () => ctl.onResize()

onMounted(() => {
  inkEditing.value = true
  // 焦点放进编辑器（键盘操作的人按 Tab 就是顶栏的按钮），关掉时还给原来的地方
  prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  root.value?.focus({ preventScroll: true })
  const html = document.documentElement
  saved.htmlOverflow = html.style.overflow
  saved.htmlOverscroll = html.style.overscrollBehavior
  saved.bodyOverflow = document.body.style.overflow
  html.style.overflow = 'hidden'
  html.style.overscrollBehavior = 'none'
  document.body.style.overflow = 'hidden'
  lockViewportZoom()

  narrowQuery = window.matchMedia('(max-width: 699px)')
  onNarrow()
  narrowQuery.addEventListener?.('change', onNarrow)

  ctl.mount(stage.value!, sheet.value!, baseCanvas.value!, liveCanvas.value!)
  detachInput = attachInput(ctl, stage.value!)
  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('orientationchange', onWindowResize)
  document.addEventListener('gesturestart', stopGesture, { passive: false } as AddEventListenerOptions)
  document.addEventListener('gesturechange', stopGesture, { passive: false } as AddEventListenerOptions)
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => ctl.onResize())
    resizeObserver.observe(stage.value!)
  }
  window.visualViewport?.addEventListener('resize', onViewport)
  window.visualViewport?.addEventListener('scroll', onViewport)
  if (typeof localStorage !== 'undefined' && localStorage.getItem('ink-debug')) (window as unknown as { __ink: unknown }).__ink = ctl
})

/**
 * 宿主要关掉编辑器之前（例如按了返回键，要判断画没画东西）先调一下：
 * 正在输入的文字框、没画完的一笔马上存进这一页（发出 update:modelValue），宿主拿到的就是最新的内容
 */
function flush() {
  ctl.commitText()
  ctl.finishOp()
}
defineExpose({ flush })

onBeforeUnmount(() => {
  // 宿主没点「完成」就直接关掉了编辑器（例如换了网页）：没写完的文字、没画完的一笔也存下来
  ctl.commitText()
  ctl.finishOp()
  inkEditing.value = false
  window.visualViewport?.removeEventListener('resize', onViewport)
  window.visualViewport?.removeEventListener('scroll', onViewport)
  if (prevFocus?.isConnected) prevFocus.focus({ preventScroll: true })
  const html = document.documentElement
  html.style.overflow = saved.htmlOverflow
  html.style.overscrollBehavior = saved.htmlOverscroll
  document.body.style.overflow = saved.bodyOverflow
  unlockViewportZoom()
  narrowQuery?.removeEventListener?.('change', onNarrow)
  detachInput?.()
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('orientationchange', onWindowResize)
  document.removeEventListener('gesturestart', stopGesture)
  document.removeEventListener('gesturechange', stopGesture)
  resizeObserver?.disconnect()
  ctl.destroy()
})
</script>

<template>
  <div
    ref="root"
    class="ink-editor"
    :class="{ 'is-narrow': narrow }"
    role="dialog"
    aria-modal="true"
    tabindex="-1"
    :aria-label="title ? `手写编辑器：${title}` : '手写编辑器'"
    @pointerdown.capture="onRootPointerDown"
  >
    <InkToolbar :ctl="ctl" :title="title" :narrow="narrow" :pop="pop?.name ?? null" @done="ctl.requestClose()" @pick-image="pickImage" @popover="openPopover">
      <template v-if="$slots['bar-end']" #bar-end><slot name="bar-end" /></template>
    </InkToolbar>

    <div class="ink-stage-wrap">
      <div ref="stage" class="ink-stage" :class="`is-${settings.tool}`">
        <div ref="sheet" class="ink-sheet" />
        <canvas ref="baseCanvas" class="ink-base" aria-hidden="true" />
        <canvas ref="liveCanvas" class="ink-live" aria-hidden="true" />
      </div>

      <div class="ink-overlay">
        <!-- 能点的区域：打开「显示可点的区域」时的虚线框，点中时闪一下（都不挡手指） -->
        <div v-for="(st, i) in linkBoxes" :key="`l${i}`" class="ink-link-box" :style="st" aria-hidden="true" />
        <div v-if="ui.flash" :key="`f${ui.flash.n}`" class="ink-link-flash" :style="flashStyle" aria-hidden="true" />
        <!-- 正在编辑的文字框：虚线框、挪位置的把手、改宽度的把手 -->
        <div v-if="ui.text" class="ink-text-frame ink-text-ui" :style="frameStyle">
          <button
            type="button"
            class="ink-text-move"
            title="拖动文字框"
            aria-label="拖动文字框"
            @pointerdown="onHandleDown('move', $event)"
            @pointermove="onHandleMove"
            @pointerup="onHandleUp"
            @pointercancel="onHandleUp"
            @mousedown.prevent
          >
            <component :is="icons.move" :size="16" aria-hidden="true" />
          </button>
          <span
            class="ink-text-width"
            title="拖动改宽度"
            aria-hidden="true"
            @pointerdown="onHandleDown('width', $event)"
            @pointermove="onHandleMove"
            @pointerup="onHandleUp"
            @pointercancel="onHandleUp"
            @mousedown.prevent
          />
        </div>
        <textarea
          ref="textarea"
          class="ink-text ink-text-ui"
          :class="{ 'is-idle': !ui.text }"
          :style="textStyle"
          :tabindex="ui.text ? 0 : -1"
          :aria-hidden="!ui.text"
          aria-label="文字框内容"
          rows="1"
          spellcheck="false"
          autocomplete="off"
          @input="onTextInput"
          @blur="onTextBlur"
        />

        <InkSelectionMenu v-if="ui.sel && !ui.sel.dragging" :ctl="ctl" />

        <!-- 正在写的文字框：字体、字号 -->
        <div v-if="ui.text" ref="textPanelEl" class="ink-menu ink-text-panel ink-text-ui" role="group" aria-label="文字的字体和字号" data-ink-keep-text :style="textPanelStyle">
          <InkSizeControls :ctl="ctl" kind="text" />
        </div>

        <div v-if="ui.paste" class="ink-menu" :style="pasteStyle">
          <button type="button" class="ink-btn ink-btn--menu" title="粘贴到这里" @click="ctl.paste(ui.paste)">
            <component :is="icons.paste" :size="18" aria-hidden="true" />
            <span>粘贴</span>
          </button>
        </div>
      </div>
    </div>

    <InkPopover v-if="pop?.name === 'pen'" :anchor="pop.rect" label="换笔">
      <div class="ink-pop__title">换笔</div>
      <div class="ink-pop__list" role="radiogroup" aria-label="笔">
        <button
          v-for="(name, pen) in PEN_NAMES"
          :key="pen"
          type="button"
          class="ink-btn ink-btn--row"
          role="radio"
          :aria-checked="settings.pen === pen"
          :title="name"
          @click="pickPen(pen as DrawPen)"
        >
          <component :is="icons[pen as DrawPen]" :size="20" aria-hidden="true" />
          <span>{{ name }}</span>
        </button>
      </div>
    </InkPopover>

    <InkPopover v-else-if="pop?.name === 'tape'" :anchor="pop.rect" label="胶带花纹">
      <div class="ink-pop__title">胶带花纹</div>
      <div class="ink-pop__grid" role="radiogroup" aria-label="胶带花纹">
        <button
          v-for="p in TAPE_PATTERNS"
          :key="p.id"
          type="button"
          class="ink-opt"
          role="radio"
          :aria-checked="settings.tapePattern === p.id"
          :title="`胶带花纹：${p.name}`"
          @click="(settings.tapePattern = p.id), closePop()"
        >
          <span class="ink-tape-thumb" :class="`is-${p.id}`" :style="{ background: settings.memory.tape.color }" />
          <span>{{ p.name }}</span>
        </button>
      </div>
    </InkPopover>

    <InkPopover v-else-if="pop?.name === 'color'" :anchor="pop.rect" label="更多颜色" keep-focus>
      <div class="ink-pop__title">颜色</div>
      <InkColorPanel :rows="colorRows" :current="colorKey ? settings.memory[colorKey].color : ''" :recent="settings.recentColors" @pick="pickColor" />
    </InkPopover>

    <InkPopover v-else-if="pop?.name === 'font'" :anchor="pop.rect" label="字体" keep-focus>
      <div class="ink-pop__title">字体（新的文字框用它；正在写的文字框也换成它）</div>
      <InkFontStrip :current="ui.text?.font ?? settings.font" :loading="ui.fontLoading" @pick="pickFont" />
    </InkPopover>

    <InkPopover v-else-if="pop?.name === 'paper'" :anchor="pop.rect" label="纸的样式和颜色">
      <div class="ink-pop__title">纸的样式</div>
      <div class="ink-pop__grid" role="radiogroup" aria-label="纸的样式">
        <button
          v-for="k in PAPER_KINDS"
          :key="k.id"
          type="button"
          class="ink-opt"
          role="radio"
          :aria-checked="ui.paper.kind === k.id"
          :title="`${k.name}的纸`"
          @click="ctl.setPaper({ kind: k.id })"
        >
          <span class="ink-paper-thumb" :class="[`is-${k.id}`, { 'is-dark': ctl.darkPaper }]" :style="{ backgroundColor: ui.paper.color }" />
          <span>{{ k.name }}</span>
        </button>
      </div>
      <div class="ink-pop__title">纸的颜色</div>
      <div class="ink-pop__grid is-5" role="radiogroup" aria-label="纸的颜色">
        <button
          v-for="c in PAPER_COLORS"
          :key="c.color"
          type="button"
          class="ink-opt"
          role="radio"
          :aria-checked="ui.paper.color === c.color"
          :title="`纸的颜色：${c.name}`"
          @click="ctl.setPaper({ color: c.color })"
        >
          <span class="ink-swatch__dot is-paper" :style="{ background: c.color }" />
          <span>{{ c.name }}</span>
        </button>
      </div>
      <template v-if="ui.paper.image || ui.linkCount">
        <div class="ink-pop__title">导入的页面</div>
        <div class="ink-pop__list">
          <button v-if="ui.paper.image" type="button" class="ink-btn ink-btn--row" title="去掉背景图，只留纸" @click="ctl.removeBackground(), closePop()">
            <component :is="icons.eraser" :size="18" aria-hidden="true" />
            <span>去掉背景图</span>
          </button>
          <button
            v-if="ui.linkCount"
            type="button"
            class="ink-btn ink-btn--row"
            role="switch"
            :aria-checked="ui.showLinks"
            title="用虚线框标出手指点一下能跳转的地方"
            @click="ui.showLinks = !ui.showLinks"
          >
            <span class="ink-switch" :class="{ 'is-on': ui.showLinks }" aria-hidden="true" />
            <span>显示可点的区域</span>
          </button>
        </div>
      </template>
    </InkPopover>

    <div class="ink-toast" :class="{ 'is-shown': !!ui.toast }" role="status" aria-live="polite">{{ ui.toast }}</div>
    <input ref="fileInput" class="ink-file" type="file" accept="image/*" tabindex="-1" aria-hidden="true" @change="onFile" />
  </div>
</template>
