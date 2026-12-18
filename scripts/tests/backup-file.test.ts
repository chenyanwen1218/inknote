/*
 * 备份文件（src/lib/backup-file.ts）的测试：打包、拆包的往返，不是备份文件 / 版本不对 / 格式坏了的中文提示，
 * 合并（本机已经有的笔记本跳过）、替换（先读完、检查过才动本机）、图片去重、取消。
 * 本机存储用 fake-browser.ts 里的假 IndexedDB，不碰真的浏览器，也不连网。
 * 运行：npm test
 */
import { src } from './_setup.ts'
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createFakeIndexedDB } from './fake-browser.ts'

type Lib = typeof import('../../src/lib/backup-file.ts')
type Db = typeof import('../../src/store/db.ts')
type InkDoc = import('../../src/ink/types.ts').InkDoc
type Notebook = import('../../src/store/types.ts').Notebook
type PageRecord = import('../../src/store/types.ts').PageRecord
type StoreSnapshot = import('../../src/store/types.ts').StoreSnapshot

const lib = (): Promise<Lib> => import(src('lib/backup-file'))
const backgrounds = () => import(src('ink/pdf/backgrounds'))
const g = globalThis as any
let n = 0
/** 每个场景换一个地址引入，拿到新的一份（db.ts 里记着打开的数据库） */
const freshStore = (): Promise<Db> => import(src('store/db') + `?case=${++n}`)

afterEach(() => {
  delete g.indexedDB
})

/* ---------------- 造数据 ---------------- */

const doc = (extra: Partial<InkDoc> = {}): InkDoc => ({
  version: 1,
  width: 1000,
  height: 1414,
  paper: { kind: 'grid', color: '#ffffff' },
  items: [{ type: 'text', id: 't1', x: 10, y: 10, width: 300, text: '你好', color: '#000000', fontSize: 20 }],
  ...extra
})

/** 一页里插了图片、还有导入 PDF 的背景图 */
const illustrated = (): InkDoc =>
  doc({
    paper: { kind: 'blank', color: '#ffffff', image: 'local:bg-one' },
    items: [{ type: 'image', id: 'i1', src: '/ink/images/aaa111.webp', x: 0, y: 0, width: 10, height: 10 }]
  })

const notebook = (id: string, slug: string, over: Partial<Notebook> = {}): Notebook => ({
  id,
  slug,
  title: `笔记本 ${id}`,
  cover: { color: '#f4b6c8', style: 'plain' },
  paper: { kind: 'grid', color: '#ffffff' },
  size: 'a4-portrait',
  created: 1734300000000,
  updated: 1734400000000,
  pageOrder: [],
  ...over
})

const page = (id: string, notebookId: string, d: InkDoc = doc(), updated = 1734400000000): PageRecord => ({ id, notebookId, doc: d, updated })

const blobOf = (values: number[], type = 'image/webp') => new Blob([new Uint8Array(values)], { type })

const bytesOf = async (b: Blob) => [...new Uint8Array(await b.arrayBuffer())]

/** 一份像样的数据：两本笔记本、三页、一张图片、一张背景图（第 3 页用到了这两张图） */
function sample(): StoreSnapshot {
  return {
    notebooks: [notebook('nb1', 'js-notes', { title: 'JS 笔记', pageOrder: ['p1', 'p2'] }), notebook('nb2', 'diary', { title: '日记', pageOrder: ['p3'] })],
    pages: [page('p1', 'nb1'), page('p2', 'nb1', doc({ items: [] }), 1734400001000), page('p3', 'nb2', illustrated())],
    images: [{ src: '/ink/images/aaa111.webp', blob: blobOf([1, 2, 3, 250]), width: 800, height: 600, ext: 'webp', updated: 1734400002000 }],
    backgrounds: [{ src: 'local:bg-one', blob: blobOf([9, 8, 7], 'image/jpeg'), width: 1000, height: 1414, ext: 'jpg' }]
  }
}

/** 改一个字节（位置从 0 数） */
function patch(bytes: Uint8Array, at: number, value: number): Blob {
  const out = bytes.slice()
  out[at] = value
  return new Blob([out as unknown as BlobPart])
}

