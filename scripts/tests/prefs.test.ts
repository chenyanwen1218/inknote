/*
 * 设置（src/lib/prefs.ts）的测试：默认值、存哪、读坏了怎么办、改一项马上生效。
 * 另外看一眼每个读设置的地方在默认值下是不是还和以前一样（新建表单、自动保存、备份、导出 PDF）。
 * 运行：npm test
 */
import { src } from './_setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const lib: typeof import('../../src/lib/prefs.ts') = await import(src('lib/prefs'))
const notebook: typeof import('../../src/lib/notebook.ts') = await import(src('lib/notebook'))
const manager: typeof import('../../src/sync/manager.ts') = await import(src('sync/manager'))
const pick: typeof import('../../src/lib/export-pick.ts') = await import(src('lib/export-pick'))

/** 假 localStorage：一张表，记下来写了什么 */
function fakeStorage(init: Record<string, string> = {}) {
  const map = new Map(Object.entries(init))
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v)
  }
}

/** 存不进去的 localStorage（隐私模式、空间满了） */
const brokenStorage = {
  getItem(): string | null {
    throw new Error('不让读')
  },
  setItem(): void {
    throw new Error('不让写')
  }
}

/** prefs 是整个测试文件共用的一份，用到默认值的测试先把它拨回默认 */
function backToDefaults() {
  const s = fakeStorage()
  for (const name of Object.keys(lib.DEFAULT_PREFS) as (keyof typeof lib.DEFAULT_PREFS)[]) {
    lib.setPref(name, lib.DEFAULT_PREFS[name] as never, s)
  }
}

/* ---------- 默认值 ---------- */

test('默认值和以前写死的一样：跟系统、白色方格纸、A4 竖版、0.6 秒存一次、30 秒看一眼备份、2 秒后备份、导出 1600', () => {
  assert.deepEqual(lib.DEFAULT_PREFS, {
    theme: 'system',
    paperKind: 'grid',
    paperColor: '#ffffff',
    pageSize: 'a4-portrait',
    autosaveMs: 600,
    backupPollMs: 30_000,
    backupDebounceMs: 2000,
    exportWidth: 1600
  })
  // 新建笔记本的默认和 lib/notebook.ts 里的 DEFAULT_NOTEBOOK 是同一套
  assert.equal(lib.DEFAULT_PREFS.paperKind, notebook.DEFAULT_NOTEBOOK.paper.kind)
  assert.equal(lib.DEFAULT_PREFS.paperColor, notebook.DEFAULT_NOTEBOOK.paper.color)
  assert.equal(lib.DEFAULT_PREFS.pageSize, notebook.DEFAULT_NOTEBOOK.size)
})

test('默认值都在能选的值里面（设置页一定能把默认的那一档显示成选中）', () => {
  for (const name of Object.keys(lib.DEFAULT_PREFS) as (keyof typeof lib.DEFAULT_PREFS)[]) {
    assert.ok(
      lib.PREF_OPTIONS[name].some((o) => o.value === lib.DEFAULT_PREFS[name]),
      `${name} 的默认值不在选项里`
    )
  }
})

test('没有 localStorage（Node、隐私模式）：读出来都是默认值，改也不报错', () => {
  assert.deepEqual(lib.loadPrefs(null), lib.DEFAULT_PREFS)
  assert.equal(lib.readPref('autosaveMs', null), 600)
  assert.equal(lib.setPref('theme', 'dark', null), true)
  assert.equal(lib.prefs.theme, 'dark')
  // 改回去，别影响后面的测试
  assert.equal(lib.setPref('theme', 'system', null), true)
})

test('存哪：inknote:pref:<名字>，每一项一个键', () => {
  assert.equal(lib.prefKey('theme'), 'inknote:pref:theme')
  assert.equal(lib.prefKey('paperKind'), 'inknote:pref:paper-kind')
  assert.equal(lib.prefKey('paperColor'), 'inknote:pref:paper-color')
  assert.equal(lib.prefKey('pageSize'), 'inknote:pref:page-size')
  assert.equal(lib.prefKey('autosaveMs'), 'inknote:pref:autosave-ms')
  assert.equal(lib.prefKey('backupPollMs'), 'inknote:pref:backup-poll-ms')
  assert.equal(lib.prefKey('backupDebounceMs'), 'inknote:pref:backup-debounce-ms')
  assert.equal(lib.prefKey('exportWidth'), 'inknote:pref:export-width')
  for (const name of Object.keys(lib.PREF_KEYS) as (keyof typeof lib.PREF_KEYS)[]) {
    assert.ok(lib.prefKey(name).startsWith('inknote:pref:'))
  }
})

