<script setup lang="ts">
/*
 * 「从博客导入」的弹窗：列出博客里能搬的手写笔记本（读 GitHub 上的 yml），选中以后搬到本机。
 * - 只读博客的公开仓库（raw.githubusercontent.com、api.github.com），不用登录，也不上传本机的东西；
 * - 目录读不出来（没网、限流）时，可以自己写网址名；
 * - 已经搬过的标出来、默认不勾；再搬一份的话名字后面加「（再来一份）」；
 * - 搬的时候有进度（第 N / 共 M 页），能取消；取消了问一句：已经搬过来的部分要不要留下（默认留下）。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Check from 'lucide-vue-next/dist/esm/icons/check.js'
import CircleAlert from 'lucide-vue-next/dist/esm/icons/circle-alert.js'
import Download from 'lucide-vue-next/dist/esm/icons/download.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import { showDate, SLUG_RE } from '@/lib/notebook'
import { store } from '@/store/db'
import { notebooks } from '@/store/state'
import {
  AGAIN_SUFFIX,
  blogErrorText,
  fetchBlogNotebook,
  importBlogNotebooks,
  importedAt,
  listBlogSlugs,
  type BlogNotebookInfo,
  type ImportOutcome,
  type ImportProgress
} from '@/lib/blog-import'
import '@/styles/ui.css'

const emit = defineEmits<{ close: [] }>()

/** 列表里的一行：info 是 null 时这本读不出来（error 是原因），不能勾 */
interface Item {
  slug: string
  info: BlogNotebookInfo | null
  error: string
  imported: boolean
  checked: boolean
}

const phase = ref<'loading' | 'pick' | 'running' | 'keep' | 'done'>('loading')
const items = ref<Item[]>([])
const listError = ref('')
const manualSlug = ref('')
const manualError = ref('')
const manualBusy = ref(false)
const progress = ref<ImportProgress | null>(null)
const outcome = ref<ImportOutcome | null>(null)
/** 取消以后用户选了「不要了」：这次建的都删掉了 */
const removed = ref(false)
let controller: AbortController | null = null

const chosen = computed(() => items.value.filter((i) => i.checked && i.info))
/** 勾里有已经搬过的：说一声会再搬一份 */
const showAgainNote = computed(() => chosen.value.some((i) => i.imported))

const pct = computed(() => {
  const p = progress.value
  return p && p.pages > 0 ? Math.round((p.page / p.pages) * 100) : 0
})

const resultTitle = computed(() => {
  const o = outcome.value
  if (!o) return ''
  if (o.cancelled) {
    if (removed.value) return '已经取消，这次搬的都删掉了。'
    return `已经取消。取消前搬好的 ${o.notebooks} 本、${o.pages} 页留在了书架上。`
  }
  return `搬好了 ${o.notebooks} 本、${o.pages} 页。`
})

const backgroundNote = computed(() => {
  const n = outcome.value?.backgroundless ?? 0
  return n ? `有 ${n} 页的背景图只存在原来的设备上，搬过来只有纸的颜色，在原来那台设备上重新导入 PDF 就能补上。` : ''
})

/** 已经搬过：记着搬过，或者本机有同网址名的笔记本 */
function alreadyImported(slug: string): boolean {
  return importedAt(slug) > 0 || notebooks.value.some((n) => n.slug === slug)
}

async function loadList() {
  phase.value = 'loading'
  listError.value = ''
  const c = new AbortController()
  controller = c
  try {
    const slugs = await listBlogSlugs(c.signal)
    const list: Item[] = []
    for (const slug of slugs) {
      const imported = alreadyImported(slug)
      try {
        const info = await fetchBlogNotebook(slug, c.signal)
        list.push({ slug, info, error: '', imported, checked: !imported })
      } catch (e) {
        if (c.signal.aborted) return
        // 一本读不出来不耽误别的本：列出来说一声
        list.push({ slug, info: null, error: blogErrorText(e), imported, checked: false })
      }
    }
    items.value = list
  } catch (e) {
    if (c.signal.aborted) return
    listError.value = blogErrorText(e)
  } finally {
    if (!c.signal.aborted) phase.value = 'pick'
  }
}

/** 目录读不出来时自己写网址名，或者补一本不在列表里的 */
async function addManual() {
  const slug = manualSlug.value.trim().toLowerCase()
  if (!slug) {
    manualError.value = '写一个网址名吧，例如 sample-notebook。'
    return
  }
  if (!SLUG_RE.test(slug)) {
    manualError.value = '网址名只能用小写字母、数字和短横线，例如 sample-notebook。'
    return
  }
  const dup = items.value.find((i) => i.slug === slug)
  if (dup) {
    if (dup.info) {
      dup.checked = true
      manualSlug.value = ''
      manualError.value = ''
    } else {
      manualError.value = `「${slug}」在列表里，但是读不出来（${dup.error}）。`
    }
    return
  }
  manualBusy.value = true
  manualError.value = ''
  try {
    const info = await fetchBlogNotebook(slug)
    items.value.push({ slug, info, error: '', imported: alreadyImported(slug), checked: true })
    manualSlug.value = ''
  } catch (e) {
    manualError.value = blogErrorText(e)
  } finally {
    manualBusy.value = false
  }
}