/* ---------------- 打包、拆包 ---------------- */

test('文件名：画板笔记备份-<当天的日期>.inknote', async () => {
  const { backupFileName, BACKUP_FILE_EXT } = await lib()
  const t = new Date(2026, 11, 18, 9, 30).getTime()
  assert.equal(backupFileName(t), '画板笔记备份-20261218.inknote')
  assert.equal(BACKUP_FILE_EXT, '.inknote')
  assert.equal(backupFileName(new Date(2027, 0, 5).getTime()), '画板笔记备份-20270105.inknote')
})

test('打包再拆开：笔记本、页、图片、背景图都在，图的字节一模一样', async () => {
  const { packBackupFile, loadBackupFile, openBackupFile, BACKUP_FILE_HEADER } = await lib()
  const file = await packBackupFile(sample(), { now: 1766000000000 })

  const opened = await openBackupFile(file)
  assert.deepEqual(
    { notebooks: opened.info.notebooks, pages: opened.info.pages, images: opened.info.images, backgrounds: opened.info.backgrounds },
    { notebooks: 2, pages: 3, images: 1, backgrounds: 1 }
  )
  assert.equal(opened.info.exportedAt, 1766000000000)
  assert.deepEqual(opened.info.titles, ['JS 笔记', '日记'])
  assert.equal(opened.info.bytes, file.size)
  // 文件头后面就是清单，图的字节接在最后
  assert.equal(opened.assetsStart > BACKUP_FILE_HEADER, true)

  const { data } = await loadBackupFile(file, { opened })
  assert.deepEqual(data.notebooks.map((x) => x.id).sort(), ['nb1', 'nb2'])
  assert.deepEqual(data.notebooks.find((x) => x.id === 'nb1')?.pageOrder, ['p1', 'p2'])
  assert.deepEqual(data.pages.map((p) => p.id).sort(), ['p1', 'p2', 'p3'])
  assert.deepEqual(data.pages.find((p) => p.id === 'p1')?.doc.items.length, 1)
  assert.deepEqual(data.images.map((i) => i.src), ['/ink/images/aaa111.webp'])
  assert.deepEqual(await bytesOf(data.images[0].blob), [1, 2, 3, 250])
  assert.equal(data.images[0].blob.type, 'image/webp')
  assert.deepEqual(data.backgrounds.map((b) => b.src), ['local:bg-one'])
  assert.deepEqual(await bytesOf(data.backgrounds[0].blob), [9, 8, 7])
})

test('文件头写着「这是画板笔记的备份」和格式版本', async () => {
  const { packBackupFile, BACKUP_FILE_MAGIC, BACKUP_FILE_FORMAT } = await lib()
  const file = await packBackupFile(sample())
  const bytes = new Uint8Array(await file.arrayBuffer())
  assert.equal(new TextDecoder().decode(bytes.slice(0, 8)), BACKUP_FILE_MAGIC)
  assert.equal(new DataView(bytes.buffer).getUint32(8, true), BACKUP_FILE_FORMAT)
  // 清单是 UTF-8 的 JSON，能直接读出来（别的工具也看得懂）
  const manifestBytes = new DataView(bytes.buffer).getUint32(12, true)
  const manifest = JSON.parse(new TextDecoder().decode(bytes.slice(32, 32 + manifestBytes)))
  assert.equal(manifest.app, 'inknote')
  assert.deepEqual(manifest.counts, { notebooks: 2, pages: 3, images: 1, backgrounds: 1 })
  assert.equal(manifest.assets.length, 2)
  assert.equal(manifest.assets[0].src, '/ink/images/aaa111.webp')
  assert.deepEqual(Object.keys(manifest.assets[0]).sort(), ['bytes', 'check', 'ext', 'height', 'kind', 'offset', 'src', 'updated', 'width'])
})

test('同一个地址的图只存一份（导出时去重）', async () => {
  const { packBackupFile, loadBackupFile } = await lib()
  const data = sample()
  data.images.push({ ...data.images[0] })
  data.backgrounds.push({ ...data.backgrounds[0] })
  const { data: back, info } = await loadBackupFile(await packBackupFile(data))
  assert.equal(info.images, 1)
  assert.equal(info.backgrounds, 1)
  assert.equal(back.images.length, 1)
  assert.equal(back.backgrounds.length, 1)
})

