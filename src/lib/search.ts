/*
 * 找一页 / 找一本里只是「算」的那部分：
 * - 书架上按名字、介绍、网址名过滤笔记本，按「最近更新 / 名字」排序
 * - 一本笔记本里找一页：页码（12、第12页）、日期（2026-12、12-07、今天、昨天，按页的 updated）、
 *   文字框里打的字（手写笔迹搜不了，不做 OCR）、页签上的网址
 * 都是本机上算，不连网、不引入 Vue，Node 里的测试也能用（scripts/tests/search.test.ts）。
 */
import type { InkDoc } from '../ink/types'
import type { PageRecord } from '../store/types'

/* ---------------- 输入的收拾 ---------------- */

/** 全角数字换成半角（iPad 中文输入法很容易打出来），去掉两头的空白 */
export function normalizeQuery(raw: string): string {
  return raw
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ')
    .trim()
}

/** 比较用的样子：小写 */
function fold(s: string): string {
  return s.toLowerCase()
}

/* ---------------- 书架：过滤、排序 ---------------- */

export interface ShelfItem {
  title: string
  description?: string
  slug: string
}

/** 按名字、介绍、网址名过滤笔记本。空输入原样还回去 */
export function filterNotebooks<T extends ShelfItem>(list: readonly T[], raw: string): T[] {
  const q = fold(normalizeQuery(raw))
  if (!q) return [...list]
  return list.filter((n) => fold(n.title).includes(q) || fold(n.description ?? '').includes(q) || fold(n.slug).includes(q))
}

export type ShelfSort = 'updated' | 'title'

export const SHELF_SORTS: { value: ShelfSort; label: string }[] = [
  { value: 'updated', label: '最近更新' },
  { value: 'title', label: '名字' }
]

/** 排序：最近更新（新的在前，一样新时新建的在前）、名字（按中文的读音顺序） */
export function sortNotebooks<T extends { title: string; updated: number; created: number }>(list: readonly T[], by: ShelfSort): T[] {
  const out = [...list]
  if (by === 'title') out.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN') || b.updated - a.updated)
  else out.sort((a, b) => b.updated - a.updated || b.created - a.created)
  return out
}

/* ---------------- 笔记本里找一页：先看懂查询 ---------------- */

/** 看懂了的查询。一页满足其中任意一项就算找到（「12」既是页码也搜文字，文字框里写了 2026 也找得到） */
export interface ParsedQuery {
  /** 按页码找：找第几页（从 1 开始），不是页码查询时是 0 */
  pageNumber: number
  /** 按日期找：页的 updated 在这个范围里（含开头，不含结尾） */
  date: { from: number; to: number } | null
  /** 按文字找：小写；「第12页」这种纯页码查询时是 '' */
  text: string
}

const DAY = 86400000

/** 本地时间那天 0 点 */
function dayStart(y: number, m: number, d: number): number {
  return new Date(y, m - 1, d).getTime()
}

/** 年月日是不是真的存在（13 月、2 月 30 日不算） */
function validDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const t = new Date(y, m - 1, d)
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d
}

/** 日期的各种写法 → [from, to)；看不懂返回 null */
function parseDate(q: string, now: number): { from: number; to: number } | null {
  const n = new Date(now)
  const y = n.getFullYear()
  const today = dayStart(y, n.getMonth() + 1, n.getDate())
  if (q === '今天') return { from: today, to: today + DAY }
  if (q === '昨天') return { from: today - DAY, to: today }
  if (q === '前天') return { from: today - 2 * DAY, to: today - DAY }
  // 年-月-日、年-月、月-日（- 和 / 都认）
  const norm = q.replace(/[/.]/g, '-')
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(norm)
  if (m) {
    const [yy, mm, dd] = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (!validDate(yy, mm, dd)) return null
    const from = dayStart(yy, mm, dd)
    return { from, to: from + DAY }
  }
  m = /^(\d{4})-(\d{1,2})$/.exec(norm)
  if (m) {
    const [yy, mm] = [Number(m[1]), Number(m[2])]
    if (mm < 1 || mm > 12) return null
    return { from: dayStart(yy, mm, 1), to: dayStart(yy, mm + 1, 1) }
  }
  m = /^(\d{1,2})-(\d{1,2})$/.exec(norm)
  if (m) {
    // 不写年就是今年
    const [mm, dd] = [Number(m[1]), Number(m[2])]
    if (!validDate(y, mm, dd)) return null
    const from = dayStart(y, mm, dd)
    return { from, to: from + DAY }
  }
  return null
}

