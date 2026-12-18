/*
 * 测试用的假 GitHub 和假本机存储。仓库就是内存里的一张表；
 * 提交会检查 expectedHeadOid（不对就抛 conflict，和真的一样），还能模拟「别的设备插了一次提交」。
 * 不连网，也不碰真的 IndexedDB。
 */
import { SyncError } from '../../src/sync/types.ts'
import type { GitHubClient, SyncFileAddition, SyncProgress, SyncRepoFile, SyncTarget, SyncViewer } from '../../src/sync/types.ts'
import type { Notebook, PageRecord, StoreApi, StoreSnapshot } from '../../src/store/types.ts'

export interface FakeCommit {
  oid: string
  message: string
  additions: { path: string; bytes: number }[]
  deletions: string[]
}

export interface FakeGitHub extends GitHubClient {
  /** 仓库里的文件：路径 → 内容 */
  repo: Map<string, string | Blob>
  /** 每次提交的记录 */
  commits: FakeCommit[]
  /** 一共试了几次 commit（撞车重试也算） */
  commitAttempts: number
  viewer: SyncViewer
  /** 下一次 commit 之前，模拟别的设备先提交了一次（head 变了，制造撞车） */
  injectForeignCommitOnce(): void
  /** 接下来几次 commit 直接抛 conflict（怎么重试都不行） */
  failCommits: number
  /** ensureBranch 被调过没有 */
  branchEnsured: boolean
  /** 现在分支指向哪（空仓库是 null） */
  head: string | null
}

export function createFakeGitHub(opts: { seed?: Record<string, string | Blob>; empty?: boolean } = {}): FakeGitHub {
  const repo = new Map<string, string | Blob>(Object.entries(opts.seed ?? {}))
  let injected = 0
  const fake: FakeGitHub = {
    target: { owner: 'me', repo: 'backup', branch: 'main' } as SyncTarget,
    repo,
    commits: [],
    commitAttempts: 0,
    viewer: { login: 'me', isPrivate: true, canPush: true, branchExists: true },
    failCommits: 0,
    branchEnsured: false,
    head: opts.empty ? null : 'head-0',

    injectForeignCommitOnce() {
      injected++
    },

    async verify() {
      return fake.viewer
    },

    async headOid() {
      return fake.head
    },

    async ensureBranch() {
      fake.branchEnsured = true
      if (fake.head === null) fake.head = 'head-init'
    },

    async commit(input: { message: string; additions: SyncFileAddition[]; deletions?: string[]; expectedHeadOid?: string }) {
      fake.commitAttempts++
      if (injected > 0) {
        injected--
        fake.head = `head-foreign-${fake.commitAttempts}`
        fake.commits.push({ oid: fake.head, message: '别的设备的提交', additions: [], deletions: [] })
      }
      if (fake.failCommits > 0) {
        fake.failCommits--
        throw new SyncError('conflict', '仓库在读取之后被别处更新过（例如另一台设备也在这时备份），这次没有提交。')
      }
      if (fake.head === null || input.expectedHeadOid !== fake.head) {
        throw new SyncError('conflict', '仓库在读取之后被别处更新过（例如另一台设备也在这时备份），这次没有提交。')
      }
      for (const a of input.additions) repo.set(a.path, a.content)
      for (const d of input.deletions ?? []) repo.delete(d)
      fake.head = `head-${fake.commits.length + 1}`
      fake.commits.push({
        oid: fake.head,
        message: input.message,
        additions: input.additions.map((a) => ({
          path: a.path,
          bytes: typeof a.content === 'string' ? new TextEncoder().encode(a.content).length : a.content.size
        })),
        deletions: input.deletions ?? []
      })
      return { oid: fake.head, url: `https://github.com/me/backup/commit/${fake.head}` }
    },

    async readText(path: string) {
      const v = repo.get(path)
      if (v === undefined) return null
      return typeof v === 'string' ? v : v.text()
    },

    async listFiles(): Promise<SyncRepoFile[]> {
      return [...repo.keys()].sort().map((path) => ({ path, oid: `oid:${path}` }))
    },

    async readBlob(oid: string) {
      const path = oid.replace(/^oid:/, '')
      const v = repo.get(path)
      if (v === undefined) throw new SyncError('not_found', `找不到 ${path}。`)
      return typeof v === 'string' ? new Blob([v]) : v
    }
  }
  return fake
}

