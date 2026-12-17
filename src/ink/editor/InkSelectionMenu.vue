<script setup lang="ts">
/*
 * 选中东西以后，框上面浮着的小菜单：换颜色、复制、粘贴、删除、取消选择。
 * 只选中一张图片时多几排调大小的按钮（小、中、大、铺满宽度，滑块，旋转 90°……）；
 * 选中的是文字框时多字体、字号（InkSizeControls）。
 * 放在选中框上面，上面放不下就放到下面，再放不下就放在框里面靠上。
 */
import { computed, nextTick, ref, watch } from 'vue'
import type { EditorController } from './controller'
import { icons } from './icons'
import { pushRecent } from './palette'
import { clipboardCount } from './selection'
import { selectionPalette } from './tools'
import InkColorPanel from './InkColorPanel.vue'
import InkSizeControls from './InkSizeControls.vue'

const props = defineProps<{ ctl: EditorController }>()
const ui = props.ctl.ui
const settings = props.ctl.settings

const el = ref<HTMLElement | null>(null)
const size = ref({ w: 320, h: 52 })
const colors = ref(false)

const rows = computed(() => {
  const p = ui.sel?.palette
  void ui.paper.color
  return p ? selectionPalette(p, props.ctl.darkPaper) : []
})

/** 选中的东西都是同一个颜色时，打勾的那个 */
const current = computed(() => {
  void ui.sel
  const list = props.ctl.selectedItems().filter((it) => it.type !== 'image') as { color: string }[]
  const c = list[0]?.color
  return c && list.every((it) => it.color === c) ? c : undefined
})

const sizeKind = computed(() => (ui.sel?.single?.type ?? null) as 'image' | 'text' | null)

let lastStyle: Record<string, string> = {}
const style = computed(() => {
  void ui.viewTick
  const sel = ui.sel
  if (!sel) return {}
  // 拖滑块的时候菜单不动
  if (ui.live && lastStyle.left) return lastStyle
  const r = sel.rect
  const { w, h } = size.value
  const W = props.ctl.stageW
  const H = props.ctl.stageH
  let top = r.y - h - 12
  if (top < 8) top = r.y + r.height + 12
  if (top + h > H - 8) top = Math.max(8, Math.min(r.y + 8, H - h - 8))
  const left = Math.max(8, Math.min(W - w - 8, r.x + r.width / 2 - w / 2))
  lastStyle = { left: `${left}px`, top: `${top}px` }
  return lastStyle
})

async function measure() {
  await nextTick()
  if (el.value) size.value = { w: el.value.offsetWidth, h: el.value.offsetHeight }
}

watch(
  () => [ui.sel?.count, ui.sel?.single?.type, ui.sel?.single && 'stretched' in ui.sel.single ? ui.sel.single.stretched : 0, ui.sel?.single && 'rotation' in ui.sel.single ? !!ui.sel.single.rotation : 0, colors.value, clipboardCount.value],
  () => measure(),
  { immediate: true }
)
// 选中别的东西时收起颜色
watch(
  () => ui.sel,
  (v, old) => {
    if (!v || !old) colors.value = false
  }
)

function recolor(color: string, custom: boolean) {
  if (custom) settings.recentColors = pushRecent(settings.recentColors, color)
  props.ctl.recolorSelection(color)
  colors.value = false
}
</script>

<template>
  <div ref="el" class="ink-menu ink-selmenu" role="toolbar" :aria-label="`选中了 ${ui.sel?.count ?? 0} 样东西`" :style="style">
    <InkColorPanel v-if="colors" :rows="rows" :current="current" :recent="settings.recentColors" @pick="recolor" />
    <InkSizeControls v-else-if="sizeKind" :ctl="ctl" :kind="sizeKind" />
    <div class="ink-menu__row">
      <button
        v-if="ui.sel?.palette"
        type="button"
        class="ink-btn ink-btn--menu"
        :aria-expanded="colors"
        title="换颜色"
        @click="colors = !colors"
      >
        <component :is="icons.palette" :size="18" aria-hidden="true" />
        <span>换颜色</span>
      </button>
      <button type="button" class="ink-btn ink-btn--menu" title="复制（Ctrl+C）" @click="ctl.copySelection()">
        <component :is="icons.copy" :size="18" aria-hidden="true" />
        <span>复制</span>
      </button>
      <button v-if="clipboardCount" type="button" class="ink-btn ink-btn--menu" title="粘贴（Ctrl+V）" @click="ctl.paste(null)">
        <component :is="icons.paste" :size="18" aria-hidden="true" />
        <span>粘贴</span>
      </button>
      <button type="button" class="ink-btn ink-btn--menu ink-btn--danger" title="删除（Delete）" @click="ctl.deleteSelection()">
        <component :is="icons.trash" :size="18" aria-hidden="true" />
        <span>删除</span>
      </button>
      <button type="button" class="ink-btn ink-btn--menu" title="取消选择（Esc）" @click="ctl.deselect()">
        <component :is="icons.deselect" :size="18" aria-hidden="true" />
        <span>取消选择</span>
      </button>
    </div>
  </div>
</template>
