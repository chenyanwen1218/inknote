/*
 * 恢复：从备份仓库读回整份数据，拼成 StoreSnapshot，交给 store.restore()（先清空再写）。
 * 换设备、或者 Safari 把本机数据清掉时用。恢复前界面必须先问过用户（会替换本机全部笔记，不能撤销）。
 * 不依赖 Vue；下载好以后才动本机数据，中途出错本机不受影响。
 */
import type { Notebook, PageRecord, StoreSnapshot } from '../store/types'
import type { BackupManifest, GitHubClient, SyncProgress } from './types'
import { SyncError } from './types'
import { BACKUP_FORMAT, checkAborted } from './backup'
import { BACKGROUNDS_DIR, IMAGES_DIR, MANIFEST_PATH, NOTEBOOKS_DIR, PAGES_DIR, repoPathToSrc } from './paths'

/** 先看一眼仓库里有没有备份（第一次打开时问「要从备份恢复吗」用）；没有返回 null */
export async function peekBackup(client: GitHubClient): Promise<BackupManifest | null> {
  const text = await client.readText(MANIFEST_PATH)
  if (text === null) return null
  let manifest: BackupManifest
  try {
    manifest = JSON.parse(text) as BackupManifest
  } catch {
    throw new SyncError('invalid', '备份里的 manifest.json 读不懂，可能备份被手动改过。')
  }
  if (manifest?.app !== 'inknote') throw new SyncError('invalid', '这个仓库里的 manifest.json 不是画板笔记的备份。')
  if (typeof manifest.format === 'number' && manifest.format > BACKUP_FORMAT) {
    throw new SyncError('invalid', '这份备份是更新版本的「画板笔记」做的，请先把应用刷新到新版本再恢复。')
  }
  return manifest
}

export interface DownloadBackupResult {
  data: StoreSnapshot
  manifest: BackupManifest
  /** 读不懂、跳过了的东西（坏的 JSON 等） */
  warnings: string[]
}

const MIME: Record<string, string> = {
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  'svg': 'image/svg+xml'
}

