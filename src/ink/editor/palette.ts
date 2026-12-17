/*
 * 手写的配色：笔、荧光笔、胶带、纸的颜色，和换算颜色用的小工具。
 * 这个文件不碰 Vue、不碰浏览器，Node 里也能用（测试、以后笔记本的界面都可以直接拿来用）。
 *
 * 怎么搭的：
 * - 笔（钢笔、圆珠笔、毛笔、形状、文字）有两排：第一排 8 个鲜艳的颜色，第二排 8 个浅浅的柔和色。
 *   鲜艳的那排每个颜色有两个版本：浅色纸上用「深」的（deep），深色纸上用「亮」的（bright），
 *   同一个颜色在两种纸上都看得清（和纸的对比度都在 3:1 以上，见 scripts/ink-tests/editor-palette.test.ts）。
 *   换纸时，工具上记着的颜色跟着换成对应的版本（已经写好的字不动）。
 * - 柔和色那排在浅色纸上很淡（对比度不到 3:1），适合涂色、做底、写在深色纸上，表里标出来了。
 * - 荧光笔是半透明画在字下面的，用自己的一排亮色；胶带用一排糖果色。
 * - 颜色都写成 '#rrggbb'。
 */

export interface Swatch {
  color: string
  name: string
}

/** 鲜艳的那排里的一个颜色：浅色纸上用 deep，深色纸上用 bright */
export interface VividSwatch {
  id: string
  /** 浅色纸上的版本 */
  deep: string
  /** 深色纸上的版本 */
  bright: string
  /** 浅色纸上叫什么 */
  name: string
  /** 深色纸上叫什么（不写就和 name 一样） */
  brightName?: string
}

/** 笔的第一排：鲜艳的 8 个 */
export const PEN_VIVID: VividSwatch[] = [
  { id: 'ink', deep: '#2b2140', bright: '#fbf6f1', name: '墨黑', brightName: '月白' },
  { id: 'sakura', deep: '#e0357c', bright: '#ff86bd', name: '樱花粉' },
  { id: 'coral', deep: '#e5383b', bright: '#ff7a70', name: '珊瑚红' },
  { id: 'orange', deep: '#d35400', bright: '#ffa53d', name: '橙' },
  { id: 'lemon', deep: '#a77b00', bright: '#ffe14d', name: '金黄', brightName: '柠檬黄' },
  { id: 'grass', deep: '#1f9a45', bright: '#6fe28a', name: '草绿' },
  { id: 'sky', deep: '#1a7fd9', bright: '#62c6ff', name: '天蓝' },
  { id: 'violet', deep: '#8343e0', bright: '#bf98ff', name: '紫' }
]

/** 笔的第二排：浅浅的柔和色（两种纸上都一样） */
export const PEN_PASTEL: Swatch[] = [
  { color: '#ffbfd6', name: '柔粉' },
  { color: '#ffc9a6', name: '蜜桃' },
  { color: '#fff0a3', name: '奶黄' },
  { color: '#b4edcf', name: '薄荷' },
  { color: '#bde3ff', name: '浅天蓝' },
  { color: '#d9c8ff', name: '薰衣草' },
  { color: '#ffffff', name: '白' },
  { color: '#9b8f99', name: '灰' }
]

/** 荧光笔：亮亮的一排（画的时候半透明，盖在字下面） */
export const HIGHLIGHT_COLORS: Swatch[] = [
  { color: '#ffe600', name: '柠檬黄' },
  { color: '#ff70b8', name: '樱花粉' },
  { color: '#ff9f43', name: '橘子橙' },
  { color: '#b4f03c', name: '青柠绿' },
  { color: '#4ff0a6', name: '薄荷绿' },
  { color: '#4fd2ff', name: '天空蓝' },
  { color: '#bb8cff', name: '薰衣草' },
  { color: '#ff6b6b', name: '西瓜红' }
]

/** 胶带：糖果色 */
export const TAPE_COLORS: Swatch[] = [
  { color: '#f9b3cd', name: '樱粉' },
  { color: '#ffd8a8', name: '蜜桃' },
  { color: '#f8e39b', name: '奶油黄' },
  { color: '#a8e6c9', name: '薄荷绿' },
  { color: '#a6d6f7', name: '天空蓝' },
  { color: '#d3c0f6', name: '薰衣草' },
  { color: '#ffc2c2', name: '草莓牛奶' },
  { color: '#a39aa1', name: '烟灰' }
]

