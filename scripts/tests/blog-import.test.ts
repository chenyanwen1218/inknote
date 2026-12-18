/*
 * 从博客搬笔记本的逻辑。不连真的 GitHub：把 globalThis.fetch 换成假的，回复博客仓库形状的东西
 * （yml 用 fixtures/sample-notebook.yml，博客仓库里的原样）；本机的 store 在 Node 里是内存的那一份
 * （store/db.ts 不支持 IndexedDB 时自动改用内存），每个测试前清空。
 * 运行：npm run test（node --test "scripts/tests/*.test.ts"）
 */
import './_setup.ts'
import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const { store }: typeof import('../../src/store/db.ts') = await import('../../src/store/db.ts')
const lib: typeof import('../../src/lib/blog-import.ts') = await import('../../src/lib/blog-import.ts')
const { BlogImportError } = lib

const realYml = readFileSync(new URL('./fixtures/sample-notebook.yml', import.meta.url), 'utf8')

/* ---------- 假的 fetch ---------- */

interface Call {
  url: string
  signal?: AbortSignal | null
}
const realFetch = globalThis.fetch
let calls: Call[] = []

function fakeFetch(handler: (call: Call) => Response | Promise<Response>) {
  calls = []
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const call: Call = { url: String(input), signal: init.signal }
    calls.push(call)
    // 真的 fetch 在 signal 已经取消时直接抛 AbortError
    if (init.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    return handler(call)
  }) as typeof fetch
}
afterEach(() => {
  globalThis.fetch = realFetch
  // Node 里没有 localStorage，来源记录记到哪了都不影响下一个测试
})

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const text = (status: number, body: string, headers: Record<string, string> = {}) => new Response(body, { status, headers })

/* ---------- 博客里那样的东西 ---------- */

const NB_YML_URL = 'https://raw.githubusercontent.com/chenyanwen1218/ymy/main/docs/data/notebooks/sample-notebook.yml'
const LIST_URL = 'https://api.github.com/repos/chenyanwen1218/ymy/contents/docs/data/notebooks'
const rawUrl = (path: string) => `https://raw.githubusercontent.com/chenyanwen1218/ymy/main/docs/public${path}`

const stroke = { type: 'stroke', id: 's1', pen: 'fountain', color: '#402334', size: 4, points: [10, 10, 0.5, 20, 20, 0.6, 30, 30, 0.7] }
const pageDoc = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  width: 1000,
  height: 1414,
  paper: { kind: 'grid', color: '#ffffff' },
  items: [stroke],
  ...extra
})

/** 博客那本示例笔记本：yml 一页一页都在，两页的 JSON 也在 */
function serveBlog(overrides: Record<string, () => Response> = {}) {
  fakeFetch((c) => {
    for (const [url, make] of Object.entries(overrides)) if (c.url === url) return make()
    if (c.url === LIST_URL) return json(200, [{ name: 'sample-notebook.yml', type: 'file' }])
    if (c.url === NB_YML_URL) return text(200, realYml)
    if (c.url === rawUrl('/ink/notebooks/sample-notebook/p3v8n1tc.json')) return json(200, pageDoc())
    if (c.url === rawUrl('/ink/notebooks/sample-notebook/k7q2m9xa.json')) return json(200, pageDoc())
    return text(404, 'Not Found')
  })
}

async function rejects(p: Promise<unknown>, code: string, pattern?: RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof BlogImportError, `应该是 BlogImportError，实际是 ${e}`)
    assert.equal((e as InstanceType<typeof BlogImportError>).code, code, (e as Error).message)
    if (pattern) assert.match((e as Error).message, pattern)
    return true
  })
}

beforeEach(async () => {
  await store.restore({ notebooks: [], pages: [], images: [], backgrounds: [] })
})

/* ---------- yml → 笔记本信息 ---------- */

