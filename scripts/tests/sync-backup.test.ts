/*
 * 备份：文件布局、分批、expectedHeadOid 撞车重试、只备份变化的、删除、空仓库初始化、取消。
 * 用假的 GitHub（内存里的仓库），不连网。
 */
import './_setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFakeGitHub, createFakeStore, makeNotebook, makePage, makeSnapshot, blobOf, type FakeGitHub } from './_fake.ts'

const backup: typeof import('../../src/sync/backup.ts') = await import('../../src/sync/backup.ts')
const { runBackup, buildBackupFiles, BATCH_BYTES } = backup

const NOW = 1734410000000

function run(github: FakeGitHub, store: ReturnType<typeof createFakeStore>, last: import('../../src/sync/types.ts').BackupState | null = null, extra: Partial<Parameters<typeof runBackup>[0]> = {}) {
  return runBackup({ snapshot: store.data, client: github, last, now: NOW, ...extra })
}

/* ---------- 文件布局 ---------- */

test('文件布局：manifest、notebooks/、pages/<笔记本>/、images/、backgrounds/', async () => {
  const github = createFakeGitHub()
  const store = createFakeStore(makeSnapshot())
  const result = await run(github, store)

  assert.equal(result.changed, true)
  assert.deepEqual(
    [...github.repo.keys()].sort(),
    [
      'backgrounds/cd34.jpg',
      'images/ab12.webp',
      'manifest.json',
      'notebooks/20261217-diary.json',
      'notebooks/20261217-js-notes.json',
      'pages/20261217-diary/p3.json',
      'pages/20261217-js-notes/p1.json',
      'pages/20261217-js-notes/p2.json'
    ],
    JSON.stringify([...github.repo.keys()].sort())
  )

  const manifest = JSON.parse(github.repo.get('manifest.json') as string)
  assert.equal(manifest.app, 'inknote')
  assert.equal(manifest.format, 1)
  assert.equal(manifest.backedUpAt, NOW)
  assert.equal(manifest.notebooks, 2)
  assert.equal(manifest.pages, 3)
  assert.equal(manifest.images, 1)
  assert.equal(manifest.backgrounds, 1)
  assert.deepEqual(manifest.imageMeta, [{ src: '/ink/images/ab12.webp', width: 800, height: 600, ext: 'webp', updated: 1734400002000 }])
  assert.deepEqual(manifest.backgroundMeta, [{ src: 'local:cd34', width: 1000, height: 1414, ext: 'jpg' }])

  // 笔记本文件里有页的顺序
  const nb = JSON.parse(github.repo.get('notebooks/20261217-js-notes.json') as string)
  assert.deepEqual(nb.pageOrder, ['p1', 'p2'])
  assert.equal(nb.title, '笔记本 20261217-js-notes')

  // 页文件里有这一页的 InkDoc
  const page = JSON.parse(github.repo.get('pages/20261217-js-notes/p1.json') as string)
  assert.equal(page.notebookId, 'nb1')
  assert.match(JSON.stringify(page.doc), /你好/)

  // 图片、背景图是原样的字节
  const img = github.repo.get('images/ab12.webp') as Blob
  assert.equal(img.size, 1024)
  assert.equal((github.repo.get('backgrounds/cd34.jpg') as Blob).size, 2048)

  // manifest 放最后一批（它出现 = 整个备份完成）
  const lastCommit = github.commits[github.commits.length - 1]
  assert.ok(lastCommit.additions.some((a) => a.path === 'manifest.json'))
  assert.match(lastCommit.message, /备份 2 本笔记本 · 3 页/)
  assert.deepEqual(result.warnings, [])
})

test('名字不合规定的页、图片跳过并记在 warnings 里，不坏整次备份', async () => {
  const snapshot = makeSnapshot()
  snapshot.pages.push(makePage('///', 'nb1'))
  snapshot.images.push({ src: '/ink/images/../奇怪.webp', blob: blobOf(10), width: 1, height: 1, ext: 'webp', updated: 0 })
  const result = await runBackup({ snapshot, client: createFakeGitHub(), last: null, now: NOW })
  assert.equal(result.warnings.length, 2)
  assert.match(result.warnings[0], /页的编号/)
  assert.match(result.warnings[1], /图片的地址/)
})

/* ---------- 分批 ---------- */

