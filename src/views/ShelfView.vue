<script setup lang="ts">
/*
 * 书架（#/）：所有笔记本，一本一个封面（颜色 + 花纹 + 名字 + 页数 + 更新时间）。
 * 第一次打开时放一本示例笔记本（2 页，标着「示例」，可以删）。
 * 封面下面有「改信息」「删除」；点封面打开那一本。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import BookImage from 'lucide-vue-next/dist/esm/icons/book-image.js'
import Plus from 'lucide-vue-next/dist/esm/icons/plus.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import CircleAlert from 'lucide-vue-next/dist/esm/icons/circle-alert.js'
import CardHead from '@/components/ui/CardHead.vue'
import { showToast } from '@/components/ui/toast'
import NotebookCover from '@/components/notebooks/NotebookCover.vue'
import NotebookFormDialog from '@/components/notebooks/NotebookFormDialog.vue'
import DeleteNotebookDialog from '@/components/notebooks/DeleteNotebookDialog.vue'
import { refreshNotebooks, notebooks, notebooksError, notebooksReady, watchStore, errorText } from '@/store/state'
import { store } from '@/store/db'
import { examplePages } from '@/lib/example'
import { clearThumbs } from '@/components/notebooks/thumbs'
import type { Notebook } from '@/store/types'
import '@/styles/ui.css'

const creating = ref(false)
const editing = ref<Notebook | null>(null)
const deleting = ref<Notebook | null>(null)
const empty = computed(() => notebooksReady.value && !notebooks.value.length)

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

    <ul v-else class="shelf__grid">
      <li v-for="nb in notebooks" :key="nb.id" class="shelf__item">
        <NotebookCover :notebook="nb" />
        <div class="shelf__actions">
          <button type="button" class="ui-link-btn" :aria-label="`改「${nb.title}」的信息`" @click="editing = nb">改信息</button>
          <button type="button" class="ui-link-btn shelf__danger" :aria-label="`删除「${nb.title}」`" @click="deleting = nb">删除</button>
        </div>
      </li>
      <li class="shelf__item shelf__new">
        <button type="button" class="shelf__new-btn" @click="creating = true">
          <Plus :size="26" aria-hidden="true" />
          <span>新建笔记本</span>
        </button>
      </li>
    </ul>

    <NotebookFormDialog v-if="creating" @close="creating = false" @saved="(nb) => showToast(`建好了「${nb.title}」。`)" />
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
  .shelf__grid {
    grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
    gap: 18px 12px;
  }
}
</style>
