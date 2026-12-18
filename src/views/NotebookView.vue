<script setup lang="ts">
/*
 * 一本笔记本（#/n/<网址名>）：名字、介绍，下面一页接一页往下排（InkViewer 看，胶带点一下揭开），
 * 旁边（手机和平板上是上面）是页面目录，点缩略图跳到那一页。
 * 多了以后顶上有个搜索框：按页码（12、第12页）、日期（2026-12、12-07、今天、昨天）、
 * 文字框里打的字找一页（手写笔迹搜不了）；旁边还有「跳到第几页」，比在目录里翻快。
 * 每一页有「写这一页」「选这一页」「往前挪 / 往后挪」「复制这一页 / 移到别的本」「删掉这一页」；上面有「加一页」「导入 PDF」「导出 PDF」「改信息」「删除笔记本」。
 * 「选多页」进入选页模式（每页工具里的「选这一页」也行）：点页选中 / 取消选中，底下浮出一条操作条，
 * 选中的页一起复制 / 移到别的本（弹窗还是 CopyMovePageDialog，走 store 的批量方法）、一起删掉（问一次）。
 * 复制 / 移动时弹窗问放进哪本，图片和背景图两边引用同一份。
 * 数据都存在本机（store/db.ts），写完自动存，没有「发布」这一步。
 */
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import NotebookPen from 'lucide-vue-next/dist/esm/icons/notebook-pen.js'
import ArrowLeft from 'lucide-vue-next/dist/esm/icons/arrow-left.js'
import FilePlus from 'lucide-vue-next/dist/esm/icons/file-plus.js'
import FileUp from 'lucide-vue-next/dist/esm/icons/file-up.js'
import FileDown from 'lucide-vue-next/dist/esm/icons/file-down.js'
import Settings2 from 'lucide-vue-next/dist/esm/icons/settings-2.js'
import Trash2 from 'lucide-vue-next/dist/esm/icons/trash-2.js'
import PenLine from 'lucide-vue-next/dist/esm/icons/pen-line.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import Search from 'lucide-vue-next/dist/esm/icons/search.js'
import X from 'lucide-vue-next/dist/esm/icons/x.js'
import Copy from 'lucide-vue-next/dist/esm/icons/copy.js'
import FolderInput from 'lucide-vue-next/dist/esm/icons/folder-input.js'
import ListChecks from 'lucide-vue-next/dist/esm/icons/list-checks.js'
import CardHead from '@/components/ui/CardHead.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { showToast } from '@/components/ui/toast'
import NotebookPageCard from '@/components/notebooks/NotebookPageCard.vue'
import PageThumb from '@/components/notebooks/PageThumb.vue'
import NotebookFormDialog from '@/components/notebooks/NotebookFormDialog.vue'
import DeleteNotebookDialog from '@/components/notebooks/DeleteNotebookDialog.vue'
import CopyMovePageDialog from '@/components/notebooks/CopyMovePageDialog.vue'
import { forgetThumb } from '@/components/notebooks/thumbs'
import { newPageDoc, showDate } from '@/lib/notebook'
import { normalizeQuery, parseJumpInput, parsePageQuery, searchPages } from '@/lib/search'
import { randomInkId } from '@/ink/core/doc'
import { checkBackgrounds, errorText, notebooks, notebooksReady, pages, pagesReady, refreshNotebooks, refreshPages, watchStore } from '@/store/state'
import { store } from '@/store/db'
import { go, route } from '@/router'
import type { Notebook, PageRecord } from '@/store/types'
import '@/styles/ui.css'

// 画板很大，点「写这一页」时才下载；导入、导出 PDF 也只在点按钮时才下载
const InkHost = defineAsyncComponent(() => import('@/host/InkHost.vue'))
const ImportPdfDialog = defineAsyncComponent(() => import('@/components/notebooks/ImportPdfDialog.vue'))
const ExportPdfDialog = defineAsyncComponent(() => import('@/components/notebooks/ExportPdfDialog.vue'))

const slug = computed(() => (route.value.name === 'notebook' ? route.value.slug : ''))
const notebook = computed<Notebook | null>(() => notebooks.value.find((n) => n.slug === slug.value) ?? null)
const list = computed(() => pages.value)
const numbers = computed(() => Object.fromEntries(list.value.map((p, i) => [p.id, i + 1])))
const created = computed(() => showDate(notebook.value?.created ?? 0))
const updated = computed(() => showDate(notebook.value?.updated ?? 0))
const ready = computed(() => notebooksReady.value && (notebook.value === null || pagesReady.value))

