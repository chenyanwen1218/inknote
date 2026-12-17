/*
 * 手写的数据格式。一页手写是一个 InkDoc：
 * - 存成 JSON（<名字>.json），能接着改；
 * - 另外导出一份 SVG（<名字>.svg）给网站显示。胶带画在 SVG 最后的 <g class="ink-tapes"> 里，
 *   每条是 <g class="ink-tape" data-id="...">，网站上点一下揭开；SVG 里没有 id、url()、<style>，几张放在同一页也不会互相影响；
 * - 还有一张整页的位图（长边 1600）和一张小缩略图（宽 360），胶带都盖着，不会提前露出答案。
 *   位图优先 WebP；iPad 上的 Safari 存不了 WebP，会是 JPEG（.jpg），文件名的扩展名按实际格式。
 * 手写笔记本（/notebooks）和文章里插的手写页都用这一套。
 *
 * 这个文件由协调者维护，各模块不要直接改；需要改的话在报告里提出来。
 * 这个文件 Node 端（构建时读数据）和浏览器端都会用，不要在这里引入 Vue 或者用到 window、document。
 */

/** 页面大小。坐标都用「页面单位」，以页面左上角为原点，和屏幕像素、缩放无关 */
export const PAGE_SIZES = {
  /** A4 竖版：笔记本默认 */
  'a4-portrait': { width: 1000, height: 1414 },
  /** A4 横版：文章里插手写页默认 */
  'a4-landscape': { width: 1414, height: 1000 },
  /** 16:9 宽屏 */
  wide: { width: 1600, height: 900 }
} as const
export type PageSizeKind = keyof typeof PAGE_SIZES

/** 纸：空白、横线、方格、点阵 */
/**
 * 纸的样子：空白、横线、方格、点阵，还有「康奈尔」笔记版式
 * （上面主题和日期，左边窄的「关键词」栏，右边大的「笔记」栏带复习记录，下面「总结」框）
 */
export type PaperKind = 'blank' | 'lined' | 'grid' | 'dotted' | 'cornell'

export interface Paper {
  kind: PaperKind
  /** 纸的颜色，'#rrggbb'。有背景图时，背景图看不到的地方（和没发布的背景）就是这个颜色，导入时取 PDF 页面的主色 */
  color: string
  /**
   * 背景图：导入的 PDF 页面。写成 'local:<名字>'（名字是小写字母、数字和短横线，最长 64 个字），
   * 图存在导入它的那台设备的浏览器里（ink/pdf/backgrounds.ts），不发布到网站。
   * 发布出去的 SVG、位图和缩略图里都没有它，访客看到的是笔迹铺在 color 这种颜色的纸上；
   * 别的设备打开这一页也找不到图，同样只显示 color。导出 PDF 时才把它画进去。
   * 有背景图时 kind 一般是 'blank'。
   */
  image?: string
}

/** 背景图地址的写法：local:<名字> */
export const LOCAL_BACKGROUND = /^local:[a-z0-9][a-z0-9-]{0,63}$/

export function isLocalBackground(src: unknown): src is string {
  return typeof src === 'string' && LOCAL_BACKGROUND.test(src)
}

/** 钢笔、圆珠笔、毛笔都有压感；荧光笔是半透明的，画在其他笔迹下面 */
export type PenKind = 'fountain' | 'ball' | 'brush' | 'highlighter'

/** 手写的一笔 */
export interface StrokeItem {
  type: 'stroke'
  id: string
  pen: PenKind
  /** '#rrggbb'（荧光笔的透明度由画的时候统一加，这里不带透明度） */
  color: string
  /** 笔的粗细（页面单位），压感在这个基础上变粗变细 */
  size: number
  /** 点：[x, y, 压力, x, y, 压力, ...]。x、y 保留 1 位小数；压力 0 ~ 1，保留 2 位 */
  points: number[]
}

/** 形状识别出来的规整图形 */
export interface ShapeItem {
  type: 'shape'
  id: string
  shape: 'line' | 'arrow' | 'rect' | 'ellipse' | 'triangle' | 'polygon'
  color: string
  /** 线的粗细（页面单位） */
  size: number
  /**
   * line、arrow：[x1, y1, x2, y2]，箭头画在 (x2, y2) 那头
   * rect、triangle、polygon：按顺序的顶点 [x, y, x, y, ...]，首尾自动连起来（矩形是 4 个顶点，可以是斜的）
   * ellipse：[中心 x, 中心 y, 横半径, 竖半径, 旋转角度（度）]
   */
  points: number[]
  /** 封闭图形的填充色 '#rrggbbaa'，不写就不填 */
  fill?: string
}