/* ---------- 读、写 ---------- */

test('改了就写进 localStorage（存成字符串），下次读得回来', () => {
  const s = fakeStorage()
  assert.equal(lib.setPref('paperKind', 'dotted', s), true)
  assert.equal(lib.setPref('autosaveMs', 5000, s), true)
  assert.equal(lib.setPref('exportWidth', 2000, s), true)
  assert.equal(s.map.get('inknote:pref:paper-kind'), 'dotted')
  assert.equal(s.map.get('inknote:pref:autosave-ms'), '5000')
  assert.equal(s.map.get('inknote:pref:export-width'), '2000')

  const back = lib.loadPrefs(s)
  assert.equal(back.paperKind, 'dotted')
  assert.equal(back.autosaveMs, 5000)
  assert.equal(back.exportWidth, 2000)
  // 没改过的还是默认值
  assert.equal(back.pageSize, 'a4-portrait')
  assert.equal(lib.readPref('theme', s), 'system')
})

test('存坏了（不是选项里的值、空的、不是数）：退回默认值', () => {
  const s = fakeStorage({
    'inknote:pref:theme': 'blue',
    'inknote:pref:paper-kind': '方格',
    'inknote:pref:paper-color': '#123456',
    'inknote:pref:page-size': 'a5',
    'inknote:pref:autosave-ms': '很快',
    'inknote:pref:backup-poll-ms': '',
    'inknote:pref:backup-debounce-ms': '999',
    'inknote:pref:export-width': '1600px'
  })
  assert.deepEqual(lib.loadPrefs(s), lib.DEFAULT_PREFS)
})

test('写的时候不是能选的值：不改、不写，返回 false', () => {
  backToDefaults()
  const s = fakeStorage()
  assert.equal(lib.setPref('autosaveMs', 1234, s), false)
  assert.equal(lib.setPref('paperKind', 'hexagon' as never, s), false)
  assert.equal(s.map.size, 0)
  assert.equal(lib.prefs.autosaveMs, 600)
})

test('localStorage 读不了、写不了：不报错，照样能改（只是刷新就忘）', () => {
  assert.deepEqual(lib.loadPrefs(brokenStorage), lib.DEFAULT_PREFS)
  assert.doesNotThrow(() => lib.setPref('backupPollMs', 60_000, brokenStorage))
  assert.equal(lib.prefs.backupPollMs, 60_000)
  lib.setPref('backupPollMs', 30_000, brokenStorage)
})

test('明暗：以前记在老键 inknote-theme 里，没设置过新键时接着用它', () => {
  assert.equal(lib.readPref('theme', fakeStorage({ 'inknote-theme': 'dark' })), 'dark')
  assert.equal(lib.readPref('theme', fakeStorage({ 'inknote-theme': 'light' })), 'light')
  // 老键里的怪值：还是跟系统
  assert.equal(lib.readPref('theme', fakeStorage({ 'inknote-theme': '紫色' })), 'system')
  // 新键优先
  assert.equal(lib.readPref('theme', fakeStorage({ 'inknote-theme': 'dark', 'inknote:pref:theme': 'system' })), 'system')
  // 存坏了的新键也不会去捡老键
  assert.equal(lib.readPref('theme', fakeStorage({ 'inknote-theme': 'dark', 'inknote:pref:theme': 'blue' })), 'system')
})

test('数字存成字符串也认得出来（"2000" → 2000），"02000" 这种也认', () => {
  assert.equal(lib.readPref('backupDebounceMs', fakeStorage({ 'inknote:pref:backup-debounce-ms': '10000' })), 10_000)
  assert.equal(lib.readPref('backupDebounceMs', fakeStorage({ 'inknote:pref:backup-debounce-ms': '010000' })), 10_000)
})

test('prefs 是响应式的：改一项，读的地方跟着变；notebookDefaults() 读的是它', () => {
  backToDefaults()
  const s = fakeStorage()
  assert.deepEqual(lib.notebookDefaults(), { paper: { kind: 'grid', color: '#ffffff' }, size: 'a4-portrait' })
  lib.setPref('paperKind', 'cornell', s)
  lib.setPref('paperColor', '#fdf6e3', s)
  lib.setPref('pageSize', 'wide', s)
  assert.deepEqual(lib.notebookDefaults(), { paper: { kind: 'cornell', color: '#fdf6e3' }, size: 'wide' })
  // 改回去
  lib.setPref('paperKind', 'grid', s)
  lib.setPref('paperColor', '#ffffff', s)
  lib.setPref('pageSize', 'a4-portrait', s)
  assert.deepEqual(lib.notebookDefaults(), { paper: { kind: 'grid', color: '#ffffff' }, size: 'a4-portrait' })
})

