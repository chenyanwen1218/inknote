/*
 * 笔记本里只是「算」的那部分（src/lib/notebook.ts、src/lib/example.ts）的测试：
 * 网址名、日期、导入 PDF 时排页和链接的对应、背景图去重、示例笔记本的内容。
 * 不碰 IndexedDB，也不用浏览器。
 * 运行：npm test
 */
import { src } from './_setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const lib = await import(src('lib/notebook'))
const { examplePages } = await import(src('lib/example'))

type ImportedPdfPage = import('../../src/ink/pdf/import.ts').ImportedPdfPage

const pdfPage = (index: number, key: string, links: ImportedPdfPage['links'] = []): ImportedPdfPage => ({
  index,
  width: 1000,
  height: 1414,
  background: new Blob([new Uint8Array([index])], { type: 'image/webp' }),
  backgroundExt: 'webp',
  backgroundKey: key,
  backgroundWidth: 1400,
  backgroundHeight: 1980,
  color: '#fffdfb',
  links
})

/* ---------------- 网址名 ---------------- */

test('网址名：英文名字转得出来，中文名字用日期，重了加 -2', () => {
  assert.equal(lib.slugFromTitle('JS Notes', Date.UTC(2026, 11, 17)), 'js-notes')
  assert.equal(lib.slugFromTitle('  Hello,  World! ', 0), 'hello-world')
  // 中文名字转不出字母数字，用建的日期（本地时间）
  const t = new Date(2026, 11, 17, 10, 0).getTime()
  assert.equal(lib.slugFromTitle('读书笔记', t), '20261217')
  assert.equal(lib.slugFromTitle('', t), '20261217')
  // 转出来的都能当网址名用
  for (const title of ['JS Notes', '读书笔记', '---', 'A'.repeat(80)]) assert.match(lib.slugFromTitle(title, t), /^[a-z0-9]+(?:-[a-z0-9]+)*$/)

  assert.equal(lib.uniqueSlug('books', new Set()), 'books')
  assert.equal(lib.uniqueSlug('books', new Set(['books'])), 'books-2')
  assert.equal(lib.uniqueSlug('books', new Set(['books', 'books-2'])), 'books-3')
})

test('网址名不对时给人看的说明', () => {
  const taken = new Set(['books'])
  assert.equal(lib.slugProblem('js-notes', taken), '')
  assert.equal(lib.slugProblem('', taken), '写一个网址名吧。')
  assert.match(lib.slugProblem('中文名', taken), /只能用小写字母/)
  assert.match(lib.slugProblem('books', taken), /已经有一本/)
  // 改自己的信息时，自己的网址名不算重复
  assert.equal(lib.slugProblem('books', taken, 'books'), '')
})

/* ---------------- 日期 ---------------- */

test('日期：今天、昨天、今年、更早，写法不一样', () => {
  const now = new Date(2026, 11, 17, 15, 30).getTime()
  assert.equal(lib.showDate(new Date(2026, 11, 17, 9, 5).getTime(), now), '今天 09:05')
  assert.equal(lib.showDate(new Date(2026, 11, 16, 23, 59).getTime(), now), '昨天 23:59')
  assert.equal(lib.showDate(new Date(2026, 10, 1, 8, 0).getTime(), now), '11月1日')
  assert.equal(lib.showDate(new Date(2025, 0, 2, 8, 0).getTime(), now), '2025年1月2日')
  assert.equal(lib.showDate(0, now), '')
})

/* ---------------- 封面、纸、页面大小的选择 ---------------- */

