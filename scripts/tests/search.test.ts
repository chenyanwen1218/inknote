/*
 * 找一页 / 找一本里只是「算」的那部分（src/lib/search.ts）的测试：
 * 查询的解析（页码、日期的各种写法、文字）、对一页的匹配（文字框、页签网址、大小写）、
 * 书架的过滤和排序、快速跳页的输入。不碰 IndexedDB，也不用浏览器。
 * 运行：npm test
 */
import { src } from './_setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const lib = await import(src('lib/search'))

// 2026-12-17 15:30（本地时间）
const NOW = new Date(2026, 11, 17, 15, 30).getTime()

/* ---------------- 查询的解析 ---------------- */

test('空输入、只有空白：不用搜', () => {
  assert.equal(lib.parsePageQuery(''), null)
  assert.equal(lib.parsePageQuery('   '), null)
  assert.equal(lib.parsePageQuery('　'), null)
})

test('页码：12、第12页、第 12 页、全角１２页 都当成第 12 页', () => {
  for (const q of ['12', '第12页', '第 12 页', '１２', '第１２页']) {
    const parsed = lib.parsePageQuery(q, NOW)
    assert.equal(parsed.pageNumber, 12, q)
  }
  // 「第12页」只按页码找，不搜文字
  const only = lib.parsePageQuery('第12页', NOW)
  assert.equal(only.text, '')
  assert.equal(lib.isPageNumberQuery(only), true)
  // 纯数字既当页码也当文字
  const both = lib.parsePageQuery('12', NOW)
  assert.equal(both.text, '12')
  assert.equal(lib.isPageNumberQuery(both), false)
})

test('日期：2026-12 是那个月，2026-12-07 是那天，12-07 是今年的那天', () => {
  const month = lib.parsePageQuery('2026-12', NOW)
  assert.equal(month.date.from, new Date(2026, 11, 1).getTime())
  assert.equal(month.date.to, new Date(2027, 0, 1).getTime())

  const day = lib.parsePageQuery('2026-12-07', NOW)
  assert.equal(day.date.from, new Date(2026, 11, 7).getTime())
  assert.equal(day.date.to, new Date(2026, 11, 8).getTime())

  // 不写年就是今年；/ 也认
  const md = lib.parsePageQuery('12-07', NOW)
  assert.equal(md.date.from, new Date(2026, 11, 7).getTime())
  const slash = lib.parsePageQuery('2026/12/07', NOW)
  assert.equal(slash.date.from, new Date(2026, 11, 7).getTime())

  // 看不懂的日期不算日期，当文字搜
  for (const q of ['2026-13', '2026-12-40', '13-40', '2-30']) {
    const parsed = lib.parsePageQuery(q, NOW)
    assert.equal(parsed.date, null, q)
    assert.equal(parsed.text, q, q)
  }
})

test('日期：今天、昨天、前天，按现在算', () => {
  const today = lib.parsePageQuery('今天', NOW)
  assert.equal(today.date.from, new Date(2026, 11, 17).getTime())
  assert.equal(today.date.to, new Date(2026, 11, 18).getTime())
  const yesterday = lib.parsePageQuery('昨天', NOW)
  assert.equal(yesterday.date.from, new Date(2026, 11, 16).getTime())
  assert.equal(yesterday.date.to, new Date(2026, 11, 17).getTime())
  const before = lib.parsePageQuery('前天', NOW)
  assert.equal(before.date.from, new Date(2026, 11, 15).getTime())
})

/* ---------------- 对一页的匹配 ---------------- */

const doc = (items: unknown[], links?: unknown[]) => ({
  version: 1,
  width: 1000,
  height: 1414,
  paper: { kind: 'blank', color: '#ffffff' },
  items,
  ...(links ? { links } : {})
})
const text = (t: string) => ({ type: 'text', id: 't1', x: 0, y: 0, width: 100, text: t, color: '#000000', fontSize: 20 })
const page = (d: unknown, updated = NOW) => ({ doc: d, updated })

test('文字框里的字：命中的那一行当片段，大小写一样认', () => {
  const p = page(doc([text('第一行无关\n闭包 Closure 很重要')]))
  const hit = lib.matchPage(lib.parsePageQuery('closure', NOW), p, 5)
  assert.ok(hit)
  assert.deepEqual(hit.snippets, ['闭包 Closure 很重要'])
  assert.deepEqual(hit.reasons, ['text'])
  // 中文也行
  assert.ok(lib.matchPage(lib.parsePageQuery('闭包', NOW), p, 5))
  // 没写的字找不到
  assert.equal(lib.matchPage(lib.parsePageQuery('柯里化', NOW), p, 5), null)
})

test('页签的网址也搜得到（inknote 的页签没有 label，只有网址）', () => {
  const p = page(doc([], [{ x: 0, y: 0, width: 10, height: 10, url: 'https://example.com/notes' }]))
  const hit = lib.matchPage(lib.parsePageQuery('example.com', NOW), p, 2)
  assert.ok(hit)
  assert.deepEqual(hit.snippets, ['https://example.com/notes'])
})

