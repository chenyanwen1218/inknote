/*
 * 本机存储：笔记本、页、图片都放在这台设备的浏览器里（IndexedDB 的 inknote 数据库）。
 * 接口是 store/types.ts 定好的 StoreApi，备份（sync/）和备份文件（lib/backup-file.ts）也按它来读、写。
 *
 * 三张表：
 *   notebooks  keyPath id    一本笔记本
 *   pages      keyPath id    一页手写（doc 是 InkDoc）
 *   images     keyPath src   页里插的图片。存成 ArrayBuffer 而不是 Blob：旧版 Safari 存进 IndexedDB 的 Blob 过一阵会读不出来
 * 导入 PDF 的背景图不在这里，在 ink/pdf/backgrounds.ts（另一个数据库，名字里带着 blog-，是画板从博客搬过来时定的）。
 *
 * 浏览器打不开 IndexedDB（隐私模式、设置了不让存）、打开太慢、或者写进去时空间满了：
 * 这次写的东西改放在内存里，照常能写、能看，只是刷新页面就没了。界面用 storageMode() 判断，提醒用户。
 * 不会因为存不了就抛错打断写字。
 *
 * 不依赖 Vue，Node 里的测试也能用（scripts/tests/store.test.ts）。
 */
import { isLocalBackground } from '../ink/types'
import { randomInkId } from '../ink/core/doc'
import { backgroundKeyOf, deleteBackgrounds, getBackground, hasBackground, listBackgrounds, putBackground } from '../ink/pdf/backgrounds'
import { SLUG_RE, slugFromTitle, uniqueSlug } from '../lib/notebook'
import type { Notebook, PageRecord, StoreApi, StoreSnapshot, StoredImage } from './types'

const DB_NAME = 'inknote'
const DB_VERSION = 1
const NOTEBOOKS = 'notebooks'
const PAGES = 'pages'
const IMAGES = 'images'
const STORES = [NOTEBOOKS, PAGES, IMAGES] as const
type StoreName = (typeof STORES)[number]
const KEY_PATH: Record<StoreName, string> = { notebooks: 'id', pages: 'id', images: 'src' }
/** 有的浏览器打开数据库时会一直没有回应，等这么久还没打开就先用内存 */
const OPEN_TIMEOUT = 3000

/** 一行数据（存进 IndexedDB 的样子）：图片是 ArrayBuffer，别的原样 */
type Row = Record<string, unknown>

export type StorageMode = 'idb' | 'memory'

/* ---------------- 状态：现在存在哪 ---------------- */

let mode: StorageMode = 'idb'
const listeners = new Set<(m: StorageMode) => void>()

/** 现在存在哪：'idb' 是 IndexedDB，'memory' 是有东西只放在内存里了（刷新就没了） */
export function storageMode(): StorageMode {
  return mode
}

