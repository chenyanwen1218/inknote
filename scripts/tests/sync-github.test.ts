/*
 * GitHub 客户端。不连真的 GitHub：把 globalThis.fetch 换成假的，检查请求的地址、请求头、
 * GraphQL 的结构、提交内容的 base64（中文和图片字节），以及出错时转成的中文错误。
 * 运行：npm run test（node --test "scripts/tests/*.test.ts"）
 */
import './_setup.ts'
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'

const { createGitHubClient }: typeof import('../../src/sync/github.ts') = await import('../../src/sync/github.ts')
const { SyncError }: typeof import('../../src/sync/types.ts') = await import('../../src/sync/types.ts')
type SyncErrorType = InstanceType<typeof SyncError>

const TOKEN = 'github_pat_11ABCDEF0123456789_secretPart'
const target = { owner: 'me', repo: 'backup', branch: 'main' }
const REPO = 'https://api.github.com/repos/me/backup'

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: any
}
type Handler = (call: Call) => Response | Promise<Response>

const realFetch = globalThis.fetch
let calls: Call[] = []

/** 换上假的 fetch：按顺序记下每次请求，交给 handler 回复 */
function fakeFetch(handler: Handler) {
  calls = []
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const call: Call = {
      url: String(input),
      method: init.method ?? 'GET',
      headers: { ...(init.headers as Record<string, string>) },
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
}
afterEach(() => {
  globalThis.fetch = realFetch
})

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
/** GitHub 返回的 base64 每 60 个字符换一行 */
const wrapped = (s: string) => s.replace(/.{60}/g, '$&\n')

/** 每个请求都要带的请求头，令牌不能出现在地址里 */
function checkCommon() {
  assert.ok(calls.length > 0)
  for (const c of calls) {
    assert.ok(c.url.startsWith('https://api.github.com/'), c.url)
    assert.ok(!c.url.includes(TOKEN), '令牌不能出现在地址里')
    assert.equal(c.headers.Authorization, `Bearer ${TOKEN}`)
    assert.equal(c.headers.Accept, 'application/vnd.github+json')
    assert.equal(c.headers['X-GitHub-Api-Version'], '2022-11-28')
  }
}

async function rejects(p: Promise<unknown>, code: string, pattern?: RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof SyncError, `应该是 SyncError，实际是 ${e}`)
    const err = e as SyncErrorType
    assert.equal(err.code, code, err.message)
    if (pattern) assert.match(err.message, pattern)
    assert.ok(!err.message.includes(TOKEN), '错误信息里不能有令牌')
    return true
  })
}

/* ---------- 测试连接 ---------- */

test('测试连接：令牌能用、仓库在、有写权限、私有', async () => {
  fakeFetch((c) => {
    if (c.url === 'https://api.github.com/user') return json(200, { login: 'me' })
    if (c.url === REPO) return json(200, { private: true, default_branch: 'main', permissions: { push: true } })
    if (c.url === `${REPO}/git/ref/heads/main`) return json(200, { object: { sha: 'abc123' } })
    throw new Error(`没有预料到的请求 ${c.url}`)
  })
  const viewer = await createGitHubClient(target, TOKEN).verify()
  assert.deepEqual(viewer, { login: 'me', isPrivate: true, canPush: true, branchExists: true })
  checkCommon()
})

test('测试连接：仓库不是私有的能看出来（isPrivate false），界面好提醒', async () => {
  fakeFetch((c) => {
    if (c.url === 'https://api.github.com/user') return json(200, { login: 'me' })
    if (c.url === REPO) return json(200, { private: false, permissions: { push: true } })
    return json(200, { object: { sha: 'abc123' } })
  })
  const viewer = await createGitHubClient(target, TOKEN).verify()
  assert.equal(viewer.isPrivate, false)
})

test('测试连接：令牌无效 → 中文提示「令牌无效或已经过期」', async () => {
  fakeFetch(() => json(401, { message: 'Bad credentials' }))
  await rejects(createGitHubClient(target, TOKEN).verify(), 'unauthorized', /令牌无效或已经过期/)
})

test('测试连接：没有写权限 → 中文提示', async () => {
  fakeFetch((c) => {
    if (c.url === 'https://api.github.com/user') return json(200, { login: 'me' })
    return json(200, { private: true, permissions: { push: false } })
  })
  await rejects(createGitHubClient(target, TOKEN).verify(), 'forbidden', /没有 me\/backup 仓库的写权限/)
})

