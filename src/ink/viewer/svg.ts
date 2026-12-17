/*
 * 手写页的 SVG 放进网页之前的检查和准备。只在浏览器里用（要用 DOMParser）。
 *
 * SVG 文件在仓库里，正常只会是写作台导出的；但放进网页的东西都按不可信的处理，免得被改过的文件在网站上运行脚本：
 * 只留下 SVG 自己的图形，去掉脚本、foreignObject（里面能放网页）、<style>、动画、所有 on… 事件属性；
 * 链接（href）只留 <image> 上的、网站自己的 /ink/images/… 图片，加上网站前缀。
 * 导出的 SVG 本来就没有 id、url()、style 属性（见 ink/core/render.ts），这些也一律去掉：
 * 不会引用到别处的东西，同一个 SVG 在页面上放两份（文章里一份、全屏放大一份）也不会互相串。
 */
import { isInkImageSrc } from '../core/doc'

const SVG_NS = 'http://www.w3.org/2000/svg'

/** 这些元素整个去掉（名字统一按小写比） */
const DROP = new Set([
  'script',
  'foreignobject',
  'style',
  'animate',
  'animatemotion',
  'animatetransform',
  'animatecolor',
  'set',
  'discard',
  'mpath',
  'handler',
  'listener',
  'iframe',
  'embed',
  'object',
  'audio',
  'video',
  'canvas',
  // 标题会变成鼠标悬停时的提示；名字由外面用 aria-label 给
  'title',
  'desc',
  'metadata'
])

/** 属性值里引用别的东西（url(...)）或者脚本 */
const UNSAFE_VALUE = /url\(|javascript:|vbscript:/i
/**
 * <image> 上除了网站自己的 /ink/images/…，还认这种直接写在 SVG 里的图片：data:image/webp;base64,…（也认 jpeg、png、gif）。
 * 单独的本机笔记（inknote）里，页插的图片存在浏览器的 IndexedDB 里，没有网站上的地址，
 * 那边生成 SVG 时把图片写成 base64 放进去。只能是图片的 base64，放不进脚本。
 */
const INLINE_IMAGE = /^data:image\/(?:webp|jpe?g|png|gif);base64,[A-Za-z0-9+/]+={0,2}$/

export interface InkSvg {
  /** 检查过的 <svg>，已经属于当前网页（document.importNode 过），不在页面上；用 instanceOf() 复制一份再放进去 */
  el: SVGSVGElement
  /** 页面大小（viewBox 的宽高） */
  width: number
  height: number
  /** 胶带的 data-id，按从下到上的顺序 */
  tapes: string[]
  /** 里面引用的图片地址（已经加了网站前缀），放进页面之前先加载好，免得图片晚一步出来 */
  images: string[]
}

function viewBoxOf(svg: Element): [number, number] | null {
  const vb = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) return [vb[2], vb[3]]
  const w = parseFloat(svg.getAttribute('width') ?? '')
  const h = parseFloat(svg.getAttribute('height') ?? '')
  if (w > 0 && h > 0) {
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    return [w, h]
  }
  return null
}

function cleanAttributes(el: Element, withBase: (path: string) => string, images: string[]) {
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase()
    const local = attr.localName.toLowerCase()
    if (local === 'href') {
      const value = attr.value.trim()
      el.removeAttributeNode(attr)
      if (el.localName === 'image' && isInkImageSrc(value)) {
        // 统一写成不带命名空间的 href（新旧浏览器都认）
        const url = withBase(value)
        el.setAttribute('href', url)
        images.push(url)
      } else if (el.localName === 'image' && INLINE_IMAGE.test(value)) {
        el.setAttribute('href', value)
        images.push(value)
      }
      continue
    }
    // xml:base 会改掉链接按哪个地址算
    if (name.startsWith('on') || local === 'id' || local === 'style' || local === 'base' || UNSAFE_VALUE.test(attr.value)) {
      el.removeAttributeNode(attr)
    }
  }
}

/**
 * 检查一份 SVG 文字，返回能放心放进网页的 <svg>；不是 SVG、解析出错、没有大小时返回 null。
 * withBase：给 /ink/… 地址加上网站前缀（VitePress 的 withBase）
 */
export function sanitizeInkSvg(text: string, withBase: (path: string) => string): InkSvg | null {
  if (typeof DOMParser === 'undefined' || !text) return null
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(text, 'image/svg+xml')
  } catch {
    return null
  }
  if (doc.getElementsByTagName('parsererror').length) return null
  const root = doc.documentElement
  if (!root || root.namespaceURI !== SVG_NS || root.localName !== 'svg') return null
  const size = viewBoxOf(root)
  if (!size) return null

  const images: string[] = []
  // 从后往前删：删掉一个元素时它里面的也一起没了，不用再看
  const all = [...root.getElementsByTagName('*')]
  for (let i = all.length - 1; i >= 0; i--) {
    const el = all[i]
    if (el.namespaceURI !== SVG_NS || DROP.has(el.localName.toLowerCase())) el.remove()
  }
  for (const el of [root, ...root.getElementsByTagName('*')]) cleanAttributes(el, withBase, images)

  // 大小交给外面的 CSS
  root.removeAttribute('width')
  root.removeAttribute('height')

  const el = document.importNode(root, true) as unknown as SVGSVGElement
  const tapes = [...el.querySelectorAll('.ink-tapes .ink-tape')]
    .map((g) => g.getAttribute('data-id') ?? '')
    .filter((id, i, list) => id && list.indexOf(id) === i)
  return { el, width: size[0], height: size[1], tapes, images: [...new Set(images)] }
}

