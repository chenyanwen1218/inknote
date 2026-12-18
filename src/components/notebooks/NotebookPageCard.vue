<script setup lang="ts">
/*
 * 一本笔记本里的一页：上面是这一页的样子（InkViewer：胶带点一下揭开，能放大看，页签点一下跳页），
 * 下面是「第 N 页」、背景图在不在，和这一页的工具（写这一页、选这一页、往前挪、往后挪、
 * 复制这一页 / 移到别的本、删掉这一页）。
 * 「选这一页」进入选多页模式（弹窗、操作条在 NotebookView 里），这时点这一页是选中 / 取消选中。
 *
 * 一本 100 页的笔记本要顺，这里做了三件事：
 * - 滚到附近才画（整个笔记本共用一个观察器，不是一页一个），同时最多画两页（lib/limiter.ts）；
 * - 画好以后滚远了（2400 像素以外）把 SVG 和位图收掉，滚回来再画——100 页都一直留着很占内存；
 * - 不在屏幕上的页浏览器不排版不画（content-visibility: auto），只按大概高度占位。
 */
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ArrowUp from 'lucide-vue-next/dist/esm/icons/arrow-up.js'
import ArrowDown from 'lucide-vue-next/dist/esm/icons/arrow-down.js'
import Copy from 'lucide-vue-next/dist/esm/icons/copy.js'
import FolderInput from 'lucide-vue-next/dist/esm/icons/folder-input.js'
import PenLine from 'lucide-vue-next/dist/esm/icons/pen-line.js'
import Trash2 from 'lucide-vue-next/dist/esm/icons/trash-2.js'
import HardDrive from 'lucide-vue-next/dist/esm/icons/hard-drive.js'
import ImageOff from 'lucide-vue-next/dist/esm/icons/image-off.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import Check from 'lucide-vue-next/dist/esm/icons/check.js'
import SquareCheck from 'lucide-vue-next/dist/esm/icons/square-check.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import { showDate } from '@/lib/notebook'
import { renderPageAssets } from '@/lib/page-assets'
import { createLimiter } from '@/lib/limiter'
import { watchFar } from '@/lib/near-screen'
import { backgroundHere, resolveImage } from '@/store/state'
import type { PageRecord } from '@/store/types'
import { cachedThumb, keepThumb } from './thumbs'
import '@/styles/ui.css'

// 看手写页的组件只在笔记本页面上用到，单独下载
const InkViewer = defineAsyncComponent(() => import('@/ink/viewer/InkViewer.vue'))

/** 整个笔记本页面共用：同时最多画两页（快速滚动时一次画太多页会把 iPad 卡住） */
const limitDraw = createLimiter(2)

const props = defineProps<{
  page: PageRecord
  n: number
  total: number
  /** 笔记本的名字（读屏软件念这一页时用） */
  notebookTitle: string
  /** 页 id → 第几页（页签上的说明用） */
  numbers: Record<string, number>
  /** 在选多页模式里 */
  selecting?: boolean
  /** 选多页模式里这一页选中了 */
  selected?: boolean
}>()
const emit = defineEmits<{
  write: []
  move: [dir: -1 | 1]
  /** 复制这一页（问复制到哪本，弹窗在 NotebookView 里） */
  copy: []
  /** 移到别的本（问移到哪本，弹窗在 NotebookView 里） */
  'move-to': []
  remove: []
  /** 「选这一页」：进入选多页模式并选中这一页 */
  select: []
  /** 选多页模式里点了这一页：选中 / 取消选中 */
  pick: []
  link: [target: { page?: string; url?: string }]
  'restore-background': []
}>()

const doc = computed(() => props.page.doc)
const ratio = computed(() => `${doc.value.width} / ${doc.value.height}`)
const wide = computed(() => doc.value.width > doc.value.height)
const alt = computed(() => `${props.notebookTitle} 第 ${props.n} 页（手写）`)
const updated = computed(() => showDate(props.page.updated))
const background = computed(() => doc.value.paper.image ?? '')
const backgroundState = computed(() => (background.value ? backgroundHere.value[background.value] : undefined))

/** 给 InkViewer 的能点的区域：跳页的写上「跳到第 N 页」，指向这本里没有的页的不要 */
const links = computed(() => {
  const list = doc.value.links
  if (!list?.length) return undefined
  const out = []
  for (const l of list) {
    const box = { x: l.x, y: l.y, width: l.width, height: l.height }
    if (l.page) {
      const n = props.numbers[l.page]
      if (n) out.push({ ...box, page: l.page, label: `跳到第 ${n} 页` })
    } else if (l.url) {
      out.push({ ...box, url: l.url, label: '打开链接' })
    }
  }
  return out.length ? out : undefined
})

/* ---------- 画这一页 ---------- */

const host = ref<HTMLElement | null>(null)
const svg = ref('')
const preview = ref('')
const error = ref('')
const drawing = ref(false)
let release: (() => void) | null = null
let started = false
let disposed = false
/** 收起来一次加一：还在排队 / 正在画的任务画完发现对不上，就把画出来的直接丢掉 */
let gen = 0