test('手写的笔迹不搜：只有 stroke 的页按文字找不到', () => {
  const stroke = { type: 'stroke', id: 's1', points: [0, 0, 1, 1, 2, 2], color: '#000000', size: 2 }
  const p = page(doc([stroke]))
  assert.equal(lib.matchPage(lib.parsePageQuery('随便', NOW), p, 1), null)
  // 但按页码找得到
  const hit = lib.matchPage(lib.parsePageQuery('第1页', NOW), p, 1)
  assert.deepEqual(hit.reasons, ['number'])
  assert.deepEqual(hit.snippets, [])
})

test('日期：按页的 updated 对，含开头不含结尾', () => {
  const parsed = lib.parsePageQuery('2026-12-07', NOW)
  assert.ok(lib.matchPage(parsed, page(doc([]), new Date(2026, 11, 7, 0, 0).getTime()), 1))
  assert.ok(lib.matchPage(parsed, page(doc([]), new Date(2026, 11, 7, 23, 59).getTime()), 1))
  assert.equal(lib.matchPage(parsed, page(doc([]), new Date(2026, 11, 8, 0, 0).getTime()), 1), null)
})

test('纯数字：页码和文字框里的数字都找', () => {
  const list = [
    { id: 'a', ...page(doc([])) },
    { id: 'b', ...page(doc([text('总共 12 道题')])) },
    { id: 'c', ...page(doc([])) }
  ]
  const numbers = { a: 1, b: 2, c: 12 }
  const hits = lib.searchPages(list, lib.parsePageQuery('12', NOW), numbers)
  // 第 2 页是文字命中，第 12 页是页码命中，按页码排
  assert.deepEqual(
    hits.map((h: { page: { id: string } }) => h.page.id),
    ['b', 'c']
  )
  assert.deepEqual(hits[0].match.reasons, ['text'])
  assert.deepEqual(hits[0].match.snippets, ['总共 12 道题'])
  assert.deepEqual(hits[1].match.reasons, ['number'])
})

test('searchPages：页码照 numbers 里的来，不在里面的页跳过', () => {
  const list = [
    { id: 'x', ...page(doc([text('闭包')])) },
    { id: 'gone', ...page(doc([text('闭包')])) }
  ]
  const hits = lib.searchPages(list, lib.parsePageQuery('闭包', NOW), { x: 3 })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].page.id, 'x')
})

/* ---------------- 书架：过滤、排序 ---------------- */

const books = [
  { title: 'JS 笔记', description: '闭包和原型链', slug: 'js-notes', created: 1, updated: 30 },
  { title: '读书笔记', description: '正在读的书', slug: '20261217', created: 2, updated: 20 },
  { title: '英语单词', description: undefined, slug: 'english', created: 3, updated: 40 }
]

test('过滤：名字、介绍、网址名都找，大小写一样认；空输入原样还回去', () => {
  assert.equal(lib.filterNotebooks(books, '').length, 3)
  assert.equal(lib.filterNotebooks(books, '   ').length, 3)
  assert.deepEqual(
    lib.filterNotebooks(books, 'js').map((b: { slug: string }) => b.slug),
    ['js-notes']
  )
  assert.deepEqual(
    lib.filterNotebooks(books, '闭包').map((b: { slug: string }) => b.slug),
    ['js-notes']
  )
  assert.deepEqual(
    lib.filterNotebooks(books, '2026').map((b: { slug: string }) => b.slug),
    ['20261217']
  )
  assert.equal(lib.filterNotebooks(books, '没有的东西').length, 0)
  // 不会把原来的列表改了
  const copy = lib.filterNotebooks(books, '')
  assert.notEqual(copy, books)
})

test('排序：最近更新（新的在前）、名字（中文按读音）', () => {
  assert.deepEqual(
    lib.sortNotebooks(books, 'updated').map((b: { slug: string }) => b.slug),
    ['english', 'js-notes', '20261217']
  )
  // 中文名字按读音排（读 dú < 英 yīng），英文字母排在汉字后面（ICU 的中文排序就这样）
  assert.deepEqual(
    lib.sortNotebooks(books, 'title').map((b: { title: string }) => b.title),
    ['读书笔记', '英语单词', 'JS 笔记']
  )
  // 原来的顺序不动
  assert.deepEqual(
    books.map((b) => b.slug),
    ['js-notes', '20261217', 'english']
  )
})

/* ---------------- 快速跳页 ---------------- */

test('跳到第几页：全角、第N页、超出范围', () => {
  assert.equal(lib.parseJumpInput('3', 10), 3)
  assert.equal(lib.parseJumpInput('１２', 20), 12)
  assert.equal(lib.parseJumpInput('第3页', 10), 3)
  assert.equal(lib.parseJumpInput('3页', 10), 3)
  assert.equal(lib.parseJumpInput('0', 10), 0)
  assert.equal(lib.parseJumpInput('11', 10), 0)
  assert.equal(lib.parseJumpInput('abc', 10), 0)
  assert.equal(lib.parseJumpInput('', 10), 0)
  assert.equal(lib.parseJumpInput('3-5', 10), 0)
})