/** 存不了、改放内存的时候通知界面。返回取消订阅的函数 */
export function onStorageModeChange(fn: (m: StorageMode) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function fallBackToMemory() {
  if (mode === 'memory') return
  mode = 'memory'
  for (const fn of [...listeners]) {
    try {
      fn(mode)
    } catch {
      // 界面自己的问题，不影响存东西
    }
  }
}

/* ---------------- 内存里的那一份（用不了 IndexedDB 时，或者某次写失败的兜底） ---------------- */

const mem: Record<StoreName, Map<string, Row>> = { notebooks: new Map(), pages: new Map(), images: new Map() }
/** 删不掉的行：IndexedDB 里还有，但这台设备上当作已经删了 */
const memDeleted: Record<StoreName, Set<string>> = { notebooks: new Set(), pages: new Set(), images: new Set() }

function clone<T>(v: T): T {
  // 读出来的都是新的一份：调用的人改了手里的对象，不会把存着的也改了
  return typeof structuredClone === 'function' ? structuredClone(v) : (JSON.parse(JSON.stringify(v)) as T)
}

/* ---------------- 打开数据库 ---------------- */

let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let factory: IDBFactory | undefined
    try {
      factory = typeof indexedDB === 'undefined' ? undefined : indexedDB
    } catch {
      factory = undefined
    }
    if (!factory) {
      fallBackToMemory()
      return resolve(null)
    }
    let settled = false
    const finish = (db: IDBDatabase | null) => {
      if (settled) {
        db?.close()
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(db)
    }
    const timer = setTimeout(() => {
      finish(null)
      fallBackToMemory()
      // 这次先放在内存里，下次用的时候再试着打开（刚启动、很忙的时候可能只是慢）
      dbPromise = null
    }, OPEN_TIMEOUT)
    let req: IDBOpenDBRequest
    try {
      req = factory.open(DB_NAME, DB_VERSION)
    } catch {
      fallBackToMemory()
      return finish(null)
    }
    req.onupgradeneeded = () => {
      const db = req.result
      for (const name of STORES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: KEY_PATH[name] })
    }
    req.onsuccess = () => {
      const db = req.result
      // 别的标签页要升级数据库，或者连接被浏览器关掉了：下次用的时候重新打开
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      db.onclose = () => {
        dbPromise = null
      }
      // 第一本笔记本存下来时向浏览器申请「持久保存」：答应了以后空间紧张时也不会自动清掉这里的东西
      askPersistent()
      finish(db)
    }
    req.onerror = () => {
      fallBackToMemory()
      finish(null)
    }
  })
  return dbPromise
}

let persistAsked = false
function askPersistent() {
  if (persistAsked) return
  persistAsked = true
  try {
    ;(globalThis.navigator as Navigator | undefined)?.storage?.persist?.()?.catch?.(() => {})
  } catch {
    // 不支持就算了
  }
}

/** iOS Safari 在后台放久了会断开数据库连接，之后的操作报 InvalidStateError，重新打开一次就好 */
function lostConnection(e: unknown): boolean {
  const name = (e as Error)?.name
  const message = String((e as Error)?.message ?? '')
  return name === 'InvalidStateError' || /connection.*(lost|clos)/i.test(message)
}

/** 在一个事务里做事，返回最后一个请求的结果。数据库用不了时返回 null；出错时抛出 */
async function transact<T>(name: StoreName, txMode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest | void): Promise<{ value: T | undefined } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const db = await openDb()
    if (!db) return null
    try {
      const value = await new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction(name, txMode)
        let result: T | undefined
        const req = op(tx.objectStore(name))
        if (req) req.onsuccess = () => (result = req.result as T)
        tx.oncomplete = () => resolve(result)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error ?? new Error('存东西被中断了'))
      })
      return { value }
    } catch (e) {
      if (attempt === 0 && lostConnection(e)) {
        dbPromise = null
        try {
          db.close()
        } catch {
          // 已经关了
        }
        continue
      }
      throw e
    }
  }
  return null
}

/* ---------------- 读、写（IndexedDB + 内存里的兜底） ---------------- */

/**
 * 读出一张表里所有的行（IndexedDB 里的加上内存里的那一份）。
 * strict：读不出来时抛错，而不是当作空表。清理图片、背景图时要用它：读不出来就不知道谁在用，什么都不能删
 */
async function readAll(name: StoreName, strict = false): Promise<Row[]> {
  const key = KEY_PATH[name]
  const rows = new Map<string, Row>()
  let idb: Row[] = []
  try {
    idb = (await transact<Row[]>(name, 'readonly', (s) => s.getAll()))?.value ?? []
  } catch (e) {
    if (strict) throw e
    // 读不出来：只显示内存里的
  }
  for (const r of idb) if (r && typeof r[key] === 'string') rows.set(r[key] as string, r)
  for (const k of memDeleted[name]) rows.delete(k)
  for (const [k, v] of mem[name]) rows.set(k, v)
  return [...rows.values()]
}

async function readOne(name: StoreName, id: string): Promise<Row | undefined> {
  const inMemory = mem[name].get(id)
  if (inMemory) return inMemory
  if (memDeleted[name].has(id)) return undefined
  try {
    return (await transact<Row>(name, 'readonly', (s) => s.get(id)))?.value
  } catch {
    return undefined
  }
}

