/*
 * 测试的准备工作，每个测试文件第一行先引入它。
 * 项目里的代码按 Vite 的习惯写 import（'./types'、'@/store/db' 都不带 .ts），Node 自己找不到，
 * 这里加一个解析钩子：@/ 换成 src/，找不到时补上 .ts 再试（带 ?case=1 之类参数的也认）。
 * 所以测试文件里可以用 src('store/db') 引入项目的模块，也可以直接静态引入（scripts/tests 自己的文件都写了 .ts）。
 */
import { registerHooks } from 'node:module'

const SRC = new URL('../../src/', import.meta.url).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    const spec = specifier.startsWith('@/') ? SRC + specifier.slice(2) : specifier
    try {
      return nextResolve(spec, context)
    } catch (err) {
      if (/^(file:|\.{1,2}\/)/.test(spec) && !/\.[cm]?[jt]s($|\?)/.test(spec)) {
        const [path, query] = spec.split('?')
        return nextResolve(path + '.ts' + (query ? `?${query}` : ''), context)
      }
      throw err
    }
  }
})

/** 项目里的文件（file:// 地址），例如 await import(src('store/db'))；每个场景换个 ?case= 就能拿到新的一份模块 */
export const src = (name: string) => new URL(`${name}.ts`, SRC).href
