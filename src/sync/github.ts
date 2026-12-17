/*
 * 用 GitHub 接口读写备份仓库。搬的博客写作台（docs/.vitepress/theme/writer/lib/github.ts）的做法：
 * - REST：登录检查、读单个文件、查分支、按 oid 读文件字节
 * - GraphQL：递归列出仓库里所有文件；一次提交多个文件（createCommitOnBranch，要么全成功要么全不生效）
 * 令牌只放在请求头 Authorization 里，不进地址、不打印。
 */
import type { GitHubClient, SyncCommitResult, SyncErrorCode, SyncFileAddition, SyncRepoFile, SyncTarget, SyncViewer } from './types'
import { SyncError } from './types'
import { base64ToBytes, base64ToText, textToBase64, contentToBase64 } from './base64'

const API = 'https://api.github.com'
const GRAPHQL = 'https://api.github.com/graphql'
/** 普通请求等 30 秒；提交可能带好几张大图片，等 2 分钟 */
const TIMEOUT = 30_000
const COMMIT_TIMEOUT = 120_000

export const TOKEN_HELP =
  '请到 GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens 新建一个令牌：Repository access 选 Only select repositories，勾上备份用的仓库；Permissions 里把 Contents 设成 Read and write。'

/** 空仓库第一个提交放的说明 */
const EMPTY_README = '# 画板笔记备份\n\n这是「画板笔记」自动备份的仓库：笔记本、页、图片都由应用自动提交，请不要手动改动这里的文件。\n\n请保持这个仓库是私有的。\n'

/** 路径每一段分别编码，/ 保留 */
const encPath = (p: string) => p.split('/').map(encodeURIComponent).join('/')

function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const data = await res.clone().json()
    return typeof data?.message === 'string' ? data.message : ''
  } catch {
    return ''
  }
}

function rateLimitError(res: Response): SyncError {
  const reset = Number(res.headers.get('x-ratelimit-reset'))
  const retry = Number(res.headers.get('retry-after'))
  const seconds = retry > 0 ? retry : reset > 0 ? reset - Date.now() / 1000 : 0
  const minutes = Math.max(1, Math.ceil(seconds / 60))
  return new SyncError('rate_limited', `请求太频繁，GitHub 暂时限制了访问。请等 ${minutes} 分钟左右再试。`)
}

function isRateLimited(res: Response, message: string): boolean {
  if (res.status !== 403 && res.status !== 429) return false
  return res.status === 429 || res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(message)
}

/** 把 GitHub 的出错响应换成给用户看的 SyncError。what：在找什么（404 时用） */
async function httpError(res: Response, what: string): Promise<SyncError> {
  const message = await errorMessage(res)
  const detail = message ? `（GitHub 的原话：${message}）` : ''
  if (isRateLimited(res, message)) return rateLimitError(res)
  if (res.status === 401) return new SyncError('unauthorized', `令牌无效或已经过期。${TOKEN_HELP}`)
  if (res.status === 403) return new SyncError('forbidden', `令牌没有权限做这件事${detail}。${TOKEN_HELP}`)
  if (res.status === 404) return new SyncError('not_found', `找不到${/^[\w-]/.test(what) ? ' ' : ''}${what}${detail}。`)
  if (res.status === 409) return new SyncError('conflict', `仓库在这期间被别处更新过${detail}。`)
  if (res.status >= 500) return new SyncError('unknown', `GitHub 暂时出了问题（${res.status}），请过一会儿再试。`)
  return new SyncError('unknown', `GitHub 拒绝了这次请求（${res.status}）${detail}。`)
}

interface GraphQLError {
  type?: string
  message?: string
}

function graphqlError(errors: GraphQLError[]): SyncError {
  const message = errors.map((e) => e.message).filter(Boolean).join('；')
  const types = errors.map((e) => e.type)
  if (/expected branch to point to/i.test(message) || types.includes('STALE_DATA')) {
    return new SyncError('conflict', '仓库在读取之后被别处更新过（例如另一台设备也在这时备份），这次没有提交。')
  }
  if (types.includes('RATE_LIMITED') || /rate limit/i.test(message)) {
    return new SyncError('rate_limited', '请求太频繁，GitHub 暂时限制了访问。请等几分钟再试。')
  }
  if (types.includes('FORBIDDEN') || /not accessible|permission/i.test(message)) {
    return new SyncError('forbidden', `令牌没有权限做这件事（GitHub 的原话：${message}）。${TOKEN_HELP}`)
  }
  if (types.includes('NOT_FOUND') || /does not exist|could not resolve/i.test(message)) {
    return new SyncError('not_found', `仓库、分支或文件不存在（GitHub 的原话：${message}）。`)
  }
  return new SyncError('unknown', `GitHub 返回了错误：${message || '没有说明'}。`)
}