/** 一共多少笔（笔迹；图片、文字框不算）：100 页也就是数一遍内存里已有的东西 */
const strokes = computed(() => list.value.reduce((sum, p) => sum + p.doc.items.filter((it) => it.type === 'stroke').length, 0))
const metaText = computed(() => {
  if (!list.value.length) return '0 页'
  return strokes.value ? `${list.value.length} 页 · ${strokes.value} 笔` : `${list.value.length} 页`
})

/* ---------- 读数据 ---------- */

/** 存储有变化（存了一页、备份恢复）：等一小会儿再重新读，一次导入很多页时不至于读很多遍 */
let refreshTimer: ReturnType<typeof setTimeout> | undefined
function scheduleRefresh() {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    void reload()
  }, 120)
}

async function reload() {
  const nb = notebook.value
  if (!nb) return
  await refreshPages(nb.id)
  await checkBackgrounds(list.value.map((p) => p.doc.paper.image ?? ''))
}

const stop = watchStore(() => scheduleRefresh())

onMounted(async () => {
  try {
    if (!notebooksReady.value) await refreshNotebooks()
    await reload()
  } catch (e) {
    showToast(errorText(e), true)
  }
})
onBeforeUnmount(() => {
  stop()
  clearTimeout(refreshTimer)
  clearTimeout(alignTimer)
})
watch(slug, async () => {
  await reload()
})

/* ---------- 加一页 ---------- */

const adding = ref(false)
const editor = ref<{ gotoPage: (id: string) => Promise<void> } | null>(null)
/** 开着画板时在写的那一页；没开是 '' */
const writing = ref('')

/**
 * 加一页。afterId：排在哪一页后面（不写就排在最后）。
 * write：加好以后马上打开画板写它
 */
async function addPage(afterId = '', write = true) {
  const nb = notebook.value
  if (!nb || adding.value) return
  adding.value = true
  try {
    const page: PageRecord = { id: randomInkId(), notebookId: nb.id, doc: newPageDoc(nb), updated: Date.now() }
    await store.savePage(page)
    if (afterId) {
      const ids = list.value.map((p) => p.id)
      const at = ids.indexOf(afterId)
      if (at >= 0) {
        ids.splice(at + 1, 0, page.id)
        await store.reorderPages(nb.id, ids)
      }
    }
    await reload()
    await nextTick()
    if (write) {
      if (writing.value) await editor.value?.gotoPage(page.id)
      else openEditor(page.id)
    } else {
      scrollToPage(list.value.length)
    }
  } catch (e) {
    showToast(errorText(e), true)
  } finally {
    adding.value = false
  }
}

/* ---------- 一页的工具 ---------- */

async function move(page: PageRecord, dir: -1 | 1) {
  const nb = notebook.value
  if (!nb) return
  const ids = list.value.map((p) => p.id)
  const at = ids.indexOf(page.id)
  const to = at + dir
  if (at < 0 || to < 0 || to >= ids.length) return
  ;[ids[at], ids[to]] = [ids[to], ids[at]]
  try {
    await store.reorderPages(nb.id, ids)
    await reload()
    await nextTick()
    scrollToPage(to + 1)
  } catch (e) {
    showToast(errorText(e), true)
  }
}

async function removePage(page: PageRecord) {
  try {
    await store.deletePage(page.id)
    forgetThumb(page.id)
    await reload()
    showToast('这一页删掉了。')
  } catch (e) {
    showToast(errorText(e), true)
  }
}

/* ---------- 选多页 ---------- */

/*
 * 选页模式：顶上的「选多页」或者某一页工具里的「选这一页」进来。
 * 这时点页是选中 / 取消选中（每页的工具先收起来），底下浮出操作条：
 * 复制到… / 移到…（弹窗和单页共用，走批量方法）、删掉（问一次）、取消。Esc 也能退出。
 */
const selecting = ref(false)
const picked = ref<ReadonlySet<string>>(new Set())

function startSelect(id = '') {
  selecting.value = true
  picked.value = id ? new Set([id]) : new Set()
}

function togglePick(id: string) {
  const next = new Set(picked.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  picked.value = next
}

function exitSelect() {
  selecting.value = false
  picked.value = new Set()
}

/** 选中的页，按笔记本里的顺序（复制、移动、删除都按这个顺序做） */
const pickedPages = computed(() => list.value.filter((p) => picked.value.has(p.id)))

// 选中的页在别处被删掉了（另一个标签页、备份恢复）：从选中里拿掉
watch(list, (now) => {
  if (!picked.value.size) return
  const ids = new Set(now.map((p) => p.id))
  const next = new Set([...picked.value].filter((id) => ids.has(id)))
  if (next.size !== picked.value.size) picked.value = next
})

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !selecting.value) return
  // 弹窗开着时 Esc 是关弹窗（弹窗自己接住了），不退选页模式
  if (bulkDeleting.value || transferring.value) return
  exitSelect()
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

