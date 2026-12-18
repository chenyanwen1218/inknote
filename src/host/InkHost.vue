<script setup lang="ts">
/*
 * 全屏写一页：外面是画板 InkEditor，顶栏最右边放这里的东西：保存的状态、上一页、页码（点开是页面列表）、下一页、加一页。
 * 换页时同时换 pageKey 和 modelValue，画板清掉撤销记录、把新的一页放进屏幕。
 *
 * 每改一笔，停下来一会儿就存进这台设备（默认 0.6 秒，设置页可以调，见 lib/prefs.ts 的 autosaveMs）；
 * 换页、关掉、切到别的应用时马上存。
 * 打开一页：从 store 读这一页。开着画板时按平板、手机的返回键只关掉画板，不离开这一页。
 * 导入 PDF 的页上有页签（能点的区域）：用手指点一下，先存好这一页，再跳到它指的那一页。
 *
 * 这个组件很大（画板、字体、渲染），由笔记本页面按需下载。
 */
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import ChevronLeft from 'lucide-vue-next/dist/esm/icons/chevron-left.js'
import ChevronRight from 'lucide-vue-next/dist/esm/icons/chevron-right.js'
import FilePlus from 'lucide-vue-next/dist/esm/icons/file-plus.js'
import Check from 'lucide-vue-next/dist/esm/icons/check.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import CircleAlert from 'lucide-vue-next/dist/esm/icons/circle-alert.js'
import X from 'lucide-vue-next/dist/esm/icons/x.js'
import type { InkDoc } from '@/ink/types'
import { store } from '@/store/db'
import { backgroundHere, errorText, mode, resolveImage, storeImage } from '@/store/state'
import type { Notebook, PageRecord } from '@/store/types'
import { showToast } from '@/components/ui/toast'
import PageThumb from '@/components/notebooks/PageThumb.vue'
import { prefs } from '@/lib/prefs'
import '@/styles/ui.css'

const props = defineProps<{ notebook: Notebook; pages: PageRecord[]; startPageId: string }>()
const emit = defineEmits<{ close: [pageId: string]; 'add-page': [afterId: string] }>()

const loadError = ref('')
/** 画板的代码下载好了（下载好以前先盖着一层「正在打开」） */
const editorLoaded = ref(false)
const InkEditor = defineAsyncComponent({
  loader: () => import('@/ink/editor/InkEditor.vue'),
  onError(err, retry, fail, attempts) {
    if (attempts < 2) return retry()
    loadError.value = '画板没下载下来，检查一下网络再试。'
    fail()
  }
})

/** 正在写的页 */
const pageId = ref('')
const doc = shallowRef<InkDoc | null>(null)
const loading = ref(false)

const index = computed(() => props.pages.findIndex((p) => p.id === pageId.value))
const n = computed(() => index.value + 1)
const total = computed(() => props.pages.length)
const title = computed(() => (n.value ? `第 ${n.value} 页` : ''))

/* ---------- 保存 ---------- */

type SaveState = 'saved' | 'pending' | 'error'
const saveState = ref<SaveState>('saved')
const saveText = computed(() =>
  saveState.value === 'error' ? '没存上' : saveState.value === 'pending' ? '正在保存…' : mode.value === 'memory' ? '只放在内存里' : '已经存在这台设备上'
)

/** 这台设备上这一页现在的样子（用来判断有没有改动） */
let savedJson = ''
let timer: ReturnType<typeof setTimeout> | undefined
let chain: Promise<void> = Promise.resolve()

/** 马上把这一页存起来（等前面的存完再存，不会乱序） */
function flush(): Promise<void> {
  clearTimeout(timer)
  timer = undefined
  const d = doc.value
  const id = pageId.value
  const notebookId = props.notebook.id
  if (!d || !id) return chain
  chain = chain.then(async () => {
    const json = JSON.stringify(d)
    if (json === savedJson) {
      if (pageId.value === id) saveState.value = 'saved'
      return
    }
    try {
      await store.savePage({ id, notebookId, doc: d, updated: Date.now() })
      savedJson = json
      if (pageId.value === id) saveState.value = 'saved'
    } catch (e) {
      saveState.value = 'error'
      showToast(errorText(e), true)
    }
  })
  return chain
}

