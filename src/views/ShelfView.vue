<script setup lang="ts">
/*
 * 书架（#/）：所有笔记本，一本一个封面（颜色 + 花纹 + 名字 + 页数 + 更新时间）。
 * 第一次打开时放一本示例笔记本（2 页，标着「示例」，可以删）。
 * 多了以后顶上有个搜索框：按名字、介绍、网址名找；旁边能换「最近更新 / 名字」的顺序。
 * 封面下面有「改信息」「删除」；点封面打开那一本。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import BookImage from 'lucide-vue-next/dist/esm/icons/book-image.js'
import BookDown from 'lucide-vue-next/dist/esm/icons/book-down.js'
import Plus from 'lucide-vue-next/dist/esm/icons/plus.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import CircleAlert from 'lucide-vue-next/dist/esm/icons/circle-alert.js'
import Search from 'lucide-vue-next/dist/esm/icons/search.js'
import X from 'lucide-vue-next/dist/esm/icons/x.js'
import CardHead from '@/components/ui/CardHead.vue'
import { showToast } from '@/components/ui/toast'
import NotebookCover from '@/components/notebooks/NotebookCover.vue'
import NotebookFormDialog from '@/components/notebooks/NotebookFormDialog.vue'
import DeleteNotebookDialog from '@/components/notebooks/DeleteNotebookDialog.vue'
import ImportFromBlogDialog from '@/components/notebooks/ImportFromBlogDialog.vue'
import { refreshNotebooks, notebooks, notebooksError, notebooksReady, watchStore, errorText } from '@/store/state'
import { store } from '@/store/db'
import { examplePages } from '@/lib/example'
import { clearThumbs } from '@/components/notebooks/thumbs'
import { filterNotebooks, normalizeQuery, SHELF_SORTS, sortNotebooks, type ShelfSort } from '@/lib/search'
import type { Notebook } from '@/store/types'
import '@/styles/ui.css'

const creating = ref(false)
const importing = ref(false)
const editing = ref<Notebook | null>(null)
const deleting = ref<Notebook | null>(null)
const empty = computed(() => notebooksReady.value && !notebooks.value.length)

/* ---------- 找一本、排序 ---------- */

const query = ref('')
const searching = computed(() => normalizeQuery(query.value) !== '')
const sort = ref<ShelfSort>(loadSort())
const shown = computed(() => sortNotebooks(filterNotebooks(notebooks.value, query.value), sort.value))

// 上次选的排序还记着（不让存就算了，每次都从「最近更新」开始）
function loadSort(): ShelfSort {
  try {
    return localStorage.getItem('inknote-shelf-sort') === 'title' ? 'title' : 'updated'
  } catch {
    return 'updated'
  }
}
function onSortChange() {
  try {
    localStorage.setItem('inknote-shelf-sort', sort.value)
  } catch {
    // 记不住就记不住
  }
}
function clearQuery() {
  query.value = ''
}

/* ---------- 第一次打开：放一本示例 ---------- */

const EXAMPLE_FLAG = 'inknote-example-seen'

async function ensureExample() {
  try {
    if (localStorage.getItem(EXAMPLE_FLAG)) return
    localStorage.setItem(EXAMPLE_FLAG, '1')
    if ((await store.listNotebooks()).length) return
    const nb = await store.createNotebook({
      title: '示例笔记本',
      description: '看看手写笔记大概的样子：第 1 页有一条胶带，点一下就能揭开。不需要的话可以删掉。',
      slug: 'example',
      cover: { color: '#f4b6c8', style: 'sakura' },
      paper: { kind: 'grid', color: '#ffffff' },
      size: 'a4-portrait',
      example: true
    })
    for (const page of examplePages(nb.id)) await store.savePage(page)
  } catch {
    // 放不进去就算了，照样能用（可能是浏览器不让存东西）
  }
}

async function load() {
  await ensureExample()
  await refreshNotebooks()
}

function onDeleted() {
  clearThumbs()
  showToast('笔记本删掉了。')
  void refreshNotebooks()
}

// 备份恢复换了一整份数据：重新读一遍
const stop = watchStore(() => void refreshNotebooks())

onMounted(async () => {
  try {
    await load()
  } catch (e) {
    showToast(errorText(e), true)
  }
})
onBeforeUnmount(stop)
</script>

