/*
 * 「滚到屏幕附近了」整个页面共用一个 IntersectionObserver。
 * 以前每页、每张缩略图各建一个，一本 100 页的笔记本一打开就有两百个观察器；
 * 现在整个页面只有两个（缩略图一个、页的远近一个），页再多也不会变多。
 * 只在浏览器里用。
 */

type Callback = () => void

/** 做一个「进到附近就叫一声」的观察：叫过一次就不再观察，返回取消的函数 */
function makeNear(rootMargin: string) {
  const callbacks = new WeakMap<Element, Callback>()
  let observer: IntersectionObserver | null = null
  return function whenNear(el: Element, cb: Callback): () => void {
    if (typeof IntersectionObserver === 'undefined') {
      cb()
      return () => {}
    }
    callbacks.set(el, cb)
    if (!observer) {
      observer = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue
            const fn = callbacks.get(e.target)
            if (!fn) continue
            callbacks.delete(e.target)
            observer?.unobserve(e.target)
            fn()
          }
        },
        { rootMargin }
      )
    }
    observer.observe(el)
    return () => {
      callbacks.delete(el)
      observer?.unobserve(el)
    }
  }
}

/** 缩略图滚到离屏幕 300 像素以内：开始画这一张 */
export const whenThumbNear = makeNear('300px 0px')

/* ---------- 离远了收起来 ---------- */

const farCallbacks = new WeakMap<Element, (near: boolean) => void>()
let farObserver: IntersectionObserver | null = null

/**
 * 一直观察一个元素：离屏幕 2400 像素以内调 cb(true)，比这更远调 cb(false)。
 * 画好的页滚远以后把 SVG 和位图收掉（100 页都一直留着很占内存），滚回来再画。
 * 没有 IntersectionObserver 的浏览器什么都不做（一直留着）。返回取消的函数
 */
export function watchFar(el: Element, cb: (near: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {}
  farCallbacks.set(el, cb)
  if (!farObserver) {
    farObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) farCallbacks.get(e.target)?.(e.isIntersecting)
      },
      { rootMargin: '2400px 0px' }
    )
  }
  farObserver.observe(el)
  return () => {
    farCallbacks.delete(el)
    farObserver?.unobserve(el)
  }
}
