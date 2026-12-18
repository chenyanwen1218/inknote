/*
 * 备份文件：把本机的全部笔记（笔记本、页、页里插的图片、导入 PDF 的背景图）打包成一个 .inknote 文件下载到设备上，
 * 也能把这样一个文件读回本机。不连网、不依赖 GitHub，断网也能用。
 *
 * 文件长这样（数字都是小端）：
 *   0  .. 8    文件头 INKBKUP1（8 个 ASCII 字节）——认出「这是画板笔记的备份文件」
 *   8  .. 12   格式版本（uint32），现在是 1
 *   12 .. 16   清单（JSON）有多少字节（uint32）
 *   16 .. 20   清单的校验值（uint32，FNV-1a）
 *   20 .. 28   整个文件应该有多少字节（uint64）
 *   28 .. 32   留着以后用（现在是 0）
 *   32 ..      清单（UTF-8 的 JSON）：app、format、exportedAt、counts、notebooks、pages、assets
 *   再往后     图片、背景图的原样字节，按清单里 assets 的顺序一段接一段（每段写着位置、大小、校验值）
 * 清单里有完整的笔记本和页（JSON），图片和背景图不进 JSON，接在后面：导出时一段一段拼进 Blob，
 * 不用先把整个文件读进内存。
 *
 * 读的时候一步一步检查：文件头 → 版本 → 清单的校验值 → 清单里的数 → 文件长度 → 每张图的大小和校验值。
 * 对不上就给中文说明（不是备份文件 / 版本太新 / 格式坏了）。读文件这一步完全不碰本机数据，
 * 全部读完、检查过了才交给 store 去写（替换本机时尤其重要：不会读到一半把本机清空）。
 *
 * 不依赖 Vue，不碰 IndexedDB、document；本机存储按 store/types.ts 的 StoreApi 传进来。
 * Node 里的测试：scripts/tests/backup-file.test.ts
 */
import { INK_IMAGES, isLocalBackground } from '../ink/types'
import { randomInkId } from '../ink/core/doc'
import { SLUG_RE, slugFromTitle, uniqueSlug } from './notebook'
import type { Notebook, PageRecord, StoreApi, StoreSnapshot, StoredImage } from '../store/types'

/** 文件头的 8 个字节 */
export const BACKUP_FILE_MAGIC = 'INKBKUP1'
/** 这个版本能写、能读的格式 */
export const BACKUP_FILE_FORMAT = 1
/** 能读的最旧的格式 */
export const BACKUP_FILE_MIN_FORMAT = 1
/** 文件扩展名 */
export const BACKUP_FILE_EXT = '.inknote'
/** 文件头有多少字节（见上面的布局） */
export const BACKUP_FILE_HEADER = 32

/* ---------------- 出错 ---------------- */

export type BackupFileErrorCode =
  /** 不是画板笔记的备份文件 */
  | 'not_backup'
  /** 更新的版本做的，这个版本读不了 */
  | 'too_new'
  /** 太旧的格式 */
  | 'too_old'
  /** 格式坏了：长度对不上、JSON 读不懂、校验值不对 */
  | 'broken'
  /** 用户取消了 */
  | 'cancelled'

/** 打包、读备份文件时的错，message 是给人看的中文 */
export class BackupFileError extends Error {
  readonly code: BackupFileErrorCode
  constructor(code: BackupFileErrorCode, message: string) {
    super(message)
    this.name = code === 'cancelled' ? 'AbortError' : 'BackupFileError'
    this.code = code
  }
}

/** 是不是「用户取消了」（取消的错名字是 AbortError，和别的模块一致） */
export function isCancelled(e: unknown): boolean {
  return (e as Error)?.name === 'AbortError' || (e instanceof BackupFileError && e.code === 'cancelled')
}

/** 出错时给人看的中文（认不出来的错给一句通用的） */
export function backupFileErrorText(e: unknown): string {
  if (e instanceof BackupFileError) return e.message
  const msg = (e as Error)?.message ?? ''
  if (/[一-鿿]/.test(msg)) return msg
  return '这个备份文件读不出来，换一个文件试试。'
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new BackupFileError('cancelled', '已取消。')
}