test('真实 yml → 笔记本信息：名字、介绍、封面、纸、大小、日期、示例、两页都对', () => {
  const info = lib.notebookFromYml('sample-notebook', realYml)
  assert.equal(info.slug, 'sample-notebook')
  assert.equal(info.title, '示例笔记本')
  assert.equal(info.cover.color, '#f4b6c8')
  assert.equal(info.cover.style, 'sakura')
  assert.equal(info.paper.kind, 'lined')
  assert.equal(info.paper.color, '#fdf6e6')
  assert.equal(info.size, 'a4-portrait')
  assert.equal(info.created, new Date(2026, 11, 7).getTime())
  assert.equal(info.example, true)
  assert.equal(info.pages.length, 2)
  assert.deepEqual(info.pages[0], {
    id: 'p3v8n1tc',
    json: '/ink/notebooks/sample-notebook/p3v8n1tc.json',
    updated: new Date(2026, 11, 7, 10, 30, 0).getTime()
  })
})

test('yml 缺字段、写错：名字用网址名，颜色、花纹、纸、大小都用默认的；没有 pages 就是 0 页', () => {
  const info = lib.notebookFromYml('my-notes', 'cover:\n  color: 红的\n  style: 星星\npaper:\n  kind: 方格\nsize: 巨大\n', 12345)
  assert.equal(info.title, 'my-notes')
  assert.equal(info.cover.color, '#f4b6c8')
  assert.equal(info.cover.style, 'plain')
  assert.equal(info.paper.kind, 'grid')
  assert.equal(info.size, 'a4-portrait')
  assert.equal(info.created, 12345)
  assert.equal(info.example, false)
  assert.deepEqual(info.pages, [])
})

test('pages 里怪的东西：id 不对的跳过，json 不认 /ink/ 以外的地址（按规矩拼）', () => {
  const yml = 'title: t\npages:\n  - id: p1\n    json: https://evil.example.com/偷.json\n  - id: 有中文的id\n  - id: p2\n'
  const info = lib.notebookFromYml('demo', yml)
  assert.deepEqual(info.pages.map((p) => p.id), ['p1', 'p2'])
  assert.equal(info.pages[0].json, '/ink/notebooks/demo/p1.json')
})

test('parseBlogTime：两种写法；看不懂是 0', () => {
  assert.equal(lib.parseBlogTime('2026-12-07'), new Date(2026, 11, 7).getTime())
  assert.equal(lib.parseBlogTime('2026-12-07 10:30:00'), new Date(2026, 11, 7, 10, 30, 0).getTime())
  assert.equal(lib.parseBlogTime(''), 0)
  assert.equal(lib.parseBlogTime('昨天'), 0)
})

/* ---------- 背景图、链接、来源记录 ---------- */

test('stripBackground：有背景图就去掉、颜色保持原样、返回 true；没有返回 false', () => {
  const doc = { version: 1 as const, width: 1000, height: 1414, paper: { kind: 'blank' as const, color: '#fdf6e3', image: 'local:p1-abc' }, items: [] }
  assert.equal(lib.stripBackground(doc), true)
  assert.equal(doc.paper.image, undefined)
  assert.equal(doc.paper.color, '#fdf6e3')
  assert.equal(lib.stripBackground(doc), false)
})

test('remapPageLinks：页 id 换了，指向旧 id 的链接一起改；网址链接不动', () => {
  const doc = {
    version: 1 as const,
    width: 1000,
    height: 1414,
    paper: { kind: 'blank' as const, color: '#ffffff' },
    items: [],
    links: [
      { x: 0, y: 0, width: 10, height: 10, page: 'old1' },
      { x: 0, y: 0, width: 10, height: 10, page: 'kept' },
      { x: 0, y: 0, width: 10, height: 10, url: 'https://example.com' }
    ]
  }
  lib.remapPageLinks(doc, new Map([['old1', 'new9']]))
  assert.deepEqual(doc.links.map((l) => l.page ?? l.url), ['new9', 'kept', 'https://example.com'])
})

