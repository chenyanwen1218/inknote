/*
 * 访客看的页面上能点的区域（PDF 里的页签、目录）：算它们放在页面上的位置（百分比），
 * 触屏上太小的页签把能点的地方撑大到 44×44，但不盖到旁边那块的中心。
 * 只放不碰界面的小函数，Node 里也能测。
 */

export interface ViewerLink {
  x: number
  y: number
  width: number
  height: number
  page?: string
  url?: string
  label?: string
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** 触屏上能点的地方最小多大（CSS 像素） */
export const MIN_HIT = 44

export function validBox(r: Box): boolean {
  return [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0
}

/** 页面单位的方框 → 占页面的百分比（left、top、width、height，CSS 用） */
export function percentBox(r: Box, pageW: number, pageH: number): { left: string; top: string; width: string; height: string } {
  const p = (v: number, total: number) => `${Math.round((v / total) * 1e5) / 1e3}%`
  return { left: p(r.x, pageW), top: p(r.y, pageH), width: p(r.width, pageW), height: p(r.height, pageH) }
}

/**
 * 把太小的方框往四周撑大到 min × min（页面单位；调用的人按页面现在显示多大把 44 像素换算过来）。
 * 撑的时候不盖住别的方框的中心：哪边碰到了，那边就只撑到两块之间的一半。也不撑出页面
 */
export function expandHitBoxes(boxes: readonly Box[], min: number, pageW: number, pageH: number): Box[] {
  return boxes.map((b, i) => {
    const dx = Math.max(0, (min - b.width) / 2)
    const dy = Math.max(0, (min - b.height) / 2)
    if (!dx && !dy) return { ...b }
    let left = b.x - dx
    let right = b.x + b.width + dx
    let top = b.y - dy
    let bottom = b.y + b.height + dy
    boxes.forEach((o, j) => {
      if (j === i) return
      const cx = o.x + o.width / 2
      const cy = o.y + o.height / 2
      if (cx < left || cx > right || cy < top || cy > bottom) return
      // 中心被盖住了：从离它最近的那边退回来，停在自己的边和它的边中间（自己原来的大小不缩）
      const gaps = [
        { side: 'left', d: b.x - cx },
        { side: 'right', d: cx - (b.x + b.width) },
        { side: 'top', d: b.y - cy },
        { side: 'bottom', d: cy - (b.y + b.height) }
      ].filter((g) => g.d > 0)
      if (!gaps.length) return // 中心在自己里面（两块叠着），撑不撑都一样
      gaps.sort((a, c) => c.d - a.d)
      const side = gaps[0].side
      if (side === 'left') left = Math.max(left, Math.min(b.x, (b.x + o.x + o.width) / 2))
      else if (side === 'right') right = Math.min(right, Math.max(b.x + b.width, (b.x + b.width + o.x) / 2))
      else if (side === 'top') top = Math.max(top, Math.min(b.y, (b.y + o.y + o.height) / 2))
      else bottom = Math.min(bottom, Math.max(b.y + b.height, (b.y + b.height + o.y) / 2))
    })
    left = Math.max(0, left)
    top = Math.max(0, top)
    right = Math.min(pageW, right)
    bottom = Math.min(pageH, bottom)
    return { x: left, y: top, width: Math.max(b.width, right - left), height: Math.max(b.height, bottom - top) }
  })
}

/** 页面上 (px, py)（页面单位）点中了哪一块；叠着的后面的算数。没有返回 -1 */
export function hitBoxIndex(boxes: readonly Box[], px: number, py: number): number {
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i]
    if (px >= b.x && px <= b.x + b.width && py >= b.y && py <= b.y + b.height) return i
  }
  return -1
}

/** 能读出来的名字 */
export function linkLabel(l: Pick<ViewerLink, 'label'>): string {
  const s = typeof l.label === 'string' ? l.label.trim() : ''
  return s || '打开链接'
}

/** 网址只认 http、https */
export function safeLinkUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined
  const s = url.trim()
  return /^https?:\/\/[^\s]+$/i.test(s) ? s : undefined
}
