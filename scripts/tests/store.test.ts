/*
 * 本机存储（src/store/db.ts）的测试：笔记本、页、图片的增删改，页的顺序，图片清理，
 * 一页 / 选多页的复制、移动、删除，以及 IndexedDB 用不了时的退路（隐私模式、空间满了、iOS 断开连接）。
 * Node 里没有 IndexedDB，用 fake-browser.ts 里的假实现。
 * 运行：npm test
 */
import { src } from './_setup.ts'
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createFakeIndexedDB, type FakeIdbOptions } from './fake-browser.ts'

type Db = typeof import('../../src/store/db.ts')
type InkDoc = import('../../src/ink/types.ts').InkDoc
type PageRecord = import('../../src/store/types.ts').PageRecord

const g = globalThis as any
let n = 0
/** db.ts 里记着打开的数据库和内存里的那一份，每个场景换个地址引入，拿到新的一份 */
const freshStore = (): Promise<Db> => import(src('store/db') + `?case=${++n}`)

const doc = (extra: Partial<InkDoc> = {}): InkDoc => ({
  version: 1,
  width: 1000,
  height: 1414,
  paper: { kind: 'grid', color: '#ffffff' },
  items: [],
  ...extra
})

const page = (id: string, notebookId: string, d: InkDoc = doc()): PageRecord => ({ id, notebookId, doc: d, updated: Date.now() })

const bytes = async (b: Blob | null) => (b ? [...new Uint8Array(await b.arrayBuffer())] : null)

afterEach(() => {
  delete g.indexedDB
})

/* ---------------- 笔记本 ---------------- */

test('没有 IndexedDB：存进内存，照常能用，状态是「只放在内存里」', async () => {
  const { store, storageMode } = await freshStore()
  const modes: string[] = []
  const { onStorageModeChange } = await import(src('store/db') + `?case=${n}`)
  onStorageModeChange((m: string) => modes.push(m))

  const nb = await store.createNotebook({ title: 'JS 笔记' })
  assert.equal(storageMode(), 'memory')
  assert.equal(await store.listNotebooks().then((l) => l.length), 1)
  assert.equal(nb.slug, 'js')
  assert.deepEqual(nb.cover, { color: '#f4b6c8', style: 'plain' })
  assert.deepEqual(nb.paper, { kind: 'grid', color: '#ffffff' })
  assert.equal(nb.size, 'a4-portrait')
  assert.deepEqual(nb.pageOrder, [])
  // 写页、读页、改页都还在内存里
  await store.savePage(page('p1', nb.id))
  assert.equal((await store.getPage('p1'))?.notebookId, nb.id)
  assert.deepEqual((await store.getNotebook(nb.id))?.pageOrder, ['p1'])
  assert.ok(modes.includes('memory'))
})

test('IndexedDB：新建、列出、改信息、删除', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store, storageMode } = await freshStore()

  const a = await store.createNotebook({ title: '读书笔记', slug: 'books' })
  const b = await store.createNotebook({ title: 'JS 笔记', slug: 'books' })
  assert.equal(storageMode(), 'idb')
  // 网址名重了自动加 -2
  assert.equal(a.slug, 'books')
  assert.equal(b.slug, 'books-2')

  const list = await store.listNotebooks()
  assert.deepEqual(
    list.map((x) => x.title).sort(),
    ['JS 笔记', '读书笔记'].sort()
  )

  const updated = await store.updateNotebook(a.id, { title: '读书笔记（改）', description: '一点介绍', cover: { color: '#bcd9ad', style: 'dots' } })
  assert.equal(updated.title, '读书笔记（改）')
  assert.equal(updated.description, '一点介绍')
  assert.deepEqual(updated.cover, { color: '#bcd9ad', style: 'dots' })
  // 编号、网址名、建的时间不会被改掉
  assert.equal(updated.id, a.id)
  assert.equal(updated.slug, 'books')
  assert.equal(updated.created, a.created)

  await store.deleteNotebook(b.id)
  assert.equal(await store.getNotebook(b.id), null)
  assert.deepEqual((await store.listNotebooks()).map((x) => x.id), [a.id])
})

test('中文名字起不出网址名时用日期，网址名不对的换成起出来的', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const nb = await store.createNotebook({ title: '读书笔记', slug: '中文名' })
  assert.match(nb.slug, /^\d{8}(-\d+)?$/)
})