test('来源记录：搬过的时间记下来、读得回来；没搬过是 0；记不进去也不炸', () => {
  const mem = new Map<string, string>()
  const fake = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }
  assert.equal(lib.importedAt('demo', fake), 0)
  lib.markImported('demo', 1765000000000, fake)
  assert.equal(mem.get('inknote:imported:demo'), '1765000000000')
  assert.equal(lib.importedAt('demo', fake), 1765000000000)
  // 不让存的浏览器：当作没搬过，不炸
  const broken = {
    getItem: () => {
      throw new Error('不让读')
    },
    setItem: () => {
      throw new Error('不让写')
    }
  }
  assert.equal(lib.importedAt('demo', broken), 0)
  lib.markImported('demo', 1, broken)
})

test('againTitle：名字后面加「（再来一份）」，太长的截掉一点再接，不重复加', () => {
  assert.equal(lib.againTitle('示例笔记本'), '示例笔记本（再来一份）')
  assert.equal(lib.againTitle('一'.repeat(40)).length, 40)
  assert.ok(lib.againTitle('一'.repeat(40)).endsWith('（再来一份）'))
  assert.equal(lib.againTitle('甲（再来一份）'), '甲（再来一份）')
})

/* ---------- 列目录、读 yml ---------- */

test('listBlogSlugs：从 GitHub 的目录接口列 .yml 的文件，别的文件、不像网址名的跳过', async () => {
  fakeFetch(() =>
    json(200, [
      { name: 'sample-notebook.yml', type: 'file' },
      { name: 'js-notes.yml', type: 'file' },
      { name: 'README.md', type: 'file' },
      { name: '奇怪 名字.yml', type: 'file' },
      { name: 'sub.yml', type: 'dir' }
    ])
  )
  assert.deepEqual(await lib.listBlogSlugs(), ['sample-notebook', 'js-notes'])
  assert.equal(calls[0].url, LIST_URL)
})

