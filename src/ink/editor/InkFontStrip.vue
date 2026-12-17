<script setup lang="ts">
/*
 * 选字体：一排 6 个按钮（手机上左右滑），每个按钮上的「字」用它自己的字体写，下面是名字，现在用的那个高亮。
 * 按钮上那个字要用网页字体显示：第一次显示时把各套字体的 CSS 写进页面，浏览器只下载「字」这一个字所在的那一小块。
 * 正在下载的字体按钮上写「正在下载字体…」（不挡着别的操作）。
 */
import { onMounted } from 'vue'
import type { InkFontId } from '../types'
import { INK_FONTS } from '../core/font-table'
import { ensureFont } from '../fonts'

defineProps<{
  current: InkFontId
  loading: InkFontId | null
}>()
const emit = defineEmits<{ pick: [font: InkFontId] }>()

const SAMPLE = '字'

onMounted(() => {
  for (const f of INK_FONTS) if (f.family) void ensureFont(f.id)
})
</script>

<template>
  <div class="ink-fonts" role="radiogroup" aria-label="字体" data-ink-keep-text>
    <button
      v-for="f in INK_FONTS"
      :key="f.id"
      type="button"
      class="ink-font"
      role="radio"
      :aria-checked="current === f.id"
      :aria-busy="loading === f.id"
      :aria-label="`字体：${f.name}，${f.hint}`"
      :title="f.hint"
      @pointerdown.prevent
      @mousedown.prevent
      @click="emit('pick', f.id)"
    >
      <span class="ink-font__sample" :style="{ fontFamily: f.stack }" aria-hidden="true">{{ SAMPLE }}</span>
      <span class="ink-font__name">{{ loading === f.id ? '正在下载字体…' : f.name }}</span>
    </button>
  </div>
</template>
