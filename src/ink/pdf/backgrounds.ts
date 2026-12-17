/*
 * 背景图的存放处：导入 PDF 时每一页变成一张背景图，存在这台设备的浏览器里（IndexedDB 的 blog-ink-backgrounds 数据库），
 * 不发布到网站（这些 PDF 是别人画的模板，仓库是公开的）。
 * 页面用 Paper.image = 'local:<名字>' 引用它（写法见 ink/types.ts 的 LOCAL_BACKGROUND）。
 *
 * 浏览器不支持或者打不开 IndexedDB（例如隐私模式）时改存在内存里：照常能用，只是刷新页面后背景图就没了，
 * 界面可以用 backgroundsPersistent() 判断，提醒用户。
 * 注意：Safari 对 7 天没打开过的网站可能会清掉它存的东西（包括这里的背景图）。存第一张图时会向浏览器申请
 * 「持久保存」（navigator.storage.persist），浏览器答不答应由它决定；背景图没了的页面会显示成纯色的纸（ImportedPdfPage.color）。
 *
 * 函数名和参数是定好的，别的模块（笔记本、编辑器、导出 PDF）都按这个来调，不要改。
 * 不依赖 Vue。只在浏览器里用。
 */
import { isLocalBackground } from '../types'

export interface BackgroundInfo {
  /** 'local:<名字>' */
  src: string
  /** 图的像素大小 */
  width: number
  height: number
  ext: 'webp' | 'jpg'
  /** 存进来的时间（毫秒） */
  savedAt: number
  /** 图的字节数 */
  bytes: number
}

const DB_NAME = 'blog-ink-backgrounds'
const DB_VERSION = 1
const STORE = 'backgrounds'
/** 有的浏览器打开数据库时会一直没有回应，等这么久还没打开就改用内存 */
const OPEN_TIMEOUT = 3000

/** 存成 ArrayBuffer 而不是 Blob：旧版 Safari 存进 IndexedDB 的 Blob 过一阵会读不出来 */
interface StoredBackground {
  /** 名字，不带 local: */
  key: string
  data: ArrayBuffer
  type: string
  info: BackgroundInfo
}

/** IndexedDB 用不了，或者写进去失败的图放在这里 */
const memory = new Map<string, { blob: Blob; info: BackgroundInfo }>()
/** 有没有图只存进了内存（刷新就没了） */
let fellBack = false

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
    if (!factory) return resolve(null)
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
    // 超时了这次先用内存，下次再试着打开（刚启动、很忙的时候可能只是慢）
    const timer = setTimeout(() => {
      finish(null)
      dbPromise = null
    }, OPEN_TIMEOUT)
    let req: IDBOpenDBRequest
    try {
      req = factory.open(DB_NAME, DB_VERSION)
    } catch {
      return finish(null)
    }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' })
    }
    req.onsuccess = () => {
      const db = req.result
      // 别的页面要升级数据库，或者连接被浏览器关掉了：下次用的时候重新打开
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      db.onclose = () => {
        dbPromise = null
      }
      finish(db)
    }
    req.onerror = () => finish(null)
  })
  return dbPromise
}

/** iOS Safari 在后台放久了会断开数据库连接，之后的操作报 InvalidStateError，重新打开一次就好 */
function lostConnection(e: unknown): boolean {
  const name = (e as Error)?.name
  const message = String((e as Error)?.message ?? '')
  return name === 'InvalidStateError' || /connection.*(lost|clos)/i.test(message)
}

/** 在一个事务里做事，返回最后一个请求的结果。IndexedDB 用不了时返回 null；出错时抛出 */
async function transact<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest | void): Promise<{ value: T | undefined } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const db = await openDb()
    if (!db) return null
    try {
      const value = await new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE, mode)
        let result: T | undefined
        const req = op(tx.objectStore(STORE))
        if (req) req.onsuccess = () => (result = req.result as T)
        tx.oncomplete = () => resolve(result)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error ?? new Error('aborted'))
      })
      return { value }
    } catch (e) {
      if (attempt === 0 && lostConnection(e)) {
        dbPromise = null
        try {
          db.close()
        } catch {}
        continue
      }
      throw e
    }
  }
  return null
}

/** 读的时候出错当作没有（背景图只是装饰，没了就显示纯色的纸），不让页面报错 */
async function tryRead<T>(op: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  try {
    return (await transact<T>('readonly', op))?.value
  } catch {
    return undefined
  }
}