/** 存一行。存不进 IndexedDB（隐私模式、空间满了）就放进内存，不抛错 */
async function writeRow(name: StoreName, row: Row): Promise<void> {
  const id = row[KEY_PATH[name]] as string
  try {
    if (await transact(name, 'readwrite', (s) => s.put(row))) {
      mem[name].delete(id)
      memDeleted[name].delete(id)
      return
    }
  } catch {
    // 下面放进内存
  }
  fallBackToMemory()
  mem[name].set(id, row)
}

async function removeRow(name: StoreName, id: string): Promise<void> {
  try {
    if (await transact(name, 'readwrite', (s) => s.delete(id))) {
      mem[name].delete(id)
      memDeleted[name].delete(id)
      return
    }
  } catch {
    // 下面记下来当作删了
  }
  fallBackToMemory()
  mem[name].delete(id)
  memDeleted[name].add(id)
}

/** 一次写多行（一个事务）：比一行一行写快很多（选多页一次复制、移动时用）。写不进 IndexedDB 时全部放进内存 */
async function writeRows(name: StoreName, rows: Row[]): Promise<void> {
  if (!rows.length) return
  try {
    if (
      await transact(name, 'readwrite', (s) => {
        for (const r of rows) s.put(r)
      })
    ) {
      for (const r of rows) {
        const id = r[KEY_PATH[name]] as string
        mem[name].delete(id)
        memDeleted[name].delete(id)
      }
      return
    }
  } catch {
    // 下面放进内存
  }
  fallBackToMemory()
  for (const r of rows) mem[name].set(r[KEY_PATH[name]] as string, r)
}

/** 一次删多行（一个事务）。删不掉时全部记下来当作删了 */
async function removeRows(name: StoreName, ids: string[]): Promise<void> {
  if (!ids.length) return
  try {
    if (
      await transact(name, 'readwrite', (s) => {
        for (const id of ids) s.delete(id)
      })
    ) {
      for (const id of ids) {
        mem[name].delete(id)
        memDeleted[name].delete(id)
      }
      return
    }
  } catch {
    // 下面记下来当作删了
  }
  fallBackToMemory()
  for (const id of ids) {
    mem[name].delete(id)
    memDeleted[name].add(id)
  }
}

async function clearStore(name: StoreName): Promise<void> {
  mem[name].clear()
  memDeleted[name].clear()
  let rows: Row[] = []
  try {
    rows = (await transact<Row[]>(name, 'readonly', (s) => s.getAll()))?.value ?? []
  } catch {
    return
  }
  for (const r of rows) {
    const id = r[KEY_PATH[name]] as string
    try {
      if (await transact(name, 'readwrite', (s) => s.delete(id))) continue
    } catch {
      // 下面记下来当作删了
    }
    fallBackToMemory()
    memDeleted[name].add(id)
  }
}

/* ---------------- 图片：Blob ↔ ArrayBuffer ---------------- */

interface ImageRow extends Row {
  src: string
  data: ArrayBuffer
  type: string
  width: number
  height: number
  ext: string
  updated: number
}

function extOf(blob: Blob): string {
  const type = blob.type
  if (type === 'image/webp') return 'webp'
  if (type === 'image/png') return 'png'
  if (type === 'image/gif') return 'gif'
  return 'jpg'
}

/** 备份里的图片：ArrayBuffer → Blob */
function imageFromRow(r: ImageRow): StoredImage {
  return {
    src: r.src,
    blob: new Blob([r.data], { type: r.type || 'image/webp' }),
    width: r.width,
    height: r.height,
    ext: r.ext,
    updated: r.updated
  }
}

/* ---------------- 笔记本、页 ---------------- */

const DEFAULT_COVER = { color: '#f4b6c8', style: 'plain' as const }
const DEFAULT_PAPER = { kind: 'grid' as const, color: '#ffffff' }

