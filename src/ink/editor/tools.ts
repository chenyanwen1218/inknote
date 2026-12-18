/*
 * 工具、颜色、粗细。每个工具记住自己上次用的颜色和粗细，存在这台设备的浏览器里，下次打开还是那样。
 * 颜色在 palette.ts：笔有鲜艳、柔和两排，浅色纸、深色纸上各用各的版本；还能自己调颜色（最近调的记 8 个）。
 * 文字工具还记着上次用的字体。
 */
import { effectScope, reactive, watch } from 'vue'
import type { InkFontId, PaperKind, TapeItem } from '../types'
import { isInkFontId } from '../core/font-table'
import { DEFAULT_SPEECH_LANG, isSpeechLang, type SpeechLang } from './speech'
import { HIGHLIGHT_COLORS, TAPE_COLORS, cleanRecent, isHexColor, penRows, type Swatch } from './palette'

export type ToolId = 'pen' | 'highlighter' | 'eraser' | 'lasso' | 'shape' | 'tape' | 'text'
/** 三支有压感的笔 */
export type DrawPen = 'fountain' | 'ball' | 'brush'
/** 整笔擦掉，还是只擦碰到的那一段 */
export type EraserMode = 'stroke' | 'partial'
export type TapePattern = NonNullable<TapeItem['pattern']>
/** 记颜色和粗细用的键：三支笔各记各的 */
export type ToolKey = DrawPen | 'highlighter' | 'shape' | 'tape' | 'eraser' | 'text'

export type { Swatch } from './palette'
export { HIGHLIGHT_COLORS, TAPE_COLORS, PAPER_COLORS } from './palette'

/** 笔、形状、文字在浅色纸上的鲜艳那排（深色纸上换成亮的版本，见 palette.ts 的 penRows） */
export const INK_COLORS: Swatch[] = penRows(false)[0]

/**
 * 每个工具的三档粗细。
 * 笔、荧光笔、形状：线的粗细（页面单位）；胶带：宽度（页面单位）；
 * 文字：字号（页面单位）；橡皮：半径（屏幕像素，放大缩小时手感一样）
 */
/*
 * 怎么定的：A4 竖版一页宽 1000，横线纸一行高 40（PAPER_GAP），整页放进 iPad 屏幕时一行字大约 15 ~ 20 高。
 * 笔按平常写字的力度（Apple Pencil 压力 0.3 左右）画出来正好是这个粗细，按重了变粗。
 * 中档的钢笔 3.5 差不多是 8 毫米横线本上的 0.5 毫米笔；荧光笔中档盖住半行字，粗档盖住一整行；
 * 胶带中档正好盖住一行字；文字中档 28，行高 1.4 倍差不多就是一行横线
 */
export const SIZES: Record<ToolKey, [number, number, number]> = {
  fountain: [2, 3.5, 6],
  ball: [1.6, 2.8, 4.8],
  brush: [4, 8, 14],
  highlighter: [14, 22, 34],
  shape: [2, 3.5, 6],
  tape: [28, 44, 66],
  eraser: [8, 16, 32],
  text: [20, 28, 40]
}

export const SIZE_NAMES = ['细', '中', '粗'] as const

export const PEN_NAMES: Record<DrawPen, string> = { fountain: '钢笔', ball: '圆珠笔', brush: '毛笔' }

export const TOOL_NAMES: Record<ToolId, string> = {
  pen: '笔',
  highlighter: '荧光笔',
  eraser: '橡皮',
  lasso: '套索',
  shape: '形状',
  tape: '胶带',
  text: '文字'
}

export const TAPE_PATTERNS: { id: TapePattern; name: string }[] = [
  { id: 'solid', name: '纯色' },
  { id: 'stripes', name: '斜条纹' },
  { id: 'grid', name: '格子' },
  { id: 'dots', name: '圆点' }
]

export const PAPER_KINDS: { id: PaperKind; name: string }[] = [
  { id: 'blank', name: '空白' },
  { id: 'lined', name: '横线' },
  { id: 'grid', name: '方格' },
  { id: 'dotted', name: '点阵' },
  { id: 'cornell', name: '康奈尔' }
]

/** 这个工具在顶栏上显示的颜色（一排或两排）。dark：纸是深色的 */
export function paletteOf(key: ToolKey, dark = false): Swatch[][] {
  if (key === 'highlighter') return [HIGHLIGHT_COLORS]
  if (key === 'tape') return [TAPE_COLORS]
  return penRows(dark)
}