async function startImport() {
  const list = chosen.value.map((i) => i.info!).filter(Boolean)
  if (!list.length) return
  phase.value = 'running'
  progress.value = null
  const c = new AbortController()
  controller = c
  try {
    outcome.value = await importBlogNotebooks(list, {
      signal: c.signal,
      existing: notebooks.value,
      onProgress: (p) => (progress.value = p)
    })
    phase.value = outcome.value.cancelled ? 'keep' : 'done'
  } catch (e) {
    // 出到这里的错都是没预料到的：说一声，当作搬完了（已搬好的还在）
    outcome.value = { notebooks: 0, pages: 0, backgroundless: 0, issues: [{ notebook: '', reason: blogErrorText(e) }], created: [], cancelled: false }
    phase.value = 'done'
  }
}

/** 取消以后选「留下」：已经搬好的放在书架上 */
function keepSoFar() {
  phase.value = 'done'
}

/** 取消以后选「不要了」：这次建的笔记本都删掉 */
async function removeSoFar() {
  for (const nb of outcome.value?.created ?? []) {
    try {
      await store.deleteNotebook(nb.id)
    } catch {
      // 删不掉就留着
    }
  }
  removed.value = true
  phase.value = 'done'
}

onMounted(() => void loadList())
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <UiDialog title="从博客导入" :width="560" :busy="phase === 'running'" @close="emit('close')">
    <p class="imp__privacy">从博客的公开仓库里读，不用登录，也不会上传你本机的内容。</p>

    <p v-if="phase === 'loading'" class="imp__status" role="status">
      <LoaderCircle class="ui-spin" :size="18" aria-hidden="true" />
      <span>正在看看博客里有哪些笔记本…</span>
    </p>

    <template v-else-if="phase === 'pick'">
      <p v-if="listError" class="ui-error" role="alert">
        <CircleAlert :size="16" aria-hidden="true" />
        <span>{{ listError }}</span>
      </p>
      <p v-else-if="!items.length" class="imp__status">博客里还没有手写笔记本。</p>

      <ul v-if="items.length" class="imp__list">
        <li v-for="item in items" :key="item.slug">
          <label class="imp__item" :class="{ 'imp__item--error': !item.info }">
            <input v-model="item.checked" type="checkbox" class="imp__check" :disabled="!item.info" />
            <span class="imp__cover" :style="item.info ? { background: item.info.cover.color } : undefined" aria-hidden="true"></span>
            <span class="imp__text">
              <span class="imp__title">
                {{ item.info?.title ?? item.slug }}
                <span v-if="item.imported" class="imp__badge">已经搬过了</span>
              </span>
              <span v-if="item.info" class="imp__meta">
                {{ item.info.pages.length }} 页<template v-if="item.info.updated"> · {{ showDate(item.info.updated) }}</template>
              </span>
              <span v-else class="imp__meta imp__meta--error">读不出来：{{ item.error }}</span>
            </span>
          </label>
        </li>
      </ul>

      <p v-if="showAgainNote" class="imp__again">搬过的会再来一份，名字后面加「{{ AGAIN_SUFFIX }}」。</p>

      <form class="imp__manual" @submit.prevent="addManual">
        <label class="ui-field__label" for="imp-slug">列表不对？也可以自己写网址名</label>
        <div class="imp__manual-row">
          <input
            id="imp-slug"
            v-model="manualSlug"
            class="ui-input"
            placeholder="例如 sample-notebook"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            enterkeyhint="go"
          />
          <button type="submit" class="blog-btn is-ghost ui-btn" :disabled="manualBusy">
            <LoaderCircle v-if="manualBusy" class="ui-spin" :size="16" aria-hidden="true" />
            <span>{{ manualBusy ? '正在读…' : '加上这本' }}</span>
          </button>
        </div>
        <p v-if="manualError" class="ui-field__error" role="alert">{{ manualError }}</p>
      </form>
    </template>

    <div v-else-if="phase === 'running'" class="imp__running" role="status">
      <p class="imp__status">
        <LoaderCircle class="ui-spin" :size="18" aria-hidden="true" />
        <span>正在搬「{{ progress?.notebook ?? '' }}」…</span>
      </p>
      <div class="ui-progress" aria-hidden="true">
        <div class="ui-progress__bar" :style="{ width: pct + '%' }"></div>
      </div>
      <p class="imp__count">{{ progress ? `第 ${progress.page} / 共 ${progress.pages} 页` : '正在准备…' }}</p>
    </div>

    <template v-else-if="phase === 'keep'">
      <p class="ui-text">搬运取消了。已经搬过来的部分要留下吗？</p>
      <p class="ui-note">留下：这次搬好的 {{ outcome?.notebooks ?? 0 }} 本（{{ outcome?.pages ?? 0 }} 页）放在书架上。删掉：当这次没搬过。</p>
    </template>

    <template v-else-if="phase === 'done'">
      <p class="imp__result">
        <Check v-if="!outcome?.issues.length" :size="18" aria-hidden="true" />
        <CircleAlert v-else :size="18" aria-hidden="true" />
        <span>{{ resultTitle }}</span>
      </p>
      <p v-if="backgroundNote" class="ui-note">{{ backgroundNote }}</p>
      <div v-if="outcome?.issues.length" class="imp__issues">
        <p class="imp__issues-title">这些没搬过来：</p>
        <ul>
          <li v-for="(issue, i) in outcome.issues" :key="i">
            <template v-if="issue.notebook">{{ issue.notebook }}</template>
            <template v-if="issue.page"> 第 {{ issue.page }} 页</template>
            {{ issue.notebook || issue.page ? '：' : '' }}{{ issue.reason }}
          </li>
        </ul>
      </div>
    </template>

    <template #footer>
      <template v-if="phase === 'pick'">
        <button type="button" class="blog-btn is-ghost ui-btn" @click="emit('close')">取消</button>
        <button type="button" class="blog-btn ui-btn" :disabled="!chosen.length" @click="startImport">
          <Download :size="16" aria-hidden="true" />
          <span>{{ chosen.length > 1 ? `搬过来（${chosen.length} 本）` : '搬过来' }}</span>
        </button>
      </template>
      <template v-else-if="phase === 'running'">
        <button type="button" class="blog-btn is-ghost ui-btn" @click="controller?.abort()">取消搬运</button>
      </template>
      <template v-else-if="phase === 'keep'">
        <button type="button" class="blog-btn is-ghost ui-btn ui-btn--danger" @click="removeSoFar">不要了，删掉</button>
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="keepSoFar">留下</button>
      </template>
      <template v-else-if="phase === 'done'">
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="emit('close')">好了</button>
      </template>
    </template>
  </UiDialog>