function nowMs() {
  return Date.now()
}

/** 一本笔记本现在所有的页，按 pageOrder 排好；不在顺序里的页排在最后（按写的时间） */
async function pagesOf(notebook: Notebook, all?: PageRecord[]): Promise<PageRecord[]> {
  const rows = all ?? ((await readAll(PAGES)) as unknown as PageRecord[])
  const mine = rows.filter((p) => p.notebookId === notebook.id)
  const order = new Map(notebook.pageOrder.map((id, i) => [id, i]))
  return mine.sort((a, b) => {
    const ia = order.get(a.id)
    const ib = order.get(b.id)
    if (ia !== undefined && ib !== undefined) return ia - ib
    if (ia !== undefined) return -1
    if (ib !== undefined) return 1
    return a.updated - b.updated
  })
}

async function notebookOfPage(notebookId: string): Promise<Notebook | null> {
  const row = await readOne(NOTEBOOKS, notebookId)
  return row ? (row as unknown as Notebook) : null
}

/* ---------------- 界面用的变化通知 ---------------- */

type ChangeListener = () => void
const changeListeners = new Set<ChangeListener>()

/** 笔记本、页、图片有变化时通知界面（界面自己重新读）。返回取消订阅的函数 */
export function onStoreChange(fn: ChangeListener): () => void {
  changeListeners.add(fn)
  return () => changeListeners.delete(fn)
}

function notify() {
  for (const fn of [...changeListeners]) {
    try {
      fn()
    } catch {
      // 界面自己的问题
    }
  }
}

/** 页里用到的图片地址（插入的图片，不是背景图） */
function imageSrcsOf(page: PageRecord, into: Set<string>): void {
  const items = page.doc?.items
  if (!Array.isArray(items)) return
  for (const it of items) if (it && it.type === 'image' && typeof it.src === 'string') into.add(it.src)
}

/** 页的背景图（导入 PDF 的那一页），没有返回 '' */
export function backgroundOfDoc(doc: { paper?: { image?: string } } | null | undefined): string {
  const img = doc?.paper?.image
  return isLocalBackground(img) ? img : ''
}

/**
 * 删掉再也没有页用到的背景图。candidates：刚删掉的页用过的背景图。
 * 拿不准的时候（有一页读不出来，不知道它用了什么）什么都不删。返回删掉了几张
 */
export async function cleanupBackgrounds(candidates: string[]): Promise<number> {
  const list = [...new Set(candidates.filter(isLocalBackground))]
  if (!list.length) return 0
  try {
    const used = new Set<string>()
    const rows = (await readAll(PAGES, true)) as unknown as PageRecord[]
    for (const p of rows) {
      const bg = backgroundOfDoc(p.doc)
      if (bg) used.add(bg)
    }
    const here = new Set((await listBackgrounds()).map((b) => b.src))
    const drop = list.filter((src) => !used.has(src) && here.has(src))
    if (drop.length) await deleteBackgrounds(drop)
    return drop.length
  } catch {
    return 0
  }
}

/* ---------------- 本机数据的数量（设置页「本机数据」用） ---------------- */

export interface LocalCounts {
  notebooks: number
  pages: number
  /** 页里插的图片（导入 PDF 的背景图不在里面，那些在 ink/pdf/backgrounds.ts） */
  images: number
}

/** 这台设备上现在有多少本笔记本、多少页、多少张图。读不出来的一律算 0 */
export async function countLocalData(): Promise<LocalCounts> {
  const count = async (name: StoreName) => (await readAll(name)).length
  const [notebooks, pages, images] = await Promise.all([count(NOTEBOOKS), count(PAGES), count(IMAGES)])
  return { notebooks, pages, images }
}

/* ---------------- StoreApi ---------------- */