test('listBlogSlugs：限流 → 中文「过几分钟再试」；断网 → 「连不上 GitHub」', async () => {
  fakeFetch(() => json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' }))
  await rejects(lib.listBlogSlugs(), 'rate_limited', /限流/)
  fakeFetch(() => {
    throw new TypeError('Failed to fetch')
  })
  await rejects(lib.listBlogSlugs(), 'network', /连不上 GitHub/)
})

test('fetchBlogNotebook：读博客的 yml；没有这本 → 中文提示检查网址名；网址名格式不对不发请求', async () => {
  serveBlog()
  const info = await lib.fetchBlogNotebook('sample-notebook')
  assert.equal(info.title, '示例笔记本')
  assert.equal(calls[0].url, NB_YML_URL)

  await rejects(lib.fetchBlogNotebook('nope-book'), 'not_found', /没有叫「nope-book」的笔记本/)
  const before = calls.length
  await rejects(lib.fetchBlogNotebook('有中文'), 'bad', /网址名/)
  assert.equal(calls.length, before, '格式不对的网址名不发请求')
})

test('fetchBlogDoc：读一页、检查过再给；不是手写数据 → 中文错误', async () => {
  fakeFetch(() => json(200, pageDoc({ items: [stroke, { type: 'stroke', id: '坏的' }] })))
  const doc = await lib.fetchBlogDoc('/ink/notebooks/sample-notebook/p3v8n1tc.json')
  assert.equal(doc.items.length, 1, '认不出来的东西被去掉了')

  fakeFetch(() => json(200, { hello: '不是手写' }))
  await assert.rejects(lib.fetchBlogDoc('/ink/notebooks/x/y.json'), /不是能打开的手写文件/)
})

/* ---------- 搬过来 ---------- */

test('搬一本：名字、封面、纸、创建日期照搬，两页都存进来，进度一页一页报', async () => {
  serveBlog()
  const info = await lib.fetchBlogNotebook('sample-notebook')
  const seen: number[] = []
  const outcome = await lib.importBlogNotebooks([info], { existing: [], onProgress: (p) => seen.push(p.page) })

  assert.deepEqual({ notebooks: outcome.notebooks, pages: outcome.pages, backgroundless: outcome.backgroundless, cancelled: outcome.cancelled, issues: outcome.issues }, {
    notebooks: 1,
    pages: 2,
    backgroundless: 0,
    cancelled: false,
    issues: []
  })
  assert.deepEqual(seen, [1, 2])

  const [nb] = await store.listNotebooks()
  assert.equal(nb.title, '示例笔记本')
  assert.equal(nb.slug, 'sample-notebook')
  assert.equal(nb.cover.style, 'sakura')
  assert.equal(nb.paper.kind, 'lined')
  assert.equal(nb.created, new Date(2026, 11, 7).getTime(), '创建日期照搬博客的')
  assert.equal(nb.example, true)

  const pages = await store.listPages(nb.id)
  assert.deepEqual(pages.map((p) => p.id), ['p3v8n1tc', 'k7q2m9xa'], '页 id 照搬博客的')
  assert.equal(pages[0].doc.items.length, 1)
  assert.equal(pages[0].updated, new Date(2026, 11, 7, 10, 30, 0).getTime())
})

test('搬一本：页 id 和本机撞了就换新 id，指向旧 id 的链接一起改；不撞的照旧', async () => {
  serveBlog({
    [rawUrl('/ink/notebooks/sample-notebook/p3v8n1tc.json')]: () =>
      json(200, pageDoc({ links: [{ x: 0, y: 0, width: 50, height: 50, page: 'k7q2m9xa' }] }))
  })
  // 本机已经有一页用了 p3v8n1tc 这个 id
  const other = await store.createNotebook({ title: '本机原来的', slug: 'local-old' })
  await store.savePage({ id: 'p3v8n1tc', notebookId: other.id, doc: { version: 1, width: 1000, height: 1414, paper: { kind: 'blank', color: '#fffefe' }, items: [] }, updated: 1 })

  const info = await lib.fetchBlogNotebook('sample-notebook')
  const outcome = await lib.importBlogNotebooks([info], { existing: [] })
  assert.equal(outcome.pages, 2)

  const mine = (await store.listNotebooks()).find((n) => n.slug === 'sample-notebook')!
  const pages = await store.listPages(mine.id)
  assert.equal(pages.length, 2)
  assert.notEqual(pages[0].id, 'p3v8n1tc', '撞了的页换了新 id')
  assert.equal(pages[1].id, 'k7q2m9xa', '没撞的照旧')
  assert.equal(pages[0].doc.links?.[0].page, 'k7q2m9xa', '跳到另一页的链接还对得上')

  // 本机原来那页没被动
  assert.equal((await store.getPage('p3v8n1tc'))!.notebookId, other.id)
})

test('搬一本：导入 PDF 的背景图去掉、纸的颜色留着，结果里数出来几页', async () => {
  serveBlog({
    [rawUrl('/ink/notebooks/sample-notebook/p3v8n1tc.json')]: () => json(200, pageDoc({ paper: { kind: 'blank', color: '#fdf6e3', image: 'local:p1-abc' } }))
  })
  const info = await lib.fetchBlogNotebook('sample-notebook')
  const outcome = await lib.importBlogNotebooks([info], { existing: [] })
  assert.equal(outcome.backgroundless, 1)
  const mine = (await store.listNotebooks()).find((n) => n.slug === 'sample-notebook')!
  const [first] = await store.listPages(mine.id)
  assert.equal(first.doc.paper.image, undefined)
  assert.equal(first.doc.paper.color, '#fdf6e3')
})

test('搬一本：一页读不出来不耽误别的页，第几页、为什么记在 issues 里', async () => {
  serveBlog({
    [rawUrl('/ink/notebooks/sample-notebook/p3v8n1tc.json')]: () => text(404, 'Not Found')
  })
  const info = await lib.fetchBlogNotebook('sample-notebook')
  const outcome = await lib.importBlogNotebooks([info], { existing: [] })
  assert.equal(outcome.notebooks, 1)
  assert.equal(outcome.pages, 1, '另一页照常搬完')
  assert.equal(outcome.issues.length, 1)
  assert.equal(outcome.issues[0].page, 1)
  assert.match(outcome.issues[0].reason, /没有这个文件/)
  const mine = (await store.listNotebooks()).find((n) => n.slug === 'sample-notebook')!
  assert.deepEqual((await store.listPages(mine.id)).map((p) => p.id), ['k7q2m9xa'])
})

test('搬一本：页里插的图片从博客仓库下载、存进本机；下载失败页照存、issues 里说一声', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  const imageItem = { type: 'image', id: 'img1', src: '/ink/images/abc123.png', x: 10, y: 10, width: 100, height: 80 }
  serveBlog({
    [rawUrl('/ink/notebooks/sample-notebook/p3v8n1tc.json')]: () => json(200, pageDoc({ items: [stroke, imageItem] })),
    [rawUrl('/ink/images/abc123.png')]: () => new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }),
    [rawUrl('/ink/notebooks/sample-notebook/k7q2m9xa.json')]: () =>
      json(200, pageDoc({ items: [{ ...imageItem, id: 'img2', src: '/ink/images/missing.png' }] }))
  })
  const info = await lib.fetchBlogNotebook('sample-notebook')
  const outcome = await lib.importBlogNotebooks([info], { existing: [] })

  assert.equal(outcome.pages, 2)
  const blob = await store.getImage('/ink/images/abc123.png')
  assert.ok(blob, '图片存进本机了')
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [...png])
  assert.equal(outcome.issues.length, 1, '第二页的图片没搬成，说一声')
  assert.equal(outcome.issues[0].page, 2)
  assert.match(outcome.issues[0].reason, /图片没搬过来/)
})