/* ---------------- 页 ---------------- */

test('页：存一页排到最后，顺序按 pageOrder，重排、删页', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })

  await store.savePage(page('p1', nb.id))
  await store.savePage(page('p2', nb.id))
  await store.savePage(page('p3', nb.id))
  assert.deepEqual((await store.getNotebook(nb.id))?.pageOrder, ['p1', 'p2', 'p3'])
  assert.deepEqual((await store.listPages(nb.id)).map((p) => p.id), ['p1', 'p2', 'p3'])

  // 同一页再存一次：顺序里不会出现两次
  await store.savePage(page('p2', nb.id, doc({ items: [{ type: 'stroke', id: 's1', pen: 'fountain', color: '#000000', size: 4, points: [1, 2, 0.5] }] })))
  assert.deepEqual((await store.getNotebook(nb.id))?.pageOrder, ['p1', 'p2', 'p3'])
  assert.equal((await store.getPage('p2'))?.doc.items.length, 1)

  // 存一页会把笔记本的「更新于」带上去
  const before = (await store.getNotebook(nb.id))!.updated
  await new Promise((r) => setTimeout(r, 2))
  await store.savePage(page('p1', nb.id))
  assert.ok((await store.getNotebook(nb.id))!.updated >= before)

  await store.reorderPages(nb.id, ['p3', 'p1', 'p2'])
  assert.deepEqual((await store.listPages(nb.id)).map((p) => p.id), ['p3', 'p1', 'p2'])

  // 顺序里没提到的页排在最后，不会弄丢
  await store.reorderPages(nb.id, ['p2'])
  assert.deepEqual((await store.listPages(nb.id)).map((p) => p.id).slice(0, 1), ['p2'])
  assert.equal((await store.listPages(nb.id)).length, 3)

  await store.deletePage('p2')
  assert.equal(await store.getPage('p2'), null)
  assert.deepEqual((await store.getNotebook(nb.id))?.pageOrder.includes('p2'), false)
  assert.equal((await store.listPages(nb.id)).length, 2)

  // 别的笔记本的页不会混进来
  const other = await store.createNotebook({ title: '另一本', slug: 'two' })
  assert.deepEqual(await store.listPages(other.id), [])
})

test('读出来的页是拷贝：改手里的对象，存着的不会变', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  await store.savePage(page('p1', nb.id))
  const got = (await store.getPage('p1'))!
  got.doc.paper.color = '#000000'
  got.doc.items.push({ type: 'stroke', id: 'x', pen: 'ball', color: '#111111', size: 2, points: [0, 0, 0.5] })
  const again = (await store.getPage('p1'))!
  assert.equal(again.doc.paper.color, '#ffffff')
  assert.equal(again.doc.items.length, 0)
})

test('删掉笔记本：它的页一起删掉', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  await store.savePage(page('p1', nb.id))
  await store.savePage(page('p2', nb.id))
  await store.deleteNotebook(nb.id)
  assert.equal(await store.getPage('p1'), null)
  assert.equal(await store.getPage('p2'), null)
  assert.equal((await store.listNotebooks()).length, 0)
})

/* ---------------- 复制一页、移到别的本 ---------------- */

/** 页里插一张图、贴一张 PDF 背景图的 doc */
const illustrated = (imageSrc: string, backgroundKey: string): InkDoc =>
  doc({
    paper: { kind: 'blank', color: '#ffffff', image: `local:${backgroundKey}` },
    items: [{ type: 'image', id: 'i1', src: imageSrc, x: 0, y: 0, width: 10, height: 10 }]
  })

