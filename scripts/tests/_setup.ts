/*
 * 测试的准备工作，每个测试文件第一行先引入它。
 * 项目里的代码按 Vite 的习惯写 import（'./types' 不带 .ts），Node 自己找不到，
 * 这里加一个解析钩子：找不到时补上 .ts 再试。所以测试文件里要用 await import() 引入 src/sync 的模块
 * （scripts/tests 自己的文件可以直接静态引入，它们都写了 .ts）。
 */
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      if (/^\.{1,2}\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier)) return nextResolve(specifier + '.ts', context)
      throw err
    }
  }
})
