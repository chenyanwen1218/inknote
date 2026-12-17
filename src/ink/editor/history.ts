/*
 * 撤销、重做。存的是整页（InkDoc）在每一步之前的样子；
 * InkDoc 和里面的每样东西改的时候都是换成新对象，所以每一步只多存一个数组，很省内存。
 * 换一页（pageKey 变了）时由编辑器调 reset() 清空。
 */
import { reactive } from 'vue'
import type { InkDoc } from '../types'

/** 最多能撤销多少步 */
export const HISTORY_LIMIT = 200

export function createHistory(limit = HISTORY_LIMIT) {
  const past: InkDoc[] = []
  const future: InkDoc[] = []
  const state = reactive({ canUndo: false, canRedo: false })
  const sync = () => {
    state.canUndo = past.length > 0
    state.canRedo = future.length > 0
  }
  return {
    state,
    /** 做了新的一步：prev 是做之前的样子 */
    push(prev: InkDoc) {
      past.push(prev)
      if (past.length > limit) past.shift()
      future.length = 0
      sync()
    },
    /** 撤销：返回要回到的样子，没有可撤销的返回 null */
    undo(current: InkDoc): InkDoc | null {
      const d = past.pop()
      if (!d) return null
      future.push(current)
      sync()
      return d
    },
    redo(current: InkDoc): InkDoc | null {
      const d = future.pop()
      if (!d) return null
      past.push(current)
      sync()
      return d
    },
    reset() {
      past.length = 0
      future.length = 0
      sync()
    }
  }
}

export type InkHistory = ReturnType<typeof createHistory>
