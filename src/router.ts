/*
 * 很小的 hash 路由，不用装路由库。三个页面：
 *   #/            书架（所有笔记本）
 *   #/n/<名字>    一本笔记本
 *   #/settings    设置（外观、新建笔记本的默认值、自动保存、备份、导出 PDF、本机数据）
 * 画板是盖在页面上面的全屏层，不是一个地址。
 * 用 hash 而不是路径：放到 GitHub Pages 这种只会发静态文件的地方，刷新页面不会 404。
 */
import { ref } from 'vue'

export type Route = { name: 'shelf' } | { name: 'settings' } | { name: 'notebook'; slug: string }

function parse(hash: string): Route {
  if (hash === '#/settings' || hash === '#/settings/') return { name: 'settings' }
  const m = /^#\/n\/([a-z0-9][a-z0-9-]{0,63})$/.exec(hash)
  return m ? { name: 'notebook', slug: m[1] } : { name: 'shelf' }
}

export const route = ref<Route>(typeof location === 'undefined' ? { name: 'shelf' } : parse(location.hash))

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    const next = parse(location.hash)
    // 和现在一样就不换（每次按返回键都会走到这里，换掉的话页面会重新画一遍）
    const cur = route.value
    if (next.name === cur.name && (next.name !== 'notebook' || cur.name === 'notebook' && next.slug === cur.slug)) return
    route.value = next
  })
}

export function go(to: Route): void {
  const hash = to.name === 'shelf' ? '#/' : to.name === 'settings' ? '#/settings' : `#/n/${to.slug}`
  if (location.hash !== hash) location.hash = hash
  route.value = to
}

/** 回书架：回到来时的那条历史，没有就换成书架 */
export function back(): void {
  if (history.length > 1) history.back()
  else go({ name: 'shelf' })
}