test('复制一页到别的本：新 id、doc 一样、引用同一批图片和背景图、加在目标最后、目标的「更新于」跟着变', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store, onStoreChange } = await freshStore()
  const backgrounds = await import(src('ink/pdf/backgrounds'))
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  const imageSrc = '/ink/images/pic.webp'
  await store.putImage(imageSrc, new Blob([new Uint8Array([1, 2])], { type: 'image/webp' }), { width: 2, height: 2, ext: 'webp' })
  await backgrounds.putBackground('bg1', new Blob([new Uint8Array([3])], { type: 'image/webp' }), { width: 3, height: 4, ext: 'webp' })
  await store.savePage(page('p1', a.id, illustrated(imageSrc, 'bg1')))
  await store.savePage(page('q1', b.id))

  let changed = 0
  const stopWatching = onStoreChange(() => changed++)
  const beforeB = (await store.getNotebook(b.id))!.updated
  await new Promise((r) => setTimeout(r, 2))
  const copy = await store.copyPage('p1', b.id)
  stopWatching()

  assert.notEqual(copy.id, 'p1')
  assert.equal(copy.notebookId, b.id)
  // doc 原样：图片、背景图引用同一份，不复制文件
  assert.deepEqual(copy.doc, (await store.getPage('p1'))!.doc)
  assert.equal(copy.doc.items.some((it) => it.type === 'image' && it.src === imageSrc), true)
  assert.equal(copy.doc.paper.image, 'local:bg1')
  // 加在目标的最后，原来那本不动
  assert.deepEqual((await store.getNotebook(b.id))!.pageOrder, ['q1', copy.id])
  assert.deepEqual((await store.getNotebook(a.id))!.pageOrder, ['p1'])
  assert.equal((await store.getPage(copy.id))?.notebookId, b.id)
  // 目标的「更新于」跟着变，界面收到了通知
  assert.ok((await store.getNotebook(b.id))!.updated > beforeB)
  assert.ok(changed > 0)
  // 背景图模块整个测试文件共用一份，清掉自己放的，免得影响后面的测试
  await backgrounds.deleteBackgrounds(['local:bg1'])
})

test('复制一页到同一本：新的一页加在这本的最后', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  await store.savePage(page('p1', nb.id))
  await store.savePage(page('p2', nb.id))
  const copy = await store.copyPage('p1', nb.id)
  assert.deepEqual((await store.getNotebook(nb.id))!.pageOrder, ['p1', 'p2', copy.id])
  assert.equal((await store.listPages(nb.id)).length, 3)
})

test('复制 / 移动：页不在了、目标笔记本不在了，给中文错误；移到同一本也不行', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  await store.savePage(page('p1', a.id))

  await assert.rejects(() => store.copyPage('nope', b.id), /这一页已经不在了。/)
  await assert.rejects(() => store.copyPage('p1', 'nope'), /要复制到的那本笔记本已经不在了。/)
  await assert.rejects(() => store.movePage('nope', b.id), /这一页已经不在了。/)
  await assert.rejects(() => store.movePage('p1', 'nope'), /要移到的那本笔记本已经不在了。/)
  await assert.rejects(() => store.movePage('p1', a.id), /这一页就在这本笔记本里，不用移。/)
  // 出错时什么都没动
  assert.deepEqual((await store.getNotebook(a.id))!.pageOrder, ['p1'])
  assert.deepEqual((await store.getNotebook(b.id))!.pageOrder, [])
})

test('移动一页到别的本：从原来那本拿掉、加到目标最后、两本的「更新于」都变', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store, onStoreChange } = await freshStore()
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  await store.savePage(page('p1', a.id))
  await store.savePage(page('p2', a.id))
  await store.savePage(page('q1', b.id))

  let changed = 0
  const stopWatching = onStoreChange(() => changed++)
  const beforeA = (await store.getNotebook(a.id))!.updated
  const beforeB = (await store.getNotebook(b.id))!.updated
  await new Promise((r) => setTimeout(r, 2))
  const moved = await store.movePage('p1', b.id)
  stopWatching()

  assert.equal(moved.id, 'p1')
  assert.equal(moved.notebookId, b.id)
  assert.equal((await store.getPage('p1'))?.notebookId, b.id)
  // 原来那本里拿掉，目标的最后
  assert.deepEqual((await store.getNotebook(a.id))!.pageOrder, ['p2'])
  assert.deepEqual((await store.listPages(a.id)).map((p) => p.id), ['p2'])
  assert.deepEqual((await store.getNotebook(b.id))!.pageOrder, ['q1', 'p1'])
  assert.ok((await store.getNotebook(a.id))!.updated > beforeA)
  assert.ok((await store.getNotebook(b.id))!.updated > beforeB)
  assert.ok(changed > 0)
})

