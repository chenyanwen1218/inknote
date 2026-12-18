/*
 * 从博客搬手写笔记本：博客的公开仓库（chenyanwen1218/ymy）里放着每本笔记本的 yml 和每一页的
 * 手写 JSON，这里把它们读出来，在本机建成同样的笔记本（store 里）。
 *
 * 只读博客的仓库（raw.githubusercontent.com 和 api.github.com），不用登录，也不上传任何东西。
 * 仓库地址写死是博客的：这不是一个能读任意仓库的通用抓取器。
 * 博客里导入 PDF 的背景图不在仓库里（只存在原来那台设备上），搬过来的页去掉背景图，只留纸的颜色。
 *
 * 网络请求都用 fetch（Node 里有测试：scripts/tests/blog-import.test.ts，fetch 换成假的），
 * 不碰 window、document。搬进来的东西存进 store/db.ts，书架会自己收到「有变化」的通知。
 */
import { PAGE_SIZES, type InkDoc, type PageSizeKind } from '../ink/types'
import { normalizeDoc, randomInkId } from '../ink/core/doc'
import { store } from '../store/db'
import type { Notebook } from '../store/types'
import { DEFAULT_NOTEBOOK, SLUG_MAX, SLUG_RE, TITLE_MAX } from './notebook'
import { parseYml, ymlArray, ymlBool, ymlObject, ymlString } from './blog-yml'

/* ---------------- 博客仓库的地址（写死） ---------------- */

const BLOG_OWNER = 'chenyanwen1218'
const BLOG_REPO = 'ymy'
const BLOG_BRANCH = 'main'
const RAW = `https://raw.githubusercontent.com/${BLOG_OWNER}/${BLOG_REPO}/${BLOG_BRANCH}`
/** 一本笔记本的信息在 docs/data/notebooks/<网址名>.yml */
const YML_DIR = 'docs/data/notebooks'
/** 手写数据、图片都在 docs/public 下面（网站上的地址就是去掉 docs/public） */
const PUBLIC_DIR = 'docs/public'
/** 列出博客里所有笔记本（GitHub 的目录接口，不用令牌，每小时 60 次，够一次导入用） */
const LIST_API = `https://api.github.com/repos/${BLOG_OWNER}/${BLOG_REPO}/contents/${YML_DIR}`

/* ---------------- 出错 ---------------- */

export type BlogErrorCode = 'network' | 'rate_limited' | 'not_found' | 'bad' | 'cancelled'

/** 读博客、搬页时出的错，message 是给人看的中文 */
export class BlogImportError extends Error {
  code: BlogErrorCode
  constructor(code: BlogErrorCode, message: string) {
    super(message)
    this.name = 'BlogImportError'
    this.code = code
  }
}

/** 出错时给人看的中文（认不出来的错给一句通用的） */
export function blogErrorText(e: unknown): string {
  if (e instanceof BlogImportError) return e.message
  const msg = (e as Error)?.message ?? ''
  if (/[一-鿿]/.test(msg)) return msg
  return '读不出来，过一会儿再试。'
}

function cancelled(e: unknown, signal?: AbortSignal): boolean {
  return !!signal?.aborted || (e as Error)?.name === 'AbortError' || (e instanceof BlogImportError && e.code === 'cancelled')
}

/** 从博客读一个文件；404、限流、断网都换成中文的错 */
async function get(url: string, signal?: AbortSignal): Promise<Response> {
  let resp: Response
  try {
    resp = await fetch(url, { signal, cache: 'no-store' })
  } catch (e) {
    if (cancelled(e, signal)) throw new BlogImportError('cancelled', '取消了。')
    throw new BlogImportError('network', '连不上 GitHub，看看网络再试。')
  }
  if (resp.ok) return resp
  if (resp.status === 404) throw new BlogImportError('not_found', '博客里没有这个文件。')
  const remaining = resp.headers.get('x-ratelimit-remaining')
  if (resp.status === 429 || ((resp.status === 403 || resp.status === 429) && remaining === '0')) {
    throw new BlogImportError('rate_limited', 'GitHub 暂时限流了，过几分钟再试。')
  }
  throw new BlogImportError('bad', `GitHub 返回了 ${resp.status}，过一会儿再试。`)
}

/* ---------------- 博客里有什么 ---------------- */

/** 博客 yml 里的一页 */
export interface BlogPageRef {
  id: string
  /** 手写 JSON 的地址（网站上的路径），例如 /ink/notebooks/<网址名>/<页 id>.json */
  json: string
  /** 这一页最后发布的时间（毫秒）；看不懂是 0 */
  updated: number
}

