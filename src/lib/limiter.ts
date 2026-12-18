/*
 * 限制同时做几件事：画一页（整页位图 + SVG + 缩略图）比较费，快速滚动时一次画太多页会把 iPad 卡住。
 * 排队等空位，做完一件再放下一件。只在本机页面里用
 */

export type Limit = <T>(job: () => Promise<T>) => Promise<T>

/** 同时最多 max 件，多的排队。limit(做事) 返回一个「做完了」的 Promise，结果、出错都原样带回 */
export function createLimiter(max: number): Limit {
  let active = 0
  const waiting: (() => void)[] = []
  return async function limit<T>(job: () => Promise<T>): Promise<T> {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve))
    active++
    try {
      return await job()
    } finally {
      active--
      waiting.shift()?.()
    }
  }
}