<template>
  <section class="blog-card shelf">
    <CardHead :icon="BookImage" title="书架" :meta="notebooksReady ? `${notebooks.length} 本` : ''">
      <template #end>
        <button type="button" class="blog-btn is-ghost ui-btn shelf__import" aria-label="从博客导入手写笔记本" @click="importing = true">
          <BookDown :size="16" aria-hidden="true" />
          <span class="shelf__import-text">从博客导入</span>
        </button>
        <button type="button" class="blog-btn ui-btn" @click="creating = true">
          <Plus :size="16" aria-hidden="true" />
          <span>新建笔记本</span>
        </button>
      </template>
    </CardHead>

    <p class="shelf__hint">笔记本和写的页都存在这台设备上，写完自动存，不用点发布。</p>

    <p v-if="notebooksError" class="ui-error" role="alert">
      <CircleAlert :size="16" aria-hidden="true" />
      <span>{{ notebooksError }}</span>
    </p>

    <p v-if="!notebooksReady" class="shelf__loading" role="status">
      <LoaderCircle class="ui-spin" :size="18" aria-hidden="true" />
      <span>正在打开书架…</span>
    </p>

    <p v-else-if="empty" class="shelf__empty">书架还是空的，点「新建笔记本」开始写吧。</p>

    <template v-else>
      <div class="shelf__tools">
        <div class="shelf__search" role="search">
          <Search class="shelf__search-icon" :size="16" aria-hidden="true" />
          <input
            v-model="query"
            type="search"
            class="ui-input shelf__search-input"
            placeholder="找一本：名字、介绍、网址名"
            aria-label="找笔记本"
            autocomplete="off"
            enterkeyhint="search"
            @keydown.esc="clearQuery"
          />
          <button v-if="query" type="button" class="shelf__search-clear" aria-label="清掉" @click="clearQuery">
            <X :size="16" aria-hidden="true" />
          </button>
        </div>
        <select v-model="sort" class="ui-input shelf__sort" aria-label="笔记本的顺序" @change="onSortChange">
          <option v-for="s in SHELF_SORTS" :key="s.value" :value="s.value">{{ s.label }}</option>
        </select>
      </div>

      <p v-if="searching && shown.length" class="shelf__found" role="status">找到 {{ shown.length }} 本</p>
      <p v-else-if="searching" class="shelf__found" role="status">
        <span>没有找到「{{ normalizeQuery(query) }}」，换个词试试。</span>
        <button type="button" class="ui-link-btn" @click="clearQuery">清掉</button>
      </p>

      <ul v-if="shown.length" class="shelf__grid">
        <li v-for="nb in shown" :key="nb.id" class="shelf__item">
          <NotebookCover :notebook="nb" />
          <div class="shelf__actions">
            <button type="button" class="ui-link-btn" :aria-label="`改「${nb.title}」的信息`" @click="editing = nb">改信息</button>
            <button type="button" class="ui-link-btn shelf__danger" :aria-label="`删除「${nb.title}」`" @click="deleting = nb">删除</button>
          </div>
        </li>
        <li v-if="!searching" class="shelf__item shelf__new">
          <button type="button" class="shelf__new-btn" @click="creating = true">
            <Plus :size="26" aria-hidden="true" />
            <span>新建笔记本</span>
          </button>
        </li>
      </ul>
    </template>

    <NotebookFormDialog v-if="creating" @close="creating = false" @saved="(nb) => showToast(`建好了「${nb.title}」。`)" />
    <ImportFromBlogDialog v-if="importing" @close="importing = false" />
    <NotebookFormDialog v-if="editing" :notebook="editing" @close="editing = null" @saved="() => showToast('改好了。')" />
    <DeleteNotebookDialog v-if="deleting" :notebook="deleting" @close="deleting = null" @deleted="onDeleted" />
  </section>
</template>

<style scoped>
.shelf {
  padding: 24px 28px 32px;
}
.shelf__hint {
  margin: 6px 0 18px;
  font-size: 14px;
  color: var(--blog-text-3);
}

/* ---------- 找一本、排序 ---------- */
.shelf__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 0 0 16px;
}
.shelf__search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1 1 260px;
  min-width: 0;
}
.shelf__search-icon {
  position: absolute;
  left: 12px;
  color: var(--blog-text-3);
  pointer-events: none;
}
.shelf__search-input {
  padding-left: 36px;
  padding-right: 44px;
  border-radius: 999px;
}
/* Safari 自带的「叉」和我们的清掉按钮重复，藏起来 */
.shelf__search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
  appearance: none;
}
.shelf__search-clear {
  position: absolute;
  right: 0;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  color: var(--blog-text-3);
}
.shelf__search-clear:hover {
  color: var(--blog-accent);
  background: var(--blog-accent-softer);
}
.shelf__sort {
  flex: 0 0 auto;
  width: auto;
  padding-right: 8px;
  border-radius: 999px;
  color: var(--blog-text-2);
}
.shelf__found {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  margin: 0 0 14px;
  font-size: 14px;
  color: var(--blog-text-2);
}
.shelf__found .ui-link-btn {
  min-height: 44px;
}
.shelf__loading,
.shelf__empty {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 28px 4px;
  color: var(--blog-text-3);
  font-size: 15px;
}
.shelf__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  gap: 22px 18px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.shelf__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.shelf__actions {
  display: flex;
  justify-content: center;
  gap: 4px;
}
.shelf__actions .ui-link-btn {
  min-height: 36px;
  font-size: 13px;
  color: var(--blog-text-3);
}
.shelf__actions .ui-link-btn:hover {
  color: var(--blog-accent);
}
.shelf__danger:hover {
  color: var(--ui-danger) !important;
}
.shelf__new-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  aspect-ratio: 0.74;
  border: 2px dashed var(--blog-border-strong);
  border-radius: 12px;
  color: var(--blog-text-3);
  font-size: 14px;
}
.shelf__new-btn:hover {
  border-color: var(--blog-border-glow);
  color: var(--blog-accent);
  background: var(--blog-accent-softer);
}

@media (max-width: 640px) {
  .shelf {
    padding: 18px 14px 24px;
  }
  .shelf__search {
    flex-basis: 100%;
  }
  .shelf__grid {
    grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
    gap: 18px 12px;
  }
}
/* 屏幕窄的时候「从博客导入」只留图标，别把「新建笔记本」挤没了 */
@media (max-width: 560px) {
  .shelf__import-text {
    display: none;
  }
  .shelf__import {
    min-width: 44px;
    justify-content: center;
  }
}
</style>
