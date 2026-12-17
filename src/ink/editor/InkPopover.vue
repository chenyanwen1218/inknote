<script setup lang="ts">
/*
 * 顶栏按钮下面弹出的小菜单（换笔、胶带花纹、纸）。
 * 放在按钮正下方，靠近屏幕边缘时往里挪（里面的东西变大了，例如打开了自己调颜色，再挪一次）；
 * 打开时把焦点放到第一个按钮上，按 Esc 或者点别处关掉。
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps<{
  /** 按钮在屏幕上的位置 */
  anchor: DOMRect
  label: string
  /** 不把焦点挪进来（正在写文字框时打开，键盘不收起来） */
  keepFocus?: boolean
}>()

const el = ref<HTMLElement | null>(null)
const pos = ref({ left: props.anchor.left, top: props.anchor.bottom + 8 })

function place() {
  const box = el.value
  if (!box) return
  const w = box.offsetWidth
  const h = box.offsetHeight
  const vw = window.innerWidth
  const vh = window.innerHeight
  let left = props.anchor.left + props.anchor.width / 2 - w / 2
  left = Math.max(8, Math.min(vw - w - 8, left))
  let top = props.anchor.bottom + 8
  if (top + h > vh - 8) top = Math.max(8, props.anchor.top - h - 8)
  pos.value = { left, top }
}

let observer: ResizeObserver | null = null

onMounted(async () => {
  await nextTick()
  const box = el.value
  if (!box) return
  place()
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => place())
    observer.observe(box)
  }
  if (props.keepFocus) return
  // 焦点放在现在选中的那一项上（没有选中的就放在第一个按钮上）
  const target = box.querySelector<HTMLElement>('button[aria-checked="true"]') ?? box.querySelector<HTMLElement>('button')
  target?.focus({ preventScroll: true })
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="el" class="ink-pop" data-ink-keep-text role="dialog" :aria-label="label" :style="{ left: `${pos.left}px`, top: `${pos.top}px` }">
    <slot />
  </div>
</template>