/** 取一份 SVG 并检查。取不到、不对时返回 null */
export async function loadInkSvg(url: string, withBase: (path: string) => string): Promise<InkSvg | null> {
  const res = await fetch(url, { credentials: 'same-origin' })
  if (!res.ok) return null
  const type = res.headers.get('content-type') ?? ''
  // 地址写错时开发服务器会返回网页（404 页面），不当成 SVG
  if (type && !/svg|xml|octet-stream|text\/plain/i.test(type)) return null
  return sanitizeInkSvg(await res.text(), withBase)
}

/** 把 SVG 里引用的图片先加载好（最多等 timeout 毫秒），加载不了的不管 */
export function preloadImages(urls: string[], timeout = 4000): Promise<void> {
  if (!urls.length || typeof Image === 'undefined') return Promise.resolve()
  const all = Promise.allSettled(
    urls.map((url) => {
      const img = new Image()
      img.decoding = 'async'
      img.src = url
      return img.decode()
    })
  )
  return Promise.race([all.then(() => undefined), new Promise<void>((r) => setTimeout(r, timeout))])
}

/**
 * 复制一份放进页面用：胶带变成能点、能用键盘操作的按钮。
 * label：整页的名字（图片说明）。页面上的笔迹、文字读屏软件不读（名字就是说明），只读胶带按钮，
 * 也免得胶带下面盖着的文字被读出来
 */
export function instanceOf(src: InkSvg, label: string): SVGSVGElement {
  const svg = src.el.cloneNode(true) as SVGSVGElement
  svg.setAttribute('class', 'ink-svg')
  svg.setAttribute('focusable', 'false')
  svg.setAttribute('aria-label', label)
  // 有胶带时里面有按钮，不能整个当成一张图（那样按钮就读不到了）
  svg.setAttribute('role', src.tapes.length ? 'group' : 'img')
  for (const child of [...svg.children]) if (!child.classList.contains('ink-tapes')) child.setAttribute('aria-hidden', 'true')
  for (const g of svg.querySelectorAll('.ink-tape')) prepareTape(g)
  return svg
}

/** 胶带的外形：取它的第一个图形（导出的是一个 path） */
function prepareTape(g: Element) {
  const shape = g.querySelector('path, polygon, rect')
  for (const child of [...g.children]) child.classList.add('ink-tape__paint')
  g.setAttribute('role', 'button')
  g.setAttribute('tabindex', '0')
  g.setAttribute('aria-label', '揭开胶带')
  if (!shape) return
  const color = shape.getAttribute('fill') ?? ''
  // 揭开后留一圈淡淡的虚线边框，看得出原来贴在哪
  const ring = shape.cloneNode(false) as Element
  ring.setAttribute('class', 'ink-tape__ring')
  ring.setAttribute('fill', 'none')
  ring.setAttribute('stroke', /^#[0-9a-f]{3,8}$/i.test(color) ? color : '#c06080')
  ring.setAttribute('vector-effect', 'non-scaling-stroke')
  // 胶带一般很窄，在手机上不好点：四周多出一圈看不见的边，点在附近也算
  const hit = shape.cloneNode(false) as Element
  hit.setAttribute('class', 'ink-tape__hit')
  hit.setAttribute('fill', 'none')
  hit.setAttribute('stroke', '#000')
  hit.setAttribute('stroke-opacity', '0')
  hit.setAttribute('stroke-width', '20')
  hit.setAttribute('vector-effect', 'non-scaling-stroke')
  hit.setAttribute('pointer-events', 'stroke')
  g.append(ring, hit)
}

/** 按揭开了哪些更新一份 SVG 里的胶带 */
export function applyTapes(svg: Element | null | undefined, revealed: ReadonlySet<string>) {
  if (!svg) return
  for (const g of svg.querySelectorAll('.ink-tape')) {
    const open = revealed.has(g.getAttribute('data-id') ?? '')
    g.classList.toggle('is-revealed', open)
    g.setAttribute('aria-label', open ? '盖上胶带' : '揭开胶带')
  }
}

/** 事件发生在哪条胶带上（没有就是 null） */
export function tapeAt(target: EventTarget | null): string | null {
  const el = target instanceof Element ? target.closest('.ink-tape') : null
  return el?.getAttribute('data-id') ?? null
}