/* ---------- 复制 / 移到别的本（一页或选了多页，共用一个弹窗） ---------- */

/** 弹窗开着时在处理的页（一页或多页）；没开是 null */
const transferring = ref<{ pages: PageRecord[]; mode: 'copy' | 'move' } | null>(null)

function askTransfer(page: PageRecord, mode: 'copy' | 'move') {
  // 只有一本笔记本时没有别的本可以移
  if (mode === 'move' && notebooks.value.length < 2) {
    showToast('只有一本笔记本，先建一本再移。')
    return
  }
  transferring.value = { pages: [page], mode }
}

/** 操作条上的「复制到…」「移到…」：选中的页按笔记本里的顺序一起处理 */
function askBulk(mode: 'copy' | 'move') {
  const pages = pickedPages.value
  if (!pages.length) return
  if (mode === 'move' && notebooks.value.length < 2) {
    showToast('只有一本笔记本，先建一本再移。')
    return
  }
  transferring.value = { pages, mode }
}

async function onTransferred({ mode, notebook: target, pages: moved }: { mode: 'copy' | 'move'; notebook: Notebook; pages: PageRecord[] }) {
  transferring.value = null
  const count = moved.length
  if (count > 1) {
    showToast(mode === 'copy' ? `复制好了，${count} 页在《${target.title}》的最后。` : `移到《${target.title}》了，${count} 页。`)
    exitSelect()
  } else {
    showToast(mode === 'copy' ? `复制好了，在《${target.title}》的最后。` : `移到《${target.title}》了。`)
  }
  // 页变了：笔记本列表（页数、更新时间）、这本里的页重新读，目录、找一页、页码都跟着对
  await refreshNotebooks()
  await reload()
  await nextTick()
  // 复制到同一本时，直接滚到新出来的第一页
  if (mode === 'copy' && target.id === notebook.value?.id) {
    const n = numbers.value[moved[0]?.id]
    if (n) scrollToPage(n)
  }
}

/* ---------- 删掉选中的页（问一次） ---------- */

const bulkDeleting = ref(false)

async function removePicked() {
  const pages = pickedPages.value
  bulkDeleting.value = false
  if (!pages.length) return
  try {
    await store.deletePages(pages.map((p) => p.id))
    for (const p of pages) forgetThumb(p.id)
    exitSelect()
    await reload()
    showToast(`${pages.length} 页删掉了。`)
  } catch (e) {
    showToast(errorText(e), true)
  }
}

/* ---------- 写这一页 ---------- */

function openEditor(pageId: string) {
  writing.value = pageId
}

async function onEditorClose(pageId: string) {
  writing.value = ''
  await reload()
  await nextTick()
  const n = numbers.value[pageId]
  if (n) scrollToPage(n)
}

/* ---------- 页上能点的区域 ---------- */

function onLink(link: { page?: string; url?: string }) {
  if (link.page) {
    const n = numbers.value[link.page]
    if (n) scrollToPage(n)
    else showToast('这个页签指的那一页已经不在这本里了。')
    return
  }
  if (link.url && /^https?:\/\//i.test(link.url)) window.open(link.url, '_blank', 'noopener,noreferrer')
}

/* ---------- 页面目录 ---------- */

const current = ref(1)
const rail = ref<HTMLElement | null>(null)
const pageList = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

let alignTimer: ReturnType<typeof setTimeout> | undefined

function scrollToPage(n: number) {
  const el = document.getElementById(`page-${n}`)
  if (!el) return
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  // 离得远（超过一屏半）就直接过去：100 页的本平滑滚很久，而且不在屏幕上的页边滚边渲染、高度一点点变，位置会漂
  const far = Math.abs(el.getBoundingClientRect().top) > window.innerHeight * 1.5
  el.scrollIntoView({ behavior: reduce || far ? 'auto' : 'smooth', block: 'start' })
  current.value = n
  // 滚完再对一次位置：半路渲染出来的页高度和占位的不一样，可能把目标顶走了一点
  clearTimeout(alignTimer)
  alignTimer = setTimeout(
    () => {
      const b = el.getBoundingClientRect()
      if (b.top < -8 || b.top > window.innerHeight / 2) el.scrollIntoView({ behavior: 'auto', block: 'start' })
    },
    far || reduce ? 350 : 900
  )
  // 读屏软件和键盘：焦点移到那一页上
  el.focus({ preventScroll: true })
}

/** 目录里正在看的那一页滚到看得见的地方（只滚目录本身，不动整个页面） */
function revealThumb(n: number) {
  const box = rail.value
  const item = box?.querySelector<HTMLElement>(`[data-n="${n}"]`)
  if (!box || !item) return
  const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  if (box.scrollWidth > box.clientWidth + 1) {
    const left = item.offsetLeft - (box.clientWidth - item.offsetWidth) / 2
    box.scrollTo({ left, behavior })
  } else if (box.scrollHeight > box.clientHeight + 1) {
    const top = item.offsetTop - (box.clientHeight - item.offsetHeight) / 2
    box.scrollTo({ top, behavior })
  }
}

function observe() {
  observer?.disconnect()
  if (typeof IntersectionObserver === 'undefined' || !pageList.value) return
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue
        const n = Number((e.target as HTMLElement).dataset.n)
        if (n && n !== current.value) current.value = n
      }
    },
    // 屏幕中间那条线经过哪一页，哪一页就是正在看的
    { rootMargin: '-45% 0px -54% 0px' }
  )
  pageList.value.querySelectorAll<HTMLElement>('.nb-page').forEach((el) => observer!.observe(el))
}