/** 纸的颜色。浅色的在前，深色的放在最后 */
export const PAPER_COLORS: Swatch[] = [
  { color: '#ffffff', name: '白色' },
  { color: '#fbf5e6', name: '米黄' },
  { color: '#fdf0f4', name: '樱粉' },
  { color: '#fff9e0', name: '奶黄' },
  { color: '#eefaf3', name: '薄荷' },
  { color: '#eef6ff', name: '天空' },
  { color: '#f5f0ff', name: '淡紫' },
  { color: '#2a2330', name: '深色' },
  { color: '#1f2740', name: '夜蓝' },
  { color: '#2f1f2a', name: '深莓' }
]

/** 浅色纸（测对比度用；康奈尔笔记的米色版也算） */
export const LIGHT_PAPERS = ['#ffffff', '#fbf5e6', '#fdf0f4', '#fff9e0', '#eefaf3', '#eef6ff', '#f5f0ff']
/** 深色纸（#262625 是康奈尔笔记的深色版） */
export const DARK_PAPERS = ['#2a2330', '#262625', '#1f2740', '#2f1f2a']

/** 默认的墨色：浅色纸上墨黑，深色纸上月白 */
export const INK_BLACK = PEN_VIVID[0].deep
export const INK_WHITE = PEN_VIVID[0].bright

/** 这种纸上显示的笔的两排颜色 */
export function penRows(dark: boolean): [Swatch[], Swatch[]] {
  const vivid = PEN_VIVID.map((s) => ({ color: dark ? s.bright : s.deep, name: dark ? (s.brightName ?? s.name) : s.name }))
  return [vivid, PEN_PASTEL]
}

/** 笔能选的所有颜色（两种纸上的都算） */
export const ALL_PEN_COLORS: string[] = [...PEN_VIVID.flatMap((s) => [s.deep, s.bright]), ...PEN_PASTEL.map((s) => s.color)]

/**
 * 换了纸以后，鲜艳那排的颜色换成这种纸上的版本（深色纸上 deep → bright，浅色纸上 bright → deep）；
 * 别的颜色（柔和色、自己调的）原样返回
 */
export function adaptToPaper(color: string, dark: boolean): string {
  const c = color.toLowerCase()
  for (const s of PEN_VIVID) {
    if (dark && c === s.deep) return s.bright
    if (!dark && c === s.bright) return s.deep
  }
  return color
}

/* ---------- 换算 ---------- */

const HEX = /^#[0-9a-f]{6}$/i

export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && HEX.test(v)
}

/** 用户输入的颜色 → '#rrggbb'（认 #abc、abc、#aabbcc、aabbcc，大小写都行）；认不出返回 null */
export function normalizeHex(input: string): string | null {
  let s = input.trim().toLowerCase()
  if (s.startsWith('#')) s = s.slice(1)
  if (/^[0-9a-f]{3}$/.test(s)) s = [...s].map((ch) => ch + ch).join('')
  return /^[0-9a-f]{6}$/.test(s) ? `#${s}` : null
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`
}

/** HSL（h 0 ~ 360，s、l 0 ~ 1）→ '#rrggbb' */
export function hslToHex(h: number, s: number, l: number): string {
  h = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255)
}

/** '#rrggbb' → HSL（h 0 ~ 360，s、l 0 ~ 1）。灰色的 h 是 0 */
export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (!d) return { h: 0, s: 0, l }
  const s = d / (1 - Math.abs(2 * l - 1))
  let h: number
  if (max === r) h = ((g - b) / d) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  h *= 60
  if (h < 0) h += 360
  return { h, s, l }
}

/** WCAG 的相对亮度 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 对比度（1 ~ 21） */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** 一组纸里对比度最低的那个 */
export function minContrast(color: string, papers: string[]): number {
  return Math.min(...papers.map((p) => contrastRatio(color, p)))
}

/* ---------- 自己调的颜色 ---------- */

/** 最近自己调的颜色最多记几个 */
export const RECENT_LIMIT = 8

/** 把 color 放到最近用过的最前面（去掉重复的，最多 RECENT_LIMIT 个）；返回新的数组 */
export function pushRecent(list: readonly string[], color: string): string[] {
  const c = normalizeHex(color)
  if (!c) return list.slice()
  return [c, ...list.filter((x) => x.toLowerCase() !== c)].slice(0, RECENT_LIMIT)
}

/** 读存着的最近颜色：坏的、重复的去掉 */
export function cleanRecent(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  let out: string[] = []
  for (const v of raw.slice().reverse()) if (isHexColor(v)) out = pushRecent(out, v)
  return out
}