let persistAsked = false

/**
 * 向浏览器申请「持久保存」：答应了以后，空间紧张时浏览器不会自动清掉这里的背景图。
 * 只问一次，不等结果；浏览器不支持就算了。存第一张背景图时会自动调用
 */
export function requestPersistentStorage(): void {
  if (persistAsked) return
  persistAsked = true
  try {
    const p = (globalThis.navigator as Navigator | undefined)?.storage?.persist?.()
    p?.catch?.(() => {})
  } catch {}
}

/**
 * 背景图能不能一直留在这台设备上：IndexedDB 用不了（隐私模式等）或者有图没存进去、只放在内存里时返回 false，
 * 界面可以提醒「刷新页面后导入的背景会没掉」
 */
export async function backgroundsPersistent(): Promise<boolean> {
  return !fellBack && (await openDb()) !== null
}

/** 'local:ab12' → 'ab12'；写法不对返回 null */
export function backgroundKeyOf(src: string): string | null {
  return isLocalBackground(src) ? src.slice('local:'.length) : null
}

/**
 * 存一张背景图，返回它的地址 'local:<key>'。key 是名字（小写字母、数字、短横线，最长 64 个字），
 * 导入 PDF 时用图的内容算出来，内容相同的页自然共用一张。已经有同名的就覆盖。
 * 名字不对时抛出；存不进 IndexedDB（隐私模式、空间满了）时不抛出，改放在内存里
 */
export async function putBackground(key: string, blob: Blob, meta: { width: number; height: number; ext: 'webp' | 'jpg' }): Promise<string> {
  const src = `local:${key}`
  if (!isLocalBackground(src)) throw new Error(`背景图的名字不对：${key}`)
  const info: BackgroundInfo = { src, width: meta.width, height: meta.height, ext: meta.ext, savedAt: Date.now(), bytes: blob.size }
  requestPersistentStorage()
  try {
    const data = await blob.arrayBuffer()
    const row: StoredBackground = { key, data, type: blob.type || (meta.ext === 'webp' ? 'image/webp' : 'image/jpeg'), info }
    if (await transact('readwrite', (s) => s.put(row))) {
      memory.delete(src)
      return src
    }
  } catch {
    // 下面改放在内存里
  }
  fellBack = true
  memory.set(src, { blob, info })
  return src
}

/** 取一张背景图；这台设备上没有（换了设备、浏览器清掉了）返回 null。给 InkImageResolver 用 */
export async function getBackground(src: string): Promise<Blob | null> {
  const key = backgroundKeyOf(src)
  if (!key) return null
  const mem = memory.get(src)
  if (mem) return mem.blob
  const row = await tryRead<StoredBackground>((s) => s.get(key))
  return row?.data ? new Blob([row.data], { type: row.type }) : null
}

/** 这台设备上有没有这张背景图 */
export async function hasBackground(src: string): Promise<boolean> {
  const key = backgroundKeyOf(src)
  if (!key) return false
  if (memory.has(src)) return true
  // 只问有没有这个名字，不把图读出来
  const found = await tryRead<string>((s) => (typeof s.getKey === 'function' ? s.getKey(key) : s.get(key)))
  return found !== undefined
}

/** 删掉背景图（笔记本、页被删掉以后调；还有别的页在用的由调用的人自己判断） */
export async function deleteBackgrounds(srcs: string[]): Promise<void> {
  const keys: string[] = []
  for (const s of srcs) {
    memory.delete(s)
    const k = backgroundKeyOf(s)
    if (k) keys.push(k)
  }
  if (!keys.length) return
  try {
    await transact('readwrite', (s) => {
      let last: IDBRequest | undefined
      for (const k of keys) last = s.delete(k)
      return last
    })
  } catch {
    // 删不掉就算了，下次再删
  }
}

/** 这台设备上所有的背景图 */
export async function listBackgrounds(): Promise<BackgroundInfo[]> {
  const rows = (await tryRead<StoredBackground[]>((s) => s.getAll())) ?? []
  const out = new Map<string, BackgroundInfo>()
  for (const r of rows) if (r?.info && isLocalBackground(r.info.src)) out.set(r.info.src, r.info)
  for (const [src, v] of memory) out.set(src, v.info)
  return [...out.values()].sort((a, b) => a.savedAt - b.savedAt)
}