watch(current, revealThumb)
watch(
  () => list.value.map((p) => p.id).join(','),
  async () => {
    await nextTick()
    observe()
  }
)
watch(pageList, () => observe())

/* ---------- 找一页、快速跳页 ---------- */

/*
 * 搜的就是这本已经读进内存的页（打开笔记本时本来就整本读出来了），不连网。
 * 输入时每按一个字算一遍：只是在字符串里找，几百页也不卡。
 */
const pageQuery = ref('')
const found = computed(() => {
  const parsed = parsePageQuery(pageQuery.value)
  return parsed ? { parsed, hits: searchPages(list.value, parsed, numbers.value) } : null
})

/** 片段里命中的那段字标出来，一眼看到为什么找到这一页 */
function markParts(line: string): { text: string; hit: boolean }[] {
  const q = found.value?.parsed.text
  if (!q) return [{ text: line, hit: false }]
  const parts: { text: string; hit: boolean }[] = []
  const lower = line.toLowerCase()
  let at = 0
  // 一行最多标几处，够了
  for (let i = 0; i < 10; i++) {
    const idx = lower.indexOf(q, at)
    if (idx < 0) break
    if (idx > at) parts.push({ text: line.slice(at, idx), hit: false })
    parts.push({ text: line.slice(idx, idx + q.length), hit: true })
    at = idx + q.length
  }
  if (at < line.length) parts.push({ text: line.slice(at), hit: false })
  return parts
}

const jumpText = ref('')

function doJump() {
  const total = list.value.length
  const n = parseJumpInput(jumpText.value, total)
  if (!n) {
    showToast(`这本只有 ${total} 页，写 1 到 ${total} 之间的页码。`, true)
    return
  }
  jumpText.value = ''
  // 焦点离开输入框（手机上软键盘跟着收起），交给那一页（scrollToPage 里）
  ;(document.activeElement as HTMLElement | null)?.blur?.()
  scrollToPage(n)
}

/* ---------- 笔记本的弹窗 ---------- */

const editing = ref(false)
const deleting = ref(false)
const importing = ref(false)
const restoring = ref(false)
const exporting = ref(false)

function onDeleted() {
  go({ name: 'shelf' })
}

async function afterImport(pageId: string) {
  await reload()
  await nextTick()
  const n = numbers.value[pageId]
  if (n) scrollToPage(n)
}
</script>

