<script setup lang="ts">
/*
 * 自己调颜色：上面一块方的（横着是鲜艳程度，竖着是亮暗），下面一条色相，再下面能直接输入 #rrggbb。
 * 全是自己画的 div 和 pointer 事件，手指、Apple Pencil、鼠标都能拖（iPad 上 <input type=color> 不好用）。
 * 调好了点「用这个颜色」才算数（发 pick），拖的过程中只是预览。
 */
import { computed, ref, watch } from 'vue'
import { hexToHsl, hslToHex, normalizeHex } from './palette'

const props = defineProps<{
  /** 打开时从哪个颜色开始调 */
  start: string
}>()
const emit = defineEmits<{ pick: [color: string] }>()

const init = hexToHsl(normalizeHex(props.start) ?? '#e0357c')
const h = ref(init.h)
const s = ref(init.s)
const l = ref(init.l)
const hexText = ref(hslToHex(h.value, s.value, l.value))
const hexBad = ref(false)

const color = computed(() => hslToHex(h.value, s.value, l.value))
watch(color, (c) => {
  hexText.value = c
  hexBad.value = false
})

const squareBg = computed(() => ({
  // 中间一行（亮度一半）从灰到最鲜艳的颜色，往上混白、往下混黑：正好就是 HSL 的样子
  background: `linear-gradient(to bottom, #fff 0%, rgba(255,255,255,0) 50%, rgba(0,0,0,0) 50%, #000 100%), linear-gradient(to right, hsl(${h.value}, 0%, 50%), hsl(${h.value}, 100%, 50%))`
}))

type Area = 'sl' | 'hue'
let drag: { id: number; area: Area; el: HTMLElement } | null = null

function update(area: Area, el: HTMLElement, e: PointerEvent) {
  const r = el.getBoundingClientRect()
  const fx = Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1)))
  const fy = Math.min(1, Math.max(0, (e.clientY - r.top) / (r.height || 1)))
  if (area === 'hue') h.value = Math.min(359.9, fx * 360)
  else {
    s.value = fx
    l.value = 1 - fy
  }
}

function onDown(area: Area, e: PointerEvent) {
  e.preventDefault()
  e.stopPropagation()
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture?.(e.pointerId)
  drag = { id: e.pointerId, area, el }
  update(area, el, e)
}

function onMove(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return
  update(drag.area, drag.el, e)
}

function onUp(e: PointerEvent) {
  if (drag?.id === e.pointerId) drag = null
}

/** 方向键微调（键盘操作的人） */
function onKey(area: Area, e: KeyboardEvent) {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key]
  if (!d) return
  e.preventDefault()
  e.stopPropagation()
  if (area === 'hue') h.value = (h.value + d[0] * 5 + d[1] * 5 + 360) % 360
  else {
    s.value = Math.min(1, Math.max(0, s.value + d[0] * 0.05))
    l.value = Math.min(1, Math.max(0, l.value + d[1] * 0.05))
  }
}

function onHex() {
  const c = normalizeHex(hexText.value)
  hexBad.value = !c
  if (!c) return
  const v = hexToHsl(c)
  h.value = v.h
  s.value = v.s
  l.value = v.l
  hexText.value = c
}

function use() {
  onHex()
  if (!hexBad.value) emit('pick', color.value)
}
</script>

<template>
  <div class="ink-picker">
    <div
      class="ink-picker__sl"
      :style="squareBg"
      role="slider"
      tabindex="0"
      aria-label="鲜艳程度和亮暗（左右：鲜艳程度，上下：亮暗）"
      :aria-valuetext="color"
      @pointerdown="onDown('sl', $event)"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @mousedown.prevent
      @keydown="onKey('sl', $event)"
    >
      <span class="ink-picker__knob" :style="{ left: `${s * 100}%`, top: `${(1 - l) * 100}%`, background: color }" aria-hidden="true" />
    </div>
    <div
      class="ink-picker__hue"
      role="slider"
      tabindex="0"
      aria-label="色相"
      aria-valuemin="0"
      aria-valuemax="360"
      :aria-valuenow="Math.round(h)"
      @pointerdown="onDown('hue', $event)"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @mousedown.prevent
      @keydown="onKey('hue', $event)"
    >
      <span class="ink-picker__knob is-hue" :style="{ left: `${(h / 360) * 100}%`, background: `hsl(${h}, 100%, 50%)` }" aria-hidden="true" />
    </div>
    <div class="ink-picker__row">
      <span class="ink-picker__preview" :style="{ background: color }" aria-hidden="true" />
      <input
        v-model="hexText"
        class="ink-picker__hex"
        :class="{ 'is-bad': hexBad }"
        type="text"
        inputmode="text"
        autocapitalize="off"
        autocomplete="off"
        spellcheck="false"
        maxlength="7"
        aria-label="颜色代码，例如 #ee90b1"
        @change="onHex"
        @keydown.enter.prevent="use"
      />
      <button type="button" class="ink-btn ink-btn--label ink-picker__use" @pointerdown.prevent @mousedown.prevent @click="use">用这个颜色</button>
    </div>
  </div>
</template>
