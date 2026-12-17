/*
 * 手写编辑器的样式。VitePress 打包时会把所有组件的 <style> 合进一个公共样式文件，每个访客都要下载；
 * 编辑器只有博主用，所以样式写在 editor.css 里，用 ?inline 读成文字，第一次打开编辑器时才写进 <head>。
 * 编辑器的组件里不要写 <style>；类名都以 ink- 开头。
 */
import css from './editor.css?inline'

let installed = false

export function installInkEditorStyles() {
  if (installed || typeof document === 'undefined') return
  installed = true
  const style = document.createElement('style')
  style.setAttribute('data-ink-editor-styles', '')
  style.textContent = css
  document.head.appendChild(style)
}
