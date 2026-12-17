/*
 * 把一页手写画出来：画到 canvas 上（编辑器、导出图片），或者写成 SVG（网站上显示）。
 * 画的顺序固定分层（见 types.ts 的 InkDoc）：纸 → 图片 → 荧光笔 → 文字框 → 其他笔迹和形状 → 胶带。
 * canvas 和 SVG 用同一套几何：同样的路径字符串（canvas 上用 Path2D 画）、同样的文字排版，两边画出来一样。
 * 「手写核心」模块负责实现，不要改导出的函数名和参数；可以加新的导出。
 */
import type { ImageItem, InkDoc, InkItem, Paper, ShapeItem, StrokeItem, TapeItem, TextItem } from '../types'
import { HIGHLIGHTER_OPACITY, PathWriter, strokePathData, tenthsToString } from './stroke'
import { isInkImageSrc } from './doc'
import { INK_SANS, fontEpoch, fontStackOf, isInkFontId } from './font-table'

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export interface DrawOptions {
  /** 页面单位 → 画布像素 */
  scale: number
  /** 已经加载好的图片，键是 ImageItem.src；没有的先画一个灰框 */
  images?: Map<string, CanvasImageSource>
  /** 不画这些（编辑器里正在拖动的东西） */
  skip?: Set<string>
  /** 胶带的不透明度。网站上、导出的图片里是 1；编辑器里调低一点，能看见胶带下面写了什么 */
  tapeOpacity?: number
  /** 画不画纸，默认画 */
  paper?: boolean
  /**
   * 画不画背景图（导入的 PDF 页面，Paper.image）：默认画（编辑器、导出 PDF 要）。
   * 发布出去的位图（预览、缩略图）一律传 false；背景图只留在这台设备上。图不在 images 里时也不画
   */
  background?: boolean
}

/** 文字框用的字体（导出的 SVG 在 <img> 里显示时用不了网页字体，只能用系统字体） */
export const INK_FONT = INK_SANS
/** 文字的行高是字号的几倍 */
export const TEXT_LINE_HEIGHT = 1.4
/** 一行里基线的位置：行的上边往下 (行高 - 字号) / 2 + 字号 × 这个数（中文字的字身框大约在基线上面 0.88 个字号） */
export const TEXT_BASELINE = 0.88
/** 横线、方格、点阵的间距（页面单位） */
export const PAPER_GAP = 40
/** 横线纸从第几条线开始（上面留出写标题的地方） */
const LINED_TOP = 3

/** 哪一层：数字小的先画（在下面） */
export function layerOf(item: InkItem): number {
  switch (item.type) {
    case 'image':
      return 0
    case 'stroke':
      return item.pen === 'highlighter' ? 1 : 3
    case 'text':
      return 2
    case 'shape':
      return 3
    case 'tape':
      return 4
  }
}

/** 按画的顺序排好（同一层里保持原来的先后） */
export function sortByLayer(items: InkItem[]): InkItem[] {
  return items
    .map((item, i) => ({ item, i, l: layerOf(item) }))
    .sort((a, b) => a.l - b.l || a.i - b.i)
    .map((x) => x.item)
}

/* ---------- 颜色 ---------- */

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

/** 只用 # 开头的十六进制颜色，别的（可能混进来的引号、url() 之类）换成默认色 */
function safeColor(c: unknown, fallback: string): string {
  return typeof c === 'string' && HEX_COLOR.test(c) ? c : fallback
}

