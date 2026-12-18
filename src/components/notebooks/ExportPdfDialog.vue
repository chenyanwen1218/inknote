<script setup lang="ts">
/*
 * 「导出 PDF」弹窗：勾上要导出的页（默认全选，同一本下次打开还是上次勾的），按笔记本里的顺序
 * 连同背景图、笔迹做成一个 PDF，页签的链接也带上（指向没选中的页的丢掉），
 * 在别的笔记软件里还能点着跳页。做好以后下载成 <名字>.pdf；iPad 上的 Safari 如果忽略了 download，就在新标签页里打开。
 * 从博客里的 ExportPdfDialog.vue 搬过来的：页直接从本机存储里拿，没有草稿这一步。
 * 选了哪几页记在 localStorage（lib/export-pick.ts），只影响下次打开弹窗时默认勾谁。
 */
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import FileDown from 'lucide-vue-next/dist/esm/icons/file-down.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import CircleCheck from 'lucide-vue-next/dist/esm/icons/circle-check.js'
import Check from 'lucide-vue-next/dist/esm/icons/check.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import PageThumb from './PageThumb.vue'
import { pdfFileName } from '@/lib/notebook'
import { EXPORT_WIDTH_OPTIONS, prefs } from '@/lib/prefs'
import {
  SLOW_PICK_COUNT,
  estimateExportMb,
  estimateMbPerPage,
  initialPick,
  isWrittenPage,
  loadExportPick,
  parsePickInput,
  saveExportPick
} from '@/lib/export-pick'
import { errorText, resolveImage } from '@/store/state'
import type { Notebook, PageRecord } from '@/store/types'

const props = defineProps<{ notebook: Notebook; pages: PageRecord[] }>()
const emit = defineEmits<{ close: [] }>()
const widthName = useId()

type Phase = 'ready' | 'working' | 'done' | 'error'
const phase = ref<Phase>('ready')
const message = ref('')
const done = ref(0)
const total = ref(0)
let abort: AbortController | null = null
/** 做好的 PDF 的临时地址；没下载下来时可以再点一次 */
let url = ''
const name = computed(() => pdfFileName(props.notebook.title))

const working = computed(() => phase.value === 'working')
const percent = computed(() => (total.value ? Math.round((done.value / total.value) * 100) : 0))
const status = computed(() => `正在画第 ${Math.min(total.value, done.value + 1)} 页，共 ${total.value} 页…`)

/* ---------- 选哪几页 ---------- */

const pageIds = props.pages.map((p) => p.id)
/** 打开时先按上次记下的勾好：没存过就全选，新加的页默认不选 */
const start = initialPick(pageIds, loadExportPick(props.notebook.id))
const picked = ref<Set<string>>(start.picked)
/** 还没勾上的新页有几页（都勾上了提示就消失） */
const freshLeft = computed(() => start.fresh.filter((id) => !picked.value.has(id)).length)

