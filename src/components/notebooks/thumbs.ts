/*
 * 页面的小缩略图：页面目录和画板里的页面列表都用它。
 * 一页只画一次（按页 id + 最后修改时间缓存），最多两张同时画（lib/limiter.ts），iPad 上不会一次开很多画布。
 */
import type { InkDoc } from '@/ink/types'
import { pageThumb } from '@/lib/page-assets'
import { createLimiter } from '@/lib/limiter'
import type { PageRecord } from '@/store/types'
import { resolveImage } from '@/store/state'

const cache = new Map<string, string>()
const pending = new Map<string, Promise<string>>()
/** 同时最多画两张（一张一张画太慢，100 页的目录要等很久；全放开又会卡） */
const limit = createLimiter(2)

export function thumbKey(page: Pick<PageRecord, 'id' | 'updated'>): string {
  return `${page.id}:${page.updated}`
}

/** 这一页的缩略图（blob: 地址），画好之前返回 '' */
export function cachedThumb(page: Pick<PageRecord, 'id' | 'updated'>): string {
  return cache.get(thumbKey(page)) ?? ''
}

/** 把已经画好的缩略图放进来（页面那一整页画出来时顺手存着，目录里就不用再画一次） */
export function keepThumb(page: Pick<PageRecord, 'id' | 'updated'>, url: string): void {
  cache.set(thumbKey(page), url)
}

/** 画这一页的缩略图，返回 blob: 地址 */
export function loadThumb(page: PageRecord): Promise<string> {
  const key = thumbKey(page)
  const hit = cache.get(key)
  if (hit) return Promise.resolve(hit)
  const running = pending.get(key)
  if (running) return running
  const job = limit(async () => {
    const again = cache.get(key)
    if (again) return again
    const blob = await pageThumb(page.doc as InkDoc, resolveImage)
    const url = URL.createObjectURL(blob)
    cache.set(key, url)
    return url
  })
  pending.set(key, job)
  return job.finally(() => pending.delete(key))
}

/** 删掉一页、整本换掉以后：收回它的缩略图 */
export function forgetThumb(id: string): void {
  for (const [key, url] of cache) {
    if (key.startsWith(`${id}:`)) {
      URL.revokeObjectURL(url)
      cache.delete(key)
    }
  }
}

export function clearThumbs(): void {
  for (const url of cache.values()) URL.revokeObjectURL(url)
  cache.clear()
}
