/*
 * 新建一页、起名字、检查从仓库读出来的 JSON。
 * Node 端和浏览器端都能用（不碰 window、document）。
 * 接口由协调者定，「手写核心」模块可以改实现，不要改函数名和参数。
 */
import { isInkFontId } from './font-table'
import {
  PAGE_SIZES,
  type ImageItem,
  type InkDoc,
  type InkItem,
  type PageSizeKind,
  type Paper,
  type PaperKind,
  type PenKind,
  type ShapeItem,
  type StrokeItem,
  type TapeItem,
  type TextItem,
  type InkLink,
  isLocalBackground
} from '../types'

/** 默认的纸：白色方格 */
export const DEFAULT_PAPER: Paper = { kind: 'grid', color: '#ffffff' }

/** 新建一页空白的手写 */
export function createDoc(size: PageSizeKind = 'a4-portrait', paper: Partial<Paper> = {}): InkDoc {
  const { width, height } = PAGE_SIZES[size]
  return { version: 1, width, height, paper: { ...DEFAULT_PAPER, ...paper }, items: [] }
}

/** 新建一页空白的手写，大小自己定（导入 PDF 时按每一页的比例建）。宽高限制在 INK_LIMITS 里 */
export function createPageDoc(width: number, height: number, paper: Partial<Paper> = {}): InkDoc {
  const clamp = (v: number) => Math.min(INK_LIMITS.pageMax, Math.max(INK_LIMITS.pageMin, Math.round(v)))
  return { version: 1, width: clamp(width), height: clamp(height), paper: { ...DEFAULT_PAPER, ...paper }, items: [] }
}

/** 8 位小写字母和数字，第一位是字母，例如 k3j9x2ab（笔迹、图片、手写页的名字都用它） */
export function randomInkId(length = 8): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  const chars = letters + '0123456789'
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  let out = letters[bytes[0] % letters.length]
  for (let i = 1; i < length; i++) out += chars[bytes[i] % chars.length]
  return out
}

/** 手写页里图片的地址只能是这个样子：/ink/images/<名字>.webp（或 .jpg、.jpeg、.png） */
const IMAGE_SRC = /^\/ink\/images\/[A-Za-z0-9_-]{1,64}\.(?:webp|jpe?g|png)$/

/** 是不是手写页能用的图片地址（SVG 里只写这种地址，别的不写） */
export function isInkImageSrc(src: unknown): src is string {
  return typeof src === 'string' && IMAGE_SRC.test(src)
}

/**
 * 从仓库读文件时的上限：文件被改坏、或者故意做得很大时，不至于把网页卡死。
 * 正常写的一页离这些上限都很远（一页写满大约两三千笔，一笔几十到几百个点）。
 */
export const INK_LIMITS = {
  /** 一页最多多少样东西 */
  items: 20000,
  /** 一笔最多多少个点 */
  strokePoints: 20000,
  /** 一页所有笔迹加起来最多多少个点 */
  totalPoints: 1000000,
  /** 多边形最多多少个顶点 */
  polygonVertices: 100,
  /** 一个文字框最多多少个字 */
  textLength: 5000,
  /** 坐标离页面原点不超过多远（页面单位） */
  coord: 100000,
  /** 一页上最多多少块能点的区域 */
  links: 300,
  /** 能点的网址最长多少个字 */
  urlLength: 500,
  /** 页面的宽、高 */
  pageMin: 100,
  pageMax: 10000
}

const PAPER_KINDS: PaperKind[] = ['blank', 'lined', 'grid', 'dotted', 'cornell']
const PENS: PenKind[] = ['fountain', 'ball', 'brush', 'highlighter']
const SHAPES: ShapeItem['shape'][] = ['line', 'arrow', 'rect', 'ellipse', 'triangle', 'polygon']
const TAPE_PATTERNS: NonNullable<TapeItem['pattern']>[] = ['solid', 'stripes', 'grid', 'dots']
const ID = /^[A-Za-z0-9_-]{1,64}$/

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isCoord = (v: unknown): v is number => isNum(v) && Math.abs(v) <= INK_LIMITS.coord
const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v)
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
/** 粗细、宽高这类必须是正数的值：不是正数就不要，太大就截到上限 */
const positive = (v: unknown, max: number): number | null => (isNum(v) && v > 0 ? Math.min(v, max) : null)

