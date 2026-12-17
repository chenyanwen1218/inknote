/*
 * 本机的名字 ↔ 备份仓库里的路径。
 *   笔记本 notebooks/<slug>.json
 *   页     pages/<slug>/<pageId>.json
 *   图片   images/<名字>.<扩展名>        （本机 src 是 /ink/images/<名字>.<扩展名>）
 *   背景图 backgrounds/<名字>.<扩展名>   （本机 src 是 local:<名字>）
 * 名字不合规定的（手动改过数据等）换成合规的写法，免得备份出不去；恢复时按仓库里的文件名还原。
 */
import { INK_IMAGES } from '../ink/types'

export const MANIFEST_PATH = 'manifest.json'
export const NOTEBOOKS_DIR = 'notebooks'
export const PAGES_DIR = 'pages'
export const IMAGES_DIR = 'images'
export const BACKGROUNDS_DIR = 'backgrounds'

/** 笔记本、页的名字：小写字母、数字、短横线（和 store/types.ts 里 slug 的约定一致） */
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
/** 图片、背景图的文件名 */
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/
const EXT_RE = /^[a-z0-9]{1,8}$/

/** 把不合规定的名字改成合规的；改不了（空）返回 null */
export function safeSlug(raw: string): string | null {
  if (SLUG_RE.test(raw)) return raw
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return SLUG_RE.test(s) ? s : null
}

export function safeExt(raw: string): string | null {
  const e = raw.toLowerCase().replace(/^\./, '')
  return EXT_RE.test(e) ? e : null
}

export function notebookPath(slug: string): string {
  return `${NOTEBOOKS_DIR}/${slug}.json`
}

export function pagePath(slug: string, pageId: string): string {
  return `${PAGES_DIR}/${slug}/${pageId}.json`
}

/** 图片的本机地址 /ink/images/<名字>.<扩展名> → 仓库里的路径；名字不合规定返回 null */
export function imagePath(src: string): { path: string; name: string; ext: string } | null {
  if (!src.startsWith(`${INK_IMAGES}/`)) return null
  const file = src.slice(INK_IMAGES.length + 1)
  const dot = file.lastIndexOf('.')
  if (dot <= 0) return null
  const name = file.slice(0, dot)
  const ext = safeExt(file.slice(dot + 1))
  if (!ext || !NAME_RE.test(name)) return null
  return { path: `${IMAGES_DIR}/${name}.${ext}`, name, ext }
}

/** 背景图的本机地址 local:<名字> → 仓库里的路径 */
export function backgroundPath(src: string, ext: string): { path: string; name: string; ext: string } | null {
  if (!src.startsWith('local:')) return null
  const name = src.slice('local:'.length)
  const e = safeExt(ext)
  if (!e || !NAME_RE.test(name)) return null
  return { path: `${BACKGROUNDS_DIR}/${name}.${e}`, name, ext: e }
}

/** 仓库里的路径 → 本机的地址。恢复时用；不是认识的文件返回 null */
export function repoPathToSrc(path: string): { kind: 'image' | 'background'; src: string; name: string; ext: string } | null {
  const m = /^(images|backgrounds)\/([^/]+)\.([a-z0-9]{1,8})$/.exec(path)
  if (!m) return null
  const [, dir, name, ext] = m
  if (!NAME_RE.test(name)) return null
  return dir === IMAGES_DIR
    ? { kind: 'image', src: `${INK_IMAGES}/${name}.${ext}`, name, ext }
    : { kind: 'background', src: `local:${name}`, name, ext }
}
