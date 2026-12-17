<script setup lang="ts">
/*
 * 书架上的一本笔记本：布面书脊、贴着标签纸的封面、一根松紧带，右边和下面露出一沓纸。
 * 鼠标移上去（或用键盘选中）时封面微微翻开一点，露出里面的横线纸；不想要动画的设备上只抬起来，不翻开。
 * 从博客里的 NotebookCover.vue 搬过来的，去掉了「还没发布」这些博客才有的状态。
 */
import { computed } from 'vue'
import { showDate } from '@/lib/notebook'
import type { Notebook } from '@/store/types'

const props = defineProps<{ notebook: Notebook; count?: number }>()

const href = computed(() => `#/n/${props.notebook.slug}`)
const shape = computed(() => (props.notebook.size === 'a4-portrait' ? 'is-portrait' : 'is-landscape'))
const style = computed(() => ({ '--cover': props.notebook.cover.color }))
const updated = computed(() => showDate(props.notebook.updated || props.notebook.created))
const count = computed(() => props.count ?? props.notebook.pageOrder.length)
const label = computed(() => {
  const parts = [props.notebook.title, `${count.value} 页`]
  if (updated.value) parts.push(`${updated.value}更新`)
  if (props.notebook.example) parts.push('示例')
  return parts.join('，')
})
</script>

<template>
  <a class="nbc" :class="[shape, `is-${notebook.cover.style}`]" :href="href" :aria-label="label" :style="style">
    <span class="nbc__book" aria-hidden="true">
      <span class="nbc__paper" />
      <span class="nbc__cover">
        <span class="nbc__label">
          <span class="nbc__title">{{ notebook.title }}</span>
        </span>
        <span class="nbc__band" />
      </span>
      <span v-if="notebook.example" class="nbc__sticker">示例</span>
    </span>
    <span class="nbc__info">
      <span class="nbc__name">{{ notebook.title }}</span>
      <span class="nbc__meta">
        <span>{{ count }} 页</span>
        <template v-if="updated">
          <span aria-hidden="true">·</span>
          <time :datetime="new Date(notebook.updated || notebook.created).toISOString()">{{ updated }}</time>
        </template>
      </span>
    </span>
  </a>
</template>