/** 一串数字都是正常的坐标才要，返回新数组 */
function coords(v: unknown, maxLength: number): number[] | null {
  if (!Array.isArray(v) || v.length > maxLength) return null
  for (const n of v) if (!isCoord(n)) return null
  return v.slice()
}

/** 形状的点数要对得上：直线、箭头 4 个数，椭圆 4 或 5 个，矩形 8 个，三角形 6 个，多边形 3 ~ 100 个顶点 */
function shapePointsOk(shape: ShapeItem['shape'], n: number): boolean {
  switch (shape) {
    case 'line':
    case 'arrow':
      return n === 4
    case 'ellipse':
      return n === 4 || n === 5
    case 'rect':
      return n === 8
    case 'triangle':
      return n === 6
    case 'polygon':
      return n % 2 === 0 && n >= 6 && n <= INK_LIMITS.polygonVertices * 2
  }
}

/** 文字里去掉看不见的控制字符（保留换行和制表符） */
// eslint-disable-next-line no-control-regex
const cleanText = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, INK_LIMITS.textLength)

/**
 * 检查从仓库读出来的手写 JSON，去掉认不出来的东西，返回能放心用的 InkDoc。
 * 每样东西都重新拼一个干净的对象（只留认识的字段）；名字缺了、重复了就换一个新名字，不会因此丢掉。
 * 整个文件都不对（不是手写数据）时抛出 Error，message 是给人看的中文。
 */
export function normalizeDoc(raw: unknown): InkDoc {
  const r = raw as Partial<InkDoc> | null
  if (
    !r ||
    typeof r !== 'object' ||
    r.version !== 1 ||
    !isNum(r.width) ||
    !isNum(r.height) ||
    r.width < INK_LIMITS.pageMin ||
    r.height < INK_LIMITS.pageMin ||
    r.width > INK_LIMITS.pageMax ||
    r.height > INK_LIMITS.pageMax
  ) {
    throw new Error('这不是能打开的手写文件（格式不对，或者是更新的版本写的）。')
  }
  const rp = (r.paper && typeof r.paper === 'object' ? r.paper : {}) as Partial<Paper>
  const paper: Paper = {
    kind: PAPER_KINDS.includes(rp.kind as PaperKind) ? (rp.kind as PaperKind) : DEFAULT_PAPER.kind,
    color: isColor(rp.color) ? rp.color : DEFAULT_PAPER.color
  }
  // 背景图只认 local:<名字>（别的写法，例如网址，一律不要）
  if (isLocalBackground(rp.image)) paper.image = rp.image
  const items: InkItem[] = []
  const ids = new Set<string>()
  let totalPoints = 0
  const list = Array.isArray(r.items) ? r.items : []
  for (const it of list) {
    if (items.length >= INK_LIMITS.items) break
    const item = cleanItem(it)
    if (!item) continue
    if (item.type === 'stroke') {
      totalPoints += item.points.length / 3
      if (totalPoints > INK_LIMITS.totalPoints) continue
    }
    if (!ID.test(item.id) || ids.has(item.id)) {
      let id = randomInkId()
      while (ids.has(id)) id = randomInkId()
      item.id = id
    }
    ids.add(item.id)
    items.push(item)
  }
  const out: InkDoc = { version: 1, width: r.width, height: r.height, paper, items }
  const links = cleanLinks(r.links, r.width, r.height)
  if (links.length) out.links = links
  return out
}

