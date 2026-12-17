/*
 * 文字框能选的字体（只有名字和字体栈，不碰浏览器，Node 里也能用）。
 * 真正把网页字体下载下来、等它能用的代码在 ink/fonts.ts（只在浏览器里用）。
 *
 * 为什么只有这几种：网页字体要放在自己的网站上，访客电脑上不一定有；这几款都是免费可商用的（OFL 协议），
 * 而且按字切成了小块，页面上用到哪些字才下载哪些，不会整套下载。
 */
import type { InkFontId } from '../types'

/** 黑体：用访客设备上自带的中文字体，不下载 */
export const INK_SANS = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",sans-serif'

export interface InkFontInfo {
  id: InkFontId
  /** 给人看的名字 */
  name: string
  /** 一句话说样子，字体选择菜单里显示 */
  hint: string
  /** CSS 里的字体名（@font-face 里写的那个）；黑体没有，用设备自带的 */
  family?: string
  /** 完整的 font-family 写法：先用网页字体，下载好之前和少数缺的字用后面的顶着 */
  stack: string
}

export const INK_FONTS: InkFontInfo[] = [
  { id: 'sans', name: '黑体', hint: '清楚规整，写正文', stack: INK_SANS },
  {
    id: 'kai',
    name: '楷体',
    hint: '霞鹜文楷，和网站标题同款',
    family: 'LXGW WenKai Screen',
    stack: '"LXGW WenKai Screen","Kaiti SC","STKaiti","KaiTi",serif'
  },
  {
    id: 'longcang',
    name: '手写',
    hint: '龙藏体，像随手写的小字',
    family: 'Long Cang',
    stack: '"Long Cang","Kaiti SC","STKaiti",cursive'
  },
  {
    id: 'mashan',
    name: '毛笔',
    hint: '马善政楷书，有笔锋',
    family: 'Ma Shan Zheng',
    stack: '"Ma Shan Zheng","Kaiti SC","STKaiti",serif'
  },
  {
    id: 'xing',
    name: '行书',
    hint: '志莽行书，写标题好看',
    family: 'Zhi Mang Xing',
    stack: '"Zhi Mang Xing","Xingkai SC","STXingkai",cursive'
  },
  {
    id: 'kuaile',
    name: '圆润',
    hint: '站酷快乐体，圆圆胖胖的',
    family: 'ZCOOL KuaiLe',
    stack: '"ZCOOL KuaiLe","Yuanti SC","YouYuan",sans-serif'
  }
]

const BY_ID = new Map(INK_FONTS.map((f) => [f.id, f]))

export function isInkFontId(v: unknown): v is InkFontId {
  return typeof v === 'string' && BY_ID.has(v as InkFontId)
}

/** 这个字体的 font-family 写法；不认识的、没写的都用黑体 */
export function fontStackOf(id?: string): string {
  return (id && BY_ID.get(id as InkFontId)?.stack) || INK_SANS
}

export function fontInfoOf(id?: string): InkFontInfo {
  return (id && BY_ID.get(id as InkFontId)) || INK_FONTS[0]
}

/**
 * 字体下载好、能用了就加一：文字排版的缓存按它失效（字体没下载好时按后备字体量出来的行宽，下载好以后不对了）。
 * ink/fonts.ts 的 ensureFont 下载好字体以后调用 bumpFontEpoch()
 */
let epoch = 0
export const fontEpoch = (): number => epoch
export function bumpFontEpoch(): void {
  epoch++
}