test('打包有进度（第几张 / 共几张）', async () => {
  const { packBackupFile } = await lib()
  const seen: string[] = []
  await packBackupFile(sample(), { onProgress: (p) => seen.push(p.label) })
  assert.equal(seen[0], '正在打包第 0 张图，共 2 张…')
  assert.equal(seen[seen.length - 1], '正在打包第 2 张图，共 2 张…')
})

/* ---------------- 认不出来的文件 ---------------- */

test('不是画板笔记的备份文件：给中文说明', async () => {
  const { openBackupFile, backupFileErrorText } = await lib()
  await assert.rejects(() => openBackupFile(new Blob(['hello world, this is a pdf'])), (e: Error) => {
    assert.equal(backupFileErrorText(e).includes('不是画板笔记的备份文件'), true)
    return true
  })
  // 太短的、空的也一样
  await assert.rejects(() => openBackupFile(new Blob([])), /不是画板笔记的备份文件/)
  await assert.rejects(() => openBackupFile(new Blob(['INKBKUP1'])), /不是画板笔记的备份文件/)
})

test('版本太新、太旧：各给一句中文', async () => {
  const { packBackupFile, openBackupFile } = await lib()
  const bytes = new Uint8Array(await (await packBackupFile(sample())).arrayBuffer())
  // 文件头第 8 个字节是格式版本
  await assert.rejects(() => openBackupFile(patch(bytes, 8, 9)), (e: Error) => {
    assert.equal((e as { code?: string }).code, 'too_new')
    assert.equal(/新版本/.test(e.message), true)
    return true
  })
  const old = bytes.slice()
  old[8] = 0
  await assert.rejects(() => openBackupFile(new Blob([old as unknown as BlobPart])), (e: Error) => {
    assert.equal((e as { code?: string }).code, 'too_old')
    return true
  })
})

test('格式坏了：长度对不上（没下载完）、清单被改过、图的字节被改过', async () => {
  const { packBackupFile, openBackupFile, loadBackupFile } = await lib()
  const bytes = new Uint8Array(await (await packBackupFile(sample())).arrayBuffer())

  // 少了一截
  await assert.rejects(() => openBackupFile(new Blob([bytes.slice(0, bytes.length - 10) as unknown as BlobPart])), /格式坏了.*长度对不上/)

  // 清单里的一个字节被改了（校验值对不上）
  await assert.rejects(() => openBackupFile(patch(bytes, 40, bytes[40] ^ 0x20)), /格式坏了.*校验值对不上/)

  // 图的字节被改了：读清单看不出来，读字节的时候查出来
  const last = bytes.length - 5
  await assert.rejects(() => loadBackupFile(patch(bytes, last, bytes[last] ^ 0xff)), /格式坏了.*校验值对不上/)
})

test('清单的 JSON 坏了：说「格式坏了」，不会往下读', async () => {
  const { packBackupFile, openBackupFile, fnv1a } = await lib()
  const bytes = new Uint8Array(await (await packBackupFile(sample())).arrayBuffer())
  const view = new DataView(bytes.buffer)
  const manifestBytes = view.getUint32(12, true)
  // 把清单整个换成读不懂的东西，并且把校验值改成对得上的（模拟「清单本身就是坏的」）
  const junk = new Uint8Array(manifestBytes).fill(0x20)
  junk[0] = 0x7b // {
  const out = bytes.slice()
  out.set(junk, 32)
  new DataView(out.buffer).setUint32(16, fnv1a(junk), true)
  await assert.rejects(() => openBackupFile(new Blob([out as unknown as BlobPart])), /格式坏了.*JSON/)
})

test('读文件能取消：取消的错是 AbortError，本机什么都没动', async () => {
  const { packBackupFile, loadBackupFile, isCancelled } = await lib()
  const file = await packBackupFile(sample())
  const controller = new AbortController()
  await assert.rejects(
    () =>
      loadBackupFile(file, {
        signal: controller.signal,
        onProgress: () => controller.abort()
      }),
    (e: Error) => {
      assert.equal(e.name, 'AbortError')
      assert.equal(isCancelled(e), true)
      return true
    }
  )
})