/** 页面上能点的区域：位置要在页面附近，跳转的页写页的 id，网址只认 http、https；不对的去掉，多的截掉 */
function cleanLinks(raw: unknown, pageW: number, pageH: number): InkLink[] {
  if (!Array.isArray(raw)) return []
  const out: InkLink[] = []
  for (const l of raw) {
    if (out.length >= INK_LIMITS.links) break
    if (!l || typeof l !== 'object') continue
    const r = l as Record<string, unknown>
    const w = positive(r.width, pageW * 2)
    const h = positive(r.height, pageH * 2)
    if (!isCoord(r.x) || !isCoord(r.y) || w === null || h === null) continue
    const link: InkLink = { x: r.x, y: r.y, width: w, height: h }
    if (typeof r.page === 'string' && ID.test(r.page)) link.page = r.page
    else if (typeof r.url === 'string' && r.url.length <= INK_LIMITS.urlLength && /^https?:\/\/[^\s"'<>]+$/i.test(r.url)) link.url = r.url
    else continue
    out.push(link)
  }
  return out
}

/** 检查一样东西，认得出就返回干净的新对象（id 先原样带上，外面再检查） */
function cleanItem(raw: unknown): InkItem | null {
  if (!raw || typeof raw !== 'object') return null
  const it = raw as Record<string, unknown>
  const id = typeof it.id === 'string' ? it.id : ''
  switch (it.type) {
    case 'stroke': {
      const size = positive(it.size, 400)
      const points = coords(it.points, INK_LIMITS.strokePoints * 3)
      if (!PENS.includes(it.pen as PenKind) || !isColor(it.color) || size === null || !points || points.length < 3 || points.length % 3) return null
      for (let i = 2; i < points.length; i += 3) points[i] = clamp(points[i], 0, 1)
      const out: StrokeItem = { type: 'stroke', id, pen: it.pen as PenKind, color: it.color, size, points }
      return out
    }
    case 'shape': {
      const shape = it.shape as ShapeItem['shape']
      const size = positive(it.size, 400)
      const points = coords(it.points, INK_LIMITS.polygonVertices * 2)
      if (!SHAPES.includes(shape) || !isColor(it.color) || size === null || !points || !shapePointsOk(shape, points.length)) return null
      if (it.fill !== undefined && !isColor(it.fill)) return null
      const out: ShapeItem = { type: 'shape', id, shape, color: it.color, size, points }
      if (it.fill !== undefined) out.fill = it.fill as string
      return out
    }
    case 'image': {
      const width = positive(it.width, INK_LIMITS.coord)
      const height = positive(it.height, INK_LIMITS.coord)
      if (!isInkImageSrc(it.src) || !isCoord(it.x) || !isCoord(it.y) || width === null || height === null) return null
      if (it.rotation !== undefined && !isNum(it.rotation)) return null
      const out: ImageItem = { type: 'image', id, src: it.src, x: it.x, y: it.y, width, height }
      const rot = it.rotation === undefined ? 0 : (it.rotation as number) % 360
      if (rot) out.rotation = rot
      return out
    }
    case 'text': {
      const width = positive(it.width, INK_LIMITS.coord)
      const fontSize = positive(it.fontSize, 400)
      if (typeof it.text !== 'string' || !isColor(it.color) || !isCoord(it.x) || !isCoord(it.y) || width === null || fontSize === null) return null
      const out: TextItem = { type: 'text', id, x: it.x, y: it.y, width, text: cleanText(it.text), color: it.color, fontSize: Math.max(2, fontSize) }
      // 字体只认名单里的（黑体是默认的，不写）
      if (isInkFontId(it.font) && it.font !== 'sans') out.font = it.font
      return out
    }
    case 'tape': {
      const width = positive(it.width, 2000)
      if (!isColor(it.color) || ![it.x1, it.y1, it.x2, it.y2].every(isCoord) || width === null) return null
      const out: TapeItem = { type: 'tape', id, x1: it.x1 as number, y1: it.y1 as number, x2: it.x2 as number, y2: it.y2 as number, width, color: it.color }
      if (TAPE_PATTERNS.includes(it.pattern as never)) out.pattern = it.pattern as TapeItem['pattern']
      return out
    }
  }
  return null
}

/** 这一页有没有画东西 */
export function isEmptyDoc(doc: InkDoc): boolean {
  return doc.items.length === 0
}
