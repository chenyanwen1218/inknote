/*
 * 导出 PDF 选页的那部分（src/lib/export-pick.ts）的测试：
 * 范围写法的解析（3-7、3,5,8、中文逗号、倒着的范围、写错了的提示）、默认全选、
 * 记住上次的选择、新加的页默认不选、大小粗算、只选写过的页，
 * 外加页签链接只留指向选中页的（ink/pdf/pdf-writer.ts 的 planPdfPages）。
 * 不碰 IndexedDB，也不用浏览器。运行：npm test
 */
import { src } from './_setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const lib = await import(src('lib/export-pick'))
const { planPdfPages } = await import(src('ink/pdf/pdf-writer'))

/* ---------------- 范围写法 ---------------- */

test('范围写法：3-7 是一段，3,5,8 是几页，混着写也认', () => {
  assert.deepEqual(lib.parsePickInput('3-7', 10).pages, [3, 4, 5, 6, 7])
  assert.deepEqual(lib.parsePickInput('3,5,8', 10).pages, [3, 5, 8])
  assert.deepEqual(lib.parsePickInput('1-2, 8, 10', 10).pages, [1, 2, 8, 10])
  assert.equal(lib.parsePickInput('3-7', 10).error, '')
})

test('范围写法：中文逗号、顿号、空格都当分隔，全角数字也认', () => {
  assert.deepEqual(lib.parsePickInput('3，5、8', 10).pages, [3, 5, 8])
  assert.deepEqual(lib.parsePickInput('3 5 8', 10).pages, [3, 5, 8])
  assert.deepEqual(lib.parsePickInput('  3 - 5 、 7  ', 10).pages, [3, 4, 5, 7])
  assert.deepEqual(lib.parsePickInput('３－５', 10).pages, [3, 4, 5])
  assert.deepEqual(lib.parsePickInput('3—5', 10).pages, [3, 4, 5])
})

test('范围写法：倒着的 7-3 当成 3-7，重复写只算一页，按从小到大排', () => {
  assert.deepEqual(lib.parsePickInput('7-3', 10).pages, [3, 4, 5, 6, 7])
  assert.deepEqual(lib.parsePickInput('9, 3-5, 4', 10).pages, [3, 4, 5, 9])
  assert.deepEqual(lib.parsePickInput('5-5', 10).pages, [5])
})

test('范围写法：空的不算错，就是什么都没选', () => {
  assert.deepEqual(lib.parsePickInput('', 10), { pages: [], error: '' })
  assert.deepEqual(lib.parsePickInput('   ， ', 10), { pages: [], error: '' })
})

test('范围写法：超出范围、写着玩的给一句中文提示', () => {
  const over = lib.parsePickInput('5-12', 10)
  assert.deepEqual(over.pages, [])
  assert.match(over.error, /这本只有 10 页/)
  assert.match(lib.parsePickInput('11', 10).error, /超出了/)
  assert.match(lib.parsePickInput('0-3', 10).error, /从 1 开始/)
  assert.match(lib.parsePickInput('0', 10).error, /从 1 开始/)
  assert.match(lib.parsePickInput('abc', 10).error, /看不懂/)
  assert.match(lib.parsePickInput('3-x', 10).error, /看不懂/)
  assert.match(lib.parsePickInput('3--', 10).error, /看不懂/)
  // 只有一页的本
  assert.deepEqual(lib.parsePickInput('1', 1).pages, [1])
  assert.match(lib.parsePickInput('2', 1).error, /这本只有 1 页/)
})

/* ---------------- 一开始勾哪些 ---------------- */

const IDS = ['p1', 'p2', 'p3', 'p4']

test('第一次打开（没存过）：默认全选，没有「新页」', () => {
  const { picked, fresh } = lib.initialPick(IDS, null)
  assert.deepEqual([...picked].sort(), IDS)
  assert.deepEqual(fresh, [])
})

test('再打开：还是上次勾的那几页', () => {
  const saved = { seen: IDS, picked: ['p2', 'p4'] }
  const { picked, fresh } = lib.initialPick(IDS, saved)
  assert.deepEqual([...picked].sort(), ['p2', 'p4'])
  assert.deepEqual(fresh, [])
})

