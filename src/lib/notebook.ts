/*
 * 笔记本用到的一些规则和常量：封面颜色和花纹、纸、页面大小、网址名、日期怎么写、
 * 导入 PDF 时把读出来的一页页变成新页。只是算，不存、不连网、不引入 Vue，Node 里的测试也能用
 * （scripts/tests/pages.test.ts）。
 */
import { PAGE_SIZES, type InkDoc, type InkLink, type PageSizeKind, type PaperKind } from '../ink/types'
import { createPageDoc, normalizeDoc, randomInkId } from '../ink/core/doc'
import type { ImportedLink, ImportedPdfPage } from '../ink/pdf/import'
import type { Notebook, PageRecord } from '../store/types'

/** 网址名：小写字母、数字和短横线，也是备份时文件用的名字 */
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const SLUG_MAX = 40
export const TITLE_MAX = 40
export const DESCRIPTION_MAX = 200

export const COVER_STYLES: { value: Notebook['cover']['style']; label: string }[] = [
  { value: 'plain', label: '纯色' },
  { value: 'dots', label: '圆点' },
  { value: 'stripes', label: '条纹' },
  { value: 'gingham', label: '格子' },
  { value: 'sakura', label: '樱花' }
]

/** 封面颜色（暖一点、软一点的颜色，和樱花粉的界面放在一起好看） */
export const COVER_COLORS: { value: string; label: string }[] = [
  { value: '#f4b6c8', label: '樱花粉' },
  { value: '#f7c5a8', label: '蜜桃' },
  { value: '#f3dc9b', label: '奶油黄' },
  { value: '#bcd9ad', label: '抹茶' },
  { value: '#a9d9cf', label: '薄荷' },
  { value: '#b4cdee', label: '晴空' },
  { value: '#cdbbe9', label: '薰衣草' },
  { value: '#c9668a', label: '莓果' },
  { value: '#a8847a', label: '可可' },
  { value: '#56567e', label: '夜空' }
]

export const PAPER_KINDS: { value: PaperKind; label: string }[] = [
  { value: 'blank', label: '空白' },
  { value: 'lined', label: '横线' },
  { value: 'grid', label: '方格' },
  { value: 'dotted', label: '点阵' },
  { value: 'cornell', label: '康奈尔笔记' }
]

export const PAPER_COLORS: { value: string; label: string }[] = [
  { value: '#ffffff', label: '白' },
  { value: '#fdf6e3', label: '米黄' },
  { value: '#fdf1f4', label: '浅粉' },
  { value: '#eef6ef', label: '浅绿' },
  { value: '#eef3fb', label: '浅蓝' }
]

export const PAGE_SIZE_OPTIONS: { value: PageSizeKind; label: string }[] = [
  { value: 'a4-portrait', label: 'A4 竖版' },
  { value: 'a4-landscape', label: 'A4 横版' },
  { value: 'wide', label: '16:9 宽屏' }
]

/** 默认的一本笔记本：樱花粉封面、白色方格纸、A4 竖版 */
export const DEFAULT_NOTEBOOK: Pick<Notebook, 'cover' | 'paper' | 'size'> = {
  cover: { color: '#f4b6c8', style: 'plain' },
  paper: { kind: 'grid', color: '#ffffff' },
  size: 'a4-portrait'
}

/** 新建笔记本、改信息的表单里填的东西 */
export interface NotebookFormValue {
  title: string
  description: string
  slug: string
  cover: Notebook['cover']
  paper: Notebook['paper']
  size: Notebook['size']
}

/** 新建笔记本时表单一开始的样子。defaults：纸和页面大小默认用什么（设置页里可以改，默认就是 DEFAULT_NOTEBOOK） */
export function emptyNotebookForm(
  taken: ReadonlySet<string>,
  t = Date.now(),
  defaults: Pick<Notebook, 'paper' | 'size'> = DEFAULT_NOTEBOOK
): NotebookFormValue {
  return {
    title: '',
    description: '',
    slug: uniqueSlug(slugFromTitle('', t), taken),
    cover: { ...DEFAULT_NOTEBOOK.cover },
    paper: { ...defaults.paper },
    size: defaults.size
  }
}

/* ---------------- 日期 ---------------- */
const pad = (v: number) => String(v).padStart(2, '0')

/** 给人看的日期：今天、昨天写「今天 15:30」，今年写「12月17日」，再早写「2025年12月17日」 */
export function showDate(ms: number, now = Date.now()): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const n = new Date(now)
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  if (sameDay) return `今天 ${time}`
  const yesterday = new Date(now - 86400000)
  if (d.getFullYear() === yesterday.getFullYear() && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate()) return `昨天 ${time}`
  if (d.getFullYear() === n.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

/* ---------------- 网址名 ---------------- */

/**
 * 按名字起一个网址名：能转成字母数字的就用（"JS Notes" → js-notes），
 * 中文名字转不出来，就用建的日期（20261217）
 */
export function slugFromTitle(title: string, t = Date.now()): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '')
  if (ascii && SLUG_RE.test(ascii)) return ascii
  const d = new Date(t)
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
}