/** 选中的东西换颜色时用哪一组 */
export function selectionPalette(kind: 'ink' | 'highlighter' | 'tape', dark: boolean): Swatch[][] {
  return paletteOf(kind === 'ink' ? 'fountain' : kind, dark)
}

interface ToolMemory {
  color: string
  /** 第几档粗细（0、1、2） */
  size: number
}

const STORAGE_KEY = 'ink-editor:settings'

function defaults() {
  const memory = {} as Record<ToolKey, ToolMemory>
  for (const key of Object.keys(SIZES) as ToolKey[]) memory[key] = { color: paletteOf(key)[0][0].color, size: 1 }
  memory.highlighter.size = 1
  return {
    tool: 'pen' as ToolId,
    pen: 'fountain' as DrawPen,
    eraserMode: 'partial' as EraserMode,
    tapePattern: 'stripes' as TapePattern,
    /** 新的文字框用哪个字体（上次选的） */
    font: 'sans' as InkFontId,
    /** 语音输入用的语言（上次选的） */
    speechLang: DEFAULT_SPEECH_LANG as SpeechLang,
    /** 最近自己调的颜色（新的在前，最多 8 个） */
    recentColors: [] as string[],
    memory,
    /** 用手指画：没有笔的设备上默认开着；见过 Apple Pencil 以后自动关掉 */
    fingerDraw: true,
    /** 这台设备上用过笔 */
    penSeen: false
  }
}

export type InkSettings = ReturnType<typeof defaults>

function load(): InkSettings {
  const d = defaults()
  if (typeof localStorage === 'undefined') return d
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
    if (!raw || typeof raw !== 'object') return d
    if (Object.keys(TOOL_NAMES).includes(raw.tool)) d.tool = raw.tool
    if (raw.pen in PEN_NAMES) d.pen = raw.pen
    if (raw.eraserMode === 'stroke' || raw.eraserMode === 'partial') d.eraserMode = raw.eraserMode
    if (TAPE_PATTERNS.some((p) => p.id === raw.tapePattern)) d.tapePattern = raw.tapePattern
    if (isInkFontId(raw.font)) d.font = raw.font
    if (isSpeechLang(raw.speechLang)) d.speechLang = raw.speechLang
    d.recentColors = cleanRecent(raw.recentColors)
    if (typeof raw.fingerDraw === 'boolean') d.fingerDraw = raw.fingerDraw
    if (typeof raw.penSeen === 'boolean') d.penSeen = raw.penSeen
    for (const key of Object.keys(d.memory) as ToolKey[]) {
      const m = raw.memory?.[key]
      if (!m) continue
      // 以前存的颜色不在现在的颜色表里也照样用（顶栏上显示成「自己调的颜色」）
      if (isHexColor(m.color)) d.memory[key].color = m.color.toLowerCase()
      if ([0, 1, 2].includes(m.size)) d.memory[key].size = m.size
    }
  } catch {
    /* 存的东西坏了：用默认的 */
  }
  return d
}

let store: InkSettings | null = null

/** 工具设置（整个网站共用一份，打开过一次编辑器以后一直在内存里） */
export function useInkSettings(): InkSettings {
  if (store) return store
  const s = reactive(load()) as InkSettings
  store = s
  if (typeof localStorage !== 'undefined') {
    // 放在单独的作用域里：第一次打开的编辑器关掉以后，改了设置也照样存（不跟着那个编辑器一起停掉）
    effectScope(true).run(() =>
      watch(
        s,
        () => {
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(s))
          } catch {
            /* 存不了（隐私模式）：只在这次打开期间记住 */
          }
        },
        { deep: true }
      )
    )
  }
  return s
}

/** 现在这个工具记颜色、粗细用的键；套索没有 */
export function toolKey(s: InkSettings): ToolKey | null {
  switch (s.tool) {
    case 'pen':
      return s.pen
    case 'lasso':
      return null
    default:
      return s.tool
  }
}

export function currentColor(s: InkSettings, key: ToolKey): string {
  return s.memory[key].color
}

export function currentSize(s: InkSettings, key: ToolKey): number {
  return SIZES[key][s.memory[key].size] ?? SIZES[key][1]
}