test('新加的页默认不选，能数出没选上的新页（删掉的页自动不在）', () => {
  // 上次打开时是 p1 p2 p3，只勾了 p1；后来加了 p5、p6，p2 删了
  const saved = { seen: ['p1', 'p2', 'p3'], picked: ['p1', 'p2'] }
  const { picked, fresh } = lib.initialPick(['p1', 'p3', 'p5', 'p6'], saved)
  assert.deepEqual([...picked], ['p1'])
  assert.deepEqual(fresh, ['p5', 'p6'])
})

/* ---------------- 记住上次的选择（localStorage） ---------------- */

function fakeStorage(init: Record<string, string> = {}) {
  const map = new Map(Object.entries(init))
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v)
  }
}

test('上次的选择存在 inknote:export-pick:<笔记本 id>，读得回来', () => {
  const storage = fakeStorage()
  lib.saveExportPick('nb-1', { seen: IDS, picked: ['p1', 'p3'] }, storage)
  assert.ok(storage.map.has('inknote:export-pick:nb-1'))
  assert.deepEqual(lib.loadExportPick('nb-1', storage), { seen: IDS, picked: ['p1', 'p3'] })
  // 别的笔记本互不影响
  assert.equal(lib.loadExportPick('nb-2', storage), null)
})

test('存的坏了、localStorage 不让用：都当成没存过，不报错', () => {
  assert.equal(lib.loadExportPick('nb-1', fakeStorage({ 'inknote:export-pick:nb-1': '不是 json' })), null)
  assert.equal(lib.loadExportPick('nb-1', fakeStorage({ 'inknote:export-pick:nb-1': '{"seen": 3}' })), null)
  const broken = {
    getItem: () => {
      throw new Error('不让读')
    },
    setItem: () => {
      throw new Error('不让写')
    }
  }
  assert.equal(lib.loadExportPick('nb-1', broken), null)
  assert.doesNotThrow(() => lib.saveExportPick('nb-1', { seen: IDS, picked: [] }, broken))
  // 字符串里混进别的东西：只留字符串
  const odd = fakeStorage({ 'inknote:export-pick:nb-1': '{"seen":["p1",3],"picked":["p2",null]}' })
  assert.deepEqual(lib.loadExportPick('nb-1', odd), { seen: ['p1'], picked: ['p2'] })
})

/* ---------------- 只选写的、大小粗算 ---------------- */

test('只选写的：有笔迹、文字这些才算，只有背景图（导入 PDF）的不算', () => {
  assert.equal(lib.isWrittenPage({ items: [] }), false)
  assert.equal(lib.isWrittenPage({ items: [{ id: 's1', type: 'stroke' }] as never }), true)
})

test('大小粗算：一页约 0.4 MB', () => {
  assert.equal(lib.ESTIMATE_MB_PER_PAGE, 0.4)
  assert.equal(lib.estimateExportMb(0), 0)
  assert.equal(lib.estimateExportMb(10), 4)
  assert.ok(Math.abs(lib.estimateExportMb(3) - 1.2) < 1e-9)
})

/* ---------------- 页签链接只留指向选中页的 ---------------- */

test('导出时跳过一页：指向它的页签丢掉，指向留下的页的页签改成新的页码', () => {
  const doc = { width: 1000, height: 1414 }
  const box = { x: 100, y: 100, width: 200, height: 60 }
  const pages = [
    {
      id: 'a',
      doc: {
        ...doc,
        // 第 1 页上两个页签：一个跳第 2 页，一个跳第 3 页；还有一个网址
        links: [
          { ...box, page: 'b' },
          { ...box, y: 300, page: 'c' },
          { ...box, y: 500, url: 'https://example.com/' }
        ]
      }
    },
    { id: 'b', doc: { ...doc } },
    { id: 'c', doc: { ...doc, links: [{ ...box, page: 'a' }] } }
  ]

  // 全导：链接都在，页码 0、2、0
  const all = planPdfPages(pages)
  assert.deepEqual(all[0].links.map((l: { page?: number; url?: string }) => l.page ?? l.url), [1, 2, 'https://example.com/'])
  assert.deepEqual(all[2].links.map((l: { page?: number }) => l.page), [0])

  // 只导第 1、3 页（第 2 页没选）：跳第 2 页的页签丢掉，跳第 3 页的换成新页码 1，网址照旧
  const some = planPdfPages([pages[0], pages[2]])
  assert.deepEqual(some[0].links.map((l: { page?: number; url?: string }) => l.page ?? l.url), [1, 'https://example.com/'])
  assert.deepEqual(some[1].links.map((l: { page?: number }) => l.page), [0])
})