test('大图片分批：每批约 8MB，manifest 在最后一批，expectedHeadOid 一批接一批', async () => {
  const github = createFakeGitHub()
  const snapshot = makeSnapshot()
  snapshot.images = [
    { src: '/ink/images/big1.webp', blob: blobOf(4 * 1024 * 1024, 1), width: 1, height: 1, ext: 'webp', updated: 0 },
    { src: '/ink/images/big2.webp', blob: blobOf(4 * 1024 * 1024, 2), width: 1, height: 1, ext: 'webp', updated: 0 },
    { src: '/ink/images/big3.webp', blob: blobOf(4 * 1024 * 1024, 3), width: 1, height: 1, ext: 'webp', updated: 0 }
  ]
  const progress: string[] = []
  const result = await runBackup({ snapshot, client: github, last: null, now: NOW, onProgress: (p) => progress.push(`${p.phase} ${p.done}/${p.total}`) })

  assert.ok(result.batches >= 2, `应该分了好几批，实际 ${result.batches}`)
  const ours = github.commits.filter((c) => c.additions.length > 0)
  assert.equal(ours.length, result.batches)
  for (const c of ours) {
    const total = c.additions.reduce((s, a) => s + a.bytes, 0)
    assert.ok(total <= BATCH_BYTES, `一批不能超过 ${BATCH_BYTES}，实际 ${total}`)
  }
  assert.ok(!ours[0].additions.some((a) => a.path === 'manifest.json'), 'manifest 不在第一批')
  assert.ok(ours[ours.length - 1].additions.some((a) => a.path === 'manifest.json'), 'manifest 在最后一批')
  assert.match(ours[0].message, /第 1 批，共 \d+ 批/)
  // expectedHeadOid 对不上的话假 GitHub 会抛 conflict，这里没抛就说明一批接一批是对的
  assert.equal(progress[0], 'prepare 0/1')
  assert.ok(progress.includes(`upload ${result.batches}/${result.batches}`), progress.join(' | '))
})

/* ---------- 只备份变化的 ---------- */

test('只备份变化的：没改就什么都不提交；改一页只提交那一页 + manifest', async () => {
  const github = createFakeGitHub()
  const snapshot = makeSnapshot()
  const first = await runBackup({ snapshot, client: github, last: null, now: NOW })
  assert.equal(first.changed, true)
  assert.ok(first.state)
  const commitsAfterFirst = github.commits.length

  // 没改：不提交
  const second = await runBackup({ snapshot, client: github, last: first.state, now: NOW + 1000 })
  assert.equal(second.changed, false)
  assert.equal(github.commits.length, commitsAfterFirst, '没改不该有新提交')

  // 改一页：只有这一页和 manifest
  snapshot.pages[1] = { ...snapshot.pages[1], updated: NOW + 2000, doc: { ...snapshot.pages[1].doc, v: 2 } as never }
  const third = await runBackup({ snapshot, client: github, last: second.state, now: NOW + 2000 })
  assert.equal(third.changed, true)
  const lastCommit = github.commits[github.commits.length - 1]
  assert.deepEqual(lastCommit.additions.map((a) => a.path).sort(), ['manifest.json', 'pages/20261217-js-notes/p2.json'])
})

test('删掉的笔记本、页、图片：从仓库里一起删掉', async () => {
  const github = createFakeGitHub()
  const snapshot = makeSnapshot()
  const first = await runBackup({ snapshot, client: github, last: null, now: NOW })

  snapshot.notebooks = snapshot.notebooks.filter((n) => n.id !== 'nb2')
  snapshot.pages = snapshot.pages.filter((p) => p.notebookId !== 'nb2')
  snapshot.images = []
  const result = await runBackup({ snapshot, client: github, last: first.state, now: NOW + 1000 })
  assert.equal(result.changed, true)
  const lastCommit = github.commits[github.commits.length - 1]
  assert.deepEqual(lastCommit.deletions.sort(), ['images/ab12.webp', 'notebooks/20261217-diary.json', 'pages/20261217-diary/p3.json'])
  assert.ok(!github.repo.has('notebooks/20261217-diary.json'))
  assert.ok(!github.repo.has('images/ab12.webp'))
})

test('换了仓库（上次备份记录是别的仓库的）：当作第一次，全量提交，不删东西', async () => {
  const github = createFakeGitHub({ seed: { 'notebooks/old.json': '{}' } })
  const snapshot = makeSnapshot()
  const first = await runBackup({ snapshot, client: github, last: null, now: NOW })
  const moved = createFakeGitHub()
  const result = await runBackup({ snapshot, client: moved, last: { ...first.state!, targetKey: 'someone/else#main' }, now: NOW + 1 })
  assert.equal(result.changed, true)
  assert.ok(github.repo.has('notebooks/old.json'), '原来仓库的文件不该被动')
  const lastCommit = moved.commits[moved.commits.length - 1]
  assert.equal(lastCommit.deletions.length, 0)
})

