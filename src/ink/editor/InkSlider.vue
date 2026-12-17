<script setup lang="ts">
/*
 * 滑块：左右拖改一个数（图片的宽、文字的字号），两边是减、加按钮，右边显示现在的值。
 * 自己用 div 和 pointer 事件做的：按下时不抢焦点（正在写字时拖它，键盘不会收起来），手指、笔、鼠标都能拖。
 * 拖的时候不停发 input（画面跟着变），松手发 end（宿主这时记一步撤销）；按加减、按键盘方向键是一下一步。
 */
import { computed, ref } from 'vue'
import { icons } from './icons'

const props = defineProps<{
  value: number
  min: number
  max: number
  /** 加减按钮、方向键一下改多少 */
  step: number
  label: string
  /** 右边显示的文字，例如 48% */
  text: string
}>()
const emit = defineEmits<{
  start: []
  input: [value: number]
  end: []
}>()

const track = ref<HTMLElement | null>(null)
let drag: number | null = null

const frac = computed(() => Math.min(1, Math.max(0, (props.value - props.min) / (props.max - props.min || 1))))

function valueAt(clientX: number): number {
  const r = track.value?.getBoundingClientRect()
  if (!r || !r.width) return props.value
  const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
  return Math.round(props.min + f * (props.max - props.min))
}

function onDown(e: PointerEvent) {
  e.preventDefault()
  e.stopPropagation()
  ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  drag = e.pointerId
  emit('start')
  emit('input', valueAt(e.clientX))
}

function onMove(e: PointerEvent) {
  if (drag !== e.pointerId) return
  emit('input', valueAt(e.clientX))
}

function onUp(e: PointerEvent) {
  if (drag !== e.pointerId) return
  drag = null
  emit('end')
}

function nudge(d: number) {
  const v = Math.min(props.max, Math.max(props.min, props.value + d))
  if (v === props.value) return
  emit('start')
  emit('input', v)
  emit('end')
}

function onKey(e: KeyboardEvent) {
  const map: Record<string, number> = {
    ArrowLeft: -props.step,
    ArrowDown: -props.step,
    ArrowRight: props.step,
    ArrowUp: props.step,
    PageDown: -props.step * 5,
    PageUp: props.step * 5
  }
  if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault()
    e.stopPropagation()
    nudge((e.key === 'Home' ? props.min : props.max) - props.value)
    return
  }
  const d = map[e.key]
  if (d === undefined) return
  e.preventDefault()
  e.stopPropagation()
  nudge(d)
}
</script>

<template>
  <div class="ink-slider" data-ink-keep-text>
    <button type="button" class="ink-btn ink-slider__step" :aria-label="`${label}：小一点`" :title="`${label}：小一点`" @pointerdown.prevent @mousedown.prevent @click="nudge(-step)">
      <component :is="icons.minus" :size="18" aria-hidden="true" />
    </button>
    <div
      ref="track"
      class="ink-slider__track"
      role="slider"
      tabindex="0"
      :aria-label="label"
      :aria-valuemin="min"
      :aria-valuemax="max"
      :aria-valuenow="Math.round(value)"
      :aria-valuetext="text"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @mousedown.prevent
      @keydown="onKey"
    >
      <span class="ink-slider__rail" aria-hidden="true">
        <span class="ink-slider__fill" :style="{ width: `${frac * 100}%` }" />
      </span>
      <span class="ink-slider__thumb" :style="{ left: `${frac * 100}%` }" aria-hidden="true" />
    </div>
    <button type="button" class="ink-btn ink-slider__step" :aria-label="`${label}：大一点`" :title="`${label}：大一点`" @pointerdown.prevent @mousedown.prevent @click="nudge(step)">
      <component :is="icons.plus" :size="18" aria-hidden="true" />
    </button>
    <span class="ink-slider__value" aria-hidden="true">{{ text }}</span>
  </div>
</template>