/** 每改一笔：停下来一会儿就存（多久看设置，默认 0.6 秒） */
function onChange(next: InkDoc) {
  doc.value = next
  saveState.value = 'pending'
  clearTimeout(timer)
  timer = setTimeout(flush, prefs.autosaveMs)
}

/* ---------- 换页 ---------- */

async function loadPage(id: string): Promise<boolean> {
  loading.value = true
  loadError.value = ''
  try {
    const page = await store.getPage(id)
    if (!page) throw new Error('这一页不见了（可能刚删掉）。')
    savedJson = JSON.stringify(page.doc)
    // 同一个 tick 里换 pageKey 和内容：画板按「换了一页」处理，清掉撤销记录
    pageId.value = id
    doc.value = page.doc
    saveState.value = 'saved'
    return true
  } catch (e) {
    loadError.value = `打开这一页时出错了：${errorText(e)}`
    return false
  } finally {
    loading.value = false
  }
}

async function go(id: string) {
  if (!id || id === pageId.value || loading.value) return
  await flush()
  await loadPage(id)
}

const prev = () => void go(props.pages[index.value - 1]?.id ?? '')
const next = () => void go(props.pages[index.value + 1]?.id ?? '')

const adding = ref(false)
async function addAfterCurrent() {
  if (adding.value) return
  adding.value = true
  listOpen.value = false
  try {
    await flush()
    emit('add-page', pageId.value)
  } finally {
    adding.value = false
  }
}

/** 外面加好了新页：翻过去 */
async function gotoPage(id: string) {
  await nextTick()
  await go(id)
}
defineExpose({ gotoPage })

/* ---------- 点了页上能点的区域（页签、目录） ---------- */

function onLink(link: { page?: string; url?: string }) {
  if (link.page) {
    if (props.pages.some((p) => p.id === link.page)) void go(link.page)
    else showToast('这个页签指的那一页已经不在这本里了。')
    return
  }
  const url = link.url ?? ''
  // 只开 http、https 的网址，先问一下，免得写字时手指碰到就跳走
  if (/^https?:\/\//i.test(url) && window.confirm(`在新标签页里打开这个网址吗？\n${url}`)) window.open(url, '_blank', 'noopener,noreferrer')
}

/* ---------- 页面列表 ---------- */

const listOpen = ref(false)
const listToggle = ref<HTMLButtonElement | null>(null)
const listPanel = ref<HTMLElement | null>(null)

async function toggleList() {
  listOpen.value = !listOpen.value
  if (!listOpen.value) return
  await nextTick()
  listPanel.value?.querySelector<HTMLElement>('[aria-current="true"]')?.focus()
}
function closeList(refocus = true) {
  listOpen.value = false
  if (refocus) listToggle.value?.focus()
}
function onListKey(e: KeyboardEvent) {
  // 不让 Esc 传到画板（画板按 Esc 会关掉）
  e.stopPropagation()
  if (e.key === 'Escape') closeList()
}
function pick(id: string) {
  closeList(false)
  void go(id)
}

/* ---------- 关掉 ---------- */

const MARK = 'inknote-editor'
let pushed = false
let closing = false

async function close() {
  if (closing) return
  closing = true
  await flush()
  window.removeEventListener('popstate', onPop)
  if (pushed && (history.state as Record<string, unknown> | null)?.[MARK]) {
    pushed = false
    history.back()
  }
  emit('close', pageId.value)
}

/** 按了返回键：加的那一条历史已经退掉了，只关画板 */
function onPop() {
  pushed = false
  void close()
}

function onHidden() {
  if (document.visibilityState === 'hidden') void flush()
}

function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
  if (e.key === 'PageDown') {
    e.preventDefault()
    next()
  } else if (e.key === 'PageUp') {
    e.preventDefault()
    prev()
  }
}