<template>
  <section class="blog-card nb-view" :class="{ 'is-selecting': selecting }">
    <template v-if="notebook">
      <CardHead :icon="NotebookPen" :title="notebook.title" :meta="metaText">
        <template #end>
          <a class="nb-back" href="#/">
            <ArrowLeft :size="16" aria-hidden="true" />
            <span>书架</span>
          </a>
        </template>
      </CardHead>

      <p v-if="notebook.description" class="nb-view__desc">{{ notebook.description }}</p>
      <p v-if="created || updated" class="nb-view__meta">
        <span v-if="created">创建于 {{ created }}</span>
        <span v-if="updated">更新于 {{ updated }}</span>
        <span v-if="notebook.example" class="nb-view__badge">示例</span>
      </p>
      <p v-if="notebook.example" class="nb-view__example">
        这是一本示例笔记本：第 1 页有一条胶带，点一下就能揭开。不需要的话，点右边的「删除笔记本」删掉它。
      </p>

      <div class="ui-bar nb-bar">
        <button type="button" class="blog-btn ui-btn" :disabled="adding" @click="addPage('')">
          <component :is="adding ? LoaderCircle : FilePlus" :class="{ 'ui-spin': adding }" :size="16" aria-hidden="true" />
          <span>加一页</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn" @click="importing = true">
          <FileUp :size="16" aria-hidden="true" />
          <span>导入 PDF</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn" :disabled="!list.length" @click="exporting = true">
          <FileDown :size="16" aria-hidden="true" />
          <span>导出 PDF</span>
        </button>
        <button v-if="list.length > 1" type="button" class="blog-btn is-ghost ui-btn" :aria-pressed="selecting ? 'true' : 'false'" @click="selecting ? exitSelect() : startSelect()">
          <ListChecks :size="16" aria-hidden="true" />
          <span>{{ selecting ? '不选了' : '选多页' }}</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn" @click="editing = true">
          <Settings2 :size="16" aria-hidden="true" />
          <span>改信息</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn ui-btn--danger" @click="deleting = true">
          <Trash2 :size="16" aria-hidden="true" />
          <span>删除笔记本</span>
        </button>
        <p class="ui-bar__hint">写的东西存在这台设备上，自动保存。</p>
      </div>

      <div v-if="list.length" class="nb-find">
        <div class="nb-find__search" role="search">
          <Search class="nb-find__icon" :size="16" aria-hidden="true" />
          <input
            v-model="pageQuery"
            type="search"
            class="ui-input nb-find__input"
            placeholder="找一页：页码、日期（12-07）、文字框里的字"
            aria-label="在这本里找一页"
            autocomplete="off"
            enterkeyhint="search"
            @keydown.esc="pageQuery = ''"
          />
          <button v-if="pageQuery" type="button" class="nb-find__clear" aria-label="清掉" @click="pageQuery = ''">
            <X :size="16" aria-hidden="true" />
          </button>
        </div>
        <label v-if="list.length > 1" class="nb-find__jump">
          <span>跳到第</span>
          <input
            v-model="jumpText"
            class="ui-input nb-find__jump-input"
            inputmode="numeric"
            autocomplete="off"
            :placeholder="String(current)"
            :aria-label="`跳到第几页（1 到 ${list.length}），按回车跳`"
            @keydown.enter.prevent="doJump"
          />
          <span>页</span>
        </label>
      </div>

      <div v-if="found" class="nb-found" role="region" aria-label="找到的页">
        <p class="nb-found__head" role="status">
          <template v-if="found.hits.length">找到 {{ found.hits.length }} 页</template>
          <template v-else>没有找到「{{ normalizeQuery(pageQuery) }}」。手写笔迹搜不了，可以搜文字框里打的字、页码或日期。</template>
          <button v-if="!found.hits.length" type="button" class="ui-link-btn" @click="pageQuery = ''">清掉</button>
        </p>
        <ul v-if="found.hits.length" class="nb-found__list">
          <li v-for="hit in found.hits" :key="hit.page.id">
            <button type="button" class="nb-found__item" @click="scrollToPage(numbers[hit.page.id])">
              <span class="nb-found__thumb" :style="{ aspectRatio: `${hit.page.doc.width} / ${hit.page.doc.height}` }">
                <PageThumb :page="hit.page" />
              </span>
              <span class="nb-found__body">
                <span class="nb-found__n">第 {{ numbers[hit.page.id] }} 页</span>
                <span v-for="(s, i) in hit.match.snippets" :key="i" class="nb-found__snippet">
                  <template v-for="(part, j) in markParts(s)" :key="j">
                    <mark v-if="part.hit">{{ part.text }}</mark>
                    <template v-else>{{ part.text }}</template>
                  </template>
                </span>
                <time class="nb-found__time" :datetime="new Date(hit.page.updated).toISOString()">{{ showDate(hit.page.updated) }}</time>
              </span>
            </button>
          </li>
        </ul>
      </div>

      <div v-if="list.length" class="nb-body" :class="{ 'has-rail': list.length > 1 }">
        <nav v-if="list.length > 1" ref="rail" class="nb-rail" aria-label="页面目录">
          <ol class="nb-rail__list">
            <li v-for="(p, i) in list" :key="p.id" :data-n="i + 1">
              <button type="button" class="nb-thumb" :class="{ 'is-current': current === i + 1 }" :aria-current="current === i + 1 ? 'true' : undefined" @click="scrollToPage(i + 1)">
                <span class="nb-thumb__img" :style="{ aspectRatio: `${p.doc.width} / ${p.doc.height}` }">
                  <PageThumb :page="p" />
                </span>
                <span class="nb-thumb__n" aria-hidden="true">{{ i + 1 }}</span>
                <span class="sr-only">跳到第 {{ i + 1 }} 页</span>
              </button>
            </li>
          </ol>
        </nav>

        <ol ref="pageList" class="nb-pages">
          <NotebookPageCard
            v-for="(p, i) in list"
            :key="p.id"
            :page="p"
            :n="i + 1"
            :total="list.length"
            :notebook-title="notebook.title"
            :numbers="numbers"
            :selecting="selecting"
            :selected="picked.has(p.id)"
            @write="openEditor(p.id)"
            @move="(dir) => move(p, dir)"
            @copy="askTransfer(p, 'copy')"
            @move-to="askTransfer(p, 'move')"
            @remove="removePage(p)"
            @select="startSelect(p.id)"
            @pick="togglePick(p.id)"
            @link="onLink"
            @restore-background="restoring = true"
          />
        </ol>
      </div>

      <p v-else-if="ready" class="nb-view__empty">
        <PenLine :size="26" aria-hidden="true" />
        <span>这本还是空的，点上面的「加一页」开始写吧。</span>
      </p>
      <p v-else class="nb-view__empty" role="status">
        <LoaderCircle class="ui-spin" :size="22" aria-hidden="true" />
        <span>正在打开…</span>
      </p>

      <NotebookFormDialog v-if="editing" :notebook="notebook" @close="editing = false" @saved="() => showToast('改好了。')" />
      <DeleteNotebookDialog v-if="deleting" :notebook="notebook" @close="deleting = false" @deleted="onDeleted" />
      <ImportPdfDialog v-if="importing" :notebook="notebook" :pages="list" @imported="afterImport" @close="importing = false" />
      <ImportPdfDialog v-if="restoring" restore :notebook="notebook" :pages="list" @close="restoring = false" />
      <ExportPdfDialog v-if="exporting" :notebook="notebook" :pages="list" @close="exporting = false" />
      <!-- 选多页时底部浮出的操作条：电脑居中一条，手机贴底铺开；挡住的地方在页列表底下留了空 -->
      <div v-if="selecting" class="nb-bulk" role="toolbar" aria-label="选中的页一起处理">
        <span class="nb-bulk__count" role="status">已选 {{ picked.size }} 页</span>
        <button type="button" class="blog-btn is-ghost ui-btn" :disabled="!picked.size || !!transferring || bulkDeleting" @click="askBulk('copy')">
          <Copy :size="16" aria-hidden="true" />
          <span>复制到…</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn" :disabled="!picked.size || !!transferring || bulkDeleting" @click="askBulk('move')">
          <FolderInput :size="16" aria-hidden="true" />
          <span>移到…</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn ui-btn--danger" :disabled="!picked.size || !!transferring || bulkDeleting" @click="bulkDeleting = true">
          <Trash2 :size="16" aria-hidden="true" />
          <span>删掉</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn" @click="exitSelect">取消</button>
      </div>

      <CopyMovePageDialog
        v-if="transferring"
        :mode="transferring.mode"
        :notebook="notebook"
        :pages="transferring.pages"
        :n="transferring.pages.length === 1 ? (numbers[transferring.pages[0].id] ?? 1) : undefined"
        @done="onTransferred"
        @close="transferring = null"
      />
      <UiDialog v-if="bulkDeleting" :title="`删掉这 ${picked.size} 页`" @close="bulkDeleting = false">
        <p class="ui-text">确定删掉选中的 {{ picked.size }} 页吗？这些页上写的东西也会一起没了，删掉以后找不回来，不能撤销。</p>
        <template #footer>
          <button type="button" class="blog-btn is-ghost ui-btn" data-autofocus @click="bulkDeleting = false">算了</button>
          <button type="button" class="blog-btn ui-btn ui-btn--danger" @click="removePicked">
            <Trash2 :size="16" aria-hidden="true" />
            <span>删掉这 {{ picked.size }} 页</span>
          </button>
        </template>
      </UiDialog>

      <InkHost v-if="writing" ref="editor" :notebook="notebook" :pages="list" :start-page-id="writing" @close="onEditorClose" @add-page="addPage($event)" />
    </template>

    <div v-else-if="ready" class="nb-view__empty">
      <Trash2 :size="26" aria-hidden="true" />
      <span>找不到这本笔记本，可能已经删掉了。</span>
      <a class="blog-btn is-ghost ui-btn" href="#/">
        <ArrowLeft :size="16" aria-hidden="true" />
        <span>回到书架</span>
      </a>
    </div>

    <p v-else class="nb-view__empty" role="status">
      <LoaderCircle class="ui-spin" :size="22" aria-hidden="true" />
      <span>正在打开…</span>
    </p>
  </section>