/** 网址名重了就在后面加 -2、-3 */
export function uniqueSlug(slug: string, taken: ReadonlySet<string>): string {
  if (!taken.has(slug)) return slug
  for (let i = 2; i < 1000; i++) {
    const next = `${slug.slice(0, SLUG_MAX - 4)}-${i}`
    if (!taken.has(next)) return next
  }
  return `${slug}-${randomInkId(4)}`
}

/** 网址名对不对；不对时返回给人看的说明，没问题返回 '' */
export function slugProblem(slug: string, taken: ReadonlySet<string>, self?: string): string {
  if (!slug) return '写一个网址名吧。'
  if (!SLUG_RE.test(slug)) return '网址名只能用小写字母、数字和短横线，例如 js-notes。'
  if (slug.length > SLUG_MAX) return `网址名太长了（最多 ${SLUG_MAX} 个字）。`
  if (slug !== self && taken.has(slug)) return '已经有一本笔记本用了这个网址名，换一个吧。'
  return ''
}

/* ---------------- 导入 PDF ---------------- */

/** 文件太大时不导入（iPad 内存小，读一个很大的 PDF 可能把网页卡死） */
export const PDF_MAX_BYTES = 60 * 1024 * 1024
/** 一次最多导入多少页 */
export const PDF_MAX_PAGES = 200

/** 导入前看一下文件：太大、不像 PDF 时返回给人看的说明，没问题返回 '' */
export function pdfFileProblem(file: { name: string; size: number; type: string }): string {
  if (file.size > PDF_MAX_BYTES) return `这个 PDF 有 ${Math.round(file.size / 1024 / 1024)} MB，太大了（最多 60 MB）。可以先把它拆成几个小一点的 PDF 再导入。`
  if (!file.size) return '这个文件是空的。'
  if (file.type && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return '这不是 PDF 文件，选一个 .pdf 的文件吧。'
  return ''
}

/** 背景图的名字 → 'local:<名字>' */
export const backgroundSrc = (key: string) => `local:${key}`

/** PDF 里的一块能点的区域 → 页上的：跳页的换成新页的 id，找不到那一页的丢掉 */
export function mapLinks(links: ImportedLink[], ids: string[]): InkLink[] {
  const out: InkLink[] = []
  for (const l of links) {
    const box = { x: l.x, y: l.y, width: l.width, height: l.height }
    if (typeof l.toIndex === 'number') {
      const page = ids[l.toIndex]
      if (page) out.push({ ...box, page })
    } else if (l.url) {
      out.push({ ...box, url: l.url })
    }
  }
  return out
}

export interface PlannedImport {
  /** 新页，按 PDF 的顺序 */
  pages: PageRecord[]
  /** 要存的背景图（同一个名字只出现一次） */
  backgrounds: { key: string; page: ImportedPdfPage }[]
}

/**
 * 把读出来的一页页排成新的页。taken：这本里已经有的页 id，新 id 不和它们重复。
 * 内容相同的页背景图名字相同，只存一张
 */
export function planImport(
  notebookId: string,
  pages: ImportedPdfPage[],
  opts: { taken?: Iterable<string>; now?: number; newId?: () => string } = {}
): PlannedImport {
  const used = new Set(opts.taken ?? [])
  const newId = opts.newId ?? (() => randomInkId())
  const ids = pages.map(() => {
    let id = newId()
    // 新 id 一直和这本里已有的撞车时，试几次就自己另起一个，不在这里转圈
    for (let i = 0; i < 50 && used.has(id); i++) id = newId()
    while (used.has(id)) id = randomInkId()
    used.add(id)
    return id
  })
  const now = opts.now ?? Date.now()
  const out: PageRecord[] = []
  const backgrounds: PlannedImport['backgrounds'] = []
  const seen = new Set<string>()
  pages.forEach((page, i) => {
    const raw: InkDoc = createPageDoc(page.width, page.height, { kind: 'blank', color: page.color, image: backgroundSrc(page.backgroundKey) })
    const links = mapLinks(page.links, ids)
    if (links.length) raw.links = links
    // 再过一遍检查：颜色、背景图名字、能点的区域不对的去掉
    const doc = normalizeDoc(raw)
    if (!seen.has(page.backgroundKey)) {
      seen.add(page.backgroundKey)
      backgrounds.push({ key: page.backgroundKey, page })
    }
    out.push({ id: ids[i], notebookId, doc, updated: now })
  })
  return { pages: out, backgrounds }
}

/** 文件名里不能用的字：去掉，太长的截掉；什么都不剩时用「手写笔记」 */
export function pdfFileName(title: string): string {
  const clean = title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 80)
  return `${clean || '手写笔记'}.pdf`
}

/* ---------------- 新页 ---------------- */

/** 按笔记本的纸和大小新建一页空白的 */
export function newPageDoc(notebook: Pick<Notebook, 'paper' | 'size'>): InkDoc {
  const { width, height } = PAGE_SIZES[notebook.size] ?? PAGE_SIZES['a4-portrait']
  return { version: 1, width, height, paper: { kind: notebook.paper.kind, color: notebook.paper.color }, items: [] }
}

/** 这一页有没有写东西（笔迹、形状、图片、文字、胶带）；导入 PDF 的页有背景图，不算空 */
export function isBlankPage(doc: InkDoc): boolean {
  return !doc.items.length && !doc.paper.image && !doc.links?.length
}