test('测试连接：仓库不存在 → 中文提示', async () => {
  fakeFetch((c) => {
    if (c.url === 'https://api.github.com/user') return json(200, { login: 'me' })
    return json(404, { message: 'Not Found' })
  })
  await rejects(createGitHubClient(target, TOKEN).verify(), 'not_found', /找不到 me\/backup 仓库/)
})

test('测试连接：限流（403 + remaining 0）→ 提示等几分钟', async () => {
  fakeFetch(() =>
    json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 600) })
  )
  await rejects(createGitHubClient(target, TOKEN).verify(), 'rate_limited', /请等 \d+ 分钟左右再试/)
})

test('测试连接：网络不通 → 中文提示', async () => {
  fakeFetch(() => {
    throw new TypeError('Failed to fetch')
  })
  await rejects(createGitHubClient(target, TOKEN).verify(), 'network', /连不上 GitHub/)
})

test('令牌里混进了中文：直接说格式不对，不发请求', async () => {
  fakeFetch(() => json(200, {}))
  await rejects(createGitHubClient(target, 'github_pat_中文').verify(), 'unauthorized', /格式不对/)
  assert.equal(calls.length, 0)
})

test('空仓库（409）：测试连接照样成功，只是分支还不存在', async () => {
  fakeFetch((c) => {
    if (c.url === 'https://api.github.com/user') return json(200, { login: 'me' })
    if (c.url === REPO) return json(200, { private: true, default_branch: 'main', permissions: { push: true } })
    return json(409, { message: 'Git Repository is empty.' })
  })
  const viewer = await createGitHubClient(target, TOKEN).verify()
  assert.equal(viewer.branchExists, false)
})

/* ---------- headOid ---------- */

test('headOid：正常拿到；空仓库返回 null', async () => {
  fakeFetch(() => json(200, { object: { sha: 'abc123' } }))
  assert.equal(await createGitHubClient(target, TOKEN).headOid(), 'abc123')

  fakeFetch(() => json(409, { message: 'Git Repository is empty.' }))
  assert.equal(await createGitHubClient(target, TOKEN).headOid(), null)
})

test('headOid：分支名不对 → 说清楚没有这个分支', async () => {
  fakeFetch((c) => {
    if (c.url.startsWith(`${REPO}/git/ref/`)) return json(404, { message: 'Not Found' })
    return json(200, { private: true, permissions: { push: true } })
  })
  await rejects(createGitHubClient(target, TOKEN).headOid(), 'not_found', /没有 main 分支/)
})

/* ---------- 提交 ---------- */

test('提交：一次提交多个文件，带 expectedHeadOid，内容 base64（中文和图片字节）', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  fakeFetch(() => json(200, { data: { createCommitOnBranch: { commit: { oid: 'new-oid', url: 'https://github.com/me/backup/commit/new-oid' } } } }))
  const client = createGitHubClient(target, TOKEN)
  const result = await client.commit({
    message: '画板笔记：备份 1 本笔记本 · 2 页',
    additions: [
      { path: 'notebooks/20261217-js-notes.json', content: '{"title":"你好，笔记本"}' },
      { path: 'images/ab12.webp', content: new Blob([png as unknown as BlobPart]) }
    ],
    deletions: ['pages/old/p9.json'],
    expectedHeadOid: 'head-1'
  })
  assert.equal(result.oid, 'new-oid')
  assert.equal(result.url, 'https://github.com/me/backup/commit/new-oid')

  const c = calls[0]
  assert.equal(c.url, 'https://api.github.com/graphql')
  assert.match(c.body.query, /createCommitOnBranch/)
  const input = c.body.variables.input
  assert.deepEqual(input.branch, { repositoryNameWithOwner: 'me/backup', branchName: 'main' })
  assert.equal(input.expectedHeadOid, 'head-1')
  assert.equal(input.message.headline, '画板笔记：备份 1 本笔记本 · 2 页')
  const adds = input.fileChanges.additions
  assert.equal(adds.length, 2)
  assert.deepEqual(Buffer.from(adds[0].contents, 'base64').toString('utf8'), '{"title":"你好，笔记本"}')
  assert.deepEqual([...Buffer.from(adds[1].contents, 'base64')], [...png])
  assert.deepEqual(input.fileChanges.deletions, [{ path: 'pages/old/p9.json' }])
  checkCommon()
})

test('提交：别处先提交了（STALE_DATA）→ conflict，中文说明', async () => {
  fakeFetch(() => json(200, { errors: [{ type: 'STALE_DATA', message: 'Expected branch to point to "head-1" but it did not.' }] }))
  await rejects(
    createGitHubClient(target, TOKEN).commit({ message: 'x', additions: [{ path: 'a.json', content: '{}' }], expectedHeadOid: 'head-1' }),
    'conflict',
    /被别处更新过/
  )
})

