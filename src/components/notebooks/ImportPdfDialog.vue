<script setup lang="ts">
/*
 * 「导入 PDF」弹窗：选一个 PDF（iPad 上也能从「文件」App 里选），每一页变成这本最后面的一页新页，
 * PDF 页面当背景，页签（跳页的链接）留着。背景图只存在这台设备上，不会上传。
 * restore 为 true 时是「重新导入 PDF 补上背景」：只把这本里缺的背景图重新存进这台设备，别的什么都不改。
 * 从博客里的 ImportPdfDialog.vue 搬过来的，去掉草稿、发布，改成直接存进本机。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import FileUp from 'lucide-vue-next/dist/esm/icons/file-up.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import CircleCheck from 'lucide-vue-next/dist/esm/icons/circle-check.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import { backgroundSrc, PDF_MAX_PAGES, pdfFileProblem, planImport } from '@/lib/notebook'
import { backgroundsPersistent, hasBackground, putBackground } from '@/ink/pdf/backgrounds'
import { backgroundHere, checkBackgrounds, errorText, refreshPages } from '@/store/state'
import { store } from '@/store/db'
import type { Notebook, PageRecord } from '@/store/types'

const props = defineProps<{ notebook: Notebook; pages: PageRecord[]; restore?: boolean }>()
const emit = defineEmits<{ close: []; imported: [pageId: string] }>()

type Phase = 'pick' | 'working' | 'done' | 'error'
const phase = ref<Phase>('pick')
const message = ref('')
const fileName = ref('')
const done = ref(0)
const total = ref(0)
const step = ref<'read' | 'save'>('read')
const input = ref<HTMLInputElement | null>(null)
let abort: AbortController | null = null
let firstPage = ''
/** 浏览器存不了背景图（IndexedDB 打不开，只放在内存里） */
const notPersistent = ref(false)

const working = computed(() => phase.value === 'working')
const percent = computed(() => (total.value ? Math.round((done.value / total.value) * 100) : 0))
const status = computed(() => {
  if (step.value === 'save') return '正在存进这台设备…'
  return total.value ? `正在读第 ${Math.min(total.value, done.value + 1)} 页，共 ${total.value} 页…` : `正在打开「${fileName.value}」…`
})
const lastN = computed(() => props.pages.length)
/** 这本里背景图不在这台设备上的页 */
const missing = computed(() =>
  props.pages.filter((p) => {
    const bg = p.doc.paper.image
    return !!bg && backgroundHere.value[bg] === false
  })
)

function choose() {
  if (!input.value) return
  input.value.value = ''
  input.value.click()
}

async function onPick() {
  const file = input.value?.files?.[0]
  if (!file) return
  fileName.value = file.name
  const problem = pdfFileProblem(file)
  if (problem) {
    message.value = problem
    phase.value = 'error'
    return
  }
  phase.value = 'working'
  step.value = 'read'
  done.value = 0
  total.value = 0
  abort = new AbortController()
  const signal = abort.signal
  try {
    // pdf.js 的代码有 1.7 MB，点「导入 PDF」时才下载
    const { importPdf } = await import('@/ink/pdf/import')
    const pdf = await importPdf(file, file.name.replace(/\.pdf$/i, ''), {
      signal,
      maxPages: PDF_MAX_PAGES,
      onProgress: (d, t) => {
        done.value = d
        total.value = t
      }
    })
    if (signal.aborted) throw new DOMException('取消了', 'AbortError')
    step.value = 'save'
    message.value = props.restore ? await restoreBackgrounds(pdf.pages) : await addPages(pdf.pages)
    notPersistent.value = !(await backgroundsPersistent().catch(() => true))
    phase.value = 'done'
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') {
      emit('close')
      return
    }
    message.value = errorText(e)
    phase.value = 'error'
  } finally {
    abort = null
  }
}

type PdfPages = Awaited<ReturnType<typeof import('@/ink/pdf/import').importPdf>>['pages']

/** 存背景图：内容相同的页名字相同，只存一张；这台设备上已经有的不再存。返回新存了几张 */
async function saveBackgrounds(list: PdfPages): Promise<number> {
  let saved = 0
  for (const page of list) {
    const src = backgroundSrc(page.backgroundKey)
    if (await hasBackground(src)) continue
    await putBackground(page.backgroundKey, page.background, { width: page.backgroundWidth, height: page.backgroundHeight, ext: page.backgroundExt })
    saved++
  }
  return saved
}

async function addPages(pages: PdfPages): Promise<string> {
  if (!pages.length) throw new Error('这个 PDF 里一页都没有。')
  const from = props.pages.length + 1
  const plan = planImport(props.notebook.id, pages, { taken: props.pages.map((p) => p.id) })
  // 先存背景图，再存页：页出现时背景已经在了
  await saveBackgrounds(plan.backgrounds.map((b) => b.page))
  done.value = 0
  total.value = plan.pages.length
  for (const page of plan.pages) {
    await store.savePage(page)
    done.value++
  }
  await refreshPages(props.notebook.id)
  await checkBackgrounds(plan.backgrounds.map((b) => backgroundSrc(b.key)))
  firstPage = plan.pages[0].id
  return `导入了 ${plan.pages.length} 页，用了 ${plan.backgrounds.length} 张背景图，排在第 ${from} ~ ${from + plan.pages.length - 1} 页。`
}