function rgbOf(hex: string): [number, number, number] {
  let h = safeColor(hex, '#ffffff').slice(1)
  if (h.length <= 4) h = [...h].map((c) => c + c).join('')
  const n = parseInt(h.slice(0, 6), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function luminance(hex: string): number {
  const c = rgbOf(hex).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

/** 纸的颜色总是不透明的（带了透明度也去掉），导出 JPEG 时才不会变成黑底 */
export function paperFill(paper: Paper): string {
  const rgb = rgbOf(paper.color)
  return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('')
}

/** 是不是深色（深色的纸上横线用浅色，默认笔的颜色也该换成浅色） */
export function isDarkColor(hex: string): boolean {
  return luminance(hex) <= 0.4
}

/** 纸上横线、格子的颜色：浅色纸上用淡淡的灰蓝，深色纸上用淡淡的白 */
export function paperLineColor(paper: Paper): string {
  return isDarkColor(paper.color) ? 'rgba(255, 255, 255, 0.16)' : 'rgba(70, 90, 120, 0.18)'
}

/** 点阵纸的点小，颜色比线深一点 */
function paperDotColor(paper: Paper): string {
  return isDarkColor(paper.color) ? 'rgba(255, 255, 255, 0.3)' : 'rgba(70, 90, 120, 0.38)'
}

/** 胶带花纹的颜色：一般是半透明的白，很浅的胶带上换成淡淡的黑 */
function tapeInkColor(color: string): { color: string; opacity: number } {
  return luminance(color) > 0.75 ? { color: '#000', opacity: 0.1 } : { color: '#fff', opacity: 0.35 }
}

/* ---------- 数字 ---------- */

/** 保留 1 位小数的最短写法（0.5 → .5） */
const n1 = (n: number) => tenthsToString(Math.round((Number.isFinite(n) ? n : 0) * 10))
/** 保留 2 位小数（字号、线宽：和 canvas 上画的一样粗） */
const n2 = (n: number) => String(Math.round((Number.isFinite(n) ? n : 0) * 100) / 100).replace(/^(-?)0\./, '$1.')
/** 页面单位 → 以 0.1 为单位的整数 */
const t10 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 10)
/** 转义，顺便去掉 XML 里不许出现的控制字符（不然整张 SVG 打不开） */
const esc = (s: string) =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/* ---------- 文字排版 ---------- */

type Measure = (text: string, fontSize: number) => number

let measureCtx: Ctx2D | null | undefined
function defaultMeasure(stack: string = INK_FONT): Measure {
  if (measureCtx === undefined) {
    measureCtx = null
    try {
      if (typeof document !== 'undefined') measureCtx = document.createElement('canvas').getContext('2d')
      else if (typeof OffscreenCanvas !== 'undefined') measureCtx = new OffscreenCanvas(1, 1).getContext('2d')
    } catch {
      measureCtx = null
    }
  }
  const ctx = measureCtx
  if (ctx) {
    return (text, size) => {
      ctx.font = `${size}px ${stack}`
      return ctx.measureText(text).width
    }
  }
  // 没有 canvas（例如在 Node 里）：汉字按一个字号宽，其他按半个
  return (text, size) => [...text].reduce((w, ch) => w + (/[⺀-￿]/.test(ch) ? size : size * 0.55), 0)
}

/** 按文字框的宽度把文字分成一行一行（遇到换行符一定换行；英文单词尽量不从中间断开） */
export function wrapText(text: string, width: number, fontSize: number, measure: Measure = defaultMeasure()): string[] {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    let line = ''
    const tokens = para.match(/[A-Za-z0-9'’\-.,!?:;]+|\s+|./gu) ?? []
    for (const tok of tokens) {
      const next = line + tok
      if (line && measure(next, fontSize) > width) {
        lines.push(line.trimEnd())
        line = tok.trimStart()
        // 一个词比整行还宽：按字拆开
        while (line && measure(line, fontSize) > width && line.length > 1) {
          let cut = line.length - 1
          while (cut > 1 && measure(line.slice(0, cut), fontSize) > width) cut--
          lines.push(line.slice(0, cut))
          line = line.slice(cut)
        }
      } else {
        line = next
      }
    }
    lines.push(line)
  }
  return lines
}

export interface TextLayout {
  /** 每一行：文字和基线的位置（页面单位）。空行也在里面（text 是空的） */
  lines: { text: string; x: number; y: number }[]
  /** 整个文字框的高（行数 × 行高，至少一行） */
  height: number
}

const layoutCache = new WeakMap<object, { key: string; layout: TextLayout }>()

/** 文字框排好版的样子。canvas 和 SVG 都按这个画；同一个对象排一次就缓存（不要改返回的对象） */
export function layoutText(it: Pick<TextItem, 'x' | 'y' | 'width' | 'text' | 'fontSize' | 'font'>, measure?: Measure): TextLayout {
  // 字体下载好以后（fontEpoch 变了）要重新排：没下载好时按后备字体量出来的行宽不对
  const key = `${it.x}|${it.y}|${it.width}|${it.fontSize}|${it.font ?? ''}|${fontEpoch()}|${it.text}`
  const c = measure ? undefined : layoutCache.get(it)
  if (c && c.key === key) return c.layout
  const fs = it.fontSize
  const lh = fs * TEXT_LINE_HEIGHT
  const top = (lh - fs) / 2 + fs * TEXT_BASELINE
  const texts = wrapText(it.text, it.width, fs, measure ?? defaultMeasure(fontStackOf(it.font)))
  const layout: TextLayout = {
    lines: texts.map((text, i) => ({ text, x: it.x, y: it.y + i * lh + top })),
    height: Math.max(1, texts.length) * lh
  }
  if (!measure) layoutCache.set(it, { key, layout })
  return layout
}

/* ---------- 形状的几何 ---------- */

/** 箭头两边翼尖的位置 [x, y, x, y]（箭头在 (x2, y2) 那头，长短跟着线的粗细，太短的箭头也不会头比身子长） */
export function arrowHead(it: Pick<ShapeItem, 'points' | 'size'>): number[] {
  const [x1, y1, x2, y2] = it.points
  const len = Math.hypot(x2 - x1, y2 - y1)
  const a = Math.atan2(y2 - y1, x2 - x1)
  const head = Math.min(Math.max(it.size * 4, 18), len * 0.45 || 18)
  const out: number[] = []
  for (const da of [Math.PI - 0.5, Math.PI + 0.5]) out.push(x2 + Math.cos(a + da) * head, y2 + Math.sin(a + da) * head)
  return out
}

/** 椭圆上的一个点（t 是参数角，弧度） */
function ellipsePoint(cx: number, cy: number, rx: number, ry: number, rotDeg: number, t: number): [number, number] {
  const r = (rotDeg * Math.PI) / 180
  const ex = rx * Math.cos(t)
  const ey = ry * Math.sin(t)
  return [cx + ex * Math.cos(r) - ey * Math.sin(r), cy + ex * Math.sin(r) + ey * Math.cos(r)]
}

/**
 * 形状描边经过的折线（页面单位）：直线一段；箭头是线身加上过箭头尖的折线；
 * 矩形、三角形、多边形是首尾相连的一圈；椭圆按足够密的点连成一圈。点中、套索、范围都按它算。
 * 按对象缓存，不要改返回的数组。
 */
export function shapePolylines(it: ShapeItem): { points: number[]; closed: boolean }[] {
  // 点中、套索每次都要用（擦除时一秒几十次），按对象缓存
  const c = polylineCache.get(it)
  if (c && c.points === it.points && c.n === it.points.length && c.size === it.size && c.shape === it.shape) return c.lines
  const lines = computePolylines(it)
  polylineCache.set(it, { points: it.points, n: it.points.length, size: it.size, shape: it.shape, lines })
  return lines
}
const polylineCache = new WeakMap<object, { points: number[]; n: number; size: number; shape: string; lines: { points: number[]; closed: boolean }[] }>()

function computePolylines(it: ShapeItem): { points: number[]; closed: boolean }[] {
  const p = it.points
  if (it.shape === 'line') return [{ points: p.slice(0, 4), closed: false }]
  if (it.shape === 'arrow') {
    const [wx1, wy1, wx2, wy2] = arrowHead(it)
    return [
      { points: p.slice(0, 4), closed: false },
      { points: [wx1, wy1, p[2], p[3], wx2, wy2], closed: false }
    ]
  }
  if (it.shape === 'ellipse') {
    const [cx, cy, rx0, ry0, rot = 0] = p
    const rx = Math.abs(rx0)
    const ry = Math.abs(ry0)
    const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)))
    const n = Math.min(720, Math.max(24, Math.ceil(perimeter / 3)))
    const pts: number[] = []
    for (let i = 0; i < n; i++) pts.push(...ellipsePoint(cx, cy, rx, ry, rot, (i / n) * Math.PI * 2))
    return [{ points: pts, closed: true }]
  }
  return [{ points: p.slice(0, p.length - (p.length % 2)), closed: true }]
}

