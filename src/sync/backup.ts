/*
 * 备份：把本机的数据（store.snapshot()）变成仓库里的文件，只提交有变化的，分批提交。
 * 文件布局（仓库根目录）：
 *   manifest.json                     备份的目录：版本、备份时间、各多少、图片和背景图的大小信息
 *   notebooks/<slug>.json             一本笔记本（信息 + 页的顺序）
 *   pages/<slug>/<pageId>.json        一页的 InkDoc
 *   images/<名字>.<扩展名>            页里插的图片（原样的字节）
 *   backgrounds/<名字>.<扩展名>       导入 PDF 的背景图（仓库是私有的，放这里是安全的）
 * 不依赖 Vue；备份记录（BackupState）由调用的人存到 localStorage，这里只管算。
 */
import type { StoreSnapshot } from '../store/types'
import type { BackupManifest, BackupState, GitHubClient, SyncFileAddition, SyncProgress } from './types'
import { SyncError } from './types'
import { hashBlob, hashText } from './hash'
import { BACKGROUNDS_DIR, IMAGES_DIR, NOTEBOOKS_DIR, PAGES_DIR, MANIFEST_PATH, backgroundPath, imagePath, notebookPath, pagePath, safeSlug } from './paths'

export const BACKUP_FORMAT = 1
/** 一批提交最多带多少字节（大约，图片按实际大小算） */
export const BATCH_BYTES = 8 * 1024 * 1024

/** 仓库路径的归属目录：只删这几个目录里的文件，别的（README 等）不动 */
const OWNED_DIRS = [NOTEBOOKS_DIR, PAGES_DIR, IMAGES_DIR, BACKGROUNDS_DIR]

export interface BackupFile {
  path: string
  content: string | Blob
  /** 大约的字节数（分批用） */
  bytes: number
}

const encoder = new TextEncoder()

export function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const e = new Error('已取消')
    e.name = 'AbortError'
    throw e
  }
}

/** 页的 id：一般是随机生成的一串字，放宽到大写字母、数字、下划线也行 */
function safePageId(raw: string): string | null {
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(raw)) return raw
  const s = raw.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(s) ? s : null
}

/**
 * 把整份数据变成仓库里的文件（不含 manifest.json，它最后单独加：内容带备份时间，每次都变）。
 * 名字不合规定的跳过并记在 warnings 里，不让一页、一张图片坏了整次备份
 */
export function buildBackupFiles(snapshot: StoreSnapshot, now: number): {
  files: BackupFile[]
  manifest: BackupManifest
  manifestJson: string
  warnings: string[]
} {
  const files: BackupFile[] = []
  const warnings: string[] = []
  const addJson = (path: string, value: unknown) => {
    const content = JSON.stringify(value)
    files.push({ path, content, bytes: encoder.encode(content).length })
  }

  // 笔记本：slug 重的（不该发生）后面的加 -2、-3
  const slugOf = new Map<string, string>()
  const used = new Set<string>()
  let notebookCount = 0
  for (const nb of snapshot.notebooks) {
    let slug = safeSlug(nb.slug || nb.id)
    if (!slug) {
      warnings.push(`笔记本「${nb.title}」的名字（${nb.slug}）不合规定，这次没有备份它。`)
      continue
    }
    if (used.has(slug)) {
      let i = 2
      while (used.has(`${slug}-${i}`)) i++
      slug = `${slug}-${i}`
      warnings.push(`笔记本「${nb.title}」的名字和别的笔记本重复，备份成 ${slug}。`)
    }
    used.add(slug)
    slugOf.set(nb.id, slug)
    // 备份文件里记下实际用的 slug（万一和本机的不一样，恢复时以文件里的为准）
    addJson(notebookPath(slug), { ...nb, slug })
    notebookCount++
  }

  // 页
  let pageCount = 0
  for (const page of snapshot.pages) {
    const slug = slugOf.get(page.notebookId)
    if (!slug) {
      warnings.push(`页 ${page.id} 所属的笔记本没有备份，这页也跳过了。`)
      continue
    }
    const id = safePageId(page.id)
    if (!id) {
      warnings.push(`页的编号（${page.id}）不合规定，这页跳过了。`)
      continue
    }
    addJson(pagePath(slug, id), page)
    pageCount++
  }

  // 图片、背景图：字节原样，大小信息写进 manifest
  const imageMeta: BackupManifest['imageMeta'] = []
  let imageCount = 0
  for (const img of snapshot.images) {
    const p = imagePath(img.src)
    if (!p) {
      warnings.push(`图片的地址（${img.src}）不合规定，这张图跳过了。`)
      continue
    }
    files.push({ path: p.path, content: img.blob, bytes: img.blob.size })
    imageMeta.push({ src: img.src, width: img.width, height: img.height, ext: p.ext, updated: img.updated })
    imageCount++
  }
  const backgroundMeta: BackupManifest['backgroundMeta'] = []
  let backgroundCount = 0
  for (const bg of snapshot.backgrounds) {
    const p = backgroundPath(bg.src, bg.ext)
    if (!p) {
      warnings.push(`背景图的地址（${bg.src}）不合规定，这张图跳过了。`)
      continue
    }
    files.push({ path: p.path, content: bg.blob, bytes: bg.blob.size })
    backgroundMeta.push({ src: bg.src, width: bg.width, height: bg.height, ext: p.ext })
    backgroundCount++
  }

  const manifest: BackupManifest = {
    app: 'inknote',
    format: BACKUP_FORMAT,
    backedUpAt: now,
    notebooks: notebookCount,
    pages: pageCount,
    images: imageCount,
    backgrounds: backgroundCount,
    imageMeta,
    backgroundMeta
  }
  return { files, manifest, manifestJson: JSON.stringify(manifest, null, 1), warnings }
}