onMounted(async () => {
  try {
    history.pushState({ [MARK]: true }, '')
    pushed = true
  } catch {
    // 有的浏览器不让加历史，返回键就直接离开这一页
  }
  window.addEventListener('popstate', onPop)
  document.addEventListener('visibilitychange', onHidden)
  window.addEventListener('pagehide', flush)
  window.addEventListener('keydown', onKey)
  void import('@/ink/editor/InkEditor.vue')
    .then(() => (editorLoaded.value = true))
    .catch(() => {
      /* 下载失败时 defineAsyncComponent 会再试，还不行就显示 loadError */
    })
  await loadPage(props.startPageId)
})

onBeforeUnmount(() => {
  void flush()
  window.removeEventListener('popstate', onPop)
  document.removeEventListener('visibilitychange', onHidden)
  window.removeEventListener('pagehide', flush)
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <!-- 画板下载下来、这一页读出来之前先盖一层 -->
  <Teleport to="body">
    <div v-if="loadError || !doc || !editorLoaded" class="ed-cover" :role="loadError ? 'alert' : 'status'">
      <template v-if="loadError">
        <CircleAlert :size="22" aria-hidden="true" />
        <p>{{ loadError }}</p>
        <div class="ed-cover__actions">
          <button type="button" class="blog-btn is-ghost ui-btn" @click="close">关掉</button>
          <button v-if="startPageId" type="button" class="blog-btn ui-btn" @click="loadPage(startPageId)">再试一次</button>
        </div>
      </template>
      <template v-else>
        <LoaderCircle class="ui-spin" :size="22" aria-hidden="true" />
        <p>正在打开画板…</p>
      </template>
    </div>
  </Teleport>

  <!-- 放到 <body> 下面：铺满屏幕的画板不受页面的样式影响 -->
  <Teleport to="body">
    <InkEditor
      v-if="doc && !loadError"
      :model-value="doc"
      :page-key="pageId"
      :resolve-image="resolveImage"
      :store-image="storeImage"
      :title="title"
      @update:model-value="onChange"
      @close="close"
      @link="onLink"
    >
      <template #bar-end>
        <div class="ed-bar">
          <span class="ed-bar__save" :class="`is-${saveState}`" :title="saveText">
            <component
              :is="saveState === 'error' ? CircleAlert : saveState === 'pending' ? LoaderCircle : Check"
              :class="{ 'ui-spin': saveState === 'pending' }"
              :size="18"
              aria-hidden="true"
            />
            <span class="sr-only" role="status">{{ saveText }}</span>
          </span>
          <button type="button" class="ed-bar__btn" :disabled="index <= 0 || loading" aria-label="上一页" title="上一页（PageUp）" @click="prev">
            <ChevronLeft :size="20" aria-hidden="true" />
          </button>
          <button
            ref="listToggle"
            type="button"
            class="ed-bar__btn ed-bar__pages"
            :aria-expanded="listOpen"
            aria-haspopup="true"
            :aria-label="`第 ${n} 页，共 ${total} 页，打开页面列表`"
            title="页面列表"
            @click="toggleList"
          >
            <LoaderCircle v-if="loading" class="ui-spin" :size="16" aria-hidden="true" />
            <span v-else aria-hidden="true">{{ n }} / {{ total }}</span>
          </button>
          <button type="button" class="ed-bar__btn" :disabled="index >= total - 1 || loading" aria-label="下一页" title="下一页（PageDown）" @click="next">
            <ChevronRight :size="20" aria-hidden="true" />
          </button>
          <button type="button" class="ed-bar__btn" :disabled="adding || loading" aria-label="在这页后面加一页" title="在这页后面加一页" @click="addAfterCurrent">
            <component :is="adding ? LoaderCircle : FilePlus" :class="{ 'ui-spin': adding }" :size="19" aria-hidden="true" />
          </button>
        </div>
      </template>
    </InkEditor>
  </Teleport>

  <Teleport to="body">
    <div v-if="listOpen" class="ed-plist-mask" @pointerdown.self="closeList()">
      <div ref="listPanel" class="ed-plist" role="dialog" :aria-label="`${notebook.title} 的页面列表`" @keydown="onListKey">
        <div class="ed-plist__head">
          <strong>{{ notebook.title }}</strong>
          <button type="button" class="ui-icon-btn" aria-label="关掉页面列表" @click="closeList()">
            <X :size="18" aria-hidden="true" />
          </button>
        </div>
        <ol class="ed-plist__list">
          <li v-for="(p, i) in pages" :key="p.id">
            <button type="button" class="ed-plist__item" :class="{ 'is-current': p.id === pageId }" :aria-current="p.id === pageId ? 'true' : undefined" @click="pick(p.id)">
              <span class="ed-plist__thumb" :style="{ aspectRatio: `${p.doc.width} / ${p.doc.height}` }">
                <PageThumb :page="p" />
              </span>
              <span class="ed-plist__label">第 {{ i + 1 }} 页</span>
              <span v-if="p.doc.paper.image && backgroundHere[p.doc.paper.image] === false" class="ed-plist__bg">背景不在这台设备上</span>
            </button>
          </li>
        </ol>
        <button type="button" class="ui-link-btn ed-plist__add" :disabled="adding" @click="addAfterCurrent">
          <FilePlus :size="16" aria-hidden="true" />
          <span>在第 {{ n }} 页后面加一页</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ed-cover {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 12px;
  background: var(--blog-bg);
  color: var(--blog-text-2);
  font-size: 15px;
}
.ed-cover p {
  margin: 0;
  max-width: 80vw;
  text-align: center;
}
.ed-cover__actions {
  display: flex;
  gap: 10px;
}

/* 顶栏最右边的一排按钮（画板顶栏的颜色跟着画板走，这里用 currentColor） */
.ed-bar {
  display: flex;
  align-items: center;
  gap: 2px;
}
.ed-bar__save {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 36px;
  color: inherit;
  opacity: 0.85;
}
.ed-bar__save.is-error {
  color: #ffb3c0;
}
.ed-bar__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 40px;
  height: 40px;
  padding: 0 8px;
  border-radius: 10px;
  color: inherit;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.ed-bar__btn:not(:disabled):hover {
  background: rgba(255, 255, 255, 0.14);
}
.ed-bar__btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.ed-bar__pages {
  min-width: 56px;
}

.ed-plist-mask {
  position: fixed;
  inset: 0;
  z-index: 1150;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(31, 13, 23, 0.5);
}
.ed-plist {
  display: flex;
  flex-direction: column;
  width: min(560px, 100%);
  max-height: min(720px, calc(100dvh - 32px));
  border: 1px solid var(--blog-border);
  border-radius: 18px;
  background: var(--blog-card);
  color: var(--blog-text);
  box-shadow: 0 24px 64px rgba(31, 13, 23, 0.32);
}
.ed-plist__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 8px 6px 18px;
}
.ed-plist__head strong {
  flex: 1;
  font-family: var(--blog-font-display);
  font-size: 18px;
  font-weight: 400;
}
.ed-plist__list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 12px;
  margin: 0;
  padding: 4px 18px 12px;
  overflow-y: auto;
  list-style: none;
}
.ed-plist__item {
  display: grid;
  gap: 4px;
  width: 100%;
  padding: 6px;
  border-radius: 10px;
  font-size: 12.5px;
  color: var(--blog-text-3);
}
.ed-plist__item:hover {
  background: var(--blog-accent-softer);
  color: var(--blog-accent);
}
.ed-plist__item.is-current {
  background: var(--blog-accent-soft);
  color: var(--blog-accent);
}
.ed-plist__thumb {
  display: block;
  height: 116px;
  margin: 0 auto;
  box-shadow: 0 0 0 1px var(--blog-border), 0 2px 6px var(--blog-shadow-color);
  border-radius: 4px;
}
.ed-plist__label {
  display: block;
  text-align: center;
}
.ed-plist__bg {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ui-danger);
  text-align: center;
}
.ed-plist__add {
  justify-content: center;
  margin: 0 12px 12px;
}
</style>
