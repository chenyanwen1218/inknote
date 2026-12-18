/*
 * 导出 PDF 时「选哪几页」的那部分，只是「算」的：
 * - 范围写法（3-7、3,5,8）解析成页码，中英文逗号、顿号、空格都认，写错了给一句中文提示
 * - 上次选了哪几页记在 localStorage（inknote:export-pick:<笔记本 id>），下次打开还是这个；
 *   新加的页默认不选，界面上提示一句
 * - 大小粗算：1600 像素宽时一页约 0.4 MB，别的清晰度按面积比估，只是估的
 * 不引入 Vue，Node 里的测试也能用（scripts/tests/export-pick.test.ts）。
 */
import type { InkDoc } from '../ink/types'

/** 每页粗算多少 MB（导出的 PDF 一页一张 JPEG，几百 KB，按 0.4 MB 估） */
export const ESTIMATE_MB_PER_PAGE = 0.4

/** 上面那个数是按每页位图 1600 像素宽估的（默认清晰度） */
export const ESTIMATE_BASE_WIDTH = 1600

/** 选了这么多页以上，提醒一句「页多会慢」 */
export const SLOW_PICK_COUNT = 50

/* ---------------- 范围输入 ---------------- */

/** 解析结果：pages 是排好序的页码（从 1 开始），error 是写错时给人看的中文，没问题就是 '' */
export interface ParsedPicks {
  pages: number[]
  error: string
}

/**
 * 把「3-7」「3,5,8」「3-5，8 10」这样的写法解析成页码。
 * 中英文逗号、顿号、空格都当分隔；7-3 这种倒着写的也认（当成 3-7）。
 * 页码超出 1..total、或者写的不是页码时，返回一句中文提示。
 * 空输入不算错，就是什么都没选。
 */
export function parsePickInput(input: string, total: number): ParsedPicks {
  const text = input
    // 全角数字换成半角（iPad 中文输入法很容易打出来）
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    // 范围号（- — ~ 和它们两旁的空格）统一成半角短横线
    .replace(/\s*[-–—－~～]\s*/g, '-')
    // 分隔符：中英文逗号、顿号、分号、空白
    .replace(/[,，、；;　\s]+/g, ' ')
    .trim()
  if (!text) return { pages: [], error: '' }
  const picked = new Set<number>()
  for (const token of text.split(' ')) {
    const m = token.match(/^(\d+)(?:-(\d+))?$/)
    if (!m) return { pages: [], error: `看不懂「${token}」，页码可以这样写：3-7 或 3,5,8。` }
    const a = Number(m[1])
    const b = m[2] === undefined ? a : Number(m[2])
    if (!a || !b) return { pages: [], error: `页码从 1 开始，「${token}」里有 0。` }
    // 7-3 是倒着写的范围：当成 3-7
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    if (hi > total) return { pages: [], error: `这本只有 ${total} 页，「${token}」超出了。` }
    for (let i = lo; i <= hi; i++) picked.add(i)
  }
  return { pages: [...picked].sort((x, y) => x - y), error: '' }
}

/* ---------------- 上次选了哪几页 ---------------- */

/**
 * 上次打开弹窗时的样子：seen 是那时候这本里的全部页，
 * picked 是那时候勾着的页。两样都记下来，才能分出「上次就没选」和「新加的页」。
 */
export interface StoredPick {
  seen: string[]
  picked: string[]
}

export const exportPickKey = (notebookId: string) => `inknote:export-pick:${notebookId}`

type PickStorage = Pick<Storage, 'getItem' | 'setItem'>

/** localStorage 本身也可能不让用（隐私模式），拿不到就当没有 */
function defaultStorage(): PickStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** 读上次的选择；没存过、存的坏了、localStorage 用不了，都返回 null（就当第一次打开） */
export function loadExportPick(notebookId: string, storage: PickStorage | null = defaultStorage()): StoredPick | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(exportPickKey(notebookId))
    if (!raw) return null
    const data = JSON.parse(raw) as Partial<StoredPick> | null
    if (!data || !Array.isArray(data.seen) || !Array.isArray(data.picked)) return null
    const strings = (v: unknown[]) => v.filter((x): x is string => typeof x === 'string')
    return { seen: strings(data.seen), picked: strings(data.picked) }
  } catch {
    return null
  }
}

/** 记下这次的选择；存不了就算了（下次默认全选，不碍事） */
export function saveExportPick(notebookId: string, value: StoredPick, storage: PickStorage | null = defaultStorage()): void {
  if (!storage) return
  try {
    storage.setItem(exportPickKey(notebookId), JSON.stringify(value))
  } catch {
    // 存不下就不记了
  }
}

/**
 * 打开弹窗时一开始勾哪些：
 * 没存过就全选；存过就恢复上次勾着的（删掉的页自动不在），新加的页默认不选。
 * fresh 是「上次没见过」的新页，界面上提示「有 N 页新页没选上」用它
 */
export function initialPick(pageIds: string[], saved: StoredPick | null): { picked: Set<string>; fresh: string[] } {
  if (!saved) return { picked: new Set(pageIds), fresh: [] }
  const has = new Set(pageIds)
  const picked = new Set(saved.picked.filter((id) => has.has(id)))
  const seen = new Set(saved.seen)
  const fresh = pageIds.filter((id) => !seen.has(id))
  return { picked, fresh }
}

/* ---------------- 其它 ---------------- */

/** 这一页写了吗（笔迹、文字、图形、图片、胶带都算）；导入 PDF 只有背景图的页不算写的 */
export function isWrittenPage(doc: Pick<InkDoc, 'items'>): boolean {
  return doc.items.length > 0
}

/** 粗算一页有多大（MB）：1600 像素宽时约 0.4 MB，别的清晰度按面积比估 */
export function estimateMbPerPage(width = ESTIMATE_BASE_WIDTH): number {
  const w = Number.isFinite(width) && width > 0 ? width : ESTIMATE_BASE_WIDTH
  return ESTIMATE_MB_PER_PAGE * (w / ESTIMATE_BASE_WIDTH) ** 2
}

/** 粗算导出的 PDF 有多大（MB）。width：每页位图的宽（像素），不写就是默认的 1600 */
export function estimateExportMb(count: number, width = ESTIMATE_BASE_WIDTH): number {
  return Math.max(0, count) * estimateMbPerPage(width)
}
