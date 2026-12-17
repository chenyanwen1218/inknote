<script setup lang="ts">
/*
 * 一整块选颜色的地方：颜色表的一两排、最近自己调的颜色、最后是「+」自己调（InkColorPicker）。
 * 顶栏的「更多颜色」小菜单、选中东西以后的「换颜色」都用它。
 * 选了一个颜色发 pick；自己调的颜色 custom 是 true（宿主把它记进最近调的颜色）。
 */
import { ref } from 'vue'
import type { Swatch } from './palette'
import InkColorPicker from './InkColorPicker.vue'

const props = defineProps<{
  rows: Swatch[][]
  /** 现在的颜色（打勾）；选中的东西颜色不一样时不写 */
  current?: string
  recent: string[]
  /** 一打开就显示自己调颜色的那块 */
  pickerOpen?: boolean
}>()
const emit = defineEmits<{ pick: [color: string, custom: boolean] }>()

const ROW_NAMES = ['鲜艳', '柔和']
const picker = ref(!!props.pickerOpen)

const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase()
</script>

<template>
  <div class="ink-colors" data-ink-keep-text>
    <div v-for="(row, i) in rows" :key="i" class="ink-colors__row" role="radiogroup" :aria-label="rows.length > 1 ? `${ROW_NAMES[i] ?? ''}的颜色` : '颜色'">
      <button
        v-for="sw in row"
        :key="sw.color"
        type="button"
        class="ink-swatch"
        role="radio"
        :aria-checked="same(current, sw.color)"
        :aria-label="sw.name"
        :title="sw.name"
        @pointerdown.prevent
        @mousedown.prevent
        @click="emit('pick', sw.color, false)"
      >
        <span class="ink-swatch__dot" :style="{ background: sw.color }" />
      </button>
    </div>
    <div class="ink-colors__row" role="radiogroup" aria-label="自己调的颜色">
      <button
        v-for="c in recent"
        :key="c"
        type="button"
        class="ink-swatch"
        role="radio"
        :aria-checked="same(current, c)"
        :aria-label="`自己调的颜色 ${c}`"
        :title="c"
        @pointerdown.prevent
        @mousedown.prevent
        @click="emit('pick', c, true)"
      >
        <span class="ink-swatch__dot" :style="{ background: c }" />
      </button>
      <button
        type="button"
        class="ink-swatch ink-swatch--add"
        :aria-expanded="picker"
        aria-label="自己调颜色"
        title="自己调颜色"
        @pointerdown.prevent
        @mousedown.prevent
        @click="picker = !picker"
      >
        <span class="ink-swatch__dot is-rainbow"><span aria-hidden="true">+</span></span>
      </button>
      <span v-if="!recent.length && !picker" class="ink-colors__hint">自己调颜色</span>
    </div>
    <InkColorPicker v-if="picker" :start="current || rows[0]?.[1]?.color || '#e0357c'" @pick="(c) => emit('pick', c, true)" />
  </div>
</template>