test('提交：中途断网 → 说清楚「不确定有没有备份成功」', async () => {
  fakeFetch(() => {
    throw new TypeError('Failed to fetch')
  })
  await rejects(
    createGitHubClient(target, TOKEN).commit({ message: 'x', additions: [{ path: 'a.json', content: '{}' }], expectedHeadOid: 'head-1' }),
    'network',
    /不确定这次有没有备份成功/
  )
})

/* ---------- 读 ---------- */

test('readText：contents 接口的 base64（带换行）能读回来；不存在返回 null', async () => {
  const text = JSON.stringify({ title: '中文标题' })
  fakeFetch((c) => {
    if (c.url.includes('/contents/manifest.json')) return json(200, { type: 'file', sha: 's1', encoding: 'base64', content: wrapped(b64(text)) })
    return json(404, { message: 'Not Found' })
  })
  const client = createGitHubClient(target, TOKEN)
  assert.equal(await client.readText('manifest.json'), text)
  assert.equal(await client.readText('nope.json'), null)
})

test('readText：大文件（contents 不带内容）改从 blobs 接口取', async () => {
  const text = JSON.stringify({ big: '大'.repeat(10) })
  fakeFetch((c) => {
    if (c.url.includes('/contents/')) return json(200, { type: 'file', sha: 'blob-sha', encoding: 'none', content: '' })
    if (c.url.includes('/git/blobs/blob-sha')) return json(200, { encoding: 'base64', content: b64(text) })
    throw new Error(`没有预料到的请求 ${c.url}`)
  })
  assert.equal(await createGitHubClient(target, TOKEN).readText('manifest.json'), text)
})

test('readBlob：图片的字节原样读回来', async () => {
  const png = new Uint8Array([1, 2, 3, 250, 251])
  fakeFetch(() => json(200, { encoding: 'base64', content: Buffer.from(png).toString('base64') }))
  const blob = await createGitHubClient(target, TOKEN).readBlob('blob-sha')
  assert.deepEqual([...Buffer.from(await blob.arrayBuffer())], [...png])
})

test('listFiles：递归列出所有文件，按路径排好', async () => {
  fakeFetch((c) => {
    assert.equal(c.url, 'https://api.github.com/graphql')
    assert.equal(c.body.variables.expression, 'main:')
    return json(200, {
      data: {
        repository: {
          object: {
            entries: [
              { name: 'notebooks', type: 'tree', object: { entries: [{ name: '20261217-js-notes.json', type: 'blob', object: { oid: 'o-nb1' } }] } },
              {
                name: 'pages',
                type: 'tree',
                object: { entries: [{ name: '20261217-js-notes', type: 'tree', object: { entries: [{ name: 'p1.json', type: 'blob', object: { oid: 'o-p1' } }] } }] }
              },
              { name: 'manifest.json', type: 'blob', object: { oid: 'o-m' } },
              { name: 'README.md', type: 'blob', object: { oid: 'o-r' } }
            ]
          }
        }
      }
    })
  })
  const files = await createGitHubClient(target, TOKEN).listFiles()
  assert.deepEqual(files, [
    { path: 'manifest.json', oid: 'o-m' },
    { path: 'notebooks/20261217-js-notes.json', oid: 'o-nb1' },
    { path: 'pages/20261217-js-notes/p1.json', oid: 'o-p1' },
    { path: 'README.md', oid: 'o-r' }
  ].sort((a, b) => (a.path < b.path ? -1 : 1)))
})

/* ---------- 空仓库初始化 ---------- */

test('ensureBranch：空仓库放一个 README，默认分支名不同时再建分支', async () => {
  fakeFetch((c) => {
    if (c.method === 'GET' && c.url === REPO) return json(200, { default_branch: 'master', permissions: { push: true } })
    if (c.method === 'PUT' && c.url === `${REPO}/contents/README.md`) {
      assert.ok(Buffer.from(c.body.content, 'base64').toString('utf8').includes('画板笔记'), 'README 要说明这是备份仓库')
      return json(201, { content: {} })
    }
    if (c.method === 'GET' && c.url === `${REPO}/git/ref/heads/master`) return json(200, { object: { sha: 'master-head' } })
    if (c.method === 'POST' && c.url === `${REPO}/git/refs`) {
      assert.deepEqual(c.body, { ref: 'refs/heads/main', sha: 'master-head' })
      return json(201, {})
    }
    throw new Error(`没有预料到的请求 ${c.method} ${c.url}`)
  })
  await createGitHubClient(target, TOKEN).ensureBranch()
  assert.equal(calls.length, 4)
})