async function draw() {
  if (started || disposed) return
  started = true
  const my = gen
  drawing.value = true
  error.value = ''
  try {
    // 缩略图已经画过（第一次画这一页时顺手存的，或者目录里画的）就不用再画一遍
    const wantThumb = !cachedThumb(props.page)
    const assets = await limitDraw(() => (disposed || my !== gen ? null : renderPageAssets(doc.value, resolveImage, alt.value, wantThumb)))
    if (!assets) return
    if (disposed || my !== gen) {
      URL.revokeObjectURL(assets.thumb)
      assets.release()
      return
    }
    release = assets.release
    svg.value = assets.svg
    preview.value = assets.preview
    if (assets.thumb) keepThumb(props.page, assets.thumb)
  } catch {
    if (my === gen) error.value = '这一页没画出来，点「写这一页」还能打开。'
  } finally {
    if (my === gen) drawing.value = false
  }
}

/** 滚远了：把 SVG 和位图收掉（缩略图留着），滚回来再画 */
function tuckAway() {
  if (!started && !svg.value) return
  gen++
  release?.()
  release = null
  svg.value = ''
  preview.value = ''
  started = false
  drawing.value = false
  error.value = ''
}

// 这一页改过（写完关掉画板）：重新画一遍
watch(
  () => props.page.updated,
  () => {
    if (!started) return
    tuckAway()
    void draw()
  }
)

let stopFar: (() => void) | null = null
onMounted(() => {
  if (!host.value) return
  // 滚到离屏幕 2400 像素以内开始画（没画过的、收起来了的），比这更远就收起来
  stopFar = watchFar(host.value, (near) => {
    if (near) void draw()
    else tuckAway()
  })
})

onBeforeUnmount(() => {
  disposed = true
  stopFar?.()
  release?.()
})

/* ---------- 删这一页 ---------- */

const confirming = ref(false)
</script>

<template>
  <li
    :id="`page-${n}`"
    class="nb-page"
    :class="{ 'is-wide': wide, 'is-selecting': selecting, 'is-selected': selected }"
    :data-n="n"
    tabindex="-1"
    :aria-label="`第 ${n} 页`"
  >
    <div ref="host" class="nb-page__sheet" :style="{ aspectRatio: ratio }">
      <InkViewer v-if="svg && preview" :svg="svg" :preview="preview" :width="doc.width" :height="doc.height" :alt="alt" :links="links" @link="emit('link', $event)" />
      <p v-else class="nb-page__wait">
        <LoaderCircle v-if="drawing" class="ui-spin" :size="20" aria-hidden="true" />
        <span>{{ error || (drawing ? '正在画这一页…' : '') }}</span>
      </p>
      <!-- 选多页模式：整页盖一层，点一下选中 / 取消选中（这时胶带、页签不响应） -->
      <button v-if="selecting" type="button" class="nb-page__pick" :aria-pressed="selected ? 'true' : 'false'" :aria-label="selected ? `取消选第 ${n} 页` : `选第 ${n} 页`" @click="emit('pick')">
        <span class="nb-page__check" :class="{ 'is-on': selected }" aria-hidden="true">
          <Check v-if="selected" :size="16" />
        </span>
      </button>
    </div>

    <div class="nb-page__foot">
      <span class="nb-page__n">第 {{ n }} 页</span>
      <time v-if="updated" class="nb-page__date" :datetime="new Date(page.updated).toISOString()">{{ updated }}</time>
      <span v-if="background && backgroundState === true" class="nb-bgchip" title="这页的 PDF 背景只存在这台设备上，不会上传">
        <HardDrive :size="13" aria-hidden="true" />
        <span>背景在这台设备上</span>
      </span>
      <div v-if="background && backgroundState === false" class="nb-bgmiss" role="note">
        <ImageOff :size="15" aria-hidden="true" />
        <span>这页的背景只存在导入它的设备上</span>
        <button type="button" class="ui-link-btn" @click="emit('restore-background')">重新导入 PDF 补上背景</button>
      </div>

      <div v-if="!selecting" class="nb-tools">
        <button type="button" class="blog-btn ui-btn nb-tools__write" @click="emit('write')">
          <PenLine :size="16" aria-hidden="true" />
          <span>写这一页</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn nb-tools__act" :aria-label="`选第 ${n} 页，可以一次处理多页`" @click="emit('select')">
          <SquareCheck :size="16" aria-hidden="true" />
          <span>选这一页</span>
        </button>
        <button type="button" class="ui-icon-btn" :disabled="n <= 1" :aria-label="`把第 ${n} 页往前挪`" title="往前挪" @click="emit('move', -1)">
          <ArrowUp :size="18" aria-hidden="true" />
        </button>
        <button type="button" class="ui-icon-btn" :disabled="n >= total" :aria-label="`把第 ${n} 页往后挪`" title="往后挪" @click="emit('move', 1)">
          <ArrowDown :size="18" aria-hidden="true" />
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn nb-tools__act" :aria-label="`复制第 ${n} 页到别的笔记本`" @click="emit('copy')">
          <Copy :size="16" aria-hidden="true" />
          <span>复制这一页</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn nb-tools__act" :aria-label="`把第 ${n} 页移到别的笔记本`" @click="emit('move-to')">
          <FolderInput :size="16" aria-hidden="true" />
          <span>移到别的本</span>
        </button>
        <button type="button" class="ui-icon-btn is-danger" :aria-label="`删掉第 ${n} 页`" title="删掉这一页" @click="confirming = true">
          <Trash2 :size="18" aria-hidden="true" />
        </button>
      </div>
    </div>

    <UiDialog v-if="confirming" :title="`删掉第 ${n} 页`" @close="confirming = false">
      <p class="ui-text">确定删掉第 {{ n }} 页吗？这一页上写的东西也会一起没了，删掉以后找不回来。</p>
      <template #footer>
        <button type="button" class="blog-btn is-ghost ui-btn" data-autofocus @click="confirming = false">算了</button>
        <button type="button" class="blog-btn ui-btn ui-btn--danger" @click="((confirming = false), emit('remove'))">
          <Trash2 :size="16" aria-hidden="true" />
          <span>删掉这一页</span>
        </button>
      </template>
    </UiDialog>
  </li>