/** 插进来的图片 */
export interface ImageItem {
  type: 'image'
  id: string
  /** 网站上的地址，不带网站前缀，例如 /ink/images/k3j9x2ab.webp */
  src: string
  /** 左上角和大小（页面单位），是没旋转时的样子 */
  x: number
  y: number
  width: number
  height: number
  /** 以中心为轴的旋转角度（度），不写就是 0 */
  rotation?: number
}

/** 文字框 */
export interface TextItem {
  type: 'text'
  id: string
  /** 左上角（页面单位） */
  x: number
  y: number
  /** 文字框的宽度，超出自动换行 */
  width: number
  text: string
  color: string
  /** 字号（页面单位） */
  fontSize: number
  /** 字体，不写就是黑体。有哪些见 core/font-table.ts */
  font?: InkFontId
}

/** 文字框能选的字体：黑体、楷体、手写、毛笔、行书、圆润 */
export type InkFontId = 'sans' | 'kai' | 'longcang' | 'mashan' | 'xing' | 'kuaile'

/** 胶带：一条带子，盖住下面的内容，访客点一下揭开，再点一下盖回去 */
export interface TapeItem {
  type: 'tape'
  id: string
  /** 胶带中线的起点和终点（页面单位） */
  x1: number
  y1: number
  x2: number
  y2: number
  /** 胶带的宽（页面单位） */
  width: number
  /** '#rrggbb' */
  color: string
  /** 花纹：纯色、斜条纹、格子、圆点。不写是纯色 */
  pattern?: 'solid' | 'stripes' | 'grid' | 'dots'
}

export type InkItem = StrokeItem | ShapeItem | ImageItem | TextItem | TapeItem

/**
 * 一页手写。
 * 画的顺序（从下到上）固定分层：纸 → 图片 → 荧光笔 → 文字框 → 其他笔迹和形状 → 胶带；
 * 同一层里按 items 里的先后，后加的在上面。
 */
export interface InkDoc {
  version: 1
  width: number
  height: number
  paper: Paper
  items: InkItem[]
  /** 这一页上能点的地方（PDF 里的页签、目录）；点一下跳到笔记本里的另一页，或者打开网址。不画出来，只是一块块看不见的区域 */
  links?: InkLink[]
}

/**
 * 页面上一块能点的区域（页面单位，左上角为原点）。
 * page：跳到同一本笔记本里的哪一页（那一页的 id）；url：打开的网址（只认 http、https）。两个只写一个
 */
export interface InkLink {
  x: number
  y: number
  width: number
  height: number
  page?: string
  url?: string
}

/** 把图片地址（ImageItem.src）变成能显示的东西：Blob，或者能直接给 <img> 用的地址；找不到返回 null */
export type InkImageResolver = (src: string) => Promise<Blob | string | null>

/**
 * 用户在编辑器里插入一张图片：编辑器先压缩好（长边不超过 1600，WebP），再交给宿主保存。
 * 宿主决定放在哪里（一般是待上传，发布时一起提交），返回 ImageItem.src 用的地址，例如 /ink/images/xxx.webp
 */
export type InkImageStore = (blob: Blob, info: { width: number; height: number }) => Promise<string>

/* ---------- 仓库里放手写文件的地方 ---------- */

/** 都在 docs/public/ink 下面，网站上的地址就是去掉 docs/public，例如 /ink/images/xxx.webp */
export const INK_REPO_DIR = 'docs/public/ink'
/** 手写页里插入的图片：/ink/images/<id>.webp（或 .jpg） */
export const INK_IMAGES = '/ink/images'
/** 文章里插的手写页：/ink/drawings/<id>.json、/ink/drawings/<id>.svg */
export const INK_DRAWINGS = '/ink/drawings'
/** 手写笔记本：/ink/notebooks/<网址名>/...（里面的文件由笔记本模块决定） */
export const INK_NOTEBOOKS = '/ink/notebooks'

/** 网站地址 → 仓库里的路径：/ink/images/a.webp → docs/public/ink/images/a.webp */
export function inkRepoPath(sitePath: string): string {
  return 'docs/public' + sitePath
}