/** 算每个文件的内容指纹（不含 manifest） */
export async function fingerprintFiles(files: BackupFile[], signal?: AbortSignal): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const f of files) {
    checkAborted(signal)
    out[f.path] = typeof f.content === 'string' ? await hashText(f.content) : await hashBlob(f.content)
  }
  return out
}

/**
 * 和上次备份比：哪些文件变了（要提交）、哪些没有了（要从仓库里删掉）。
 * 第一次备份、或者换了仓库：全都算变化，不删任何东西（不知道仓库里有什么）。
 * 什么都没变（连删除都没有）时 additions 是空的，跳过这次备份
 */
export function planChanges(
  files: BackupFile[],
  fingerprints: Record<string, string>,
  last: BackupState | null,
  targetKey: string
): { additions: BackupFile[]; deletions: string[] } {
  if (!last || last.targetKey !== targetKey) return { additions: [...files], deletions: [] }
  const additions = files.filter((f) => fingerprints[f.path] !== last.files[f.path])
  const deletions = Object.keys(last.files).filter(
    (p) => !(p in fingerprints) && OWNED_DIRS.some((d) => p.startsWith(`${d}/`))
  )
  return { additions, deletions }
}

/** 按 BATCH_BYTES 分批。manifest.json 放到最后一批：它出现说明这次备份整个完成了 */
export function packBatches(additions: BackupFile[], manifestFile: BackupFile): SyncFileAddition[][] {
  const batches: SyncFileAddition[][] = []
  let batch: SyncFileAddition[] = []
  let bytes = 0
  for (const f of additions) {
    if (batch.length && bytes + f.bytes > BATCH_BYTES) {
      batches.push(batch)
      batch = []
      bytes = 0
    }
    batch.push({ path: f.path, content: f.content })
    bytes += f.bytes
  }
  batch.push({ path: manifestFile.path, content: manifestFile.content })
  batches.push(batch)
  return batches
}

export interface RunBackupOptions {
  snapshot: StoreSnapshot
  client: GitHubClient
  /** 上次备份的记录；第一次是 null */
  last: BackupState | null
  now?: number
  onProgress?: (p: SyncProgress) => void
  signal?: AbortSignal
}

export interface RunBackupResult {
  /** false：什么都没变，没有提交 */
  changed: boolean
  /** 这次提交了几个文件 */
  fileCount: number
  /** 分了几批提交 */
  batches: number
  /** 最后一次提交的地址 */
  commitUrl?: string
  /** 新的备份记录（changed 为 false 时和 last 一样），要存起来 */
  state: BackupState | null
  warnings: string[]
}

