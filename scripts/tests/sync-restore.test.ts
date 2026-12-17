/*
 * 恢复：备份出来再恢复回去，内容要一模一样；坏的 JSON 跳过并提醒；没有备份时的中文提示；取消。
 * 用假的 GitHub（内存里的仓库），不连网。
 */
import './_setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFakeGitHub, createFakeStore, makeSnapshot, blobOf, blobBytes, type FakeGitHub } from './_fake.ts'

const { runBackup }: typeof import('../../src/sync/backup.ts') = await import('../../src/sync/backup.ts')
const { downloadBackup, peekBackup }: typeof import('../../src/sync/restore.ts') = await import('../../src/sync/restore.ts')

const NOW = 1734410000000

async function backupSnapshot(github: FakeGitHub, snapshot = makeSnapshot()) {
  const result = await runBackup({ snapshot, client: github, last: null, now: NOW })
  assert.equal(result.changed, true)
  return result
}

/** 整份数据比一比：笔记本、页按内容比，图片、背景图按字节比 */
async function assertSameData(actual: import('../../src/store/types.ts').StoreSnapshot, expected: import('../../src/store/types.ts').StoreSnapshot) {
  const byId = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1))
  assert.deepEqual(byId(actual.notebooks), byId(expected.notebooks))
  assert.deepEqual(byId(actual.pages), byId(expected.pages))
  assert.equal(actual.images.length, expected.images.length)
  for (const img of expected.images) {
    const got = actual.images.find((x) => x.src === img.src)
    assert.ok(got, `恢复出来的图片里应该有 ${img.src}`)
    assert.deepEqual(await blobBytes(got.blob), await blobBytes(img.blob))
    assert.equal(got.width, img.width)
    assert.equal(got.height, img.height)
    assert.equal(got.ext, img.ext)
    assert.equal(got.updated, img.updated)
  }
  assert.equal(actual.backgrounds.length, expected.backgrounds.length)
  for (const bg of expected.backgrounds) {
    const got = actual.backgrounds.find((x) => x.src === bg.src)
    assert.ok(got, `恢复出来的背景图里应该有 ${bg.src}`)
    assert.deepEqual(await blobBytes(got.blob), await blobBytes(bg.blob))
    assert.equal(got.width, bg.width)
    assert.equal(got.height, bg.height)
    assert.equal(got.ext, bg.ext)
  }
}

test('往返：备份出来 → 恢复到一台空设备，内容一模一样', async () => {
  const github = createFakeGitHub()
  const original = makeSnapshot()
  await backupSnapshot(github, original)

  // 新设备：空的
  const newDevice = createFakeStore()
  const progress: string[] = []
  const { data, manifest, warnings } = await downloadBackup(github, { onProgress: (p) => progress.push(`${p.phase} ${p.done}/${p.total}`) })
  assert.deepEqual(warnings, [])
  assert.equal(manifest.notebooks, 2)
  assert.ok(progress[0].startsWith('download 0/'), progress.join(' | '))
  assert.match(progress[progress.length - 1], /^download \d+\/\d+$/)
  await newDevice.restore(data)
  await assertSameData(newDevice.data, original)
})

test('恢复之后再备份：内容没变，什么都不用重新上传', async () => {
  const github = createFakeGitHub()
  await backupSnapshot(github)
  const { data, manifest } = await downloadBackup(github)
  // 恢复时记下的备份记录（manager.restoreNow 就是这么记的）
  const { buildBackupFiles, fingerprintFiles, runBackup } = await import('../../src/sync/backup.ts')
  const { files } = buildBackupFiles(data, NOW + 5000)
  const restoredState = { targetKey: 'me/backup#main', time: manifest.backedUpAt, files: await fingerprintFiles(files) }
  const again = await runBackup({ snapshot: data, client: github, last: restoredState, now: NOW + 6000 })
  assert.equal(again.changed, false, JSON.stringify(again.state?.files && Object.keys(again.state.files)))
})

test('peekBackup：空仓库返回 null；备份过返回 manifest；不是画板笔记的备份要报错', async () => {
  assert.equal(await peekBackup(createFakeGitHub()), null)

  const github = createFakeGitHub()
  await backupSnapshot(github)
  const manifest = await peekBackup(github)
  assert.ok(manifest)
  assert.equal(manifest.notebooks, 2)

  const wrong = createFakeGitHub({ seed: { 'manifest.json': JSON.stringify({ app: 'something-else' }) } })
  await assert.rejects(peekBackup(wrong), (e: unknown) => (e as { code?: string }).code === 'invalid')
})

test('没有备份时恢复：中文提示「这个仓库里还没有备份」', async () => {
  await assert.rejects(
    downloadBackup(createFakeGitHub()),
    (e: unknown) => {
      const err = e as { code?: string; message?: string }
      assert.equal(err.code, 'not_found')
      assert.match(String(err.message), /还没有备份/)
      return true
    }
  )
})

test('坏的页 JSON：跳过并提醒，别的照常恢复，页顺序里不留缺的页', async () => {
  const github = createFakeGitHub()
  await backupSnapshot(github)
  github.repo.set('pages/20261217-js-notes/p1.json', '{这不是 JSON')
  const { data, warnings } = await downloadBackup(github)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /pages\/20261217-js-notes\/p1\.json/)
  assert.equal(data.pages.length, 2)
  const nb1 = data.notebooks.find((n) => n.id === 'nb1')
  assert.deepEqual(nb1?.pageOrder, ['p2'], '坏掉的页不能留在页顺序里')
})

test('不属于任何笔记本的页：跳过并提醒', async () => {
  const github = createFakeGitHub()
  await backupSnapshot(github)
  github.repo.set('pages/ghost/p9.json', JSON.stringify({ id: 'p9', notebookId: 'ghost', doc: { v: 1 }, updated: 1 }))
  const { data, warnings } = await downloadBackup(github)
  assert.ok(warnings.some((w) => w.includes('p9.json') && w.includes('不在备份里')), warnings.join(' | '))
  assert.ok(!data.pages.some((p) => p.id === 'p9'))
})

test('图片、背景图恢复成原来的本机地址，字节和大小信息都在', async () => {
  const github = createFakeGitHub()
  const snapshot = makeSnapshot()
  snapshot.images.push({ src: '/ink/images/ef56.png', blob: blobOf(333, 9), width: 12, height: 34, ext: 'png', updated: 1734400003000 })
  await backupSnapshot(github, snapshot)
  const { data } = await downloadBackup(github)
  const png = data.images.find((x) => x.src === '/ink/images/ef56.png')
  assert.ok(png)
  assert.equal(png.blob.type, 'image/png')
  assert.equal(png.updated, 1734400003000)
  assert.deepEqual(await blobBytes(png.blob), await blobBytes(snapshot.images[1].blob))
  const bg = data.backgrounds.find((x) => x.src === 'local:cd34')
  assert.ok(bg)
  assert.equal(bg.blob.type, 'image/jpeg')
})

test('恢复可以取消：抛 AbortError，不会半路调 restore', async () => {
  const github = createFakeGitHub()
  await backupSnapshot(github)
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(downloadBackup(github, { signal: ac.signal }), (e: unknown) => (e as Error).name === 'AbortError')
})