</template>

<style scoped>
.nb-view {
  padding: 24px 28px 32px;
}
.nb-back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 40px;
  padding: 0 10px;
  border-radius: 999px;
  font-size: 14px;
  color: var(--blog-text-3);
}
.nb-back:hover {
  background: var(--blog-accent-softer);
  color: var(--blog-accent);
}
.nb-view__desc {
  margin: 6px 0 4px;
  font-size: 15px;
  line-height: 1.75;
  color: var(--blog-text-2);
  overflow-wrap: anywhere;
  white-space: pre-line;
}
.nb-view__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  margin: 0 0 14px;
  font-size: 13px;
  color: var(--blog-text-3);
}
.nb-view__badge {
  padding: 1px 9px;
  border-radius: 999px;
  background: var(--blog-accent-soft);
  color: var(--blog-accent);
  font-size: 12px;
  line-height: 1.7;
}
.nb-view__example {
  margin: 0 0 14px;
  padding: 10px 14px;
  border-radius: 12px;
  background: var(--blog-accent-softer);
  font-size: 14px;
  line-height: 1.7;
  color: var(--blog-text-2);
}
.nb-bar {
  margin-bottom: 18px;
}

/* ---------- 找一页、快速跳页 ---------- */
.nb-find {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  margin: 0 0 18px;
}
.nb-find__search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1 1 260px;
  min-width: 0;
}
.nb-find__icon {
  position: absolute;
  left: 12px;
  color: var(--blog-text-3);
  pointer-events: none;
}
.nb-find__input {
  padding-left: 36px;
  padding-right: 44px;
  border-radius: 999px;
}
/* Safari 自带的「叉」和我们的清掉按钮重复，藏起来 */
.nb-find__input::-webkit-search-cancel-button {
  -webkit-appearance: none;
  appearance: none;
}
.nb-find__clear {
  position: absolute;
  right: 0;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  color: var(--blog-text-3);
}
.nb-find__clear:hover {
  color: var(--blog-accent);
  background: var(--blog-accent-softer);
}
.nb-find__jump {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  white-space: nowrap;
  color: var(--blog-text-2);
}
.nb-find__jump-input {
  width: 4.5em;
  min-width: 64px;
  padding-inline: 6px;
  border-radius: 999px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

/* 搜索结果：一条一页，点一条跳到那一页 */
.nb-found {
  margin: 0 0 18px;
  padding: 12px 14px;
  border: 1px dashed color-mix(in srgb, var(--blog-accent) 38%, transparent);
  border-radius: 14px;
  background: var(--blog-accent-softer);
}
.nb-found__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  margin: 0 0 8px;
  font-size: 14px;
  color: var(--blog-text-2);
}
.nb-found__list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.nb-found__item {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 44px;
  padding: 8px 10px;
  border: 1px solid var(--blog-border);
  border-radius: 10px;
  background: var(--blog-card);
  text-align: left;
}
.nb-found__item:hover {
  border-color: var(--blog-border-glow);
}
.nb-found__item:focus-visible {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
.nb-found__thumb {
  display: block;
  flex: 0 0 auto;
  height: 64px;
  overflow: hidden;
  border-radius: 4px;
  box-shadow: 0 0 0 1px var(--blog-border);
}
.nb-found__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.nb-found__n {
  font-size: 13px;
  color: var(--blog-accent);
  font-variant-numeric: tabular-nums;
}
.nb-found__snippet {
  font-size: 14px;
  line-height: 1.6;
  color: var(--blog-text);
  overflow-wrap: anywhere;
}
.nb-found__snippet mark {
  padding: 0 1px;
  border-radius: 3px;
  background: var(--blog-accent-soft);
  color: inherit;
}
.nb-found__time {
  font-size: 12.5px;
  color: var(--blog-text-3);
}

/* ---------- 目录 + 页 ---------- */
.nb-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
}
.nb-rail {
  /* 手机和平板上：一行缩略图，左右滑；往下翻页时吸在顶栏底下，随时点着跳 */
  position: sticky;
  top: var(--blog-nav-h);
  z-index: 10;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: thin;
  margin: 0 -6px;
  padding: 4px 6px 8px;
  border-radius: 0 0 12px 12px;
  background: color-mix(in srgb, var(--blog-card) 92%, transparent);
  backdrop-filter: blur(10px);
}
.nb-rail__list {
  display: flex;
  gap: 12px;
  width: max-content;
  margin: 0;
  padding: 0;
  list-style: none;
}
.nb-thumb {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  min-width: 44px;
  padding: 4px;
  border-radius: 10px;
  color: var(--blog-text-3);
  transition: background 0.2s, color 0.2s;
}
.nb-thumb__img {
  display: block;
  width: auto;
  height: 96px;
  overflow: hidden;
  border-radius: 4px;
  box-shadow: 0 0 0 1px var(--blog-border), 0 2px 6px var(--blog-shadow-color);
  transition: box-shadow 0.2s;
}
.nb-thumb__n {
  font-size: 12px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
.nb-thumb:hover {
  color: var(--blog-accent);
}
.nb-thumb.is-current {
  color: var(--blog-accent);
  background: var(--blog-accent-softer);
}
.nb-thumb.is-current .nb-thumb__img {
  box-shadow: 0 0 0 2px var(--blog-accent), 0 2px 8px var(--blog-shadow-color);
}
.nb-thumb:focus-visible {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}

.nb-pages {
  display: flex;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}
.nb-view__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  margin: 0;
  padding: 36px 12px 24px;
  text-align: center;
  font-size: 15px;
  color: var(--blog-text-3);
}
.nb-view__empty > svg {
  color: var(--blog-accent);
}