/** 缺的字段给个能用的默认值：备份文件被手动改过时也不让恢复整个失败 */
function normalizeNotebook(raw: Partial<Notebook>, now: number): Notebook | null {
  if (typeof raw?.id !== 'string' || !raw.id || typeof raw?.title !== 'string') return null
  const n = raw as Notebook
  return {
    id: n.id,
    slug: typeof n.slug === 'string' && n.slug ? n.slug : n.id,
    title: n.title,
    ...(typeof n.description === 'string' ? { description: n.description } : {}),
    cover: n.cover && typeof n.cover === 'object' ? n.cover : { color: '#f6b8cd', style: 'plain' },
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
  if (!raw.doc || typeof raw.doc !== 'object') return null
  return {
    id: raw.id,
    notebookId: raw.notebookId,
    doc: raw.doc,
    updated: typeof raw.updated === 'number' ? raw.updated : now
  }
}

/**
 * 把备份整个下载下来（不动本机数据）。onProgress 报下载进度；signal 可以取消。
 * 返回的数据交给 store.restore() 之前，界面要先让用户确认过
 */
export async function downloadBackup(
  client: GitHubClient,
  opts: { onProgress?: (p: SyncProgress) => void; signal?: AbortSignal; concurrency?: number } = {}
): Promise<DownloadBackupResult> {
  const { onProgress, signal } = opts
  const now = Date.now()

  const manifest = await peekBackup(client)
  if (!manifest) {
    throw new SyncError('not_found', '这个仓库里还没有备份。先在有笔记的设备上备份一次，再来恢复。')
  }

  const all = await client.listFiles()
  const notebookFiles = all.filter((f) => new RegExp(`^${NOTEBOOKS_DIR}/[^/]+\\.json$`).test(f.path))
  const pageFiles = all.filter((f) => new RegExp(`^${PAGES_DIR}/[^/]+/[^/]+\\.json$`).test(f.path))
  const imageFiles = all.filter((f) => new RegExp(`^${IMAGES_DIR}/[^/]+$`).test(f.path))
  const backgroundFiles = all.filter((f) => new RegExp(`^${BACKGROUNDS_DIR}/[^/]+$`).test(f.path))
  const total = notebookFiles.length + pageFiles.length + imageFiles.length + backgroundFiles.length

  // manifest 里的图片信息（大小、时间）按仓库路径查
  const imageMetaByPath = new Map<string, BackupManifest['imageMeta'][number]>()
  for (const m of manifest.imageMeta ?? []) {
    const file = String(m?.src ?? '').split('/').pop()
    if (file) imageMetaByPath.set(`${IMAGES_DIR}/${file}`, m)
  }
  const backgroundMetaByPath = new Map<string, BackupManifest['backgroundMeta'][number]>()
  for (const m of manifest.backgroundMeta ?? []) {
    if (typeof m?.src === 'string' && m.src.startsWith('local:') && typeof m.ext === 'string') {
      backgroundMetaByPath.set(`${BACKGROUNDS_DIR}/${m.src.slice('local:'.length)}.${m.ext}`, m)
    }
  }

  const warnings: string[] = []
  const notebooks: Notebook[] = []
  const pages: PageRecord[] = []
  const images: StoreSnapshot['images'] = []
  const backgrounds: StoreSnapshot['backgrounds'] = []

  let done = 0
  const report = () => onProgress?.({ phase: 'download', done, total })
  report()

  /** 几个请求同时发，快一些；一个出错不影响别的（坏的跳过，网络错整体失败） */
  const pool = async <T>(items: T[], handle: (item: T) => Promise<void>) => {
    let next = 0
    const workers = Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 4, items.length)) }, async () => {
      while (next < items.length) {
        checkAborted(signal)
        const item = items[next++]
        await handle(item)
        done++
        report()
      }
    })
    await Promise.all(workers)
  }

  const readJson = async (oid: string, what: string): Promise<unknown | null> => {
    const blob = await client.readBlob(oid)
    try {
      return JSON.parse(await blob.text())
    } catch {
      warnings.push(`${what}读不懂（不是有效的 JSON），跳过了。`)
      return null
    }
  }

  await pool(notebookFiles, async (f) => {
    const raw = await readJson(f.oid, `笔记本文件 ${f.path} `)
    if (raw === null) return
    const nb = normalizeNotebook(raw as Partial<Notebook>, manifest.backedUpAt ?? now)
    if (nb) notebooks.push(nb)
    else warnings.push(`笔记本文件 ${f.path} 里缺内容，跳过了。`)
  })

  const notebookIds = new Set(notebooks.map((n) => n.id))

  await pool(pageFiles, async (f) => {
    const raw = await readJson(f.oid, `页文件 ${f.path} `)
    if (raw === null) return
    const page = normalizePage(raw as Partial<PageRecord>, manifest.backedUpAt ?? now)
    if (!page) {
      warnings.push(`页文件 ${f.path} 里缺内容，跳过了。`)
    } else if (!notebookIds.has(page.notebookId)) {
      warnings.push(`页文件 ${f.path} 所属的笔记本不在备份里，跳过了。`)
    } else {
      pages.push(page)
    }
  })

  await pool(imageFiles, async (f) => {
    const p = repoPathToSrc(f.path)
    if (!p) {
      warnings.push(`图片 ${f.path} 的名字不合规定，跳过了。`)
      return
    }
    const blob = await client.readBlob(f.oid)
    const meta = imageMetaByPath.get(f.path)
    images.push({
      src: p.src,
      blob: MIME[p.ext] ? new Blob([blob], { type: MIME[p.ext] }) : blob,
      width: meta?.width ?? 0,
      height: meta?.height ?? 0,
      ext: p.ext,
      updated: meta?.updated ?? manifest.backedUpAt ?? now
    })
  })

  await pool(backgroundFiles, async (f) => {
    const p = repoPathToSrc(f.path)
    if (!p) {
      warnings.push(`背景图 ${f.path} 的名字不合规定，跳过了。`)
      return
    }
    const blob = await client.readBlob(f.oid)
    const meta = backgroundMetaByPath.get(f.path)
    backgrounds.push({
      src: p.src,
      blob: MIME[p.ext] ? new Blob([blob], { type: MIME[p.ext] }) : blob,
      width: meta?.width ?? 0,
      height: meta?.height ?? 0,
      ext: p.ext
    })
  })

  // 笔记本的页顺序：备份里有的页才算（有的页跳过了就别让顺序里留着）
  const pageIds = new Set(pages.map((p) => p.id))
  for (const nb of notebooks) nb.pageOrder = nb.pageOrder.filter((id) => pageIds.has(id))

  checkAborted(signal)
  return { data: { notebooks, pages, images, backgrounds }, manifest, warnings }
}