test('复制以后删掉原来那一页：图片和背景图还在（复制出来的那页还用着）', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const backgrounds = await import(src('ink/pdf/backgrounds'))
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  const imageSrc = '/ink/images/shared.webp'
  await store.putImage(imageSrc, new Blob([new Uint8Array([1, 2])], { type: 'image/webp' }), { width: 2, height: 2, ext: 'webp' })
  await backgrounds.putBackground('shared', new Blob([new Uint8Array([3])], { type: 'image/webp' }), { width: 3, height: 4, ext: 'webp' })
  await store.savePage(page('p1', a.id, illustrated(imageSrc, 'shared')))

  const copy = await store.copyPage('p1', b.id)
  // 删页时会顺手清理没人用的图片、背景图——复制出来的那页还在用，不能误删
  await store.deletePage('p1')
  assert.deepEqual(await bytes(await store.getImage(imageSrc)), [1, 2])
  assert.deepEqual(await bytes(await backgrounds.getBackground('local:shared')), [3])
  assert.equal(await store.cleanupImages(), 0)
  // 删掉复制出来的那页以后才真的没人用了
  await store.deletePage(copy.id)
  assert.equal(await store.getImage(imageSrc), null)
  assert.equal(await backgrounds.getBackground('local:shared'), null)
})

test('移动以后清理图片：图片、背景图都还在（页还在，只是换了本）', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const backgrounds = await import(src('ink/pdf/backgrounds'))
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  const imageSrc = '/ink/images/moved.webp'
  await store.putImage(imageSrc, new Blob([new Uint8Array([4, 5])], { type: 'image/webp' }), { width: 2, height: 2, ext: 'webp' })
  await backgrounds.putBackground('moved', new Blob([new Uint8Array([6])], { type: 'image/webp' }), { width: 3, height: 4, ext: 'webp' })
  await store.savePage(page('p1', a.id, illustrated(imageSrc, 'moved')))

  await store.movePage('p1', b.id)
  assert.equal(await store.cleanupImages(), 0)
  assert.deepEqual(await bytes(await store.getImage(imageSrc)), [4, 5])
  assert.deepEqual(await bytes(await backgrounds.getBackground('local:moved')), [6])
  await backgrounds.deleteBackgrounds(['local:moved'])
})

/* ---------------- 一次处理多页（选多页） ---------------- */

test('复制多页：按传进来的顺序加在目标最后，新 id、doc 一样，只通知界面一次', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store, onStoreChange } = await freshStore()
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  await store.savePage(page('p1', a.id))
  await store.savePage(page('p2', a.id))
  await store.savePage(page('p3', a.id))
  await store.savePage(page('q1', b.id))

  let changed = 0
  const stopWatching = onStoreChange(() => changed++)
  const beforeB = (await store.getNotebook(b.id))!.updated
  await new Promise((r) => setTimeout(r, 2))
  // 故意乱着传（p3 在 p1 前面）：复制出来的顺序跟着传进来的顺序
  const made = await store.copyPages(['p3', 'p1'], b.id)
  stopWatching()

  assert.equal(made.length, 2)
  assert.notEqual(made[0].id, 'p3')
  assert.equal(made[0].notebookId, b.id)
  assert.deepEqual(made[0].doc, (await store.getPage('p3'))!.doc)
  // 加在目标的最后，顺序和传进来的一样；原来那本不动
  assert.deepEqual((await store.getNotebook(b.id))!.pageOrder, ['q1', made[0].id, made[1].id])
  assert.deepEqual((await store.getNotebook(a.id))!.pageOrder, ['p1', 'p2', 'p3'])
  assert.ok((await store.getNotebook(b.id))!.updated > beforeB)
  // 批量做完只通知一次（一页一页做会通知两次）
  assert.equal(changed, 1)
})

test('复制多页：图片和背景图引用同一份，复制完删掉原来的页也不误删', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const backgrounds = await import(src('ink/pdf/backgrounds'))
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  const imageSrc = '/ink/images/bulk-copy.webp'
  await store.putImage(imageSrc, new Blob([new Uint8Array([1, 2])], { type: 'image/webp' }), { width: 2, height: 2, ext: 'webp' })
  await backgrounds.putBackground('bulk1', new Blob([new Uint8Array([3])], { type: 'image/webp' }), { width: 3, height: 4, ext: 'webp' })
  await store.savePage(page('p1', a.id, illustrated(imageSrc, 'bulk1')))
  await store.savePage(page('p2', a.id, illustrated(imageSrc, 'bulk1')))

  const made = await store.copyPages(['p1', 'p2'], b.id)
  assert.equal(made[0].doc.paper.image, 'local:bulk1')
  // 把原来那两页删掉：复制出来的页还用着，图片、背景图不能被顺手清掉
  await store.deletePages(['p1', 'p2'])
  assert.deepEqual(await bytes(await store.getImage(imageSrc)), [1, 2])
  assert.deepEqual(await bytes(await backgrounds.getBackground('local:bulk1')), [3])
  await backgrounds.deleteBackgrounds(['local:bulk1'])
})