/* ---------- 选多页：底部的操作条 ---------- */
.nb-view.is-selecting {
  /* 最后一页和工具别被操作条挡住 */
  padding-bottom: 104px;
}
.nb-bulk {
  position: fixed;
  left: 50%;
  bottom: calc(16px + env(safe-area-inset-bottom));
  z-index: 40;
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: calc(100vw - 16px);
  padding: 6px 8px 6px 14px;
  border: 1px solid var(--blog-border);
  border-radius: 999px;
  background: color-mix(in srgb, var(--blog-card) 96%, transparent);
  backdrop-filter: blur(10px);
  box-shadow: var(--blog-shadow-hover);
  transform: translateX(-50%);
}
.nb-bulk__count {
  margin-right: 6px;
  font-size: 13px;
  white-space: nowrap;
  color: var(--blog-text-2);
  font-variant-numeric: tabular-nums;
}
.nb-bulk .ui-btn {
  min-height: 44px;
  padding: 0 12px;
  font-size: 13px;
  white-space: nowrap;
}

/* 宽屏电脑：目录放在左边，跟着滚动 */
@media (min-width: 1024px) {
  .nb-body.has-rail {
    grid-template-columns: 112px minmax(0, 1fr);
    gap: 28px;
    align-items: start;
  }
  .nb-rail {
    position: sticky;
    top: calc(var(--blog-nav-h) + 16px);
    max-height: calc(100vh - var(--blog-nav-h) - 32px);
    margin: 0;
    padding: 4px 6px 4px 2px;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    /* 竖着放在旁边时不用浮起来的样子 */
    z-index: auto;
    background: none;
    backdrop-filter: none;
    border-radius: 0;
  }
  .nb-rail__list {
    flex-direction: column;
    width: auto;
  }
  .nb-thumb__img {
    width: 88px;
    height: auto;
  }
}