/**
 * 备份一次：算指纹 → 只提交变化的（连同 manifest）→ 每批都带 expectedHeadOid，撞上别处的提交就重读再试一次。
 * 出错抛 SyncError（中文说明）；取消抛 name 为 AbortError 的错误
 */
export async function runBackup(opts: RunBackupOptions): Promise<RunBackupResult> {
  const { snapshot, client, last, onProgress, signal } = opts
  const now = opts.now ?? Date.now()
  const target = client.target
  const targetKey = `${target.owner}/${target.repo}#${target.branch}`

  onProgress?.({ phase: 'prepare', done: 0, total: 1 })
  const { files, manifest, manifestJson, warnings } = buildBackupFiles(snapshot, now)
  const fingerprints = await fingerprintFiles(files, signal)
  const { additions, deletions } = planChanges(files, fingerprints, last, targetKey)

  // 第一次备份：就算只有 manifest 也提交一次，让用户看到「备份过了」
  const first = !last || last.targetKey !== targetKey
  if (!first && additions.length === 0 && deletions.length === 0) {
    return { changed: false, fileCount: 0, batches: 0, state: last, warnings }
  }

  // 保护：本机一个笔记本都没有、上次备份里却有——多半是浏览器把本机数据清掉了（Safari 放久了会清），
  // 这时候要是照常备份，会把仓库里的备份当成「删掉的」一起删了。不动仓库，提醒用户
  if (snapshot.notebooks.length === 0 && last && Object.keys(last.files).some((p) => p.startsWith(`${NOTEBOOKS_DIR}/`))) {
    warnings.push('这台设备上一个笔记本都没有，和上次备份差太多：为了防止误删，这次没有动仓库里的备份。可以从备份恢复，或者到 GitHub 上手动清理。')
    return { changed: false, fileCount: 0, batches: 0, state: last, warnings }
  }

  const batches = packBatches(additions, { path: MANIFEST_PATH, content: manifestJson, bytes: encoder.encode(manifestJson).length })

  let head = await client.headOid()
  checkAborted(signal)
  if (head === null) {
    // 空仓库：先建第一个提交，再从头读一次位置
    await client.ensureBranch()
    head = await client.headOid()
    if (head === null) throw new SyncError('unknown', `仓库初始化了，但还是读不到 ${target.branch} 分支，请过一会儿再试。`)
  }

  let commitUrl: string | undefined
  for (let i = 0; i < batches.length; i++) {
    checkAborted(signal)
    onProgress?.({ phase: 'upload', done: i, total: batches.length })
    const isLast = i === batches.length - 1
    const message = isLast
      ? `画板笔记：备份 ${manifest.notebooks} 本笔记本 · ${manifest.pages} 页`
      : `画板笔记：备份中（第 ${i + 1} 批，共 ${batches.length} 批）`
    const commitInput = {
      message,
      additions: batches[i],
      deletions: isLast ? deletions : undefined
    }
    try {
      const result = await client.commit({ ...commitInput, expectedHeadOid: head })
      commitUrl = result.url
      head = result.oid
    } catch (e) {
      if (!(e instanceof SyncError && e.code === 'conflict')) throw e
      // 撞上别处的提交：重新读一次位置，再试一次；还撞上就报错（可能是另一台设备正在备份）
      head = await client.headOid()
      if (head === null) throw e
      try {
        const result = await client.commit({ ...commitInput, expectedHeadOid: head })
        commitUrl = result.url
        head = result.oid
      } catch (e2) {
        if (e2 instanceof SyncError && e2.code === 'conflict') {
          throw new SyncError('conflict', '备份仓库在别处同时被改动（可能另一台设备正在备份），这次没有成功。过一会儿会自动再试。')
        }
        throw e2
      }
    }
    onProgress?.({ phase: 'upload', done: i + 1, total: batches.length })
  }

  return {
    changed: true,
    fileCount: additions.length + 1,
    batches: batches.length,
    commitUrl,
    state: { targetKey, time: now, files: fingerprints },
    warnings
  }
}