test('复制多页：有一页不在了、目标本不在了，整批不做；空数组什么都不做', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  await store.savePage(page('p1', a.id))
  await store.savePage(page('p2', a.id))

  await assert.rejects(() => store.copyPages(['p1', 'nope'], b.id), /有页已经不在了.*什么都没复制/)
  await assert.rejects(() => store.copyPages(['p1'], 'nope'), /要复制到的那本笔记本已经不在了。/)
  // 整批不做：目标那本没多出来页
  assert.deepEqual((await store.getNotebook(b.id))!.pageOrder, [])
  assert.equal((await store.listPages(b.id)).length, 0)
  // 空数组
  assert.deepEqual(await store.copyPages([], b.id), [])
})

test('复制多页到同一本：加在这本的最后，顺序照传进来的', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  await store.savePage(page('p1', nb.id))
  await store.savePage(page('p2', nb.id))
  const made = await store.copyPages(['p2', 'p1'], nb.id)
  assert.deepEqual((await store.getNotebook(nb.id))!.pageOrder, ['p1', 'p2', made[0].id, made[1].id])
})

test('移动多页：按传进来的顺序加在目标最后，从原来那本拿掉，两本的「更新于」都变，只通知一次', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store, onStoreChange } = await freshStore()
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  await store.savePage(page('p1', a.id))
  await store.savePage(page('p2', a.id))
  await store.savePage(page('p3', a.id))
  await store.savePage(page('q1', b.id))

  let changed = 0
  const stopWatching = onStoreChange(() => changed++)
  const beforeA = (await store.getNotebook(a.id))!.updated
  const beforeB = (await store.getNotebook(b.id))!.updated
  await new Promise((r) => setTimeout(r, 2))
  const moved = await store.movePages(['p1', 'p3'], b.id)
  stopWatching()

  assert.deepEqual(moved.map((p: PageRecord) => p.id), ['p1', 'p3'])
  assert.equal(moved[0].notebookId, b.id)
  assert.equal((await store.getPage('p3'))?.notebookId, b.id)
  // 原来那本拿掉、顺序不变；目标最后按传进来的顺序
  assert.deepEqual((await store.getNotebook(a.id))!.pageOrder, ['p2'])
  assert.deepEqual((await store.getNotebook(b.id))!.pageOrder, ['q1', 'p1', 'p3'])
  assert.ok((await store.getNotebook(a.id))!.updated > beforeA)
  assert.ok((await store.getNotebook(b.id))!.updated > beforeB)
  assert.equal(changed, 1)
})

test('移动多页：页不在了、目标本不在了、有页就在目标这本里，整批不做', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  await store.savePage(page('p1', a.id))
  await store.savePage(page('q1', b.id))

  await assert.rejects(() => store.movePages(['p1', 'nope'], b.id), /有页已经不在了.*什么都没移/)
  await assert.rejects(() => store.movePages(['p1'], 'nope'), /要移到的那本笔记本已经不在了。/)
  await assert.rejects(() => store.movePages(['p1', 'q1'], b.id), /就在那本笔记本里，不用移/)
  // 整批不做：两本都没变
  assert.deepEqual((await store.getNotebook(a.id))!.pageOrder, ['p1'])
  assert.deepEqual((await store.getNotebook(b.id))!.pageOrder, ['q1'])
  assert.equal((await store.getPage('p1'))?.notebookId, a.id)
  assert.deepEqual(await store.movePages([], b.id), [])
})