</template>

<style scoped>
.nb-page {
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  scroll-margin-top: calc(var(--blog-nav-h) + 16px);
  /* 不在屏幕上的页浏览器不排版不画，按大概高度占位（画过一次以后记住实际高度）；跳转、找一页照样准 */
  content-visibility: auto;
  contain-intrinsic-size: auto 1120px;
}
.nb-page.is-wide {
  max-width: 100%;
  contain-intrinsic-size: auto 620px;
}
.nb-page:focus {
  outline: none;
}
.nb-page:focus-visible .nb-page__sheet {
  outline: 2px solid var(--blog-accent);
  outline-offset: 4px;
}
.nb-page__sheet {
  /* 只定宽度，别的（显示方式、怎么占位置）交给 InkViewer 自己 */
  --ink-width: 100%;
  position: relative;
  overflow: hidden;
  border-radius: 6px;
  background: #fffefc;
  box-shadow: 0 0 0 1px var(--blog-border), 0 2px 6px var(--blog-shadow-color), 0 12px 28px var(--blog-shadow-color);
}
.nb-page__sheet > :deep(*) {
  width: 100%;
}
.nb-page__wait {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin: 0;
  font-size: 14px;
  color: #9a8590;
}

/* ---------- 选多页模式 ---------- */
.nb-page__pick {
  position: absolute;
  inset: 0;
  z-index: 2;
  border-radius: 6px;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}
.nb-page__pick:hover {
  background: color-mix(in srgb, var(--blog-accent) 5%, transparent);
}
.nb-page__pick:focus-visible {
  outline: 2px solid var(--blog-accent);
  outline-offset: -2px;
}
/* 左上角的勾：没选是空心圈，选了是实心勾 */
.nb-page__check {
  position: absolute;
  top: 10px;
  left: 10px;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 2px solid var(--blog-border-strong);
  border-radius: 50%;
  background: var(--blog-card);
  color: transparent;
  box-shadow: 0 1px 4px var(--blog-shadow-color);
  transition: background-color 0.15s, border-color 0.15s, color 0.15s;
}
.nb-page__check.is-on {
  border-color: var(--blog-accent);
  background: var(--blog-accent);
  color: var(--blog-on-accent);
}
/* 选中：一圈明显的粉色框 */
.nb-page.is-selected .nb-page__sheet {
  box-shadow: 0 0 0 3px var(--blog-accent), 0 12px 28px var(--blog-shadow-color);
}
.nb-page.is-selected .nb-page__n {
  color: var(--blog-accent);
}

.nb-page__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  min-height: 44px;
  padding: 8px 4px 0;
  font-size: 13px;
  color: var(--blog-text-3);
}
.nb-page__n {
  font-family: var(--blog-font-display);
  font-size: 15px;
  letter-spacing: 0.04em;
  color: var(--blog-text-2);
}
.nb-page__date {
  font-variant-numeric: tabular-nums;
}
.nb-bgchip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 9px;
  border-radius: 999px;
  background: var(--blog-accent-softer);
  color: var(--blog-text-3);
  font-size: 12px;
  line-height: 1.7;
}
.nb-bgmiss {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 2px 4px 2px 10px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ui-danger) 9%, transparent);
  color: var(--ui-danger);
  font-size: 12.5px;
  line-height: 1.7;
}
.nb-bgmiss .ui-link-btn {
  min-height: 32px;
  font-size: 13px;
  color: var(--ui-danger);
}
.nb-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px 2px;
  margin-left: auto;
}
.nb-tools__write {
  min-height: 40px;
  padding: 0 14px;
  font-size: 13px;
}
.nb-tools__act {
  min-height: 44px;
  padding: 0 12px;
  font-size: 13px;
}

@media (max-width: 560px) {
  .nb-tools {
    width: 100%;
    justify-content: flex-end;
    margin-left: 0;
  }
  .nb-page__check {
    top: 8px;
    left: 8px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nb-page__check {
    transition: none;
  }
}
</style>