test('打包也能取消', async () => {
  const { packBackupFile, isCancelled } = await lib()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => packBackupFile(sample(), { signal: controller.signal }),
    (e: Error) => isCancelled(e)
  )
})

/* ---------------- 合并 ---------------- */

test('合并：本机已经有的笔记本跳过，只加本机没有的', async () => {
  const { planMerge } = await lib()
  const local = { notebooks: [notebook('nb1', 'js-notes')], pageIds: new Set(['p1', 'p2']) }
  const plan = planMerge(local, sample())

  assert.deepEqual(plan.added.map((x) => x.id), ['nb2'])
  assert.deepEqual(plan.skipped.map((x) => x.id), ['nb1'])
  assert.equal(plan.pages, 1)
  assert.deepEqual(plan.data.pages.map((p) => p.id), ['p3'])
  // 跳过的那些本没加进来
  assert.deepEqual(plan.data.notebooks.map((x) => x.id), ['nb2'])
})

test('合并：同一份文件再合并一次，全都跳过（不会变成两本）', async () => {
  const { planMerge } = await lib()
  const first = planMerge({ notebooks: [], pageIds: new Set() }, sample())
  assert.equal(first.added.length, 2)
  const local = {
    notebooks: first.data.notebooks,
    pageIds: new Set(first.data.pages.map((p) => p.id))
  }
  const second = planMerge(local, sample())
  assert.equal(second.added.length, 0)
  assert.equal(second.skipped.length, 2)
  assert.equal(second.pages, 0)
})

test('合并：网址名、页的编号和本机撞了就换一个，跳页的链接跟着改', async () => {
  const { planMerge } = await lib()
  const incoming = sample()
  // nb2 的一页：带一个跳到「下一页」的链接，页的编号和本机的撞了
  incoming.pages.push(page('p9', 'nb2'))
  incoming.pages.find((p) => p.id === 'p3')!.doc.links = [{ x: 0, y: 0, width: 10, height: 10, page: 'p9' }]
  incoming.notebooks.find((x) => x.id === 'nb2')!.pageOrder = ['p3', 'p9']

  const local = { notebooks: [notebook('other', 'diary')], pageIds: new Set(['p3']) }
  const plan = planMerge(local, incoming)
  const added = plan.added.find((x) => x.id === 'nb2')!
  assert.equal(added.slug, 'diary-2')
  const ids = plan.data.pages.filter((p) => p.notebookId === 'nb2').map((p) => p.id)
  assert.equal(ids.includes('p3'), false)
  assert.equal(ids.includes('p9'), true)
  // 跳页的链接指到换了以后的一页
  const linkPage = plan.data.pages.find((p) => p.notebookId === 'nb2' && p.id !== 'p9')!.doc.links![0].page!
  assert.equal(ids.includes(linkPage), true)
  assert.deepEqual(added.pageOrder, ids)
})

test('合并：只拿加进来的页用到的图，文件里没有的列出来', async () => {
  const { planMerge } = await lib()
  const incoming = sample()
  // 备份里还有一张没有页在用的图：不该跟着加进来
  incoming.images.push({ src: '/ink/images/nobody-uses.webp', blob: blobOf([5]), width: 1, height: 1, ext: 'webp', updated: 1 })
  const only = planMerge({ notebooks: [], pageIds: new Set() }, incoming)
  assert.equal(only.images, 1)
  assert.equal(only.backgrounds, 1)
  assert.deepEqual(only.data.images.map((i) => i.src), ['/ink/images/aaa111.webp'])

  // 本机已经有这两张：文件里不缺
  const known = planMerge({ notebooks: [], pageIds: new Set() }, incoming)
  assert.deepEqual(known.missingImageSrcs, [])
  assert.deepEqual(known.missingBackgroundSrcs, [])
  // 文件里没有的：列出来（本机也没有才是真的缺，界面还要问一遍本机）
  const missing = planMerge({ notebooks: [], pageIds: new Set() }, { ...incoming, images: [], backgrounds: [] })
  assert.deepEqual(missing.missingImageSrcs, ['/ink/images/aaa111.webp'])
  assert.deepEqual(missing.missingBackgroundSrcs, ['local:bg-one'])
})