/** 形状描边的路径（SVG 路径字符串，canvas 上用 Path2D 画同一条） */
export function shapePathData(it: ShapeItem): string {
  const w = new PathWriter()
  const p = it.points
  if (it.shape === 'ellipse') {
    // 两段半圆弧拼成一圈
    const [cx, cy, rx0, ry0, rot = 0] = p
    const rx = Math.abs(rx0)
    const ry = Math.abs(ry0)
    const [ax, ay] = ellipsePoint(cx, cy, rx, ry, rot, 0)
    const [bx, by] = ellipsePoint(cx, cy, rx, ry, rot, Math.PI)
    w.cmd('M')
    w.pair(t10(ax), t10(ay))
    for (const [x, y] of [
      [bx, by],
      [ax, ay]
    ]) {
      w.cmd('A')
      w.pair(t10(rx), t10(ry))
      w.num(t10(rot))
      w.num(10)
      w.num(10)
      w.pair(t10(x), t10(y))
    }
    w.cmd('z')
    return w.toString()
  }
  const polyline = (pts: number[], closed: boolean) => {
    let px = t10(pts[0])
    let py = t10(pts[1])
    w.cmd('M')
    w.pair(px, py)
    for (let i = 2; i + 1 < pts.length; i += 2) {
      const x = t10(pts[i])
      const y = t10(pts[i + 1])
      if (i === 2) w.cmd('l')
      w.pair(x - px, y - py)
      px = x
      py = y
    }
    if (closed) w.cmd('z')
  }
  for (const line of shapePolylines(it)) polyline(line.points, line.closed)
  return w.toString()
}

/** 这个形状能不能填色（直线和箭头不能） */
const isClosedShape = (it: ShapeItem) => it.shape !== 'line' && it.shape !== 'arrow'

/* ---------- 胶带的形状 ---------- */

/** 胶带的四个角 [x, y, x, y, ...]（沿着起点到终点的中线，左右各一半宽） */
export function tapeCorners(t: Pick<TapeItem, 'x1' | 'y1' | 'x2' | 'y2' | 'width'>): number[] {
  const dx = t.x2 - t.x1
  const dy = t.y2 - t.y1
  const len = Math.hypot(dx, dy) || 1
  const nx = (-dy / len) * (t.width / 2)
  const ny = (dx / len) * (t.width / 2)
  return [t.x1 + nx, t.y1 + ny, t.x2 + nx, t.y2 + ny, t.x2 - nx, t.y2 - ny, t.x1 - nx, t.y1 - ny]
}

/** 花纹的间距、圆点半径、条纹宽（页面单位） */
const TAPE_GAP = 16
const TAPE_DOT = 3

/**
 * 胶带的花纹（跟着胶带的方向走，斜着贴的胶带花纹也是斜的）：
 * - stripes、grid：一条要填色的路径 fill
 * - dots：圆点的圆心 dots [x, y, x, y, ...]
 */
