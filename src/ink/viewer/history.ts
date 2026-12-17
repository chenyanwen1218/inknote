/*
 * 全屏看手写、全屏画手写时按手机的返回键（iPad 上从左边缘往右滑也是）：只关掉全屏，不离开这一页。
 * 打开时在浏览历史里加一条（地址不变）；用别的办法关掉（Esc、点叉、「完成」）时把这一条退掉，浏览历史和打开前一样。
 *
 * 博客里的版本还要告诉 VitePress「不用重新加载这一页」，这个项目里没有 VitePress，那部分去掉了；
 * 第二个参数（原来的 router）留着不读，搬过来的代码不用改调用。
 */
const MARK = 'inknoteFullscreen'
let openCount = 0
let guarded = false

type HistoryState = Record<string, unknown> | null

/** 关掉之后又按「前进」，回到了打开时加的那一条：不重新打开，再退回去 */
function guardForward() {
  if (guarded) return
  guarded = true
  window.addEventListener('popstate', (e) => {
    if (!openCount && (e.state as HistoryState)?.[MARK]) history.back()
  })
}

/**
 * 打开全屏时调用：按返回键时调用 close。
 * 返回一个函数，用别的办法关掉时调用它：默认把加的那一条历史退掉；
 * 传 false 只解除监听、不动历史（例如页面正在跳走，这时不能再退一步）
 */
export function bindBackButton(close: () => void, _router?: unknown): (goBack?: boolean) => void {
  guardForward()
  let pushed = false
  try {
    const scrollPosition = window.scrollY
    const state = history.state as HistoryState
    // 记下滚动位置，退回时停在这里；写作台那样用 hash 换页面的历史，state 是 null，保持 null
    if (state !== null) history.replaceState({ ...state, scrollPosition }, '')
    history.pushState({ [MARK]: true, scrollPosition }, '')
    pushed = true
  } catch {}
  openCount++
  let released = false
  function release() {
    if (released) return
    released = true
    openCount--
    window.removeEventListener('popstate', onPop)
  }
  // 按了返回：加的那一条已经退掉了，只关全屏
  function onPop() {
    pushed = false
    release()
    close()
  }
  window.addEventListener('popstate', onPop)
  return (goBack = true) => {
    release()
    if (goBack && pushed && (history.state as HistoryState)?.[MARK]) history.back()
    pushed = false
  }
}