/* ---------------- 真的存进本机 ---------------- */

test('合并导入：只加本机没有的，图片和背景图都进来了（本机原来的不动）', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const bg = await backgrounds()
  const { packBackupFile, loadBackupFile, planMerge, applyMerge } = await lib()

  // 本机现在有一本 nb1（备份里也有这一本：本机没有改过的不该被覆盖）
  await store.addData({ notebooks: [notebook('nb1', 'js-notes', { title: '本机的 JS 笔记', pageOrder: ['p1'] })], pages: [page('p1', 'nb1')], images: [], backgrounds: [] })

  const file = await packBackupFile(sample())
  const { data } = await loadBackupFile(file)
  const plan = planMerge({ notebooks: await store.listNotebooks(), pageIds: new Set(['p1']) }, data)
  assert.deepEqual(plan.skipped.map((x) => x.id), ['nb1'])
  await applyMerge(store, plan)

  const list = await store.listNotebooks()
  assert.deepEqual(list.map((x) => x.id).sort(), ['nb1', 'nb2'])
  // 本机原来的那本没被动
  assert.equal((await store.getNotebook('nb1'))?.title, '本机的 JS 笔记')
  assert.deepEqual((await store.listPages('nb1')).map((p) => p.id), ['p1'])
  // 新加的那本，页也在
  assert.deepEqual((await store.listPages('nb2')).map((p) => p.id), ['p3'])
  // 图片、背景图存进来了（同一个地址只存一份）
  assert.deepEqual(await bytesOf((await store.getImage('/ink/images/aaa111.webp'))!), [1, 2, 3, 250])
  assert.deepEqual(await bytesOf((await bg.getBackground('local:bg-one'))!), [9, 8, 7])
  assert.equal((await bg.listBackgrounds()).filter((b) => b.src === 'local:bg-one').length, 1)

  // 再合并一次：一本都不加，图片也不会多一份
  const again = planMerge(
    { notebooks: await store.listNotebooks(), pageIds: new Set([...(await store.listPages('nb2')), ...(await store.listPages('nb1'))].map((p) => p.id)) },
    data
  )
  assert.equal(again.added.length, 0)
  await applyMerge(store, again)
  assert.equal((await store.listNotebooks()).length, 2)
  assert.equal((await bg.listBackgrounds()).filter((b) => b.src === 'local:bg-one').length, 1)
})

test('替换导入：先读完、检查过，再换掉本机；坏文件不动本机', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const bg = await backgrounds()
  const { packBackupFile, loadBackupFile, applyReplace } = await lib()

  const keep = await store.createNotebook({ title: '本机上的一本', slug: 'mine' })
  await store.savePage(page('keep-1', keep.id))

  // 坏文件：读的时候就抛错，本机一点没动
  const bytes = new Uint8Array(await (await packBackupFile(sample())).arrayBuffer())
  await assert.rejects(() => loadBackupFile(patch(bytes, 40, bytes[40] ^ 0x20)), /格式坏了/)
  assert.equal((await store.listNotebooks()).length, 1)
  assert.deepEqual((await store.listPages(keep.id)).map((p) => p.id), ['keep-1'])

  // 好文件：整份换掉
  const { data } = await loadBackupFile(await packBackupFile(sample()))
  await applyReplace(store, data)
  assert.deepEqual((await store.listNotebooks()).map((x) => x.id).sort(), ['nb1', 'nb2'])
  assert.equal(await store.getNotebook(keep.id), null)
  assert.deepEqual(await bytesOf((await store.getImage('/ink/images/aaa111.webp'))!), [1, 2, 3, 250])
  assert.deepEqual(await bytesOf((await bg.getBackground('local:bg-one'))!), [9, 8, 7])
})

