/*
 * 界面用的那一层：把 store/db.ts（IndexedDB）包成 Vue 能用的样子。
 * - 笔记本列表、一本笔记本的页，读出来放在这里，界面直接用；
 * - 图片（页里插的、导入 PDF 的背景图）统一从这里拿，画板、页面显示、导出 PDF 都用同一个 resolveImage；
 * - 现在存在哪（IndexedDB 还是只能放内存）也在这里，界面据此提醒「这次写的东西刷新就没了」。
 */
import { computed, ref, shallowRef } from 'vue'
import type { InkImageResolver, InkImageStore } from '../ink/types'
import { isLocalBackground } from '../ink/types'
import { randomInkId } from '../ink/core/doc'
import { getBackground, hasBackground } from '../ink/pdf/backgrounds'
import { onStorageModeChange, onStoreChange, storageMode, store } from './db'
import type { Notebook, PageRecord } from './types'

/** 现在存在哪：'memory' 时有东西只放在内存里，刷新页面就没了 */
export const mode = ref(storageMode())
onStorageModeChange((m) => (mode.value = m))
export const persistent = computed(() => mode.value === 'idb')

export const notebooks = shallowRef<Notebook[]>([])
export const notebooksReady = ref(false)
export const notebooksError = ref('')

export async function refreshNotebooks(): Promise<void> {
  try {
    notebooks.value = await store.listNotebooks()
    notebooksError.value = ''
  } catch (e) {
    notebooksError.value = errorText(e)
  } finally {
    notebooksReady.value = true
  }
}

export function notebookBySlug(slug: string): Notebook | null {
  return notebooks.value.find((n) => n.slug === slug) ?? null
}

/* ---------- 一本笔记本的页 ---------- */

export const pages = shallowRef<PageRecord[]>([])
export const pagesReady = ref(false)

export async function refreshPages(notebookId: string): Promise<void> {
  pages.value = await store.listPages(notebookId)
  pagesReady.value = true
}

export function resetPages(): void {
  pages.value = []
  pagesReady.value = false
}

/* ---------- 图片 ---------- */

/**
 * 画板、页面显示、导出 PDF 都用它：页里插的图片从 store 拿，local: 开头的是导入 PDF 的背景图，
 * 从 ink/pdf/backgrounds.ts 拿（另一个数据库，只在这台设备上）
 */
export const resolveImage: InkImageResolver = async (src: string) => {
  try {
    if (isLocalBackground(src)) return await getBackground(src)
    return await store.getImage(src)
  } catch {
    return null
  }
}

/** 画板里插入一张图片：存进 store，返回页里用的地址 */
export const storeImage: InkImageStore = async (blob, info) => {
  const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/png' ? 'png' : blob.type === 'image/gif' ? 'gif' : 'jpg'
  const src = `/ink/images/${randomInkId()}.${ext}`
  await store.putImage(src, blob, { width: info.width, height: info.height, ext })
  return src
}

/* ---------- 背景图在这台设备上吗 ---------- */

/** 'local:<名字>' → 这台设备上有没有（没查过的不在里面） */
export const backgroundHere = ref<Record<string, boolean>>({})

export async function checkBackgrounds(srcs: string[]): Promise<void> {
  const list = [...new Set(srcs.filter(isLocalBackground))]
  if (!list.length) return
  await Promise.all(
    list.map(async (src) => {
      let here = false
      try {
        here = await hasBackground(src)
      } catch {
        here = false
      }
      backgroundHere.value = { ...backgroundHere.value, [src]: here }
    })
  )
}

/* ---------- 存储有变化时重新读 ---------- */

/** 笔记本、页有变化（包括备份恢复换了一整份数据）：重新读一遍 */
export function watchStore(onChange: () => void): () => void {
  return onStoreChange(onChange)
}

/* ---------- 说明 ---------- */

/** 出错时给人看的中文 */
export function errorText(e: unknown): string {
  const msg = (e as Error)?.message ?? ''
  if (/quota|space|空间/i.test(msg) || (e as Error)?.name === 'QuotaExceededError') return '这台设备存的东西太多了，存不下了。删掉一些不用的笔记本、图片再试试。'
  if (/[一-鿿]/.test(msg)) return msg
  return '出错了，请稍后再试。'
}