test('本机被浏览器清空（0 本笔记本）：不把仓库里的备份删掉，只提醒', async () => {
  const github = createFakeGitHub()
  const first = await runBackup({ snapshot: makeSnapshot(), client: github, last: null, now: NOW })
  const commitsBefore = github.commits.length
  const result = await runBackup({
    snapshot: { notebooks: [], pages: [], images: [], backgrounds: [] },
    client: github,
    last: first.state,
    now: NOW + 1000
  })
  assert.equal(result.changed, false)
  assert.equal(github.commits.length, commitsBefore, '不该提交')
  assert.ok(github.repo.has('notebooks/20261217-js-notes.json'), '仓库里的备份要还在')
  assert.match(result.warnings[0], /防止误删/)
})

/* ---------- 撞车重试 ---------- */

test('撞上别处的提交：重新读一次位置再试一次，成功', async () => {
  const github = createFakeGitHub()
  github.injectForeignCommitOnce()
  const result = await runBackup({ snapshot: makeSnapshot(), client: github, last: null, now: NOW })
  assert.equal(result.changed, true)
  // 别的设备那条提交还在，我们的备份也进去了
  assert.ok(github.commits.some((c) => c.message === '别的设备的提交'))
  assert.ok(github.repo.has('manifest.json'))
  assert.ok(github.commitAttempts >= 2)
})

test('一直撞车（比如另一台设备正在备份）：报中文的 conflict 错误', async () => {
  const github = createFakeGitHub()
  github.failCommits = 5
  await assert.rejects(
    runBackup({ snapshot: makeSnapshot(), client: github, last: null, now: NOW }),
    (e: unknown) => {
      const err = e as { name?: string; code?: string; message?: string }
      assert.equal(err.code, 'conflict')
      assert.match(String(err.message), /另一台设备正在备份/)
      return true
    }
  )
})

/* ---------- 空仓库、取消 ---------- */

test('空仓库：先初始化（ensureBranch），再正常备份', async () => {
  const github = createFakeGitHub({ empty: true })
  const result = await runBackup({ snapshot: makeSnapshot(), client: github, last: null, now: NOW })
  assert.equal(github.branchEnsured, true)
  assert.equal(result.changed, true)
  assert.ok(github.repo.has('manifest.json'))
})

test('第一次备份、一本笔记本都没有：也提交一次 manifest，用户能看到「备份过了」', async () => {
  const github = createFakeGitHub()
  const result = await runBackup({ snapshot: { notebooks: [], pages: [], images: [], backgrounds: [] }, client: github, last: null, now: NOW })
  assert.equal(result.changed, true)
  assert.deepEqual([...github.repo.keys()], ['manifest.json'])
  const manifest = JSON.parse(github.repo.get('manifest.json') as string)
  assert.equal(manifest.notebooks, 0)
})

test('取消（AbortSignal）：批次之间停下来，抛 AbortError', async () => {
  const github = createFakeGitHub()
  const snapshot = makeSnapshot()
  snapshot.images = [
    { src: '/ink/images/big1.webp', blob: blobOf(5 * 1024 * 1024, 1), width: 1, height: 1, ext: 'webp', updated: 0 },
    { src: '/ink/images/big2.webp', blob: blobOf(5 * 1024 * 1024, 2), width: 1, height: 1, ext: 'webp', updated: 0 }
  ]
  const ac = new AbortController()
  // 第一批刚提交完就取消
  let uploads = 0
  await assert.rejects(
    runBackup({
      snapshot,
      client: github,
      last: null,
      now: NOW,
      signal: ac.signal,
      onProgress: (p) => {
        if (p.phase === 'upload' && p.done > uploads) {
          uploads = p.done
          ac.abort()
        }
      }
    }),
    (e: unknown) => (e as Error).name === 'AbortError'
  )
  assert.ok(github.commits.length <= 1, '取消后不该继续提交')
})

/* ---------- buildBackupFiles 单独检查 ---------- */

test('笔记本 slug 重复：后面的备份成 slug-2，并记一条提醒', () => {
  const snapshot = makeSnapshot()
  snapshot.notebooks[1] = { ...snapshot.notebooks[1], slug: '20261217-js-notes' }
  const { files, warnings } = buildBackupFiles(snapshot, NOW)
  const paths = files.map((f) => f.path)
  assert.ok(paths.includes('notebooks/20261217-js-notes.json'))
  assert.ok(paths.includes('notebooks/20261217-js-notes-2.json'))
  // 第二本笔记本的页也跟着挪到新的文件夹
  assert.ok(paths.includes('pages/20261217-js-notes-2/p3.json'))
  assert.match(warnings[0], /重复/)
})