test('封面的颜色和花纹、纸、页面大小：默认值都在选项里', () => {
  assert.ok(lib.COVER_COLORS.some((c) => c.value === lib.DEFAULT_NOTEBOOK.cover.color))
  assert.ok(lib.COVER_STYLES.some((s) => s.value === lib.DEFAULT_NOTEBOOK.cover.style))
  assert.ok(lib.PAPER_KINDS.some((p) => p.value === lib.DEFAULT_NOTEBOOK.paper.kind))
  assert.ok(lib.PAPER_COLORS.some((p) => p.value === lib.DEFAULT_NOTEBOOK.paper.color))
  assert.ok(lib.PAGE_SIZE_OPTIONS.some((s) => s.value === lib.DEFAULT_NOTEBOOK.size))
  // 颜色都是 #rrggbb
  for (const c of [...lib.COVER_COLORS, ...lib.PAPER_COLORS]) assert.match(c.value, /^#[0-9a-f]{6}$/)
  assert.equal(lib.TITLE_MAX, 40)
  assert.equal(lib.PDF_MAX_PAGES, 200)
  assert.equal(lib.PDF_MAX_BYTES, 60 * 1024 * 1024)
})

test('新建笔记本的表单：网址名一开始就不和别的重复', () => {
  const t = new Date(2026, 11, 17, 10, 0).getTime()
  const form = lib.emptyNotebookForm(new Set(['20261217']), t)
  assert.equal(form.slug, '20261217-2')
  assert.equal(form.title, '')
  assert.deepEqual(form.cover, lib.DEFAULT_NOTEBOOK.cover)
  assert.notEqual(form.cover, lib.DEFAULT_NOTEBOOK.cover)
})

/* ---------------- 导入 PDF ---------------- */

test('导入前的文件检查：空的、太大的、不是 PDF 的都说清楚', () => {
  assert.equal(lib.pdfFileProblem({ name: 'a.pdf', size: 100, type: 'application/pdf' }), '')
  assert.match(lib.pdfFileProblem({ name: 'a.pdf', size: 0, type: 'application/pdf' }), /空/)
  assert.match(lib.pdfFileProblem({ name: 'a.pdf', size: 61 * 1024 * 1024, type: 'application/pdf' }), /60 MB/)
  assert.match(lib.pdfFileProblem({ name: 'a.png', size: 100, type: 'image/png' }), /不是 PDF/)
})

test('导出的文件名：去掉不能用的字，什么都不剩时叫「手写笔记.pdf」', () => {
  assert.equal(lib.pdfFileName('JS 笔记'), 'JS 笔记.pdf')
  assert.equal(lib.pdfFileName('a/b:c*d?'), 'a b c d.pdf')
  assert.equal(lib.pdfFileName('   '), '手写笔记.pdf')
})

test('导入 PDF：每一页变成一页新的页，背景写成 local:<名字>，页签指向对应新页的 id', () => {
  const pages = [
    pdfPage(0, 'aaaa', [{ x: 10, y: 20, width: 30, height: 40, toIndex: 1 }]),
    pdfPage(1, 'bbbb', [
      { x: 1, y: 2, width: 3, height: 4, toIndex: 0 },
      { x: 5, y: 6, width: 7, height: 8, url: 'https://example.com/a' },
      // 指向 PDF 里没有的那一页：丢掉
      { x: 9, y: 9, width: 9, height: 9, toIndex: 9 }
    ]),
    // 和第 1 页内容一样（背景图名字相同）
    pdfPage(2, 'aaaa')
  ]
  const plan = lib.planImport('nb-1', pages, { now: 1000 })
  assert.equal(plan.pages.length, 3)
  assert.equal(new Set(plan.pages.map((p: { id: string }) => p.id)).size, 3)
  assert.deepEqual(plan.pages.map((p: { notebookId: string }) => p.notebookId), ['nb-1', 'nb-1', 'nb-1'])
  assert.deepEqual(plan.pages.map((p: { updated: number }) => p.updated), [1000, 1000, 1000])

  const [first, second, third] = plan.pages
  assert.equal(first.doc.paper.image, 'local:aaaa')
  assert.equal(first.doc.paper.color, '#fffdfb')
  assert.equal(first.doc.paper.kind, 'blank')
  assert.equal(first.doc.width, 1000)
  assert.equal(first.doc.height, 1414)
  // 页签：PDF 的第 1 页 → 新页的 id
  assert.deepEqual(first.doc.links, [{ x: 10, y: 20, width: 30, height: 40, page: second.id }])
  assert.deepEqual(second.doc.links, [
    { x: 1, y: 2, width: 3, height: 4, page: first.id },
    { x: 5, y: 6, width: 7, height: 8, url: 'https://example.com/a' }
  ])
  // 没有页签的页不写 links
  assert.equal(third.doc.links, undefined)

  // 背景图去重：内容相同的只留一张
  assert.deepEqual(plan.backgrounds.map((b: { key: string }) => b.key), ['aaaa', 'bbbb'])
})

test('导入 PDF：新的页 id 不和这本里已有的重复（一直撞车也不会转圈）', () => {
  // newId 每次都给出一个已经用过的名字：这时候要自己另起一个，不能卡死
  const plan = lib.planImport('nb-1', [pdfPage(0, 'aaaa'), pdfPage(1, 'bbbb')], { taken: ['same'], newId: () => 'same' })
  const ids = plan.pages.map((p: { id: string }) => p.id)
  assert.equal(ids.length, 2)
  assert.equal(new Set(ids).size, 2)
  assert.ok(!ids.includes('same'))
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9]{7}$/)
})