/* ---------------- 进度 ---------------- */

export type BackupPhase =
  /** 导出：正在打包 */
  | 'pack'
  /** 导入：正在读文件 */
  | 'read'
  /** 导入：正在写进本机 */
  | 'write'

export interface BackupProgress {
  phase: BackupPhase
  /** 做完的样数 */
  done: number
  /** 一共多少样 */
  total: number
  /** 给人看的一句话，例如「正在打包第 3 样，共 12 样…」 */
  label: string
}

export interface BackupRunOptions {
  onProgress?: (p: BackupProgress) => void
  signal?: AbortSignal
}

/* ---------------- 文件里有什么 ---------------- */

/** 清单里的一段图（图片、背景图共用一种写法） */
export interface BackupAsset {
  /** 本机的地址：图片是 /ink/images/<名字>.<扩展名>，背景图是 local:<名字> */
  src: string
  kind: 'image' | 'background'
  width: number
  height: number
  ext: string
  /** 图片最后改的时间（背景图用导出的时间） */
  updated: number
  /** 从图的字节区开头数，这段从哪里开始 */
  offset: number
  /** 这段有多少字节 */
  bytes: number
  /** 这段字节的校验值（FNV-1a），读的时候对不上就是文件坏了 */
  check: number
}

/** 文件里的清单 */
export interface BackupFileManifest {
  app: 'inknote'
  format: number
  /** 导出的时间（毫秒） */
  exportedAt: number
  counts: { notebooks: number; pages: number; images: number; backgrounds: number }
  notebooks: Notebook[]
  pages: PageRecord[]
  assets: BackupAsset[]
}

/** 先读清单给用户看的样子 */
export interface BackupFileInfo {
  format: number
  exportedAt: number
  notebooks: number
  pages: number
  images: number
  backgrounds: number
  /** 整个文件多大（字节） */
  bytes: number
  /** 文件里有哪几本（名字），给用户看一眼是不是要的那一份 */
  titles: string[]
}

/** 打开一个备份文件以后手里的东西：清单检查过了，图片的字节还没读 */
export interface OpenedBackup {
  info: BackupFileInfo
  notebooks: Notebook[]
  pages: PageRecord[]
  assets: BackupAsset[]
  /** 读图片字节用（就是用户选的那个文件） */
  blob: Blob
  /** 图片的字节从哪里开始（文件头 + 清单之后） */
  assetsStart: number
  /** 读清单时跳过了一些东西（坏了的页等） */
  warnings: string[]
}

const MIME: Record<string, string> = {
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif'
}