test('addData：不清空本机，同一个地址的图片不覆盖', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const bg = await backgrounds()
  const mine = await store.createNotebook({ title: '本机的一本', slug: 'mine' })
  await store.putImage('/ink/images/aaa111.webp', blobOf([42]), { width: 1, height: 1, ext: 'webp' })
  await bg.putBackground('bg-one', blobOf([43]), { width: 1, height: 1, ext: 'jpg' })

  const ticks: number[] = []
  await store.addData(sample(), { onProgress: (done, total) => ticks.push(done === total ? total : -done) })

  assert.equal((await store.listNotebooks()).length, 3)
  assert.notEqual(await store.getNotebook(mine.id), null)
  // 本机已经有同名的图：不动它
  assert.deepEqual(await bytesOf((await store.getImage('/ink/images/aaa111.webp'))!), [42])
  assert.deepEqual(await bytesOf((await bg.getBackground('local:bg-one'))!), [43])
  assert.equal(ticks[ticks.length - 1] > 0, true)
})

test('addData 取消：停下来，已经加进来的还在', async () => {  g.indexedDB = createFakeIndexedDB()
  const { store } = await freshStore()
  const controller = new AbortController()
  await assert.rejects(
    () =>
      store.addData(sample(), {
        signal: controller.signal,
        onProgress: () => controller.abort()
      }),
    (e: Error) => {
      assert.equal(e.name, 'AbortError')
      return true
    }
  )
  assert.equal((await store.listNotebooks()).length, 1)
})

/* ---------------- 出问题时 ---------------- */

/** 模拟界面上被 Vue 的 ref 包过的样子：普通对象和数组都套一层 Proxy（Blob 不套，Vue 也不套） */
function wrapped<T>(v: T): T {
  const wrap = (x: unknown): unknown => {
    if (Array.isArray(x) || (x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype)) {
      return new Proxy(x as object, { get: (t, k, r) => wrap(Reflect.get(t, k, r)) })
    }
    return x
  }
  return wrap(v) as T
}

test('界面上被包成响应式的数据也存得进去（代理过不了 IndexedDB 的结构化克隆）', async () => {
  g.indexedDB = createFakeIndexedDB()
  const { store, storageMode } = await freshStore()
  const { packBackupFile, loadBackupFile, planMerge, applyMerge, applyReplace } = await lib()
  const { data } = await loadBackupFile(await packBackupFile(sample()))
  // 界面上读出来的笔记本、页是被 Vue 包过的代理：直接交给 IndexedDB 会抛 DataCloneError，
  // 本机还会悄悄退回「只放在内存里」
  const seen = wrapped(data)
  assert.throws(() => structuredClone(seen.notebooks[0]), /clone/i)

  const plan = planMerge({ notebooks: [], pageIds: new Set() }, seen)
  await applyMerge(store, plan)
  assert.deepEqual((await store.listNotebooks()).map((x) => x.id).sort(), ['nb1', 'nb2'])
  assert.equal((await store.listPages('nb1')).length, 2)
  assert.deepEqual(await bytesOf((await store.getImage('/ink/images/aaa111.webp'))!), [1, 2, 3, 250])
  assert.equal(storageMode(), 'idb')

  // 替换也一样
  await applyReplace(store, seen)
  assert.equal((await store.listNotebooks()).length, 2)
  assert.equal((await store.listPages('nb2')).length, 1)
  assert.equal(storageMode(), 'idb')
})

test('清单里坏掉的东西跳过，不耽误别的', async () => {
  const { packBackupFile, loadBackupFile } = await lib()
  const data = sample()
  data.pages.push({ id: 'bad', notebookId: 'nb1', doc: { version: 9 } as unknown as InkDoc, updated: 1 })
  data.pages.push(page('orphan', 'nb-nope'))
  const { data: back, warnings } = await loadBackupFile(await packBackupFile(data))
  assert.deepEqual(back.pages.map((p) => p.id).sort(), ['p1', 'p2', 'p3'])
  assert.equal(warnings.length, 2)
})

test('大小写成人看的样子', async () => {
  const { sizeText } = await lib()
  assert.equal(sizeText(820), '820 B')
  assert.equal(sizeText(2048), '2 KB')
  assert.equal(sizeText(5 * 1024 * 1024), '5.0 MB')
})