</template>

<style scoped>
.imp__privacy {
  margin: 0 0 14px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--blog-text-3);
}
.imp__status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 14px 0;
  font-size: 15px;
  color: var(--blog-text-2);
}
.imp__status .ui-spin {
  flex: none;
  color: var(--blog-accent);
}

/* ---------- 能搬的列表 ---------- */
.imp__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 0 12px;
  padding: 0;
  list-style: none;
}
.imp__item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 52px;
  padding: 8px 10px;
  border: 1px solid var(--blog-border);
  border-radius: 12px;
  cursor: pointer;
}
.imp__item:hover {
  border-color: var(--blog-border-strong);
  background: var(--blog-accent-softer);
}
.imp__item--error {
  cursor: default;
}
.imp__item--error:hover {
  border-color: var(--blog-border);
  background: none;
}
.imp__check {
  flex: none;
  width: 20px;
  height: 20px;
  accent-color: var(--blog-accent);
}
.imp__cover {
  flex: none;
  width: 26px;
  height: 34px;
  border-radius: 5px 8px 8px 5px;
  border: 1px solid var(--blog-border);
}
.imp__item--error .imp__cover {
  background: var(--blog-card-alt);
}
.imp__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.imp__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  font-size: 15px;
  color: var(--blog-text);
  overflow-wrap: anywhere;
}
.imp__badge {
  flex: none;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--blog-accent-soft);
  color: var(--blog-accent);
  font-size: 12px;
}
.imp__meta {
  font-size: 13px;
  color: var(--blog-text-3);
}
.imp__meta--error {
  color: var(--ui-danger);
}
.imp__again {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--blog-text-2);
}

/* ---------- 自己写网址名 ---------- */
.imp__manual {
  margin: 6px 0 0;
  padding-top: 12px;
  border-top: 1px dashed var(--blog-border-strong);
}
.imp__manual-row {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}
.imp__manual-row .ui-input {
  flex: 1;
  min-width: 0;
}
.imp__manual-row .ui-btn {
  flex: none;
}

/* ---------- 正在搬、结果 ---------- */
.imp__running {
  padding: 6px 0;
}
.imp__running .ui-progress {
  margin: 4px 0 8px;
}
.imp__count {
  margin: 0;
  font-size: 13px;
  color: var(--blog-text-3);
}
.imp__result {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 16px;
  color: var(--blog-text);
}
.imp__result svg {
  flex: none;
  margin-top: 3px;
  color: var(--blog-accent);
}
.imp__issues {
  margin: 10px 0 0;
}
.imp__issues-title {
  margin: 0 0 4px;
  font-size: 14px;
  color: var(--blog-text-2);
}
.imp__issues ul {
  margin: 0;
  padding-left: 20px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ui-danger);
}
</style>