/** 博客里一本笔记本的信息（yml 读出来、检查过的） */
export interface BlogNotebookInfo {
  slug: string
  title: string
  description: string
  cover: Notebook['cover']
  paper: Notebook['paper']
  size: PageSizeKind
  created: number
  updated: number
  example: boolean
  pages: BlogPageRef[]
}

const COLOR_RE = /^#[0-9a-f]{6}$/i
const PAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const COVER_STYLES: readonly string[] = ['plain', 'dots', 'stripes', 'gingham', 'sakura']
const PAPER_KINDS: readonly string[] = ['blank', 'lined', 'grid', 'dotted', 'cornell']

/** '2026-12-07' 或 '2026-12-07 10:30:00' → 毫秒（按这台设备的时间）；看不懂返回 0 */
export function parseBlogTime(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s.trim())
  if (!m) return 0
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)).getTime()
}

/**
 * 博客的 yml → 笔记本信息。缺了、写了认不出来的字段就用默认的，不为一个小问题让整本搬不过来。
 * slug 是网址名（文件名），外面确认过格式。
 */
export function notebookFromYml(slug: string, text: string, now = Date.now()): BlogNotebookInfo {
  const y = parseYml(text)
  const cover = ymlObject(y.cover)
  const paper = ymlObject(y.paper)
  const pages: BlogPageRef[] = []
  for (const item of ymlArray(y.pages)) {
    const p = ymlObject(item)
    const id = ymlString(p.id)
    if (!PAGE_ID_RE.test(id)) continue
    // json 只认 /ink/ 下面的路径（防止 yml 被改成奇怪的地址）；没写就按博客的规矩拼
    let json = ymlString(p.json)
    if (!/^\/ink\/[A-Za-z0-9._/-]+$/.test(json)) json = `/ink/notebooks/${slug}/${id}.json`
    pages.push({ id, json, updated: parseBlogTime(ymlString(p.updated)) })
  }
  const coverColor = ymlString(cover.color)
  const coverStyle = ymlString(cover.style)
  const paperKind = ymlString(paper.kind)
  const paperColor = ymlString(paper.color)
  const size = ymlString(y.size)
  return {
    slug,
    title: ymlString(y.title, slug).slice(0, TITLE_MAX),
    description: ymlString(y.description).slice(0, 200),
    cover: {
      color: COLOR_RE.test(coverColor) ? coverColor : DEFAULT_NOTEBOOK.cover.color,
      style: (COVER_STYLES.includes(coverStyle) ? coverStyle : DEFAULT_NOTEBOOK.cover.style) as Notebook['cover']['style']
    },
    paper: {
      kind: (PAPER_KINDS.includes(paperKind) ? paperKind : DEFAULT_NOTEBOOK.paper.kind) as Notebook['paper']['kind'],
      color: COLOR_RE.test(paperColor) ? paperColor : DEFAULT_NOTEBOOK.paper.color
    },
    size: (size in PAGE_SIZES ? size : DEFAULT_NOTEBOOK.size) as PageSizeKind,
    created: parseBlogTime(ymlString(y.created)) || now,
    updated: parseBlogTime(ymlString(y.updated)) || now,
    example: ymlBool(y.example),
    pages
  }
}

/** 博客里一共有哪些笔记本：列 docs/data/notebooks 目录，文件名就是网址名 */
export async function listBlogSlugs(signal?: AbortSignal): Promise<string[]> {
  const resp = await get(LIST_API, signal)
  let data: unknown
  try {
    data = await resp.json()
  } catch {
    throw new BlogImportError('bad', 'GitHub 返回的东西看不懂，过一会儿再试。')
  }
  if (!Array.isArray(data)) throw new BlogImportError('bad', 'GitHub 返回的东西看不懂，过一会儿再试。')
  const slugs: string[] = []
  for (const item of data as { name?: unknown; type?: unknown }[]) {
    if (item?.type !== 'file' || typeof item.name !== 'string' || !item.name.endsWith('.yml')) continue
    const slug = item.name.slice(0, -'.yml'.length)
    if (SLUG_RE.test(slug) && slug.length <= SLUG_MAX) slugs.push(slug)
  }
  return slugs
}