/* ---------------- 小工具 ---------------- */

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** FNV-1a：又快又小的校验值，够用来发现「文件坏了、被改过」 */
export function fnv1a(bytes: Uint8Array, start = 0x811c9dc5): number {
  let h = start >>> 0
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/** 一个 Blob 的校验值：一段一段读，不把整张图一次读进内存 */
async function checkBlob(blob: Blob, signal?: AbortSignal): Promise<number> {
  const CHUNK = 1 << 20
  let h = 0x811c9dc5
  for (let at = 0; at < blob.size; at += CHUNK) {
    checkAborted(signal)
    h = fnv1a(new Uint8Array(await blob.slice(at, Math.min(at + CHUNK, blob.size)).arrayBuffer()), h)
  }
  return h
}

/** 文件大小写成人看的样子：820 KB、12.4 MB */
export function sizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const pad = (v: number) => String(v).padStart(2, '0')

/** 文件名：画板笔记备份-20261218.inknote（按这台设备上的当天日期） */
export function backupFileName(now = Date.now()): string {
  const d = new Date(now)
  return `画板笔记备份-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${BACKUP_FILE_EXT}`
}

/* ---------------- 打包 ---------------- */

interface Wanted {
  src: string
  kind: 'image' | 'background'
  blob: Blob
  width: number
  height: number
  ext: string
  updated: number
}

/** 清单里要记的图：按 src 去重（同一个地址只存一份） */
function collectAssets(snapshot: StoreSnapshot, now: number): Wanted[] {
  const out: Wanted[] = []
  const seen = new Set<string>()
  for (const img of snapshot.images ?? []) {
    if (!img?.src || !(img.blob instanceof Blob) || seen.has(img.src)) continue
    seen.add(img.src)
    out.push({
      src: img.src,
      kind: 'image',
      blob: img.blob,
      width: img.width || 0,
      height: img.height || 0,
      ext: img.ext || extOfSrc(img.src),
      updated: img.updated || now
    })
  }
  for (const bg of snapshot.backgrounds ?? []) {
    if (!bg?.src || !(bg.blob instanceof Blob) || seen.has(bg.src)) continue
    seen.add(bg.src)
    out.push({ src: bg.src, kind: 'background', blob: bg.blob, width: bg.width || 0, height: bg.height || 0, ext: bg.ext || 'jpg', updated: now })
  }
  return out
}

function extOfSrc(src: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(src)
  return m ? m[1].toLowerCase() : 'webp'
}

/**
 * 把整份数据打包成一个文件。onProgress 报「打包到第几张图」，signal 可以取消（取消不影响本机数据）。
 * 图片、背景图一段一段拼进 Blob，不先读进内存
 */
export async function packBackupFile(snapshot: StoreSnapshot, opts: BackupRunOptions & { now?: number } = {}): Promise<Blob> {
  const now = opts.now ?? Date.now()
  const { onProgress, signal } = opts
  checkAborted(signal)

  const notebooks = (snapshot.notebooks ?? []).filter((n) => n && typeof n.id === 'string')
  const pages = (snapshot.pages ?? []).filter((p) => p && typeof p.id === 'string' && typeof p.notebookId === 'string')
  const wanted = collectAssets(snapshot, now)
  const total = wanted.length
  onProgress?.({ phase: 'pack', done: 0, total, label: total ? `正在打包第 0 张图，共 ${total} 张…` : '正在整理笔记本和页…' })

  const assets: BackupAsset[] = []
  const parts: BlobPart[] = []
  let offset = 0
  for (const w of wanted) {
    checkAborted(signal)
    const check = await checkBlob(w.blob, signal)
    assets.push({ src: w.src, kind: w.kind, width: w.width, height: w.height, ext: w.ext, updated: w.updated, offset, bytes: w.blob.size, check })
    parts.push(w.blob)
    offset += w.blob.size
    onProgress?.({ phase: 'pack', done: assets.length, total, label: `正在打包第 ${assets.length} 张图，共 ${total} 张…` })
  }
  checkAborted(signal)

  const manifest: BackupFileManifest = {
    app: 'inknote',
    format: BACKUP_FILE_FORMAT,
    exportedAt: now,
    counts: {
      notebooks: notebooks.length,
      pages: pages.length,
      images: assets.filter((a) => a.kind === 'image').length,
      backgrounds: assets.filter((a) => a.kind === 'background').length
    },
    notebooks,
    pages,
    assets
  }
  const text = encoder.encode(JSON.stringify(manifest))
  const header = new DataView(new ArrayBuffer(BACKUP_FILE_HEADER))
  const head = new Uint8Array(header.buffer)
  head.set(encoder.encode(BACKUP_FILE_MAGIC), 0)
  header.setUint32(8, BACKUP_FILE_FORMAT, true)
  header.setUint32(12, text.length, true)
  header.setUint32(16, fnv1a(text), true)
  header.setBigUint64(20, BigInt(BACKUP_FILE_HEADER + text.length + offset), true)
  header.setUint32(28, 0, true)

  return new Blob([head, text, ...parts], { type: 'application/octet-stream' })
}

/* ---------------- 读清单（不动本机数据） ---------------- */

const NOT_BACKUP = '这不是画板笔记的备份文件。请选择从「画板笔记」导出的 .inknote 文件。'

function broken(why: string): BackupFileError {
  return new BackupFileError('broken', `这个备份文件的格式坏了（${why}），可能没有下载完整，或者被改过。`)
}

/** 缺的字段给个能用的默认值：文件被手动改过时也不让整次导入失败 */
function normalizeNotebook(raw: Partial<Notebook>, now: number): Notebook | null {
  if (typeof raw?.id !== 'string' || !raw.id || typeof raw?.title !== 'string') return null
  const n = raw as Notebook
  return {
    id: n.id,
    slug: typeof n.slug === 'string' && n.slug ? n.slug : n.id,
    title: n.title,
    ...(typeof n.description === 'string' ? { description: n.description } : {}),
    cover: n.cover && typeof n.cover === 'object' ? n.cover : { color: '#f4b6c8', style: 'plain' },
    paper: n.paper && typeof n.paper === 'object' ? n.paper : { kind: 'blank', color: '#ffffff' },
    size: typeof n.size === 'string' ? n.size : 'a4-portrait',
    created: typeof n.created === 'number' ? n.created : now,
    updated: typeof n.updated === 'number' ? n.updated : now,
    pageOrder: Array.isArray(n.pageOrder) ? n.pageOrder.filter((x) => typeof x === 'string') : [],
    ...(n.example ? { example: true } : {})
  }
}

function normalizePage(raw: Partial<PageRecord>, now: number): PageRecord | null {
  if (typeof raw?.id !== 'string' || !raw.id || typeof raw?.notebookId !== 'string' || !raw.notebookId) return null
  const doc = raw.doc as unknown as { version?: unknown; width?: unknown; height?: unknown; items?: unknown } | undefined
  if (!doc || typeof doc !== 'object' || doc.version !== 1) return null
  if (typeof doc.width !== 'number' || typeof doc.height !== 'number' || !Array.isArray(doc.items)) return null
  return { id: raw.id, notebookId: raw.notebookId, doc: raw.doc as PageRecord['doc'], updated: typeof raw.updated === 'number' ? raw.updated : now }
}

/**
 * 打开一个备份文件：只读文件头和清单（图片的字节先不读），把该检查的都检查一遍。
 * 不是备份文件、版本太新 / 太旧、格式坏了都抛 BackupFileError（中文说明）。不碰本机数据
 */
export async function openBackupFile(blob: Blob, opts: { signal?: AbortSignal } = {}): Promise<OpenedBackup> {
  const { signal } = opts
  checkAborted(signal)
  if (!blob || typeof blob.slice !== 'function') throw new BackupFileError('not_backup', NOT_BACKUP)
  if (blob.size < BACKUP_FILE_HEADER) throw new BackupFileError('not_backup', NOT_BACKUP)

  const head = await blob.slice(0, BACKUP_FILE_HEADER).arrayBuffer()
  checkAborted(signal)
  const magic = decoder.decode(new Uint8Array(head.slice(0, 8)))
  if (magic !== BACKUP_FILE_MAGIC) throw new BackupFileError('not_backup', NOT_BACKUP)
  const view = new DataView(head)
  const format = view.getUint32(8, true)
  const manifestBytes = view.getUint32(12, true)
  const manifestCheck = view.getUint32(16, true)
  const total = Number(view.getBigUint64(20, true))

  if (format > BACKUP_FILE_FORMAT) {
    throw new BackupFileError(
      'too_new',
      `这个备份文件是新版本的「画板笔记」导出的（格式 ${format}，这个版本只认到 ${BACKUP_FILE_FORMAT}），读不了。把应用刷新到最新版本再导入。`
    )
  }
  if (format < BACKUP_FILE_MIN_FORMAT) {
    throw new BackupFileError('too_old', `这个备份文件的格式（${format}）太旧了，这个版本读不了。`)
  }
  if (total !== blob.size) {
    throw broken(`文件的长度对不上：应该是 ${sizeText(total)}，实际 ${sizeText(blob.size)}`)
  }
  if (!manifestBytes || BACKUP_FILE_HEADER + manifestBytes > blob.size) throw broken('清单的长度不对')

  const raw = new Uint8Array(await blob.slice(BACKUP_FILE_HEADER, BACKUP_FILE_HEADER + manifestBytes).arrayBuffer())
  checkAborted(signal)
  if (fnv1a(raw) !== manifestCheck) throw broken('清单的校验值对不上')
  let parsed: Partial<BackupFileManifest>
  try {
    parsed = JSON.parse(decoder.decode(raw)) as Partial<BackupFileManifest>
  } catch {
    throw broken('清单读不懂（JSON 不完整）')
  }
  if (!parsed || typeof parsed !== 'object') throw broken('清单是空的')
  if (parsed.app !== 'inknote') throw new BackupFileError('not_backup', NOT_BACKUP)

  const now = typeof parsed.exportedAt === 'number' ? parsed.exportedAt : Date.now()
  const warnings: string[] = []
  const rawNotebooks = Array.isArray(parsed.notebooks) ? parsed.notebooks : []
  const rawPages = Array.isArray(parsed.pages) ? parsed.pages : []
  const rawAssets = Array.isArray(parsed.assets) ? parsed.assets : []
  const counts = parsed.counts as BackupFileManifest['counts'] | undefined
  if (!counts || typeof counts !== 'object') throw broken('清单里没有各多少')
  if (counts.notebooks !== rawNotebooks.length || counts.pages !== rawPages.length || counts.images + counts.backgrounds !== rawAssets.length) {
    throw broken('清单里的数量和实际内容对不上')
  }

  // 笔记本：编号重的只留第一本；网址名不对的按名字重新起一个
  const notebooks: Notebook[] = []
  const nbIds = new Set<string>()
  for (const item of rawNotebooks) {
    const nb = normalizeNotebook(item as Partial<Notebook>, now)
    if (!nb) {
      warnings.push('清单里有一本笔记本缺内容，跳过了。')
      continue
    }
    if (nbIds.has(nb.id)) continue
    nbIds.add(nb.id)
    notebooks.push(nb)
  }
  const slugs = new Set<string>()
  for (const nb of notebooks) {
    let slug = nb.slug.toLowerCase()
    if (!SLUG_RE.test(slug)) slug = slugFromTitle(nb.title, nb.created)
    slug = uniqueSlug(slug, slugs)
    slugs.add(slug)
    nb.slug = slug
  }

  // 页：编号重的只留第一页；所属的笔记本不在文件里的跳过
  const pages: PageRecord[] = []
  const pageIds = new Set<string>()
  for (const item of rawPages) {
    const page = normalizePage(item as Partial<PageRecord>, now)
    if (!page) {
      warnings.push('清单里有一页读不出来，跳过了。')
      continue
    }
    if (pageIds.has(page.id)) continue
    if (!nbIds.has(page.notebookId)) {
      warnings.push(`第 ${page.id} 页所属的笔记本不在这个文件里，跳过了。`)
      continue
    }
    pageIds.add(page.id)
    pages.push(page)
  }
  const pagesOf = new Map<string, PageRecord[]>()
  for (const p of pages) {
    const list = pagesOf.get(p.notebookId) ?? []
    list.push(p)
    pagesOf.set(p.notebookId, list)
  }
  for (const nb of notebooks) nb.pageOrder = orderPages(nb, pagesOf.get(nb.id) ?? [])

  // 每一段图：位置一段接一段，正好把图那块填满
  const areaBytes = blob.size - BACKUP_FILE_HEADER - manifestBytes
  const assets: BackupAsset[] = []
  const assetSrcs = new Set<string>()
  let running = 0
  for (const item of rawAssets as Partial<BackupAsset>[]) {
    if (!item || typeof item.src !== 'string' || (item.kind !== 'image' && item.kind !== 'background')) throw broken('清单里有一张图写得不对')
    if (!Number.isInteger(item.bytes) || (item.bytes as number) < 0 || !Number.isInteger(item.offset)) throw broken(`图「${item.src}」的大小写得不对`)
    if (item.offset !== running) throw broken(`图「${item.src}」的位置接不上`)
    running += item.bytes as number
    if (running > areaBytes) throw broken(`图「${item.src}」超出了文件`)
    if (assetSrcs.has(item.src)) continue
    assetSrcs.add(item.src)
    assets.push({
      src: item.src,
      kind: item.kind,
      width: typeof item.width === 'number' ? item.width : 0,
      height: typeof item.height === 'number' ? item.height : 0,
      ext: typeof item.ext === 'string' && item.ext ? item.ext : extOfSrc(item.src),
      updated: typeof item.updated === 'number' ? item.updated : now,
      offset: item.offset as number,
      bytes: item.bytes as number,
      check: typeof item.check === 'number' ? item.check : -1
    })
  }
  if (running !== areaBytes) throw broken(`图那部分的长度对不上：清单说 ${sizeText(running)}，实际 ${sizeText(areaBytes)}`)

  const info: BackupFileInfo = {
    format,
    exportedAt: now,
    notebooks: notebooks.length,
    pages: pages.length,
    images: assets.filter((a) => a.kind === 'image').length,
    backgrounds: assets.filter((a) => a.kind === 'background').length,
    bytes: blob.size,
    titles: notebooks.map((n) => n.title)
  }
  return { info, notebooks, pages, assets, blob, assetsStart: BACKUP_FILE_HEADER + manifestBytes, warnings }
}

/** 一本笔记本的页的顺序：按 pageOrder 排，顺序里没有的页排在最后（按写的时间） */
function orderPages(notebook: Pick<Notebook, 'pageOrder'>, pages: PageRecord[]): string[] {
  const here = new Map(pages.map((p) => [p.id, p]))
  const order = [...new Set(notebook.pageOrder.filter((id) => here.has(id)))]
  const rest = pages.filter((p) => !order.includes(p.id)).sort((a, b) => a.updated - b.updated)
  for (const p of rest) order.push(p.id)
  return order
}

/* ---------------- 读图片的字节 ---------------- */

/**
 * 把文件里的图片、背景图的字节读出来（一段一段读，每一段都核对校验值）。
 * 全部读完、核对过了才返回；中途取消就抛「已取消」。不碰本机数据
 */
export async function readBackupAssets(
  blob: Blob,
  file: OpenedBackup,
  opts: BackupRunOptions = {}
): Promise<{ images: StoredImage[]; backgrounds: StoreSnapshot['backgrounds'] }> {
  const { onProgress, signal } = opts
  const base = file.assetsStart
  const images: StoredImage[] = []
  const backgrounds: StoreSnapshot['backgrounds'] = []
  const total = file.assets.length
  let done = 0
  onProgress?.({ phase: 'read', done, total, label: total ? `正在读第 0 张图，共 ${total} 张…` : '这个备份里没有图片…' })
  for (const a of file.assets) {
    checkAborted(signal)
    const start = base + a.offset
    const buf = await blob.slice(start, start + a.bytes).arrayBuffer()
    checkAborted(signal)
    if (buf.byteLength !== a.bytes) throw broken(`图「${a.src}」没有读全`)
    if (fnv1a(new Uint8Array(buf)) !== a.check) throw broken(`图「${a.src}」的校验值对不上`)
    const type = MIME[a.ext] ?? ''
    const image = new Blob([buf], { type })
    if (a.kind === 'background') {
      if (isLocalBackground(a.src)) backgrounds.push({ src: a.src, blob: image, width: a.width, height: a.height, ext: a.ext })
    } else if (a.src.startsWith(`${INK_IMAGES}/`)) {
      images.push({ src: a.src, blob: image, width: a.width, height: a.height, ext: a.ext, updated: a.updated })
    }
    done++
    onProgress?.({ phase: 'read', done, total, label: `正在读第 ${done} 张图，共 ${total} 张…` })
  }
  return { images, backgrounds }
}

/** 一步读完整个文件：清单 + 所有图的字节。读完以后 data 可以直接交给 store.restore() */
export async function loadBackupFile(
  blob: Blob,
  opts: BackupRunOptions & { opened?: OpenedBackup } = {}
): Promise<{ info: BackupFileInfo; data: StoreSnapshot; warnings: string[] }> {
  const file = opts.opened ?? (await openBackupFile(blob, opts))
  const { images, backgrounds } = await readBackupAssets(blob, file, opts)
  return { info: file.info, data: { notebooks: file.notebooks, pages: file.pages, images, backgrounds }, warnings: file.warnings }
}

/* ---------------- 合并：只加本机没有的 ---------------- */

/** 本机现在的样子（合并时用来判断「哪些已经有了」） */
export interface MergeLocal {
  notebooks: readonly Notebook[]
  /** 本机所有页的编号 */
  pageIds: ReadonlySet<string>
}

export interface MergePlan {
  /** 要写进本机的东西（只有新的笔记本、它们的页、它们用到的图片和背景图） */
  data: StoreSnapshot
  /** 加进来的笔记本 */
  added: Notebook[]
  /** 本机上已经有、跳过的笔记本 */
  skipped: Notebook[]
  /** 加了几页、几张图、几张背景图 */
  pages: number
  images: number
  backgrounds: number
  /**
   * 加进来的页用到、但备份文件里没有的图（图片、背景图各一串地址）。
   * 本机上也有的话照样能显示，所以界面还要问一遍本机（store.getImage、backgrounds.hasBackground）再跟用户说
   */
  missingImageSrcs: string[]
  missingBackgroundSrcs: string[]
}

/** 页里用到的图片地址、背景图地址 */
function assetsOfPages(pages: readonly PageRecord[]): { images: Set<string>; backgrounds: Set<string> } {
  const images = new Set<string>()
  const backgrounds = new Set<string>()
  for (const p of pages) {
    for (const it of p.doc?.items ?? []) if (it?.type === 'image' && typeof it.src === 'string') images.add(it.src)
    const bg = p.doc?.paper?.image
    if (isLocalBackground(bg)) backgrounds.add(bg)
  }
  return { images, backgrounds }
}

/** 页的编号换了以后，把这本里「跳到那一页」的链接一起改掉（链接只在同一个本里跳） */
function remapLinks(doc: PageRecord['doc'], idMap: ReadonlyMap<string, string>): void {
  if (!doc.links?.length || !idMap.size) return
  for (const link of doc.links) {
    if (link.page && idMap.has(link.page)) link.page = idMap.get(link.page)
  }
}

/**
 * 算一算「合并」要往本机加什么：本机已经有的笔记本（按编号）整个跳过，别的整本加进来。
 * 网址名、页的编号和本机撞了就换一个（跳页的链接跟着改）；图片和背景图只挑加进来的页用到的，同一个地址只留一份。
 * 只是算，不动任何数据
 */
export function planMerge(local: MergeLocal, incoming: StoreSnapshot): MergePlan {
  const localIds = new Set(local.notebooks.map((n) => n.id))
  const takenSlugs = new Set(local.notebooks.map((n) => n.slug))
  const takenPageIds = new Set(local.pageIds)

  const added: Notebook[] = []
  const skipped: Notebook[] = []
  const pages: PageRecord[] = []
  const pagesByNotebook = new Map<string, PageRecord[]>()
  for (const p of incoming.pages ?? []) {
    const list = pagesByNotebook.get(p.notebookId) ?? []
    list.push(p)
    pagesByNotebook.set(p.notebookId, list)
  }

  for (const nb of incoming.notebooks ?? []) {
    if (!nb?.id) continue
    if (localIds.has(nb.id)) {
      skipped.push(nb)
      continue
    }
    let slug = nb.slug
    if (!SLUG_RE.test(slug)) slug = slugFromTitle(nb.title, nb.created)
    slug = uniqueSlug(slug, takenSlugs)
    takenSlugs.add(slug)

    const idMap = new Map<string, string>()
    const mine: PageRecord[] = []
    for (const p of pagesByNotebook.get(nb.id) ?? []) {
      let id = p.id
      if (takenPageIds.has(id)) {
        id = randomInkId()
        while (takenPageIds.has(id)) id = randomInkId()
        idMap.set(p.id, id)
      }
      takenPageIds.add(id)
      mine.push({ ...p, id, notebookId: nb.id })
    }
    if (idMap.size) for (const p of mine) remapLinks(p.doc, idMap)
    // 页的编号换了，顺序里也换成新的
    const order = nb.pageOrder.map((id) => idMap.get(id) ?? id)
    const next: Notebook = { ...nb, slug, pageOrder: orderPages({ pageOrder: order }, mine) }
    added.push(next)
    pages.push(...mine)
  }

  // 图片、背景图：只拿加进来的页用到的，同一个地址只留一份；文件里没有的列出来（本机也没有才是真的缺）
  const used = assetsOfPages(pages)
  const images: StoredImage[] = []
  const haveImage = new Set<string>()
  for (const img of incoming.images ?? []) {
    if (!img?.src || !used.images.has(img.src) || haveImage.has(img.src)) continue
    haveImage.add(img.src)
    images.push(img)
  }
  const backgrounds: StoreSnapshot['backgrounds'] = []
  const haveBg = new Set<string>()
  for (const bg of incoming.backgrounds ?? []) {
    if (!bg?.src || !used.backgrounds.has(bg.src) || haveBg.has(bg.src)) continue
    haveBg.add(bg.src)
    backgrounds.push(bg)
  }
  const missingImageSrcs = [...used.images].filter((src) => !haveImage.has(src))
  const missingBackgroundSrcs = [...used.backgrounds].filter((src) => !haveBg.has(src))

  return {
    data: { notebooks: added, pages, images, backgrounds },
    added,
    skipped,
    pages: pages.length,
    images: images.length,
    backgrounds: backgrounds.length,
    missingImageSrcs,
    missingBackgroundSrcs
  }
}

/* ---------------- 写进本机 ---------------- */

/**
 * 复制成干净的普通对象再存：界面上的东西常常被 Vue 包成了响应式的代理，
 * 代理过不了 IndexedDB 的「结构化克隆」（会抛 DataCloneError，写不进去）。图片的 Blob 原样留着
 */
function plain<T>(v: T): T {
  if (Array.isArray(v)) return v.map(plain) as unknown as T
  if (v === null || typeof v !== 'object' || v instanceof Blob) return v
  const out: Record<string, unknown> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = plain(val)
  return out as T
}

/** 合并：把 plan 算出来的东西加进本机（本机原来的不动）。取消时抛「已取消」，已经加进来的还在 */
export async function applyMerge(store: StoreApi, plan: MergePlan, opts: BackupRunOptions = {}): Promise<void> {
  const { onProgress, signal } = opts
  const data = plain(plan.data)
  const total = data.notebooks.length + data.pages.length + data.images.length + data.backgrounds.length
  onProgress?.({ phase: 'write', done: 0, total, label: `正在写进这台设备：第 0 样，共 ${total} 样…` })
  checkAborted(signal)
  await store.addData(data, {
    signal,
    onProgress: (done, all) => onProgress?.({ phase: 'write', done, total: all, label: `正在写进这台设备：第 ${done} 样，共 ${all} 样…` })
  })
}

/**
 * 替换：用备份里的内容换掉本机现在的全部东西（先清空再写，不能撤销）。
 * 调用前必须已经把整个文件读完、检查过（loadBackupFile 成功），这里不再读文件
 */
export async function applyReplace(store: StoreApi, data: StoreSnapshot, opts: BackupRunOptions = {}): Promise<void> {
  const { onProgress, signal } = opts
  checkAborted(signal)
  onProgress?.({ phase: 'write', done: 0, total: 1, label: '正在替换这台设备上的全部笔记…' })
  await store.restore(plain(data))
  onProgress?.({ phase: 'write', done: 1, total: 1, label: '替换好了。' })
}