/** 只实现了备份、恢复用得着的部分（snapshot、restore、listNotebooks），别的调了就报错 */
export function createFakeStore(data?: StoreSnapshot): StoreApi & { data: StoreSnapshot } {
  const store = {
    data: data ?? { notebooks: [], pages: [], images: [], backgrounds: [] },
    async snapshot() {
      return store.data
    },
    async restore(next: StoreSnapshot) {
      store.data = next
    },
    /** 合并导入用：加到后面，本机已经有同一张图就不重复存 */
    async addData(next: StoreSnapshot, opts?: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal }) {
      const images = next.images.filter((i) => !store.data.images.some((x) => x.src === i.src))
      const backgrounds = next.backgrounds.filter((b) => !store.data.backgrounds.some((x) => x.src === b.src))
      store.data = {
        notebooks: [...store.data.notebooks, ...next.notebooks],
        pages: [...store.data.pages, ...next.pages],
        images: [...store.data.images, ...images],
        backgrounds: [...store.data.backgrounds, ...backgrounds]
      }
      opts?.onProgress?.(1, 1)
    },
    async listNotebooks() {
      return store.data.notebooks
    },
    async getNotebook(): Promise<Notebook | null> {
      throw new Error('测试里不该调它')
    },
    async createNotebook(): Promise<Notebook> {
      throw new Error('测试里不该调它')
    },
    async updateNotebook(): Promise<Notebook> {
      throw new Error('测试里不该调它')
    },
    async deleteNotebook(): Promise<void> {
      throw new Error('测试里不该调它')
    },
    async listPages(): Promise<PageRecord[]> {
      throw new Error('测试里不该调它')
    },
    async getPage(): Promise<PageRecord | null> {
      throw new Error('测试里不该调它')
    },
    async savePage(): Promise<void> {
      throw new Error('测试里不该调它')
    },
    async deletePage(): Promise<void> {
      throw new Error('测试里不该调它')
    },
    async reorderPages(): Promise<void> {
      throw new Error('测试里不该调它')
    },
    async putImage(): Promise<void> {
      throw new Error('测试里不该调它')
    },
    async getImage(): Promise<Blob | null> {
      throw new Error('测试里不该调它')
    },
    async cleanupImages(): Promise<number> {
      throw new Error('测试里不该调它')
    }
  }
  return store as StoreApi & { data: StoreSnapshot }
}

/* ---------- 造数据 ---------- */

export function bytes(n: number, fill = 7): Uint8Array {
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i++) out[i] = (i * 31 + fill) & 0xff
  return out
}

export function blobOf(n: number, fill = 7): Blob {
  return new Blob([bytes(n, fill) as unknown as BlobPart])
}

export function makeNotebook(id: string, slug: string, over: Partial<Notebook> = {}): Notebook {
  return {
    id,
    slug,
    title: `笔记本 ${slug}`,
    cover: { color: '#f6b8cd', style: 'plain' },
    paper: { kind: 'lined', color: '#fffdf5' },
    size: 'a4-portrait',
    created: 1734300000000,
    updated: 1734400000000,
    pageOrder: [],
    ...over
  }
}

export function makePage(id: string, notebookId: string, over: Partial<PageRecord> = {}): PageRecord {
  return {
    id,
    notebookId,
    doc: { v: 1, paper: { kind: 'lined', color: '#fffdf5' }, items: [{ type: 'text', text: `第 ${id} 页，你好` }] } as unknown as PageRecord['doc'],
    updated: 1734400000000,
    ...over
  }
}

export function makeSnapshot(): StoreSnapshot {
  const nb1 = makeNotebook('nb1', '20261217-js-notes', { description: 'JavaScript 笔记', pageOrder: ['p1', 'p2'] })
  const nb2 = makeNotebook('nb2', '20261217-diary', { pageOrder: ['p3'] })
  return {
    notebooks: [nb1, nb2],
    pages: [makePage('p1', 'nb1'), makePage('p2', 'nb1', { updated: 1734400001000 }), makePage('p3', 'nb2')],
    images: [{ src: '/ink/images/ab12.webp', blob: blobOf(1024, 1), width: 800, height: 600, ext: 'webp', updated: 1734400002000 }],
    backgrounds: [{ src: 'local:cd34', blob: blobOf(2048, 2), width: 1000, height: 1414, ext: 'jpg' }]
  }
}

export async function blobBytes(b: Blob): Promise<Buffer> {
  return Buffer.from(await b.arrayBuffer())
}

export type { SyncProgress }