/** 看懂查询。空输入返回 null（界面这时什么都不用搜） */
export function parsePageQuery(raw: string, now = Date.now()): ParsedQuery | null {
  const q = normalizeQuery(raw)
  if (!q) return null
  // 「第12页」：只当页码
  let m = /^第\s*(\d+)\s*页$/.exec(q)
  if (m) return { pageNumber: Number(m[1]), date: null, text: '' }
  const date = parseDate(q, now)
  // 纯数字：当页码，也当文字搜（文字框里写的数字也找得到）
  const pageNumber = /^\d+$/.test(q) ? Number(q) : 0
  return { pageNumber, date, text: fold(q) }
}

/** 是不是页码查询（界面提示「按页码找」用得上） */
export function isPageNumberQuery(parsed: ParsedQuery): boolean {
  return parsed.pageNumber > 0 && !parsed.text && !parsed.date
}

/* ---------------- 笔记本里找一页：对一页看 ---------------- */

/** 命中的原因：页码、日期、文字（文字框里的字、页签网址） */
export type MatchReason = 'number' | 'date' | 'text'

export interface PageMatch {
  /** 文字命中的片段（文字框里命中的那一行、页签的网址）；没命中文字时是空数组 */
  snippets: string[]
  reasons: MatchReason[]
}

/** 片段最多几条、一条最多几个字 */
const MAX_SNIPPETS = 3
const SNIPPET_MAX = 60

function clip(s: string): string {
  return s.length > SNIPPET_MAX ? `${s.slice(0, SNIPPET_MAX)}…` : s
}

/**
 * 一页里能搜的文字：文字框里的字（按行拆），页签上的网址（inknote 的页签没有 label，只有跳页和网址两种，
 * 跳页没有文字可搜）。返回一行一行的原文
 */
export function searchableLines(doc: InkDoc): string[] {
  const lines: string[] = []
  for (const it of doc.items) {
    if (it?.type === 'text' && typeof it.text === 'string') {
      for (const line of it.text.split(/\r?\n/)) if (line.trim()) lines.push(line.trim())
    }
  }
  for (const l of doc.links ?? []) {
    if (l?.url) lines.push(l.url)
  }
  return lines
}

/**
 * 这一页符合查询吗？n 是页码（从 1 开始），按页的 updated 对日期。
 * 不符合返回 null
 */
export function matchPage(parsed: ParsedQuery, page: Pick<PageRecord, 'doc' | 'updated'>, n: number): PageMatch | null {
  const reasons: MatchReason[] = []
  const snippets: string[] = []
  if (parsed.pageNumber > 0 && parsed.pageNumber === n) reasons.push('number')
  if (parsed.date && page.updated >= parsed.date.from && page.updated < parsed.date.to) reasons.push('date')
  if (parsed.text) {
    for (const line of searchableLines(page.doc)) {
      if (snippets.length >= MAX_SNIPPETS) break
      if (fold(line).includes(parsed.text)) snippets.push(clip(line))
    }
    if (snippets.length) reasons.push('text')
  }
  return reasons.length ? { snippets, reasons } : null
}

/** 找出这本里符合查询的页。numbers：页 id → 页码；按页码从小到大 */
export function searchPages<T extends Pick<PageRecord, 'id' | 'doc' | 'updated'>>(
  list: readonly T[],
  parsed: ParsedQuery,
  numbers: Readonly<Record<string, number>>
): { page: T; match: PageMatch }[] {
  const out: { page: T; match: PageMatch }[] = []
  for (const page of list) {
    const n = numbers[page.id]
    if (!n) continue
    const match = matchPage(parsed, page, n)
    if (match) out.push({ page, match })
  }
  out.sort((a, b) => numbers[a.page.id] - numbers[b.page.id])
  return out
}

/* ---------------- 快速跳页 ---------------- */

/** 「跳到第几页」的小输入：全角数字也认；写的不是 1..total 里的页码时返回 0 */
export function parseJumpInput(raw: string, total: number): number {
  const q = normalizeQuery(raw).replace(/^第\s*/, '').replace(/\s*页$/, '')
  if (!/^\d+$/.test(q)) return 0
  const n = Number(q)
  return n >= 1 && n <= total ? n : 0
}