export const store: StoreApi = {
  async listNotebooks(): Promise<Notebook[]> {
    const rows = (await readAll(NOTEBOOKS)) as unknown as Notebook[]
    return rows.sort((a, b) => b.updated - a.updated || b.created - a.created)
  },

  async getNotebook(id: string): Promise<Notebook | null> {
    const row = await readOne(NOTEBOOKS, id)
    return row ? clone(row as unknown as Notebook) : null
  },

  async createNotebook(input): Promise<Notebook> {
    const list = (await readAll(NOTEBOOKS)) as unknown as Notebook[]
    const taken = new Set(list.map((n) => n.slug))
    let slug = (input.slug ?? '').trim().toLowerCase()
    if (!SLUG_RE.test(slug)) slug = slugFromTitle(input.title, nowMs())
    slug = uniqueSlug(slug, taken)
    const t = nowMs()
    const notebook: Notebook = {
      id: `nb-${randomInkId(8)}`,
      slug,
      title: input.title.trim() || '新的笔记本',
      description: input.description?.trim() || undefined,
      cover: input.cover ? { ...input.cover } : { ...DEFAULT_COVER },
      paper: input.paper ? { ...input.paper } : { ...DEFAULT_PAPER },
      size: input.size ?? 'a4-portrait',
      created: input.created ?? t,
      updated: t,
      pageOrder: [],
      example: input.example || undefined
    }
    await writeRow(NOTEBOOKS, notebook as unknown as Row)
    notify()
    return notebook
  },

  async updateNotebook(id, patch): Promise<Notebook> {
    const current = await notebookOfPage(id)
    if (!current) throw new Error('这本笔记本已经不在了。')
    const next: Notebook = { ...current, ...patch, id: current.id, created: current.created, updated: nowMs() }
    if (patch.slug !== undefined && !SLUG_RE.test(next.slug)) next.slug = current.slug
    await writeRow(NOTEBOOKS, next as unknown as Row)
    notify()
    return next
  },

  async deleteNotebook(id): Promise<void> {
    const notebook = await notebookOfPage(id)
    const pages = notebook ? await pagesOf(notebook) : []
    for (const p of pages) await removeRow(PAGES, p.id)
    await removeRow(NOTEBOOKS, id)
    await cleanupBackgrounds(pages.map((p) => backgroundOfDoc(p.doc)))
    await store.cleanupImages()
    notify()
  },

  async listPages(notebookId): Promise<PageRecord[]> {
    const notebook = await notebookOfPage(notebookId)
    if (!notebook) return []
    const pages = await pagesOf(notebook)
    return pages.map((p) => clone(p))
  },

  async getPage(id): Promise<PageRecord | null> {
    const row = await readOne(PAGES, id)
    return row ? clone(row as unknown as PageRecord) : null
  },

  async savePage(page): Promise<void> {
    const record: PageRecord = { ...page, updated: page.updated || nowMs() }
    await writeRow(PAGES, record as unknown as Row)
    const notebook = await notebookOfPage(record.notebookId)
    if (notebook) {
      const pageOrder = notebook.pageOrder.includes(record.id) ? notebook.pageOrder : [...notebook.pageOrder, record.id]
      await writeRow(NOTEBOOKS, { ...notebook, pageOrder, updated: nowMs() } as unknown as Row)
    }
    notify()
  },

  async deletePage(id): Promise<void> {
    const row = (await readOne(PAGES, id)) as unknown as PageRecord | undefined
    await removeRow(PAGES, id)
    if (row) {
      const notebook = await notebookOfPage(row.notebookId)
      if (notebook && notebook.pageOrder.includes(id)) {
        await writeRow(NOTEBOOKS, { ...notebook, pageOrder: notebook.pageOrder.filter((x) => x !== id), updated: nowMs() } as unknown as Row)
      }
      await cleanupBackgrounds([backgroundOfDoc(row.doc)])
      await store.cleanupImages()
    }
    notify()
  },

  async reorderPages(notebookId, ids): Promise<void> {
    const notebook = await notebookOfPage(notebookId)
    if (!notebook) return
    const pages = await pagesOf(notebook)
    const exists = new Set(pages.map((p) => p.id))
    const order = [...new Set(ids.filter((id) => exists.has(id)))]
    // 顺序里没提到的页排在最后，不会弄丢
    for (const p of pages) if (!order.includes(p.id)) order.push(p.id)
    await writeRow(NOTEBOOKS, { ...notebook, pageOrder: order, updated: nowMs() } as unknown as Row)
    notify()
  },

  async copyPage(pageId, toNotebookId): Promise<PageRecord> {
    const row = (await readOne(PAGES, pageId)) as unknown as PageRecord | undefined
    if (!row) throw new Error('这一页已经不在了。')
    const target = await notebookOfPage(toNotebookId)
    if (!target) throw new Error('要复制到的那本笔记本已经不在了。')
    // 图片和 PDF 背景图引用同一份，不复制文件；原来那一页不动
    const page: PageRecord = { id: randomInkId(), notebookId: target.id, doc: clone(row.doc), updated: row.updated || nowMs() }
    await writeRow(PAGES, page as unknown as Row)
    const pageOrder = target.pageOrder.includes(page.id) ? target.pageOrder : [...target.pageOrder, page.id]
    await writeRow(NOTEBOOKS, { ...target, pageOrder, updated: nowMs() } as unknown as Row)
    notify()
    return clone(page)
  },

  async movePage(pageId, toNotebookId): Promise<PageRecord> {
    const row = (await readOne(PAGES, pageId)) as unknown as PageRecord | undefined
    if (!row) throw new Error('这一页已经不在了。')
    if (row.notebookId === toNotebookId) throw new Error('这一页就在这本笔记本里，不用移。')
    const target = await notebookOfPage(toNotebookId)
    if (!target) throw new Error('要移到的那本笔记本已经不在了。')
    const moved: PageRecord = { ...row, notebookId: target.id }
    await writeRow(PAGES, moved as unknown as Row)
    // 从原来那本的顺序里拿掉，加到目标的最后；两本的「更新于」都跟着变
    const source = await notebookOfPage(row.notebookId)
    if (source) await writeRow(NOTEBOOKS, { ...source, pageOrder: source.pageOrder.filter((x) => x !== pageId), updated: nowMs() } as unknown as Row)
    const pageOrder = target.pageOrder.includes(pageId) ? target.pageOrder : [...target.pageOrder, pageId]
    await writeRow(NOTEBOOKS, { ...target, pageOrder, updated: nowMs() } as unknown as Row)
    notify()
    return clone(moved)
  },

  /* ---- 一次处理多页：选多页时用。先整批读齐、检查过再动手，写在一个事务里，只通知界面一次 ---- */

  async copyPages(pageIds, toNotebookId): Promise<PageRecord[]> {
    const ids = [...new Set(pageIds)]
    if (!ids.length) return []
    const target = await notebookOfPage(toNotebookId)
    if (!target) throw new Error('要复制到的那本笔记本已经不在了。')
    // 先都读出来：有一页不在了就整批不做，不会复制了一半
    const rows: PageRecord[] = []
    for (const id of ids) {
      const row = (await readOne(PAGES, id)) as unknown as PageRecord | undefined
      if (!row) throw new Error('有页已经不在了（可能刚删掉），这次什么都没复制。')
      rows.push(row)
    }
    const t = nowMs()
    // 图片和 PDF 背景图引用同一份，不复制文件；原来的页不动
    const made: PageRecord[] = rows.map((row) => ({ id: randomInkId(), notebookId: target.id, doc: clone(row.doc), updated: row.updated || t }))
    await writeRows(PAGES, made as unknown as Row[])
    const pageOrder = [...target.pageOrder]
    for (const p of made) if (!pageOrder.includes(p.id)) pageOrder.push(p.id)
    await writeRow(NOTEBOOKS, { ...target, pageOrder, updated: t } as unknown as Row)
    notify()
    return made.map((p) => clone(p))
  },

  async movePages(pageIds, toNotebookId): Promise<PageRecord[]> {
    const ids = [...new Set(pageIds)]
    if (!ids.length) return []
    const target = await notebookOfPage(toNotebookId)
    if (!target) throw new Error('要移到的那本笔记本已经不在了。')
    const rows: PageRecord[] = []
    for (const id of ids) {
      const row = (await readOne(PAGES, id)) as unknown as PageRecord | undefined
      if (!row) throw new Error('有页已经不在了（可能刚删掉），这次什么都没移。')
      if (row.notebookId === toNotebookId) throw new Error('要移的页就在那本笔记本里，不用移。')
      rows.push(row)
    }
    const moved: PageRecord[] = rows.map((row) => ({ ...row, notebookId: target.id }))
    await writeRows(PAGES, moved as unknown as Row[])
    const t = nowMs()
    const idSet = new Set(ids)
    // 从原来那本的顺序里拿掉（页记在哪本就从哪本拿），加到目标的最后；两本的「更新于」都跟着变
    for (const from of new Set(rows.map((r) => r.notebookId))) {
      const source = await notebookOfPage(from)
      if (source) await writeRow(NOTEBOOKS, { ...source, pageOrder: source.pageOrder.filter((x) => !idSet.has(x)), updated: t } as unknown as Row)
    }
    const pageOrder = [...target.pageOrder]
    for (const id of ids) if (!pageOrder.includes(id)) pageOrder.push(id)
    await writeRow(NOTEBOOKS, { ...target, pageOrder, updated: t } as unknown as Row)
    notify()
    return moved.map((p) => clone(p))
  },

  async deletePages(pageIds): Promise<void> {
    const ids = [...new Set(pageIds)]
    if (!ids.length) return
    // 已经不在的页跳过（删除不怕重复），其余照删
    const rows: PageRecord[] = []
    for (const id of ids) {
      const row = (await readOne(PAGES, id)) as unknown as PageRecord | undefined
      if (row) rows.push(row)
    }
    await removeRows(PAGES, ids)
    const t = nowMs()
    const idSet = new Set(ids)
    for (const from of new Set(rows.map((r) => r.notebookId))) {
      const notebook = await notebookOfPage(from)
      if (notebook && notebook.pageOrder.some((x) => idSet.has(x))) {
        await writeRow(NOTEBOOKS, { ...notebook, pageOrder: notebook.pageOrder.filter((x) => !idSet.has(x)), updated: t } as unknown as Row)
      }
    }
    // 没人用的图片、背景图清理一次就好（不是每页清一次）
    await cleanupBackgrounds(rows.map((r) => backgroundOfDoc(r.doc)))
    await store.cleanupImages()
    notify()
  },

  async putImage(src, blob, meta): Promise<void> {
    const row: ImageRow = {
      src,
      data: await blob.arrayBuffer(),
      type: blob.type || (meta.ext === 'webp' ? 'image/webp' : 'image/jpeg'),
      width: meta.width,
      height: meta.height,
      ext: meta.ext || extOf(blob),
      updated: nowMs()
    }
    await writeRow(IMAGES, row)
    notify()
  },

  async getImage(src): Promise<Blob | null> {
    const row = (await readOne(IMAGES, src)) as unknown as ImageRow | undefined
    if (!row?.data) return null
    return new Blob([row.data], { type: row.type || 'image/webp' })
  },

  /**
   * 删掉再也没有页用到的图片。保守：只要有一页读不出来（不知道它用了什么），或者一张图片的名字都看不出来，就什么都不删。
   * 返回删掉了几张（读不出来时返回 0，什么都没删）
   */
  async cleanupImages(): Promise<number> {
    let pages: PageRecord[]
    let images: ImageRow[]
    try {
      pages = (await readAll(PAGES, true)) as unknown as PageRecord[]
      images = (await readAll(IMAGES, true)) as unknown as ImageRow[]
    } catch {
      return 0
    }
    const used = new Set<string>()
    for (const p of pages) {
      if (!p || !Array.isArray(p.doc?.items)) return 0
      imageSrcsOf(p, used)
    }
    let removed = 0
    for (const img of images) {
      if (!img?.src) continue
      if (!used.has(img.src)) {
        await removeRow(IMAGES, img.src)
        removed++
      }
    }
    return removed
  },

  async snapshot(): Promise<StoreSnapshot> {
    const notebooks = clone((await readAll(NOTEBOOKS)) as unknown as Notebook[])
    const pages = clone((await readAll(PAGES)) as unknown as PageRecord[])
    const images = ((await readAll(IMAGES)) as unknown as ImageRow[]).map(imageFromRow)
    const backgrounds: StoreSnapshot['backgrounds'] = []
    for (const info of await listBackgrounds()) {
      const blob = await getBackground(info.src)
      if (!blob) continue
      backgrounds.push({ src: info.src, blob, width: info.width, height: info.height, ext: info.ext })
    }
    return { notebooks, pages, images, backgrounds }
  },

  async restore(data): Promise<void> {
    for (const name of STORES) await clearStore(name)
    for (const n of data.notebooks ?? []) await writeRow(NOTEBOOKS, n as unknown as Row)
    for (const p of data.pages ?? []) await writeRow(PAGES, p as unknown as Row)
    for (const img of data.images ?? []) {
      await writeRow(IMAGES, {
        src: img.src,
        data: await img.blob.arrayBuffer(),
        type: img.blob.type || 'image/webp',
        width: img.width,
        height: img.height,
        ext: img.ext,
        updated: img.updated || nowMs()
      })
    }
    // 背景图：先清掉这台设备上原来的，再放备份里的
    await deleteBackgrounds((await listBackgrounds()).map((b) => b.src))
    for (const bg of data.backgrounds ?? []) {
      const key = isLocalBackground(bg.src) ? bg.src.slice('local:'.length) : ''
      if (!key) continue
      await putBackground(key, bg.blob, { width: bg.width, height: bg.height, ext: bg.ext === 'webp' ? 'webp' : 'jpg' })
    }
    notify()
  },

  async addData(data, opts): Promise<void> {
    const list = data ?? ({} as StoreSnapshot)
    const total = (list.notebooks?.length ?? 0) + (list.pages?.length ?? 0) + (list.images?.length ?? 0) + (list.backgrounds?.length ?? 0)
    let done = 0
    const step = () => opts?.onProgress?.(++done, total)
    for (const n of list.notebooks ?? []) {
      if (opts?.signal?.aborted) throw cancelled()
      await writeRow(NOTEBOOKS, n as unknown as Row)
      step()
    }
    for (const p of list.pages ?? []) {
      if (opts?.signal?.aborted) throw cancelled()
      await writeRow(PAGES, p as unknown as Row)
      step()
    }
    for (const img of list.images ?? []) {
      if (opts?.signal?.aborted) throw cancelled()
      // 这台设备上已经有这张图就不动（同一个地址只存一份）
      if (!(await readOne(IMAGES, img.src))) {
        await writeRow(IMAGES, {
          src: img.src,
          data: await img.blob.arrayBuffer(),
          type: img.blob.type || 'image/webp',
          width: img.width,
          height: img.height,
          ext: img.ext,
          updated: img.updated || nowMs()
        })
      }
      step()
    }
    for (const bg of list.backgrounds ?? []) {
      if (opts?.signal?.aborted) throw cancelled()
      const key = backgroundKeyOf(bg.src)
      if (key && !(await hasBackground(bg.src))) {
        await putBackground(key, bg.blob, { width: bg.width, height: bg.height, ext: bg.ext === 'webp' ? 'webp' : 'jpg' })
      }
      step()
    }
    notify()
  }
}

/** 取消：名字用 AbortError，和别的模块（备份到 GitHub、导出 PDF）一致 */
function cancelled(): Error {
  const e = new Error('已取消')
  e.name = 'AbortError'
  return e
}

/**
 * 网址名的规则和生成方法在 lib/notebook.ts（slugFromTitle、uniqueSlug、slugProblem）：
 * 界面上新建笔记本、这里建笔记本用的是同一套。
 */
export { slugFromTitle, uniqueSlug }
