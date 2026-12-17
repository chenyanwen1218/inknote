/*
 * 页面上能点的区域（InkDoc.links，导入 PDF 时从页签、目录里来的）：
 * 手指点一下跳过去。这里只放不碰界面的小函数，Node 里也能测。
 */
import type { InkLink } from '../types'

/** 点一下最长多久（毫秒） */
export const TAP_MS = 320
/** 手指挪了不超过这么多（CSS 像素）还算点一下 */
export const TAP_SLOP = 8

/** 按下到抬起：挪得不远、时间不长、没被系统打断，才算「点了一下」 */
export function isTap(dist: number, ms: number, cancelled = false): boolean {
  return !cancelled && dist <= TAP_SLOP && ms < TAP_MS
}

/** 发给宿主的：跳到哪一页，或者打开哪个网址（两个只有一个） */
export interface LinkTarget {
  page?: string
  url?: string
}

/** 网址只认 http、https；别的（javascript: 之类）当成没有 */
export function safeUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined
  const s = url.trim()
  return /^https?:\/\/[^\s]+$/i.test(s) ? s : undefined
}

/** 一块区域要发出去的东西；什么都没有（或者网址不安全）返回 null */
export function linkTarget(l: Pick<InkLink, 'page' | 'url'>): LinkTarget | null {
  if (typeof l.page === 'string' && l.page) return { page: l.page }
  const url = safeUrl(l.url)
  return url ? { url } : null
}

/**
 * 页面上 (px, py) 点中了哪一块（页面单位）。tol：四周多算一点（手指不准）。
 * 叠在一起的，后面的（在上面的）算数。没点中返回 -1
 */
export function linkIndexAt(links: readonly InkLink[] | undefined, px: number, py: number, tol = 0): number {
  if (!links?.length) return -1
  // 先找正好点在里面的，找不到才算上 tol（旁边那块挨得很近时，不抢正好点中的那块）
  for (const pad of tol > 0 ? [0, tol] : [0]) {
    for (let i = links.length - 1; i >= 0; i--) {
      const l = links[i]
      if (!validRect(l)) continue
      if (px >= l.x - pad && px <= l.x + l.width + pad && py >= l.y - pad && py <= l.y + l.height + pad) return i
    }
  }
  return -1
}

export function validRect(r: { x: number; y: number; width: number; height: number }): boolean {
  return [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0
}