test('删掉多页：一次删完、顺序里拿掉、updated 变；已经不在的跳过；只通知一次', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store, onStoreChange } = await freshStore()
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  await store.savePage(page('p1', nb.id))
  await store.savePage(page('p2', nb.id))
  await store.savePage(page('p3', nb.id))

  let changed = 0
  const stopWatching = onStoreChange(() => changed++)
  const before = (await store.getNotebook(nb.id))!.updated
  await new Promise((r) => setTimeout(r, 2))
  // 混着一个不存在的：跳过，其余照删（删除不怕重复）
  await store.deletePages(['p1', 'nope', 'p3'])
  stopWatching()

  assert.equal(await store.getPage('p1'), null)
  assert.equal(await store.getPage('p3'), null)
  assert.notEqual(await store.getPage('p2'), null)
  assert.deepEqual((await store.getNotebook(nb.id))!.pageOrder, ['p2'])
  assert.ok((await store.getNotebook(nb.id))!.updated > before)
  assert.equal(changed, 1)
  // 空数组、全是不存在的：什么都不做
  await store.deletePages([])
  await store.deletePages(['nope2'])
  assert.deepEqual((await store.getNotebook(nb.id))!.pageOrder, ['p2'])
})

test('删掉多页：没人用的图片和背景图清理一次（还有页在用的留着，都没了才清）', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const backgrounds = await import(src('ink/pdf/backgrounds'))
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  const keep = '/ink/images/bulk-keep.webp'
  const drop = '/ink/images/bulk-drop.webp'
  for (const s of [keep, drop]) await store.putImage(s, new Blob([new Uint8Array([7])], { type: 'image/webp' }), { width: 1, height: 1, ext: 'webp' })
  await backgrounds.putBackground('bulk2', new Blob([new Uint8Array([8])], { type: 'image/webp' }), { width: 3, height: 4, ext: 'webp' })
  // p1、p2 用 drop 和背景图；p3 用 keep。删 p1、p2 以后：drop 和背景图没人用了，keep 还有 p3 在用
  await store.savePage(page('p1', nb.id, illustrated(drop, 'bulk2')))
  await store.savePage(page('p2', nb.id, illustrated(drop, 'bulk2')))
  await store.savePage(page('p3', nb.id, doc({ items: [{ type: 'image', id: 'i1', src: keep, x: 0, y: 0, width: 10, height: 10 }] })))

  await store.deletePages(['p1', 'p2'])
  assert.equal(await store.getImage(drop), null)
  assert.equal(await backgrounds.getBackground('local:bulk2'), null)
  assert.deepEqual(await bytes(await store.getImage(keep)), [7])
})

/* ---------------- 图片 ---------------- */

test('图片：存进去、读出来还是那些字节', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const src = '/ink/images/abc12345.webp'
  await store.putImage(src, new Blob([new Uint8Array([1, 2, 3, 250])], { type: 'image/webp' }), { width: 10, height: 20, ext: 'webp' })
  const got = await store.getImage(src)
  assert.deepEqual(await bytes(got), [1, 2, 3, 250])
  assert.equal(got!.type, 'image/webp')
  assert.equal(await store.getImage('/ink/images/nope.webp'), null)
})

test('图片清理：没人用的删掉，还有页在用的留着', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  const used = '/ink/images/used.webp'
  const unused = '/ink/images/unused.webp'
  for (const s of [used, unused]) await store.putImage(s, new Blob([new Uint8Array([9])], { type: 'image/webp' }), { width: 1, height: 1, ext: 'webp' })

  await store.savePage(
    page('p1', nb.id, doc({ items: [{ type: 'image', id: 'i1', src: used, x: 0, y: 0, width: 10, height: 10 }] }))
  )
  assert.equal(await store.cleanupImages(), 1)
  assert.deepEqual(await bytes(await store.getImage(used)), [9])
  assert.equal(await store.getImage(unused), null)

  // 页删掉以后再清理，图片也跟着没了（删页时已经顺手清过，这里再清就没有了）
  await store.deletePage('p1')
  assert.equal(await store.getImage(used), null)
  assert.equal(await store.cleanupImages(), 0)
})

test('图片清理：读不出来时什么都不删（拿不准就不删）', async () => {
  const fake = createFakeIndexedDB({ readError: true })
  g.indexedDB = fake
  const { store } = await freshStore()
  const s = '/ink/images/keep.webp'
  await store.putImage(s, new Blob([new Uint8Array([7])], { type: 'image/webp' }), { width: 1, height: 1, ext: 'webp' })
  assert.equal(await store.cleanupImages(), 0)
  // 直接看假数据库里还有没有这一行（读取是坏的，读不出来）
  const rows = fake.databases.get('inknote')!.stores.get('images')!.rows
  assert.equal(rows.has(s), true)
})