/* ---------- 每个读设置的地方：默认值下的行为和以前一样 ---------- */

test('新建笔记本的表单：不给默认值时还是白色方格纸、A4 竖版；给了就用给的（表单里还能改）', () => {
  const plain = notebook.emptyNotebookForm(new Set(['20261217']), 1734410000000)
  assert.deepEqual(plain.paper, { kind: 'grid', color: '#ffffff' })
  assert.equal(plain.size, 'a4-portrait')

  const custom = notebook.emptyNotebookForm(new Set(), 1734410000000, { paper: { kind: 'lined', color: '#fdf1f4' }, size: 'a4-landscape' })
  assert.deepEqual(custom.paper, { kind: 'lined', color: '#fdf1f4' })
  assert.equal(custom.size, 'a4-landscape')
  // 只是抄一份：改表单里的纸不会改到默认值
  custom.paper.kind = 'blank'
  assert.equal(lib.DEFAULT_PREFS.paperKind, 'grid')
})

test('备份：默认 30 秒看一眼、改动后 2 秒备份；改了设置马上跟着变', () => {
  backToDefaults()
  assert.deepEqual(manager.backupTiming(), { pollMs: 30_000, debounceMs: 2000 })
  const s = fakeStorage()
  lib.setPref('backupPollMs', 300_000, s)
  lib.setPref('backupDebounceMs', 60_000, s)
  assert.deepEqual(manager.backupTiming(), { pollMs: 300_000, debounceMs: 60_000 })
  lib.setPref('backupPollMs', 30_000, s)
  lib.setPref('backupDebounceMs', 2000, s)
  assert.deepEqual(manager.backupTiming(), { pollMs: 30_000, debounceMs: 2000 })
})

test('导出 PDF：默认的清晰度下大小估算和以前一样（10 页 4 MB），别的清晰度按面积比', () => {
  assert.equal(pick.estimateMbPerPage(), 0.4)
  assert.equal(pick.estimateMbPerPage(1600), 0.4)
  assert.equal(pick.estimateExportMb(10), 4)
  assert.equal(pick.estimateExportMb(10, 1600), 4)
  assert.ok(pick.estimateMbPerPage(1200) < pick.estimateMbPerPage(1600))
  assert.ok(pick.estimateMbPerPage(2000) > pick.estimateMbPerPage(1600))
  // 宽度不对（0、负数、不是数）时按默认的算
  assert.equal(pick.estimateMbPerPage(0), 0.4)
  assert.equal(pick.estimateMbPerPage(Number.NaN), 0.4)
})

/**
 * 下面三条是「接线」：.vue 里的代码 Node 里跑不起来，只好看一眼源码，
 * 免得以后有人把它又写死。
 */
const read = (file: string) => readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8')

test('接线：画板的自动保存用设置里的间隔（不再写死 600）', () => {
  const s = read('host/InkHost.vue')
  assert.match(s, /setTimeout\(flush, prefs\.autosaveMs\)/)
  assert.doesNotMatch(s, /setTimeout\(flush, 600\)/)
})

test('接线：导出弹窗的清晰度一开始用设置里的，导出时传进去', () => {
  const s = read('components/notebooks/ExportPdfDialog.vue')
  assert.match(s, /const width = ref\(prefs\.exportWidth\)/)
  assert.match(s, /imageWidth: width\.value/)
})

test('接线：新建笔记本的表单用设置里的纸和页面大小', () => {
  const s = read('components/notebooks/NotebookFormDialog.vue')
  assert.match(s, /emptyNotebookForm\(taken\.value, Date\.now\(\), notebookDefaults\(\)\)/)
})

test('接线：明暗跟着设置走，系统变了「跟随系统」也变', () => {
  const s = read('App.vue')
  assert.match(s, /prefs\.theme === 'system'/)
  assert.match(s, /prefers-color-scheme: dark/)
  assert.match(s, /setPref\('theme'/)
})

test('接线：设置页在 #/settings，顶栏有个「设置」按钮', () => {
  assert.match(read('router.ts'), /'#\/settings'/)
  const app = read('App.vue')
  assert.match(app, /href="#\/settings"[^>]*aria-label="设置"/)
})