/** 读博客里一本笔记本的 yml */
export async function fetchBlogNotebook(slug: string, signal?: AbortSignal): Promise<BlogNotebookInfo> {
  if (!SLUG_RE.test(slug) || slug.length > SLUG_MAX) {
    throw new BlogImportError('bad', '网址名只能用小写字母、数字和短横线，例如 sample-notebook。')
  }
  let resp: Response
  try {
    resp = await get(`${RAW}/${YML_DIR}/${slug}.yml`, signal)
  } catch (e) {
    if (e instanceof BlogImportError && e.code === 'not_found') {
      throw new BlogImportError('not_found', `博客里没有叫「${slug}」的笔记本，检查一下网址名。`)
    }
    throw e
  }
  const text = await resp.text()
  if (!text.trim()) throw new BlogImportError('not_found', `博客里没有叫「${slug}」的笔记本，检查一下网址名。`)
  return notebookFromYml(slug, text)
}

/** 读一页的手写数据（JSON），用 normalizeDoc 检查过再返回（不对的东西它已经去掉了） */
export async function fetchBlogDoc(jsonPath: string, signal?: AbortSignal): Promise<InkDoc> {
  const resp = await get(`${RAW}/${PUBLIC_DIR}${jsonPath}`, signal)
  let raw: unknown
  try {
    raw = await resp.json()
  } catch {
    throw new BlogImportError('bad', '这一页的文件读不出来。')
  }
  return normalizeDoc(raw)
}

/* ---------------- 搬过来时的处理 ---------------- */

/**
 * 去掉导入 PDF 的背景图（local: 开头）：图只存在原来那台设备上，博客仓库里没有，
 * 搬过来只有纸的颜色。去掉了返回 true（结果里要跟用户说一声）
 */
export function stripBackground(doc: InkDoc): boolean {
  if (!doc.paper.image) return false
  delete doc.paper.image
  return true
}

/** 页 id 换了以后，把这本里「跳到那一页」的链接一起改掉（链接只在同一个本里跳） */
export function remapPageLinks(doc: InkDoc, idMap: ReadonlyMap<string, string>): void {
  if (!doc.links?.length || !idMap.size) return
  for (const link of doc.links) {
    if (link.page && idMap.has(link.page)) link.page = idMap.get(link.page)
  }
}

/** 已经搬过、再搬一份时名字后面加的 */
export const AGAIN_SUFFIX = '（再来一份）'

/** 再搬一份的名字：「示例笔记本（再来一份）」，太长的截掉一点再接 */
export function againTitle(title: string): string {
  if (title.endsWith(AGAIN_SUFFIX)) return title
  return title.slice(0, TITLE_MAX - AGAIN_SUFFIX.length) + AGAIN_SUFFIX
}

/* ---------------- 搬过的记一下（localStorage） ---------------- */

const IMPORT_PREFIX = 'inknote:imported:'

type TinyStorage = Pick<Storage, 'getItem' | 'setItem'>

function defaultStorage(): TinyStorage | null {
  try {
    return (globalThis as { localStorage?: TinyStorage }).localStorage ?? null
  } catch {
    return null
  }
}

/** 记一下这本是从博客搬过来的（下次打开弹窗能认出「已经搬过了」） */
export function markImported(slug: string, at = Date.now(), storage: TinyStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(IMPORT_PREFIX + slug, String(at))
  } catch {
    // 记不住就算了，下次靠本机的网址名也认得出
  }
}

/** 什么时候搬过来的（毫秒）；没搬过是 0 */
export function importedAt(slug: string, storage: TinyStorage | null = defaultStorage()): number {
  try {
    const v = Number(storage?.getItem(IMPORT_PREFIX + slug) ?? '')
    return Number.isFinite(v) && v > 0 ? v : 0
  } catch {
    return 0
  }
}

/* ---------------- 搬过来 ---------------- */

/** 没搬好的地方：哪一本、第几页（从 1 数）、为什么 */
export interface ImportIssue {
  notebook: string
  page?: number
  reason: string
}

export interface ImportProgress {
  /** 正在搬的这本的名字 */
  notebook: string
  /** 正在搬第几页（所有选中的本合起来数） */
  page: number
  /** 一共多少页 */
  pages: number
}

export interface ImportOutcome {
  /** 搬好了几本（建出来了就算，哪怕有的页没搬成） */
  notebooks: number
  /** 搬好了几页 */
  pages: number
  /** 有几页的背景图只存在原来的设备上，去掉了（只剩纸的颜色） */
  backgroundless: number
  issues: ImportIssue[]
  /** 这次在本机建出来的笔记本（取消后想删掉它们时用） */
  created: Notebook[]
  /** 中途取消了（created 里是取消前已经建好的） */
  cancelled: boolean
}

export interface ImportOptions {
  signal?: AbortSignal
  onProgress?: (p: ImportProgress) => void
  /** 本机已经有的笔记本（判断「已经搬过了」：有同网址名的就再搬一份） */
  existing?: readonly Notebook[]
}

