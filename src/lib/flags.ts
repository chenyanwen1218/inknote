/**
 * 画板是不是开着。开着的时候，应用里会动的东西（以后有的话）先停下来，把 iPad 的算力留给写字。
 * 和博客里的 useUi.inkEditing 是一个意思，只是搬到了新项目里。
 */
import { ref } from 'vue'

export const inkEditing = ref(false)

/** 系统开了「减少动态效果」 */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}