interface TreeEntry {
  name: string
  type: string
  object?: {
    oid?: string
    entries?: TreeEntry[]
  } | null
}

/**
 * 备份的文件最多三层（pages/<笔记本>/<页>.json），这里列三层；再深的文件夹另外查一次。
 * 只要 oid，不要内容：内容另外用 blob 接口读，文本和图片走同一条路。
 */
const LIST_QUERY = `
fragment BackupFile on Blob { oid }
fragment BackupDir2 on Tree { entries { name type object { ...BackupFile } } }
fragment BackupDir1 on Tree { entries { name type object { ...BackupFile ...BackupDir2 } } }
fragment BackupDir0 on Tree { entries { name type object { ...BackupFile ...BackupDir1 } } }
query ListBackup($owner: String!, $name: String!, $expression: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $expression) { ...BackupDir0 }
  }
}`

const COMMIT_MUTATION = `
mutation CommitBackup($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) {
    commit { oid url }
  }
}`

interface RepoInfo {
  private?: boolean
  default_branch?: string
  permissions?: { push?: boolean }
}

export function createGitHubClient(target: SyncTarget, token: string): GitHubClient {
  const auth = String(token ?? '').trim()
  const { owner, repo, branch } = target
  const repoApi = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`

  async function send(url: string, init: { method?: string; body?: string; timeout?: number } = {}): Promise<Response> {
    // 请求头只能放可见的英文字符；复制时带进来中文、空格或换行，fetch 会直接报错，这里先说清楚
    if (!/^[\x21-\x7e]+$/.test(auth)) {
      throw new SyncError('unauthorized', '令牌格式不对：里面不能有空格、换行或中文。请重新复制 GitHub 上显示的令牌（一般以 github_pat_ 开头）。')
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${auth}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
    if (init.body !== undefined) headers['Content-Type'] = 'application/json'
    try {
      // no-store：浏览器默认会把 GitHub 的回复缓存 60 秒，刚提交完再读会读到旧内容
      return await fetch(url, {
        method: init.method ?? 'GET',
        headers,
        body: init.body,
        cache: 'no-store',
        signal: timeoutSignal(init.timeout ?? TIMEOUT)
      })
    } catch (e) {
      const name = (e as Error)?.name
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new SyncError('network', 'GitHub 很久没有回应，请检查网络后再试。')
      }
      throw new SyncError('network', '连不上 GitHub，请检查网络后再试。')
    }
  }

  /** GET 一个 REST 接口，返回 JSON。what：在找什么，出错信息里用 */
  async function getJson<T>(url: string, what: string): Promise<T> {
    const res = await send(url)
    if (!res.ok) throw await httpError(res, what)
    return (await res.json()) as T
  }

  async function graphql<T>(query: string, variables: Record<string, unknown>, timeout?: number): Promise<T> {
    const res = await send(GRAPHQL, { method: 'POST', body: JSON.stringify({ query, variables }), timeout })
    if (!res.ok) throw await httpError(res, '仓库')
    let json: { data?: T; errors?: GraphQLError[] }
    try {
      json = await res.json()
    } catch {
      throw new SyncError('unknown', 'GitHub 返回的内容读不懂，请过一会儿再试。')
    }
    if (json.errors?.length) throw graphqlError(json.errors)
    return json.data as T
  }

  /** 读一个分支最新提交的 oid。仓库还是空的返回 null；分支不存在（仓库不空）抛出 */
  async function headOid(): Promise<string | null> {
    const res = await send(`${repoApi}/git/ref/heads/${encPath(branch)}`)
    if (res.status === 409) return null // "Git Repository is empty"：一个提交都还没有
    if (res.status === 404) {
      // 也可能是仓库本身不存在，查一下说清楚
      const repoRes = await send(repoApi)
      if (repoRes.status === 404) throw new SyncError('not_found', `找不到 ${owner}/${repo} 仓库。请检查仓库地址；新建的仓库要先在 GitHub 上建好。`)
      throw new SyncError('not_found', `${owner}/${repo} 仓库里没有 ${branch} 分支。请检查设置里的分支名（一般是 main）。`)
    }
    if (!res.ok) throw await httpError(res, `${branch} 分支`)
    const ref = (await res.json()) as { object: { sha: string } }
    return ref.object.sha
  }

  /** 空仓库：用 contents 接口建第一个提交（放一个说明用的 README），分支名不是默认分支时再建一个分支 */
  async function ensureBranch(): Promise<void> {
    const info = await getJson<RepoInfo>(repoApi, `${owner}/${repo} 仓库`)
    const res = await send(`${repoApi}/contents/README.md`, {
      method: 'PUT',
      body: JSON.stringify({ message: '画板笔记：初始化备份仓库', content: textToBase64(EMPTY_README) })
    })
    if (!res.ok && res.status !== 422) throw await httpError(res, `${owner}/${repo} 仓库`)
    if (info.default_branch && info.default_branch !== branch) {
      // 默认分支（比如 master）已经建出来了，再从它建备份用的分支
      const head = await getJson<{ object: { sha: string } }>(`${repoApi}/git/ref/heads/${encPath(info.default_branch)}`, `${info.default_branch} 分支`)
      const refRes = await send(`${repoApi}/git/refs`, {
        method: 'POST',
        body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: head.object.sha })
      })
      // 422：分支已经有了（比如另一个页面刚建好），当作成功
      if (!refRes.ok && refRes.status !== 422) throw await httpError(refRes, `${branch} 分支`)
    }
  }

  async function verify(): Promise<SyncViewer> {
    const user = await getJson<{ login: string }>(`${API}/user`, '登录的用户')

    const repoRes = await send(repoApi)
    if (repoRes.status === 404 || (repoRes.status === 403 && !isRateLimited(repoRes, await errorMessage(repoRes)))) {
      throw new SyncError('not_found', `找不到 ${owner}/${repo} 仓库，或者这个令牌没有它的权限。请检查仓库地址和令牌的 Repository access。`)
    }
    if (!repoRes.ok) throw await httpError(repoRes, `${owner}/${repo} 仓库`)
    const info = (await repoRes.json()) as RepoInfo
    const canPush = info.permissions?.push === true
    if (!canPush) {
      throw new SyncError('forbidden', `登录的账号 ${user.login} 没有 ${owner}/${repo} 仓库的写权限，备份不了。${TOKEN_HELP}`)
    }

    let branchExists = true
    try {
      branchExists = (await headOid()) !== null
    } catch (e) {
      // 仓库已经确认在了，这里找不到就是分支名不对：不拦测试连接，让界面提醒；空仓库第一次备份时自动建
      if (!(e instanceof SyncError && e.code === 'not_found')) throw e
      branchExists = false
    }
    return { login: user.login, isPrivate: info.private === true, canPush, branchExists }
  }

  async function readText(path: string): Promise<string | null> {
    const res = await send(`${repoApi}/contents/${encPath(path)}?ref=${encodeURIComponent(branch)}`)
    if (res.status === 404) return null
    if (!res.ok) throw await httpError(res, path)
    const data = (await res.json()) as { type?: string; sha: string; content?: string; encoding?: string }
    if (Array.isArray(data) || data.type !== 'file') return null
    let content = data.content ?? ''
    if (data.encoding !== 'base64') {
      // 超过 1 MB 的文件 contents 接口不带内容，改从 blob 接口取
      const blob = await getJson<{ content: string; encoding: string }>(`${repoApi}/git/blobs/${data.sha}`, path)
      content = blob.content
    }
    return base64ToText(content)
  }

  async function listDir(dir: string): Promise<SyncRepoFile[]> {
    const data = await graphql<{ repository: { object: { entries?: TreeEntry[] } | null } | null }>(LIST_QUERY, {
      owner,
      name: repo,
      expression: `${branch}:${dir}`
    })
    const files: SyncRepoFile[] = []
    const pending: Promise<void>[] = []
    const walk = (entries: TreeEntry[] | undefined, prefix: string, depth: number) => {
      for (const entry of entries ?? []) {
        const path = `${prefix}/${entry.name}`
        const obj = entry.object
        if (entry.type === 'tree') {
          if (depth < 2) walk(obj?.entries, path, depth + 1)
          else pending.push(listDir(path).then((more) => void files.push(...more)))
        } else if (entry.type === 'blob' && obj?.oid) {
          files.push({ path, oid: obj.oid })
        }
      }
    }
    walk(data.repository?.object?.entries, dir, 0)
    await Promise.all(pending)
    return files
  }

  async function listFiles(): Promise<SyncRepoFile[]> {
    // 根目录：expression 写成 "main:"（branch 后面一个冒号）
    const data = await graphql<{ repository: { object: { entries?: TreeEntry[] } | null } | null }>(LIST_QUERY, {
      owner,
      name: repo,
      expression: `${branch}:`
    })
    const files: SyncRepoFile[] = []
    const pending: Promise<void>[] = []
    const walk = (entries: TreeEntry[] | undefined, prefix: string, depth: number) => {
      for (const entry of entries ?? []) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name
        const obj = entry.object
        if (entry.type === 'tree') {
          if (depth < 2) walk(obj?.entries, path, depth + 1)
          else pending.push(listDir(path).then((more) => void files.push(...more)))
        } else if (entry.type === 'blob' && obj?.oid) {
          files.push({ path, oid: obj.oid })
        }
      }
    }
    walk(data.repository?.object?.entries, '', 0)
    await Promise.all(pending)
    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  async function readBlob(oid: string): Promise<Blob> {
    const data = await getJson<{ content: string; encoding: string }>(`${repoApi}/git/blobs/${encodeURIComponent(oid)}`, '文件')
    if (data.encoding !== 'base64') throw new SyncError('unknown', 'GitHub 返回的文件内容读不懂。')
    return new Blob([base64ToBytes(data.content) as unknown as BlobPart])
  }

  async function commit(input: {
    message: string
    additions: SyncFileAddition[]
    deletions?: string[]
    expectedHeadOid?: string
  }): Promise<SyncCommitResult> {
    const expectedHeadOid = input.expectedHeadOid || (await headOid()) || undefined
    if (!expectedHeadOid) throw new SyncError('conflict', '仓库还是空的，没法提交。请先备份一次（会自动初始化仓库）。')
    const [headline, ...rest] = input.message.trim().split('\n')
    const body = rest.join('\n').trim()
    const additions = await Promise.all(
      input.additions.map(async (a) => ({ path: a.path, contents: await contentToBase64(a.content) }))
    )
    const variables = {
      input: {
        branch: { repositoryNameWithOwner: `${owner}/${repo}`, branchName: branch },
        message: body ? { headline, body } : { headline },
        expectedHeadOid,
        fileChanges: { additions, deletions: (input.deletions ?? []).map((path) => ({ path })) }
      }
    }
    let data: { createCommitOnBranch?: { commit?: { oid: string; url?: string } | null } | null }
    try {
      data = await graphql(COMMIT_MUTATION, variables, COMMIT_TIMEOUT)
    } catch (e) {
      if (e instanceof SyncError && e.code === 'network') {
        throw new SyncError('network', '网络断了，不确定这次有没有备份成功。请检查网络；恢复网络后会自动重试一次。')
      }
      throw e
    }
    const c = data?.createCommitOnBranch?.commit
    if (!c?.oid) throw new SyncError('unknown', 'GitHub 没有返回新提交的信息。')
    return { oid: c.oid, url: c.url || `https://github.com/${owner}/${repo}/commit/${c.oid}` }
  }

  return { target, verify, headOid, ensureBranch, readText, listFiles, readBlob, commit }
}

/** 从错误里取出给用户看的中文说明；不是 SyncError 时给一个兜底的说法 */
export function syncErrorMessage(e: unknown): string {
  if (e instanceof SyncError) return e.message
  // 开发时页面上注入的假客户端可能抛「像 SyncError」的错误（有认识的 code 和中文 message），也认
  const like = e as { code?: unknown; message?: unknown } | null
  const codes: SyncErrorCode[] = ['unauthorized', 'forbidden', 'not_found', 'conflict', 'rate_limited', 'network', 'invalid', 'unknown']
  if (like && typeof like.code === 'string' && codes.includes(like.code as SyncErrorCode) && typeof like.message === 'string') {
    return like.message
  }
  console.warn('[inknote-sync]', e)
  return '备份时出了点问题，请过一会儿再试。'
}