test('本机有多少东西：笔记本、页、图片各数一遍（设置页「本机数据」用）', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store, countLocalData } = await freshStore()
  assert.deepEqual(await countLocalData(), { notebooks: 0, pages: 0, images: 0 })

  const a = await store.createNotebook({ title: '一本', slug: 'one' })
  const b = await store.createNotebook({ title: '两本', slug: 'two' })
  await store.savePage(page('p1', a.id))
  await store.savePage(page('p2', a.id))
  await store.savePage(page('p3', b.id))
  await store.putImage('/ink/images/a.webp', new Blob([new Uint8Array([1])], { type: 'image/webp' }), { width: 1, height: 1, ext: 'webp' })
  await store.putImage('/ink/images/b.webp', new Blob([new Uint8Array([2])], { type: 'image/webp' }), { width: 1, height: 1, ext: 'webp' })
  assert.deepEqual(await countLocalData(), { notebooks: 2, pages: 3, images: 2 })

  await store.deletePage('p3')
  // 删页时顺手清理：两张图片没有页在用，一起没了
  assert.deepEqual(await countLocalData(), { notebooks: 2, pages: 2, images: 0 })

  // 没有 IndexedDB（只放在内存里）也数得出来
  delete g.indexedDB
  const mem = await freshStore()
  const nb = await mem.store.createNotebook({ title: '内存里的一本' })
  await mem.store.savePage(page('m1', nb.id))
  assert.deepEqual(await mem.countLocalData(), { notebooks: 1, pages: 1, images: 0 })
})

/* ---------------- 备份、恢复 ---------------- */

test('备份出来再恢复：笔记本、页、图片、背景图都在', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const backgrounds = await import(src('ink/pdf/backgrounds'))
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  await store.savePage(page('p1', nb.id))
  await store.putImage('/ink/images/a.webp', new Blob([new Uint8Array([5, 6])], { type: 'image/webp' }), { width: 2, height: 2, ext: 'webp' })
  await backgrounds.putBackground('abc123', new Blob([new Uint8Array([8])], { type: 'image/webp' }), { width: 3, height: 4, ext: 'webp' })

  const snapshot = await store.snapshot()
  assert.equal(snapshot.notebooks.length, 1)
  assert.equal(snapshot.pages.length, 1)
  assert.equal(snapshot.images.length, 1)
  assert.equal(snapshot.backgrounds.length, 1)
  assert.equal(snapshot.backgrounds[0].src, 'local:abc123')

  // 恢复前先把本机的改掉
  await store.updateNotebook(nb.id, { title: '改了' })
  await store.restore(snapshot)
  assert.equal((await store.getNotebook(nb.id))?.title, '一本')
  assert.deepEqual(await bytes(await store.getImage('/ink/images/a.webp')), [5, 6])
  assert.deepEqual(await bytes(await backgrounds.getBackground('local:abc123')), [8])

  // 备份里没有的东西，恢复以后不该还在
  await store.restore({ notebooks: [], pages: [], images: [], backgrounds: [] })
  assert.deepEqual(await store.listNotebooks(), [])
  assert.equal(await store.getImage('/ink/images/a.webp'), null)
  assert.equal(await backgrounds.getBackground('local:abc123'), null)
})

/* ---------------- 出问题时 ---------------- */

test('空间满了：改存内存，这次写的东西还在（刷新就没了），不抛错', async () => {
  const opts: FakeIdbOptions = {}
  g.indexedDB = createFakeIndexedDB(opts)
  const { store, storageMode } = await freshStore()
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  assert.equal(storageMode(), 'idb')

  // 之后写入都报「空间满了」
  opts.quota = true
  await store.savePage(page('p1', nb.id))
  assert.equal(storageMode(), 'memory')
  assert.deepEqual((await store.getNotebook(nb.id))?.pageOrder, ['p1'])
  assert.equal((await store.getPage('p1'))?.id, 'p1')
  // 数据库里本来有的还读得到
  assert.equal((await store.listNotebooks()).length, 1)
})

test('iOS Safari 断开连接（InvalidStateError）：重新打开一次，照样存得进去', async () => {
  g.indexedDB = createFakeIndexedDB({ dropTransactions: 2 })
  const { store, storageMode } = await freshStore()
  const nb = await store.createNotebook({ title: '一本', slug: 'one' })
  await store.savePage(page('p1', nb.id))
  assert.equal(storageMode(), 'idb')
  assert.deepEqual((await store.getNotebook(nb.id))?.pageOrder, ['p1'])
})
