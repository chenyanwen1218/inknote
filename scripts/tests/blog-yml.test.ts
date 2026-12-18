/*
 * 博客 yml 的小解析器：博客真实的那份笔记本 yml（scripts/tests/fixtures/sample-notebook.yml，
 * 从博客仓库原样复制过来的）要读对；再看几种边界的：没有 pages、字段缺了、注释、中文、双引号。
 * 运行：npm run test（node --test "scripts/tests/*.test.ts"）
 */
import './_setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseYml } from '../../src/lib/blog-yml.ts'

const realYml = readFileSync(new URL('./fixtures/sample-notebook.yml', import.meta.url), 'utf8')

test('博客真实的 yml：名字、介绍、封面、纸、大小、日期、示例都读对', () => {
  const y = parseYml(realYml)
  assert.equal(y.title, '示例笔记本')
  assert.equal(y.description, '演示手写笔记的样子：一页 JavaScript 闭包的学习笔记，一页作用域链的小图。这是示例，博主可以随时删掉它。')
  assert.deepEqual(y.cover, { color: '#f4b6c8', style: 'sakura' })
  assert.deepEqual(y.paper, { kind: 'lined', color: '#fdf6e6' })
  assert.equal(y.size, 'a4-portrait')
  assert.equal(y.created, '2026-12-07')
  assert.equal(y.updated, '2026-12-07')
  assert.equal(y.example, true)
})

test('博客真实的 yml：pages 两页，每一页的字段都在（中文注释不会被当成内容）', () => {
  const y = parseYml(realYml)
  assert.ok(Array.isArray(y.pages))
  assert.equal(y.pages.length, 2)
  assert.deepEqual(y.pages[0], {
    id: 'p3v8n1tc',
    width: 1000,
    height: 1414,
    json: '/ink/notebooks/sample-notebook/p3v8n1tc.json',
    svg: '/ink/notebooks/sample-notebook/p3v8n1tc.svg',
    preview: '/ink/notebooks/sample-notebook/p3v8n1tc.webp',
    thumb: '/ink/notebooks/sample-notebook/p3v8n1tc-thumb.webp',
    updated: '2026-12-07 10:30:00'
  })
  assert.equal((y.pages[1] as { id: string }).id, 'k7q2m9xa')
  // 开头那些 # 注释行没有变成字段
  assert.ok(!Object.keys(y).some((k) => k.startsWith('#')))
})

test('没有 pages：pages 是空的，别的字段照读', () => {
  const y = parseYml('title: 空的本\ncover:\n  color: "#a9d9cf"\n  style: plain\n')
  assert.equal(y.title, '空的本')
  assert.equal(y.pages, undefined)
  assert.deepEqual(y.cover, { color: '#a9d9cf', style: 'plain' })
})

test('字段缺了、值是空的：读成 null，不炸', () => {
  const y = parseYml('title:\ndescription:\nsize: wide\n')
  assert.equal(y.title, null)
  assert.equal(y.description, null)
  assert.equal(y.size, 'wide')
})

test('注释：整行的跳过，值后面的「 #」也去掉；引号里的 # 不动', () => {
  const y = parseYml('# 整行注释\ntitle: 我的本 # 这是行内注释\ncolor: "#f4b6c8" # 颜色\n')
  assert.equal(y.title, '我的本')
  assert.equal(y.color, '#f4b6c8')
})

test('中文：名字、介绍、双引号里的中文和冒号', () => {
  const y = parseYml('title: 「函数」笔记\nnote: "第一句：逗号，然后 \\"引号\\""\n')
  assert.equal(y.title, '「函数」笔记')
  assert.equal(y.note, '第一句：逗号，然后 "引号"')
})

test('双引号、单引号、转义', () => {
  const y = parseYml('a: "双引号"\nb: \'单引号\'\nc: "带\\"引号\\"和\\\\反斜杠"\nd: \'两个\'\'引号\'\n')
  assert.equal(y.a, '双引号')
  assert.equal(y.b, '单引号')
  assert.equal(y.c, '带"引号"和\\反斜杠')
  assert.equal(y.d, "两个'引号")
})

test('数字、true / false、空，别的都是字符串', () => {
  const y = parseYml('n1: 1000\nn2: -3\nn3: 1.5\nb1: true\nb2: false\ne1:\ne2: null\ne3: ~\ns: 2026-12-07\n')
  assert.equal(y.n1, 1000)
  assert.equal(y.n2, -3)
  assert.equal(y.n3, 1.5)
  assert.equal(y.b1, true)
  assert.equal(y.b2, false)
  assert.equal(y.e1, null)
  assert.equal(y.e2, null)
  assert.equal(y.e3, null)
  assert.equal(y.s, '2026-12-07')
})

test('CRLF 换行（Windows 上手动改过的文件）照样读', () => {
  const y = parseYml('title: 示例\r\npages:\r\n  - id: p1\r\n    width: 1000\r\n')
  assert.equal(y.title, '示例')
  assert.deepEqual(y.pages, [{ id: 'p1', width: 1000 }])
})

test('数组：一项是一个值、一项是一个对象、嵌套在对象里', () => {
  const y = parseYml('tags:\n  - 笔记\n  - 学习\nbooks:\n  - id: a1\n    name: 甲\n  - id: b2\n    name: 乙\n')
  assert.deepEqual(y.tags, ['笔记', '学习'])
  assert.deepEqual(y.books, [
    { id: 'a1', name: '甲' },
    { id: 'b2', name: '乙' }
  ])
})

test('缩进乱了、不认识的行：跳过，别的照读，不炸', () => {
  const y = parseYml('title: 还在\n   缩进乱了的一行\npages:\n  - id: p1\nwidth: 1000\n')
  assert.equal(y.title, '还在')
  assert.deepEqual(y.pages, [{ id: 'p1' }])
})

test('空文件、只有注释：读成空对象', () => {
  assert.deepEqual(parseYml(''), {})
  assert.deepEqual(parseYml('# 只有注释\n\n'), {})
})