function tapePattern(t: TapeItem): { fill?: string; dots?: number[] } | null {
  if (!t.pattern || t.pattern === 'solid') return null
  const dx = t.x2 - t.x1
  const dy = t.y2 - t.y1
  const len = Math.hypot(dx, dy)
  const hw = t.width / 2
  if (len < 1 || hw <= 0) return null
  const ux = dx / len
  const uy = dy / len
  // 胶带自己的坐标：u 沿着胶带（0 ~ len），v 横着（-hw ~ hw）
  const at = (u: number, v: number): [number, number] => [t.x1 + u * ux - v * uy, t.y1 + u * uy + v * ux]
  const g = TAPE_GAP
  if (t.pattern === 'dots') {
    const dots: number[] = []
    const rows = Math.floor((hw - TAPE_DOT) / g)
    for (let j = -rows; j <= rows; j++) {
      const off = j % 2 ? g : g / 2
      for (let u = off; u + TAPE_DOT <= len; u += g) dots.push(...at(u, j * g))
    }
    return { dots }
  }
  // 四边形（胶带坐标）裁到 0 ≤ u ≤ len 里，再换成页面坐标
  const w = new PathWriter()
  const quad = (q: [number, number][]) => {
    let poly = q
    for (const [sign, edge] of [
      [1, 0],
      [-1, len]
    ]) {
      // 保留 sign * u + edge ≥ 0 的部分
      const next: [number, number][] = []
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]
        const b = poly[(i + 1) % poly.length]
        const da = sign * a[0] + edge
        const db = sign * b[0] + edge
        if (da >= 0) next.push(a)
        if (da >= 0 !== db >= 0) {
          const k = da / (da - db)
          next.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k])
        }
      }
      poly = next
      if (poly.length < 3) return
    }
    let px = 0
    let py = 0
    poly.forEach(([u, v], i) => {
      const [x, y] = at(u, v)
      const tx = t10(x)
      const ty = t10(y)
      if (i === 0) {
        w.cmd('M')
        w.pair(tx, ty)
      } else {
        if (i === 1) w.cmd('l')
        w.pair(tx - px, ty - py)
      }
      px = tx
      py = ty
    })
    w.cmd('z')
  }
  if (t.pattern === 'stripes') {
    // 45° 的斜条纹，条纹宽是间距的一半
    for (let c = -2 * hw; c < len; c += g) {
      quad([
        [c, -hw],
        [c + g / 2, -hw],
        [c + g / 2 + 2 * hw, hw],
        [c + 2 * hw, hw]
      ])
    }
  } else {
    // 格子：横竖 2 个单位宽的细线
    for (let u = g / 2; u < len; u += g) quad([[u - 1, -hw], [u + 1, -hw], [u + 1, hw], [u - 1, hw]])
    const rows = Math.floor(hw / g)
    for (let j = -rows; j <= rows; j++) {
      const v = j * g
      if (Math.abs(v) + 1 > hw) continue
      quad([[0, v - 1], [len, v - 1], [len, v + 1], [0, v + 1]])
    }
  }
  return { fill: w.toString() }
}

const tapeCache = new WeakMap<object, { key: string; body: string; pattern: ReturnType<typeof tapePattern> }>()
/** 胶带的路径和花纹，按对象缓存（编辑器每次重画都要用） */
function tapeGeometry(t: TapeItem) {
  const key = `${t.x1},${t.y1},${t.x2},${t.y2},${t.width},${t.pattern ?? ''}`
  const c = tapeCache.get(t)
  if (c && c.key === key) return c
  const g = { key, body: tapePathData(t), pattern: tapePattern(t) }
  tapeCache.set(t, g)
  return g
}

/** 胶带本身（一个四边形）的路径 */
function tapePathData(t: TapeItem): string {
  const c = tapeCorners(t)
  const w = new PathWriter()
  let px = t10(c[0])
  let py = t10(c[1])
  w.cmd('M')
  w.pair(px, py)
  w.cmd('l')
  for (let i = 2; i < c.length; i += 2) {
    const x = t10(c[i])
    const y = t10(c[i + 1])
    w.pair(x - px, y - py)
    px = x
    py = y
  }
  w.cmd('z')
  return w.toString()
}

/* ---------- 纸 ---------- */

/** 横线、方格的路径 */
function paperLinesData(doc: InkDoc): string {
  const { width: w, height: h, paper } = doc
  const g = PAPER_GAP
  let d = ''
  if (paper.kind === 'lined' || paper.kind === 'grid') {
    for (let y = paper.kind === 'lined' ? g * LINED_TOP : g; y < h; y += g) d += `M0 ${y}h${w}`
    if (paper.kind === 'grid') for (let x = g; x < w; x += g) d += `M${x} 0v${h}`
  }
  return d
}

/** 点阵纸的点：圆心 [x, y, ...] */
function paperDots(doc: InkDoc): number[] {
  const out: number[] = []
  if (doc.paper.kind !== 'dotted') return out
  for (let y = PAPER_GAP; y < doc.height; y += PAPER_GAP) for (let x = PAPER_GAP; x < doc.width; x += PAPER_GAP) out.push(x, y)
  return out
}

/* ---------- 康奈尔笔记的版式 ---------- */

/** 康奈尔版式里的一行字：(x, y) 是文字的垂直中点，anchor 是靠哪边对齐 */
interface CornellLabel {
  x: number
  y: number
  text: string
  size: number
  anchor: 'start' | 'end'
}