<style scoped>
.nbc {
  --label: #fffdf8;
  --label-text: #4a2a3b;
  --sheet: #fffefc;
  --sheet-line: rgba(70, 90, 120, 0.16);
  --spine: color-mix(in srgb, var(--cover) 72%, #3b1830);
  --book-shadow: 0 1px 2px rgba(110, 40, 70, 0.14), 0 10px 22px rgba(140, 50, 90, 0.16);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  height: 100%;
  color: var(--blog-text);
  border-radius: 12px;
}
.dark .nbc {
  --label: #f4ebe6;
  --sheet: #efe6e2;
  --book-shadow: 0 1px 3px rgba(10, 2, 6, 0.5), 0 12px 26px rgba(10, 2, 6, 0.4);
}

/* 书竖着站在架子上：封面高矮不一时下沿对齐 */
.nbc__book {
  position: relative;
  display: block;
  width: 100%;
  margin-top: auto;
  perspective: 900px;
}
.nbc.is-portrait .nbc__book {
  aspect-ratio: 0.74;
}
.nbc.is-landscape .nbc__book {
  aspect-ratio: 1.36;
}

/* 封面后面的一沓纸：右边和下面露出几层纸边 */
.nbc__paper {
  position: absolute;
  inset: 3px 0 0 6px;
  border-radius: 3px 8px 8px 3px;
  background:
    repeating-linear-gradient(180deg, transparent 0 13px, var(--sheet-line) 13px 14px) 0 22px / 100% calc(100% - 30px) no-repeat,
    var(--sheet);
  box-shadow:
    2px 2px 0 -1px var(--sheet),
    2px 2px 0 0 rgba(120, 80, 100, 0.18),
    4px 4px 0 -1px var(--sheet),
    4px 4px 0 0 rgba(120, 80, 100, 0.16),
    var(--book-shadow);
}

.nbc__cover {
  position: absolute;
  inset: 0 5px 5px 0;
  display: block;
  overflow: hidden;
  border-radius: 4px 10px 10px 4px;
  background-color: var(--cover);
  /* 左边是布面书脊（深一点，带一道缝线），整个封面从左上到右下有一点点光泽 */
  background-image:
    linear-gradient(90deg, var(--spine) 0 11%, rgba(255, 255, 255, 0.32) 11% calc(11% + 1.5px), transparent calc(11% + 1.5px)),
    repeating-linear-gradient(180deg, rgba(255, 255, 255, 0.55) 0 5px, transparent 5px 10px),
    linear-gradient(125deg, rgba(255, 255, 255, 0.26), rgba(255, 255, 255, 0) 42%, rgba(0, 0, 0, 0.05)),
    var(--pattern, none);
  background-size: 100% 100%, 1.5px 100%, 100% 100%, var(--pattern-size, auto);
  background-position: 0 0, 7.2% 0, 0 0, 0 0;
  background-repeat: no-repeat, no-repeat, no-repeat, repeat;
  box-shadow: inset 0 0 0 1px rgba(60, 20, 40, 0.08), var(--book-shadow);
  transform-origin: left center;
  transition: transform 0.55s var(--blog-ease), box-shadow 0.55s var(--blog-ease);
}
.dark .nbc__cover {
  filter: brightness(0.9) saturate(0.95);
}

/* 封面花纹 */
.nbc.is-plain {
  --pattern: repeating-linear-gradient(0deg, rgba(255, 255, 255, 0.07) 0 1px, transparent 1px 3px);
}
.nbc.is-dots {
  --pattern: radial-gradient(circle, rgba(255, 255, 255, 0.62) 0 2.6px, transparent 3px),
    radial-gradient(circle, rgba(255, 255, 255, 0.62) 0 2.6px, transparent 3px);
  --pattern-size: 18px 18px;
}
.nbc.is-dots .nbc__cover {
  background-size: 100% 100%, 1.5px 100%, 100% 100%, 18px 18px, 18px 18px;
  background-position: 0 0, 7.2% 0, 0 0, 0 0, 9px 9px;
  background-repeat: no-repeat, no-repeat, no-repeat, repeat, repeat;
}
.nbc.is-stripes {
  --pattern: repeating-linear-gradient(135deg, rgba(255, 255, 255, 0.3) 0 7px, transparent 7px 15px);
}
.nbc.is-gingham {
  --pattern: linear-gradient(90deg, rgba(255, 255, 255, 0.34) 50%, transparent 0), linear-gradient(rgba(255, 255, 255, 0.34) 50%, transparent 0);
  --pattern-size: 18px 18px;
}
.nbc.is-gingham .nbc__cover {
  background-size: 100% 100%, 1.5px 100%, 100% 100%, 18px 18px, 18px 18px;
  background-repeat: no-repeat, no-repeat, no-repeat, repeat, repeat;
  background-position: 0 0, 7.2% 0, 0 0, 0 0, 0 0;
}
.nbc.is-sakura {
  --pattern: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='44' height='44' viewBox='0 0 44 44'%3E%3Cg fill='%23fff' fill-opacity='.62'%3E%3Cg transform='translate(11 11)'%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2'/%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2' transform='rotate(72)'/%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2' transform='rotate(144)'/%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2' transform='rotate(216)'/%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2' transform='rotate(288)'/%3E%3C/g%3E%3Cg transform='translate(33 31) scale(.7) rotate(30)'%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2'/%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2' transform='rotate(72)'/%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2' transform='rotate(144)'/%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2' transform='rotate(216)'/%3E%3Cellipse rx='2.6' ry='4.4' cy='-4.2' transform='rotate(288)'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E");
  --pattern-size: 44px 44px;
}

/* 标签纸 */
.nbc__label {
  position: absolute;
  top: 17%;
  left: 22%;
  right: 12%;
  display: grid;
  place-items: center;
  min-height: 24%;
  padding: 8px 10px;
  border-radius: 6px;
  background:
    linear-gradient(var(--label), var(--label)) padding-box,
    repeating-linear-gradient(90deg, color-mix(in srgb, var(--cover) 70%, #fff) 0 4px, transparent 4px 7px) border-box;
  border: 1.5px dashed transparent;
  box-shadow: 0 1px 2px rgba(80, 30, 50, 0.16);
}
.nbc.is-landscape .nbc__label {
  top: 22%;
  left: 24%;
  right: 16%;
  min-height: 34%;
}
.nbc__title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-family: var(--blog-font-display);
  font-size: 15px;
  line-height: 1.4;
  letter-spacing: 0.04em;
  text-align: center;
  color: var(--label-text);
  overflow-wrap: anywhere;
}

/* 松紧带 */
.nbc__band {
  position: absolute;
  top: 0;
  bottom: 0;
  right: 13%;
  width: 7px;
  background: linear-gradient(90deg, rgba(0, 0, 0, 0.12), rgba(255, 255, 255, 0.16) 45%, rgba(0, 0, 0, 0.1)), color-mix(in srgb, var(--cover) 45%, #4a1f36);
  box-shadow: 1px 0 2px rgba(40, 10, 25, 0.2);
}

/* 示例贴纸 */
.nbc__sticker {
  position: absolute;
  top: -8px;
  right: -2px;
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  background: #fff7d6;
  color: #8a5a12;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  box-shadow: 0 2px 6px rgba(120, 70, 20, 0.22);
  transform: rotate(12deg);
}

.nbc__info {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  max-width: 100%;
  text-align: center;
}
.nbc__name {
  max-width: 100%;
  overflow: hidden;
  font-family: var(--blog-font-display);
  font-size: 16px;
  line-height: 1.45;
  letter-spacing: 0.03em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nbc__meta {
  display: flex;
  gap: 6px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--blog-text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 鼠标移上去、用键盘选中：抬起来，封面翻开一点 */
.nbc:focus-visible {
  outline: 2px solid var(--blog-accent);
  outline-offset: 4px;
}
.nbc:hover .nbc__name {
  color: var(--blog-accent);
}
@media (prefers-reduced-motion: no-preference) {
  .nbc__book {
    transition: transform 0.45s var(--blog-ease);
  }
  .nbc:hover .nbc__book,
  .nbc:focus-visible .nbc__book {
    transform: translateY(-4px);
  }
  .nbc:hover .nbc__cover,
  .nbc:focus-visible .nbc__cover {
    transform: rotateY(-24deg);
    box-shadow: inset 0 0 0 1px rgba(60, 20, 40, 0.08), 10px 12px 24px rgba(120, 40, 80, 0.22);
  }
}
@media (prefers-reduced-motion: reduce) {
  .nbc__cover {
    transition: none;
  }
}
</style>