/** 每页位图多宽（像素）：一开始用设置里的（lib/prefs.ts 的 exportWidth），在这里改只影响这一次导出 */
const width = ref(prefs.exportWidth)
const perPageText = computed(() => {
  const mb = estimateMbPerPage(width.value)
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${mb.toFixed(2)} MB`
})

/** 勾着的页，按笔记本里的顺序 */
const pickedPages = computed(() => props.pages.filter((p) => picked.value.has(p.id)))
const pickedCount = computed(() => pickedPages.value.length)
const estimateText = computed(() => {
  const mb = estimateExportMb(pickedCount.value, width.value)
  if (!mb) return ''
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
})
const slowHint = computed(() => pickedCount.value > SLOW_PICK_COUNT)

function toggle(id: string) {
  const next = new Set(picked.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  picked.value = next
}

function selectAll() {
  picked.value = new Set(pageIds)
}

/** 只选写过的页；一页都没写时就什么都不选（下面会显示「已选 0 页」） */
function selectWritten() {
  picked.value = new Set(props.pages.filter((p) => isWrittenPage(p.doc)).map((p) => p.id))
}

function selectNone() {
  picked.value = new Set()
}

/* 范围输入：3-7、3,5,8，回车或点「选这几页」就换成写的这些页 */
const rangeText = ref('')
const rangeError = ref('')
function applyRange() {
  const { pages: nums, error } = parsePickInput(rangeText.value, props.pages.length)
  rangeError.value = error
  if (error) return
  picked.value = new Set(nums.map((n) => props.pages[n - 1].id))
}

// 关掉弹窗时把这次的选择记下来（导出完关、直接关都算）
onBeforeUnmount(() => {
  saveExportPick(props.notebook.id, { seen: pageIds, picked: [...picked.value] })
})

/* ---------- 导出 ---------- */

function download() {
  if (!url) return
  const a = document.createElement('a')
  if ('download' in a) {
    a.href = url
    a.download = name.value
    a.rel = 'noopener'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
  } else {
    window.open(url, '_blank', 'noopener')
  }
}

async function run() {
  const pages = pickedPages.value
  if (working.value || !pages.length) return
  phase.value = 'working'
  done.value = 0
  total.value = pages.length
  abort = new AbortController()
  const signal = abort.signal
  try {
    // 写 PDF 的代码不小，点「导出 PDF」时才下载
    const { exportPdf } = await import('@/ink/pdf/export')
    const blob = await exportPdf(
      pages.map((p) => ({ id: p.id, doc: p.doc })),
      resolveImage,
      {
        title: props.notebook.title,
        includeBackground: true,
        imageWidth: width.value,
        signal,
        onProgress: (d, t) => {
          done.value = d
          total.value = t
        }
      }
    )
    if (signal.aborted) throw new DOMException('取消了', 'AbortError')
    if (url) URL.revokeObjectURL(url)
    url = URL.createObjectURL(blob)
    download()
    message.value = `做好了「${name.value}」（${pages.length} 页，${(blob.size / 1024 / 1024).toFixed(1)} MB）。没看到下载的话，点「再下载一次」。`
    phase.value = 'done'
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') {
      phase.value = 'ready'
      return
    }
    message.value = errorText(e)
    phase.value = 'error'
  } finally {
    abort = null
  }
}

function cancel() {
  abort?.abort()
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (!working.value) return
  e.preventDefault()
  e.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  abort?.abort()
  // 下载、分享面板可能还在读它，过一会儿再收回
  const u = url
  if (u) setTimeout(() => URL.revokeObjectURL(u), 60_000)
})
</script>

<template>
  <UiDialog title="导出 PDF" :width="560" :busy="working" @close="emit('close')">
    <template v-if="phase === 'ready' || phase === 'error'">
      <p class="ui-text">
        勾上要导出的页，按笔记本里的顺序做成一个 PDF（「{{ name }}」）：写的字、PDF 背景都在上面，页签点一下还能跳页。
      </p>

      <div class="pick">
        <div class="pick__row">
          <span id="pick-label" class="pick__label">要导出哪些页</span>
          <div class="pick__quick" role="group" aria-labelledby="pick-label">
            <button type="button" class="pick-btn" @click="selectAll">全选</button>
            <button type="button" class="pick-btn" @click="selectWritten">只选写的</button>
            <button type="button" class="pick-btn" @click="selectNone">取消全选</button>
          </div>
        </div>

        <div class="pick__range">
          <input
            v-model="rangeText"
            class="ui-input pick__input"
            type="text"
            placeholder="也可以写页码，比如 3-7 或 3,5,8"
            aria-label="按页码选页，比如 3-7 或 3,5,8"
            :aria-invalid="rangeError ? 'true' : undefined"
            @keydown.enter.prevent="applyRange"
          />
          <button type="button" class="pick-btn pick__apply" @click="applyRange">选这几页</button>
        </div>
        <p v-if="rangeError" class="ui-error pick__msg" role="alert">{{ rangeError }}</p>

        <div class="pick__grid" role="group" aria-labelledby="pick-label">
          <button
            v-for="(p, i) in pages"
            :key="p.id"
            type="button"
            role="checkbox"
            class="pick-cell"
            :class="{ 'is-on': picked.has(p.id) }"
            :aria-checked="picked.has(p.id)"
            :aria-label="`第 ${i + 1} 页`"
            @click="toggle(p.id)"
          >
            <span class="pick-cell__img" :style="{ aspectRatio: `${p.doc.width} / ${p.doc.height}` }">
              <PageThumb :page="p" />
            </span>
            <span class="pick-cell__n" aria-hidden="true">{{ i + 1 }}</span>
            <Check v-if="picked.has(p.id)" class="pick-cell__check" :size="12" aria-hidden="true" />
          </button>
        </div>

        <p class="pick__stat" role="status">
          已选 {{ pickedCount }} 页<template v-if="estimateText">，预计大约 {{ estimateText }}</template>
          <span class="pick__dim">（按每页约 {{ perPageText }} 估的，仅供参考）</span>
        </p>
        <p v-if="freshLeft" class="pick__note">有 {{ freshLeft }} 页新页没选上，要导出的话点一下它的缩略图。</p>
        <p v-if="slowHint" class="pick__note">页多会慢，可以先导出一部分。</p>

        <fieldset class="pick__clarity" aria-describedby="pick-clarity-hint">
          <legend class="pick__label">清晰度</legend>
          <div class="pick__quick">
            <label v-for="o in EXPORT_WIDTH_OPTIONS" :key="o.value" class="pick-btn pick__opt" :class="{ 'is-on': width === o.value }">
              <input v-model="width" type="radio" :name="widthName" :value="o.value" class="sr-only" />
              <span>{{ o.label }}</span>
              <span class="sr-only">（每页位图宽 {{ o.value }} 像素）</span>
            </label>
          </div>
          <p id="pick-clarity-hint" class="pick__dim pick__clarity-hint">
            越清楚文件越大、导出越慢。默认用设置页里的那一档，在这里改只影响这一次。
          </p>
        </fieldset>
      </div>

      <p class="ui-note ui-gap">PDF 直接下载到这台设备，不会上传。页签会保留（指向没选中的页的会去掉）；背景图不在这台设备上的页，导出来只有纸的颜色。</p>
      <p v-if="phase === 'error'" class="ui-error ui-gap" role="alert">{{ message }}</p>
    </template>

    <div v-else-if="working" class="pdf-progress">
      <p class="ui-status" role="status">
        <LoaderCircle class="ui-spin" :size="16" aria-hidden="true" />
        <span>{{ status }}</span>
      </p>
      <div class="ui-progress" role="progressbar" aria-label="导出进度" :aria-valuenow="percent" :aria-valuemin="0" :aria-valuemax="100">
        <div class="ui-progress__bar" :style="{ width: `${Math.max(4, percent)}%` }" />
      </div>
    </div>

    <p v-else class="ui-status" role="status">
      <CircleCheck :size="18" aria-hidden="true" />
      <span>{{ message }}</span>
    </p>

    <template #footer>
      <button v-if="working" type="button" class="blog-btn is-ghost ui-btn" @click="cancel">取消导出</button>
      <template v-else-if="phase === 'done'">
        <button type="button" class="blog-btn is-ghost ui-btn" @click="download">
          <FileDown :size="16" aria-hidden="true" />
          <span>再下载一次</span>
        </button>
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="emit('close')">好的</button>
      </template>
      <template v-else>
        <button type="button" class="blog-btn is-ghost ui-btn" @click="emit('close')">{{ phase === 'error' ? '关闭' : '算了' }}</button>
        <button type="button" class="blog-btn ui-btn" data-autofocus :disabled="!pickedCount" @click="run">
          <FileDown :size="16" aria-hidden="true" />
          <span>{{ phase === 'error' ? '再试一次' : '导出' }}</span>
        </button>
      </template>
    </template>
  </UiDialog>
</template>

<style scoped>
.pdf-progress {
  display: grid;
  gap: 10px;
  padding: 6px 0 10px;
}

/* ---------- 选页 ---------- */
.pick {
  display: grid;
  gap: 10px;
  margin-top: 12px;
}
.pick__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}
.pick__label {
  font-size: 14px;
  font-weight: 600;
}
.pick__quick {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.pick-btn {
  min-width: 44px;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--blog-border);
  border-radius: 999px;
  background: var(--blog-card);
  font-size: 14px;
  color: var(--blog-text-2);
  cursor: pointer;
  transition: border-color 0.2s, color 0.2s;
}
.pick-btn:hover {
  border-color: var(--blog-accent);
  color: var(--blog-accent);
}
.pick-btn:focus-visible {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
.pick__range {
  display: flex;
  gap: 8px;
}
.pick__input {
  flex: 1;
  min-width: 0;
  min-height: 44px;
}
.pick__apply {
  flex: none;
}
.pick__msg {
  margin: 0;
}
.pick__grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  /* 两行多一点，露出一点边让人知道下面还有 */
  max-height: 238px;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding: 4px 2px;
  scrollbar-width: thin;
}
.pick-cell {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  min-width: 44px;
  min-height: 44px;
  padding: 5px 5px 3px;
  border: 2px solid transparent;
  border-radius: 10px;
  background: none;
  color: var(--blog-text-3);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.pick-cell__img {
  display: block;
  height: 76px;
  overflow: hidden;
  border-radius: 4px;
  box-shadow: 0 0 0 1px var(--blog-border);
  opacity: 0.45;
  transition: opacity 0.15s;
}
.pick-cell__n {
  font-size: 12px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
.pick-cell__check {
  position: absolute;
  top: 3px;
  right: 3px;
  padding: 2px;
  border-radius: 999px;
  background: var(--blog-accent);
  color: #fff;
  box-sizing: content-box;
}
.pick-cell.is-on {
  border-color: var(--blog-accent);
  background: var(--blog-accent-softer);
  color: var(--blog-accent);
}
.pick-cell.is-on .pick-cell__img {
  opacity: 1;
  box-shadow: 0 0 0 1px var(--blog-accent);
}
.pick-cell:focus-visible {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
.pick__stat {
  margin: 0;
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
.pick__dim {
  font-size: 13px;
  color: var(--blog-text-3);
}
.pick__note {
  margin: 0;
  font-size: 13px;
  color: var(--blog-accent);
}
.pick__clarity {
  display: grid;
  gap: 6px;
  margin: 4px 0 0;
  padding: 0;
  border: 0;
}
.pick__opt {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}
.pick__opt.is-on {
  border-color: var(--blog-accent);
  background: var(--blog-accent-soft);
  color: var(--blog-accent);
}
.pick__opt:has(input:focus-visible) {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
.pick__clarity-hint {
  margin: 0;
}

@media (prefers-reduced-motion: reduce) {
  .pick-btn,
  .pick-cell,
  .pick-cell__img {
    transition: none;
  }
}
</style>