/** 本机所有页的 id（搬过来的页尽量用博客里的 id，和这里面对不上才换新的） */
async function allPageIds(): Promise<Set<string>> {
  const ids = new Set<string>()
  for (const nb of await store.listNotebooks()) {
    for (const p of await store.listPages(nb.id)) ids.add(p.id)
  }
  return ids
}

/** 页里插的图片：从博客仓库下载，存进本机。本机已经有的不重下。返回出错的说明，没问题返回 '' */
async function importImages(doc: InkDoc, signal?: AbortSignal): Promise<string> {
  const seen = new Set<string>()
  let missing = 0
  for (const it of doc.items) {
    if (it.type !== 'image' || seen.has(it.src)) continue
    seen.add(it.src)
    if (await store.getImage(it.src)) continue
    try {
      const resp = await get(`${RAW}/${PUBLIC_DIR}${it.src}`, signal)
      const blob = await resp.blob()
      const ext = (it.src.split('.').pop() ?? '').toLowerCase()
      await store.putImage(it.src, blob, { width: it.width, height: it.height, ext })
    } catch (e) {
      if (cancelled(e, signal)) throw e
      missing++
    }
  }
  return missing ? `有 ${missing} 张图片没搬过来，这一页上的图片会是空白。` : ''
}

/**
 * 把选中的笔记本一本一本搬过来：建笔记本 → 一页一页读 JSON、检查、存进本机。
 * 一页出错不耽误别的页（记在 issues 里继续搬）；取消了就停下来，已经搬好的留在 created 里，
 * 要不要留由界面问用户。
 */
export async function importBlogNotebooks(list: readonly BlogNotebookInfo[], opts: ImportOptions = {}): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { notebooks: 0, pages: 0, backgroundless: 0, issues: [], created: [], cancelled: false }
  const totalPages = list.reduce((n, b) => n + b.pages.length, 0)
  let donePages = 0
  const existingSlugs = new Set((opts.existing ?? []).map((n) => n.slug))

  for (const info of list) {
    if (opts.signal?.aborted) {
      outcome.cancelled = true
      break
    }
    // 已经搬过（本机有同网址名的，或者记着搬过）：再搬一份，名字后面加「（再来一份）」
    const already = existingSlugs.has(info.slug) || importedAt(info.slug) > 0
    let nb: Notebook
    try {
      nb = await store.createNotebook({
        title: already ? againTitle(info.title) : info.title,
        description: info.description || undefined,
        slug: info.slug,
        cover: { ...info.cover },
        paper: { ...info.paper },
        size: info.size,
        example: info.example || undefined,
        created: info.created
      })
    } catch (e) {
      outcome.issues.push({ notebook: info.title, reason: blogErrorText(e) })
      continue
    }
    outcome.created.push(nb)
    existingSlugs.add(nb.slug)

    // 页的 id 尽量照搬博客的（「跳到那一页」的链接还对得上）；本机已经有同 id 的页就换一个新的
    const taken = await allPageIds()
    const idMap = new Map<string, string>()
    const refs = info.pages.map((p) => {
      let id = p.id
      if (taken.has(id)) {
        id = randomInkId()
        while (taken.has(id)) id = randomInkId()
        idMap.set(p.id, id)
      }
      taken.add(id)
      return { ...p, finalId: id }
    })

    for (let i = 0; i < refs.length; i++) {
      if (opts.signal?.aborted) {
        outcome.cancelled = true
        break
      }
      opts.onProgress?.({ notebook: nb.title, page: donePages + 1, pages: totalPages })
      // 界面可能在进度通知里点了取消
      if (opts.signal?.aborted) {
        outcome.cancelled = true
        break
      }
      const ref = refs[i]
      try {
        const doc = await fetchBlogDoc(ref.json, opts.signal)
        if (stripBackground(doc)) outcome.backgroundless++
        remapPageLinks(doc, idMap)
        const imgIssue = await importImages(doc, opts.signal)
        if (imgIssue) outcome.issues.push({ notebook: nb.title, page: i + 1, reason: imgIssue })
        await store.savePage({ id: ref.finalId, notebookId: nb.id, doc, updated: ref.updated || info.updated || Date.now() })
        outcome.pages++
      } catch (e) {
        if (cancelled(e, opts.signal)) {
          outcome.cancelled = true
          break
        }
        outcome.issues.push({ notebook: nb.title, page: i + 1, reason: blogErrorText(e) })
      }
      donePages++
    }

    outcome.notebooks++
    if (outcome.cancelled) break
    // 一本全搬完了才记「搬过了」；搬到一半取消的不记（下次打开还能整本再搬）
    markImported(info.slug)
  }
  return outcome
}