@media (max-width: 640px) {
  .nb-view {
    padding: 18px 12px 24px;
  }
  .nb-view__desc,
  .nb-view__meta,
  .nb-view__example {
    padding-inline: 4px;
  }
  .nb-find__search {
    flex-basis: 100%;
  }
  .nb-found {
    padding: 10px 12px;
  }
  .nb-thumb__img {
    height: 80px;
  }
  .nb-pages {
    gap: 22px;
  }
  /* 手机上操作条贴底铺开，图标收起来，一行放下 */
  .nb-view.is-selecting {
    padding-bottom: 128px;
  }
  .nb-bulk {
    left: 8px;
    right: 8px;
    max-width: none;
    padding: 6px 6px 6px 10px;
    gap: 2px;
    border-radius: 16px;
    transform: none;
  }
  .nb-bulk__count {
    margin-right: 2px;
    font-size: 12.5px;
  }
  .nb-bulk .ui-btn {
    padding: 0 10px;
    font-size: 13px;
  }
  .nb-bulk .ui-btn svg {
    display: none;
  }
}

/* 目录吸在顶上时（手机、平板）：跳过去的那一页停在目录下面，不被盖住 */
@media (max-width: 1023px) {
  .nb-body.has-rail :deep(.nb-page) {
    scroll-margin-top: calc(var(--blog-nav-h) + 140px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .nb-thumb,
  .nb-thumb__img {
    transition: none;
  }
}
</style>