test('已经搬过的再搬一份：名字后面加「（再来一份）」，网址名自动错开', async () => {
  serveBlog()
  const info = await lib.fetchBlogNotebook('sample-notebook')
  await lib.importBlogNotebooks([info], { existing: [] })
  // 第二次：本机已经有同网址名的了
  const outcome = await lib.importBlogNotebooks([info], { existing: await store.listNotebooks() })
  assert.equal(outcome.pages, 2)
  const titles = (await store.listNotebooks()).map((n) => n.title).sort()
  assert.deepEqual(titles, ['示例笔记本', '示例笔记本（再来一份）'])
  const slugs = (await store.listNotebooks()).map((n) => n.slug).sort()
  assert.deepEqual(slugs, ['sample-notebook', 'sample-notebook-2'])
})

test('取消：停下来，已经搬好的留在 created 里，这一本不算「搬过了」', async () => {
  serveBlog()
  const info = await lib.fetchBlogNotebook('sample-notebook')
  const c = new AbortController()
  c.abort()
  const outcome = await lib.importBlogNotebooks([info], { signal: c.signal, existing: [] })
  assert.equal(outcome.cancelled, true)
  assert.equal(outcome.notebooks, 0)
  assert.equal(outcome.created.length, 0)
  assert.equal((await store.listNotebooks()).length, 0)
})

test('取消（搬到一半）：第一页已经存下，笔记本在 created 里，让用户决定留不留', async () => {
  serveBlog()
  const info = await lib.fetchBlogNotebook('sample-notebook')
  const c = new AbortController()
  const outcome = await lib.importBlogNotebooks([info], {
    signal: c.signal,
    existing: [],
    onProgress: (p) => {
      if (p.page === 2) c.abort()
    }
  })
  assert.equal(outcome.cancelled, true)
  assert.equal(outcome.created.length, 1)
  assert.equal(outcome.pages, 1, '第一页已经存下')
  assert.equal((await store.listPages(outcome.created[0].id)).length, 1)
})