test('导入 PDF：页的 id 都在这本里才留，网址只认 http、https', () => {
  const ids = ['p1', 'p2']
  assert.deepEqual(lib.mapLinks([{ x: 1, y: 1, width: 1, height: 1, toIndex: 1 }], ids), [{ x: 1, y: 1, width: 1, height: 1, page: 'p2' }])
  assert.deepEqual(lib.mapLinks([{ x: 1, y: 1, width: 1, height: 1, toIndex: 5 }], ids), [])
  assert.deepEqual(lib.mapLinks([{ x: 1, y: 1, width: 1, height: 1, url: 'https://a.com' }], ids), [{ x: 1, y: 1, width: 1, height: 1, url: 'https://a.com' }])
  assert.deepEqual(lib.backgroundSrc('abc123'), 'local:abc123')
})

/* ---------------- 新页、示例笔记本 ---------------- */

test('新页按笔记本的纸和大小建', () => {
  const doc = lib.newPageDoc({ paper: { kind: 'lined', color: '#fdf6e3' }, size: 'a4-landscape' })
  assert.equal(doc.width, 1414)
  assert.equal(doc.height, 1000)
  assert.deepEqual(doc.paper, { kind: 'lined', color: '#fdf6e3' })
  assert.deepEqual(doc.items, [])
  assert.equal(lib.isBlankPage(doc), true)
  assert.equal(lib.isBlankPage({ ...doc, paper: { ...doc.paper, image: 'local:aaaa' } }), false)
})

test('示例笔记本：两页，一页康奈尔纸带文字框和胶带，一页空白', () => {
  const pages = examplePages('nb-1', 1000)
  assert.equal(pages.length, 2)
  assert.deepEqual(pages.map((p: { id: string }) => p.id), ['example-1', 'example-2'])
  assert.ok(pages.every((p: { notebookId: string }) => p.notebookId === 'nb-1'))

  const [first, second] = pages
  assert.equal(first.doc.paper.kind, 'cornell')
  const texts = first.doc.items.filter((it: { type: string }) => it.type === 'text')
  const tapes = first.doc.items.filter((it: { type: string }) => it.type === 'tape')
  assert.equal(texts.length, 2)
  assert.equal(tapes.length, 1)
  // 胶带正好盖在「答案」那一行上（胶带的宽是绕中线往两边各一半）
  const answer = texts.find((t: { id: string }) => t.id === 'answer')
  const tape = tapes[0]
  const tapeTop = Math.min(tape.y1, tape.y2) - tape.width / 2
  const tapeBottom = Math.max(tape.y1, tape.y2) + tape.width / 2
  const textBottom = answer.y + answer.fontSize * 1.4
  assert.ok(tapeTop <= answer.y && tapeBottom >= textBottom, `胶带（${tapeTop} ~ ${tapeBottom}）要盖住文字（${answer.y} ~ ${textBottom}）`)
  assert.ok(tape.x1 < answer.x && tape.x2 > answer.x + answer.width - 20)

  assert.equal(second.doc.paper.kind, 'blank')
  assert.deepEqual(second.doc.items, [])
})