/**
 * 康奈尔版式的位置（页面单位），竖版、横版、宽屏都按页面大小算：
 * 上面一条主题栏和一个日期栏；中间一个大框，顶上一行表头（关键词、笔记、复习记录的 5 个小格），
 * 左边窄的「关键词」栏（约四分之一宽）和右边大的「笔记」栏都铺点阵；最下面一个「总结」框。
 */
interface CornellGeom {
  /** 外框、表头下面的线、「总结」框上面的线 */
  frame: string
  /** 关键词栏和笔记栏中间那条竖线（画得重一点） */
  divider: string
  /** 主题栏、日期栏、复习记录的小格（圆角方框，淡淡填色） */
  slots: string
  /** 点阵：圆心 [x, y, ...] */
  dots: number[]
  labels: CornellLabel[]
}

const CORNELL_MARGIN = 48
const CORNELL_HEAD = 44

function roundRectPath(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`
}

const cornellCache = new Map<string, CornellGeom>()
function cornellGeom(w: number, h: number): CornellGeom {
  const key = `${w}|${h}`
  const hit = cornellCache.get(key)
  if (hit) return hit
  const m = CORNELL_MARGIN
  const right = w - m
  const top = 140
  const sumH = Math.round((h * 0.16) / 10) * 10
  const bottom = h - m
  const split = bottom - sumH
  const cueW = Math.round((w * 0.25) / 10) * 10
  const g = PAPER_GAP

  const frame = `M${m} ${top}H${right}V${bottom}H${m}ZM${m} ${top + CORNELL_HEAD}H${right}M${m} ${split}H${right}`
  const divider = `M${m + cueW} ${top}V${split}`

  // 日期栏在右上，主题栏占左边剩下的宽度
  const dateW = 190
  const dateX = right - dateW
  const slots = [roundRectPath(m, 50, dateX - 170 - m, 64, 14), roundRectPath(dateX, 50, dateW, 64, 14)]
  // 5 个复习记录的小格靠在表头右边
  const cellW = 54
  const cellGap = 8
  const cellsX = right - 14 - (5 * cellW + 4 * cellGap)
  for (let i = 0; i < 5; i++) slots.push(roundRectPath(cellsX + i * (cellW + cellGap), top + (CORNELL_HEAD - 26) / 2, cellW, 26, 8))

  const dots: number[] = []
  const areas: [number, number][] = [
    [m, m + cueW],
    [m + cueW, right]
  ]
  for (const [l, r] of areas) {
    for (let y = top + CORNELL_HEAD + g; y < split - g / 2; y += g) for (let x = l + g; x < r - g / 2; x += g) dots.push(x, y)
  }

  const headY = top + CORNELL_HEAD / 2
  const labels: CornellLabel[] = [
    { x: dateX - 16, y: 82, text: '日期 Date', size: 24, anchor: 'end' },
    { x: m + 16, y: headY, text: '关键词 Keywords', size: 21, anchor: 'start' },
    { x: m + cueW + 16, y: headY, text: '笔记 Notes', size: 21, anchor: 'start' },
    { x: cellsX - 12, y: headY, text: '复习记录', size: 20, anchor: 'end' },
    { x: m + 16, y: split + 30, text: '总结 Summary', size: 21, anchor: 'start' }
  ]
  const geom = { frame, divider, slots: slots.join(''), dots, labels }
  cornellCache.set(key, geom)
  return geom
}

/** 康奈尔版式的颜色：深色纸上是金色，浅色纸上是樱花粉的深色 */
function cornellInk(paper: Paper): { line: string; text: string; dot: string; slot: string } {
  return isDarkColor(paper.color)
    ? { line: 'rgba(222, 186, 105, 0.8)', text: '#deba69', dot: 'rgba(222, 186, 105, 0.38)', slot: 'rgba(222, 186, 105, 0.08)' }
    : { line: 'rgba(190, 82, 120, 0.7)', text: '#a8446a', dot: 'rgba(190, 82, 120, 0.34)', slot: 'rgba(190, 82, 120, 0.07)' }
}

/** 一串圆点写成 SVG：每个点是一段长度为 0 的线，用圆头画出来（字节最少） */
function dotsPathData(dots: number[]): string {
  const w = new PathWriter()
  let px = 0
  let py = 0
  for (let i = 0; i + 1 < dots.length; i += 2) {
    const x = t10(dots[i])
    const y = t10(dots[i + 1])
    w.cmd(i ? 'm' : 'M')
    if (i) w.pair(x - px, y - py)
    else w.pair(x, y)
    w.cmd('h0')
    px = x
    py = y
  }
  return w.toString()
}

/* ---------- canvas ---------- */

/** 同一个对象、同一条路径就复用 Path2D（每次重画都 new Path2D 太慢） */
const path2dCache = new WeakMap<object, Map<string, { d: string; path: Path2D }>>()
/** d 是这条路径的样子（一般就是 SVG 路径字符串），变了才重新做；build 不给就按 d 做 */
function cachedPath(owner: object, slot: string, d: string, build?: () => Path2D): Path2D {
  let slots = path2dCache.get(owner)
  if (!slots) path2dCache.set(owner, (slots = new Map()))
  const c = slots.get(slot)
  if (c && c.d === d) return c.path
  const path = build ? build() : new Path2D(d)
  slots.set(slot, { d, path })
  return path
}
const paperCache = new Map<string, Path2D>()

function circlesPath(dots: number[], r: number): Path2D {
  const p = new Path2D()
  for (let i = 0; i + 1 < dots.length; i += 2) {
    p.moveTo(dots[i] + r, dots[i + 1])
    p.arc(dots[i], dots[i + 1], r, 0, Math.PI * 2)
  }
  return p
}

const cornellPaths = new Map<string, { frame: Path2D; divider: Path2D; slots: Path2D; dots: Path2D }>()

/** 康奈尔版式（纸的底色已经铺好，ctx 已经换成页面单位） */
function paintCornell(ctx: Ctx2D, doc: InkDoc) {
  const { width: w, height: h, paper } = doc
  const geom = cornellGeom(w, h)
  const key = `${w}|${h}`
  let p = cornellPaths.get(key)
  if (!p) {
    p = { frame: new Path2D(geom.frame), divider: new Path2D(geom.divider), slots: new Path2D(geom.slots), dots: circlesPath(geom.dots, 1.7) }
    cornellPaths.set(key, p)
  }
  const ink = cornellInk(paper)
  ctx.fillStyle = ink.slot
  ctx.fill(p.slots)
  ctx.fillStyle = ink.dot
  ctx.fill(p.dots)
  ctx.lineJoin = 'round'
  ctx.strokeStyle = ink.line
  ctx.lineWidth = 1.4
  ctx.stroke(p.frame)
  ctx.stroke(p.slots)
  ctx.lineWidth = 2.4
  ctx.stroke(p.divider)
  ctx.fillStyle = ink.text
  ctx.textBaseline = 'middle'
  for (const l of geom.labels) {
    ctx.font = `${l.size}px ${INK_FONT}`
    ctx.textAlign = l.anchor === 'end' ? 'right' : 'left'
    ctx.fillText(l.text, l.x, l.y)
  }
  ctx.textAlign = 'left'
}

/** 纸（ctx 已经换成页面单位） */
function paintPaper(ctx: Ctx2D, doc: InkDoc) {
  const { width: w, height: h, paper } = doc
  ctx.fillStyle = paperFill(paper)
  ctx.fillRect(0, 0, w, h)
  if (paper.kind === 'blank') return
  if (paper.kind === 'cornell') return paintCornell(ctx, doc)
  const key = `${paper.kind}|${w}|${h}`
  let path = paperCache.get(key)
  if (!path) {
    path = paper.kind === 'dotted' ? circlesPath(paperDots(doc), 2) : new Path2D(paperLinesData(doc))
    paperCache.set(key, path)
  }
  if (paper.kind === 'dotted') {
    ctx.fillStyle = paperDotColor(paper)
    ctx.fill(path)
  } else {
    ctx.strokeStyle = paperLineColor(paper)
    ctx.lineWidth = 1.2
    ctx.stroke(path)
  }
}

/** 只画纸 */
export function drawPaper(ctx: Ctx2D, doc: InkDoc, scale: number) {
  ctx.save()
  ctx.scale(scale, scale)
  paintPaper(ctx, doc)
  ctx.restore()
}

function paintStroke(ctx: Ctx2D, it: StrokeItem, alpha: number) {
  const d = strokePathData(it)
  if (!d) return
  ctx.globalAlpha = it.pen === 'highlighter' ? alpha * HIGHLIGHTER_OPACITY : alpha
  ctx.fillStyle = safeColor(it.color, '#000000')
  ctx.fill(cachedPath(it, 'stroke', d))
}

function paintShape(ctx: Ctx2D, it: ShapeItem, alpha: number) {
  const path = cachedPath(it, 'shape', shapePathData(it))
  ctx.globalAlpha = alpha
  if (it.fill && isClosedShape(it)) {
    ctx.fillStyle = safeColor(it.fill, '#00000000')
    ctx.fill(path)
  }
  ctx.strokeStyle = safeColor(it.color, '#000000')
  ctx.lineWidth = it.size
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.stroke(path)
}

function paintImage(ctx: Ctx2D, it: ImageItem, alpha: number, images?: Map<string, CanvasImageSource>) {
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(it.x + it.width / 2, it.y + it.height / 2)
  if (it.rotation) ctx.rotate((it.rotation * Math.PI) / 180)
  const img = images?.get(it.src)
  if (img) {
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, -it.width / 2, -it.height / 2, it.width, it.height)
  } else {
    ctx.fillStyle = PLACEHOLDER
    ctx.fillRect(-it.width / 2, -it.height / 2, it.width, it.height)
  }
  ctx.restore()
}
/** 图片还没加载出来时的灰框 */
const PLACEHOLDER = 'rgba(120, 120, 140, 0.15)'

function paintText(ctx: Ctx2D, it: TextItem, alpha: number) {
  const layout = layoutText(it)
  ctx.globalAlpha = alpha
  ctx.fillStyle = safeColor(it.color, '#000000')
  ctx.font = `${it.fontSize}px ${fontStackOf(it.font)}`
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  for (const line of layout.lines) if (line.text) ctx.fillText(line.text, line.x, line.y)
}

function paintTape(ctx: Ctx2D, it: TapeItem, alpha: number) {
  const g = tapeGeometry(it)
  ctx.globalAlpha = alpha
  ctx.fillStyle = safeColor(it.color, '#f3a6bd')
  ctx.fill(cachedPath(it, 'tape', g.body))
  const pattern = g.pattern
  if (!pattern) return
  const ink = tapeInkColor(it.color)
  ctx.globalAlpha = alpha * ink.opacity
  ctx.fillStyle = ink.color
  if (pattern.fill) ctx.fill(cachedPath(it, 'pattern', pattern.fill))
  else if (pattern.dots) {
    const dots = pattern.dots
    ctx.fill(cachedPath(it, 'pattern', g.key, () => circlesPath(dots, TAPE_DOT)))
  }
}

/** 画一样东西（ctx 已经换成页面单位） */
function paintItem(ctx: Ctx2D, item: InkItem, opts: DrawOptions, alpha: number) {
  switch (item.type) {
    case 'stroke':
      return paintStroke(ctx, item, alpha)
    case 'shape':
      return paintShape(ctx, item, alpha)
    case 'image':
      return paintImage(ctx, item, alpha, opts.images)
    case 'text':
      return paintText(ctx, item, alpha)
    case 'tape':
      return paintTape(ctx, item, alpha * (opts.tapeOpacity ?? 1))
  }
}

/** 画一样东西（不管分层，调用方自己排好顺序） */
export function drawItem(ctx: Ctx2D, item: InkItem, opts: DrawOptions) {
  ctx.save()
  ctx.scale(opts.scale, opts.scale)
  paintItem(ctx, item, opts, ctx.globalAlpha)
  ctx.restore()
}

/** 按分层顺序画一批东西 */
export function drawItems(ctx: Ctx2D, items: InkItem[], opts: DrawOptions) {
  ctx.save()
  ctx.scale(opts.scale, opts.scale)
  const alpha = ctx.globalAlpha
  for (const item of sortByLayer(items)) if (!opts.skip?.has(item.id)) paintItem(ctx, item, opts, alpha)
  ctx.restore()
}

/** 画整页：纸 + 所有东西。画布左上角就是页面左上角 */
export function drawDoc(ctx: Ctx2D, doc: InkDoc, opts: DrawOptions) {
  if (opts.paper !== false) {
    drawPaper(ctx, doc, opts.scale)
    if (opts.background !== false) drawPaperImage(ctx, doc, opts.scale, opts.images)
  }
  drawItems(ctx, doc.items, opts)
}

/**
 * 画背景图（Paper.image）：铺满整页，画在纸上、笔迹下面。images 里按地址（local:<名字>）找，没有就不画（只剩纸的颜色）。
 * 编辑器自己分层画纸的话，在画完纸以后调它
 */
export function drawPaperImage(ctx: Ctx2D, doc: InkDoc, scale: number, images?: Map<string, CanvasImageSource>) {
  const src = doc.paper.image
  const img = src ? images?.get(src) : undefined
  if (!img) return
  ctx.save()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, doc.width * scale, doc.height * scale)
  ctx.restore()
}

/* ---------- SVG ---------- */

function svgPaper(doc: InkDoc): string {
  const { width: w, height: h, paper } = doc
  let out = `<rect width="${n1(w)}" height="${n1(h)}" fill="${paperFill(paper)}"/>`
  if (paper.kind === 'lined' || paper.kind === 'grid') {
    out += `<path d="${paperLinesData(doc)}" stroke="${paperLineColor(paper)}" stroke-width="1.2" fill="none"/>`
  } else if (paper.kind === 'dotted') {
    out += `<path d="${dotsPathData(paperDots(doc))}" stroke="${paperDotColor(paper)}" stroke-width="4" stroke-linecap="round" fill="none"/>`
  } else if (paper.kind === 'cornell') {
    const geom = cornellGeom(w, h)
    const ink = cornellInk(paper)
    out += `<path d="${geom.slots}" fill="${ink.slot}" stroke="${ink.line}" stroke-width="1.4"/>`
    out += `<path d="${dotsPathData(geom.dots)}" stroke="${ink.dot}" stroke-width="3.4" stroke-linecap="round" fill="none"/>`
    out += `<path d="${geom.frame}" stroke="${ink.line}" stroke-width="1.4" stroke-linejoin="round" fill="none"/>`
    out += `<path d="${geom.divider}" stroke="${ink.line}" stroke-width="2.4" fill="none"/>`
    for (const l of geom.labels) {
      out += `<text x="${n1(l.x)}" y="${n1(l.y)}" font-size="${l.size}" fill="${ink.text}" dominant-baseline="central"${l.anchor === 'end' ? ' text-anchor="end"' : ''}>${esc(l.text)}</text>`
    }
  }
  return out
}

function svgShape(it: ShapeItem): string {
  const fill = it.fill && isClosedShape(it) ? safeColor(it.fill, 'none') : 'none'
  return `<path d="${shapePathData(it)}" fill="${fill}" stroke="${safeColor(it.color, '#000000')}" stroke-width="${n2(it.size)}" stroke-linecap="round" stroke-linejoin="round"/>`
}

function svgImage(it: ImageItem): string {
  const cx = it.x + it.width / 2
  const cy = it.y + it.height / 2
  // 角度保留 2 位小数：大图片转过以后，边上也和 canvas 上画的对得上
  const transform = it.rotation ? ` transform="rotate(${n2(it.rotation)} ${n1(cx)} ${n1(cy)})"` : ''
  const box = `x="${n1(it.x)}" y="${n1(it.y)}" width="${n1(it.width)}" height="${n1(it.height)}"`
  // 只写网站里的图片地址（/ink/images/...），别的地址不写进去，换成灰框
  if (!isInkImageSrc(it.src)) return `<rect ${box} fill="#78788c" fill-opacity=".15"${transform}/>`
  return `<image href="${esc(it.src)}" ${box} preserveAspectRatio="none"${transform}/>`
}

function svgText(it: TextItem): string {
  const spans = layoutText(it)
    .lines.filter((l) => l.text)
    .map((l) => `<tspan x="${n1(l.x)}" y="${n1(l.y)}">${esc(l.text)}</tspan>`)
    .join('')
  if (!spans) return ''
  // 黑体是整张 SVG 的默认字体，不用再写；别的字体写上名字，再加 data-font 让网页知道要下载哪套字体
  const font = it.font && it.font !== 'sans' && isInkFontId(it.font) ? ` font-family="${esc(fontStackOf(it.font))}" data-font="${it.font}"` : ''
  return `<text font-size="${n2(it.fontSize)}"${font} fill="${safeColor(it.color, '#000000')}" xml:space="preserve">${spans}</text>`
}

function svgTape(it: TapeItem): string {
  const g = tapeGeometry(it)
  let inner = `<path d="${g.body}" fill="${safeColor(it.color, '#f3a6bd')}"/>`
  const pattern = g.pattern
  if (pattern) {
    const ink = tapeInkColor(it.color)
    if (pattern.fill) inner += `<path d="${pattern.fill}" fill="${ink.color}" fill-opacity="${ink.opacity}"/>`
    else if (pattern.dots?.length)
      inner += `<path d="${dotsPathData(pattern.dots)}" stroke="${ink.color}" stroke-opacity="${ink.opacity}" stroke-width="${TAPE_DOT * 2}" stroke-linecap="round" fill="none"/>`
  }
  return `<g class="ink-tape" data-id="${esc(it.id)}">${inner}</g>`
}

/** 笔迹按颜色分组：连着几笔颜色一样就包进一个 <g fill>，省得每一笔都写一遍颜色 */
function svgStrokes(strokes: StrokeItem[], out: string[]) {
  let i = 0
  while (i < strokes.length) {
    const first = strokes[i]
    const fill = safeColor(first.color, '#000000')
    const hl = first.pen === 'highlighter'
    let j = i
    const paths: string[] = []
    while (j < strokes.length && safeColor(strokes[j].color, '#000000') === fill && (strokes[j].pen === 'highlighter') === hl) {
      const d = strokePathData(strokes[j])
      if (d) paths.push(d)
      j++
    }
    const attrs = `fill="${fill}"${hl ? ` fill-opacity="${HIGHLIGHTER_OPACITY}"` : ''}`
    if (paths.length === 1) out.push(`<path d="${paths[0]}" ${attrs}/>`)
    else if (paths.length > 1) out.push(`<g ${attrs}>${paths.map((d) => `<path d="${d}"/>`).join('')}</g>`)
    i = j
  }
}

/**
 * 整页写成 SVG 文字。
 * - 图片的地址原样写（例如 /ink/images/a.webp，不带网站前缀），显示的地方自己加上前缀
 * - 胶带都在最后的 <g class="ink-tapes"> 里，每条是 <g class="ink-tape" data-id="...">，网站上点它揭开
 * - 没有脚本，没有 id 和 url(#...) 引用，同一个网页里放几张也不会互相串
 * - 文字按导出时这台设备的字体换行
 */
export function renderSvg(doc: InkDoc, opts: { title?: string } = {}): string {
  const items = sortByLayer(doc.items)
  const body: string[] = []
  const tapes: string[] = []
  let run: StrokeItem[] = []
  const flush = () => {
    if (run.length) svgStrokes(run, body)
    run = []
  }
  for (const it of items) {
    if (it.type === 'stroke') {
      run.push(it)
      continue
    }
    flush()
    switch (it.type) {
      case 'shape':
        body.push(svgShape(it))
        break
      case 'image':
        body.push(svgImage(it))
        break
      case 'text':
        body.push(svgText(it))
        break
      case 'tape':
        tapes.push(svgTape(it))
        break
    }
  }
  flush()
  const w = n1(doc.width)
  const h = n1(doc.height)
  const title = opts.title ? `<title>${esc(opts.title)}</title>` : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family='${INK_FONT}'>` +
    title +
    svgPaper(doc) +
    `<g class="ink-content">${body.join('')}</g>` +
    (tapes.length ? `<g class="ink-tapes">${tapes.join('')}</g>` : '') +
    '</svg>'
  )
}