async function restoreBackgrounds(pages: PdfPages): Promise<string> {
  const wanted = new Set(missing.value.map((p) => p.doc.paper.image ?? ''))
  const byKey = new Map(pages.map((p) => [backgroundSrc(p.backgroundKey), p]))
  const match = [...wanted].filter((src) => byKey.has(src))
  if (!match.length) return '这个 PDF 和这本里的背景对不上（不是导入时的那个 PDF，或者 PDF 改过），没有补上。'
  const saved = await saveBackgrounds(match.map((src) => byKey.get(src)!))
  await checkBackgrounds([...wanted])
  const fixed = missing.value.filter((p) => byKey.has(p.doc.paper.image ?? '')).length
  const left = wanted.size - match.length
  const tail = left ? `还有 ${left} 张这个 PDF 里没有（可能来自别的 PDF）。` : ''
  return saved ? `补上了 ${saved} 张背景图，${fixed} 页又能看到背景了。${tail}` : `这些背景图这台设备上本来就有，不用补。${tail}`
}

function cancel() {
  abort?.abort()
}

function finish() {
  if (firstPage) emit('imported', firstPage)
  emit('close')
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
})
</script>

<template>
  <UiDialog :title="restore ? '重新导入 PDF 补上背景' : '导入 PDF'" :width="500" :busy="working" @close="emit('close')">
    <input ref="input" class="sr-only" type="file" accept="application/pdf,.pdf" tabindex="-1" aria-hidden="true" @change="onPick" />

    <template v-if="phase === 'pick'">
      <template v-if="restore">
        <p class="ui-text">
          有的页的背景图只存在导入它的那台设备上，这台设备上没有，所以只显示纸的颜色。
          选导入时用的那个 PDF，把背景图重新存进这台设备。页上写的字、页的顺序都不会变。
        </p>
      </template>
      <template v-else>
        <p class="ui-text">PDF 的每一页变成这本里的一页新页，PDF 的页面当背景，页签、目录点一下还能跳到对应的页。</p>
        <dl class="pdf-where">
          <dt>放在哪</dt>
          <dd>{{ pages.length ? `这本的最后面，第 ${lastN} 页后面` : '这本的第 1 页开始' }}</dd>
          <dt>多大</dt>
          <dd>最多 {{ PDF_MAX_PAGES }} 页、60 MB</dd>
        </dl>
      </template>
      <p class="ui-note ui-gap">这些背景只存在这台设备上，不会上传。</p>
      <p class="ui-note">Safari 很久（7 天左右）不打开这个网站，可能会清掉它们，清掉了可以重新导入同一个 PDF 补上。</p>
    </template>

    <div v-else-if="working" class="pdf-progress">
      <p class="ui-status" role="status">
        <LoaderCircle class="ui-spin" :size="16" aria-hidden="true" />
        <span>{{ status }}</span>
      </p>
      <div class="ui-progress" role="progressbar" aria-label="导入进度" :aria-valuenow="percent" :aria-valuemin="0" :aria-valuemax="100">
        <div class="ui-progress__bar" :style="{ width: `${Math.max(4, percent)}%` }" />
      </div>
      <p class="ui-note">页多的 PDF 要一会儿，导入的时候别关掉这个页面。</p>
    </div>

    <template v-else-if="phase === 'done'">
      <p class="ui-status" role="status">
        <CircleCheck :size="18" aria-hidden="true" />
        <span>{{ message }}</span>
      </p>
      <p v-if="notPersistent" class="ui-error ui-gap" role="alert">这个浏览器存不了背景图（可能开着无痕模式），刷新页面后导入的背景会没掉。</p>
    </template>

    <p v-else class="ui-error" role="alert">{{ message }}</p>

    <template #footer>
      <button v-if="working" type="button" class="blog-btn is-ghost ui-btn" :disabled="step === 'save'" @click="cancel">取消导入</button>
      <button v-else-if="phase === 'done'" type="button" class="blog-btn ui-btn" data-autofocus @click="finish">好的</button>
      <template v-else>
        <button type="button" class="blog-btn is-ghost ui-btn" @click="emit('close')">{{ phase === 'error' ? '关闭' : '算了' }}</button>
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="choose">
          <FileUp :size="16" aria-hidden="true" />
          <span>{{ phase === 'error' ? '换一个 PDF' : '选一个 PDF' }}</span>
        </button>
      </template>
    </template>
  </UiDialog>
</template>

<style scoped>
.pdf-where {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 2px 12px;
  margin: 12px 0 0;
  padding: 10px 14px;
  border-radius: 12px;
  background: var(--blog-accent-softer);
  font-size: 14px;
}
.pdf-where dt {
  color: var(--blog-text-3);
}
.pdf-where dd {
  margin: 0;
}
.pdf-progress {
  display: grid;
  gap: 10px;
  padding: 6px 0 10px;
}
</style>
