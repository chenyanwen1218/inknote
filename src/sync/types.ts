/*
 * 「备份到 GitHub 的私有仓库」的共用类型。
 * github.ts 实现 GitHubClient；backup.ts、restore.ts、manager.ts 按这里的约定来；
 * 测试里换成一个假的客户端（scripts/tests/sync-*.test.ts），不连真的 GitHub。
 * 不依赖 Vue，Node 里也能跑（测试用）。
 */

/** 备份仓库：哪个账号的哪个仓库、哪个分支 */
export interface SyncTarget {
  owner: string
  repo: string
  branch: string
}

/** 测试连接的结果 */
export interface SyncViewer {
  /** 登录的 GitHub 用户名 */
  login: string
  /** 仓库是不是私有的。不是私有的话界面要提醒：笔记会被别人看到 */
  isPrivate: boolean
  /** 有没有写权限 */
  canPush: boolean
  /** 分支在不在（新建的空仓库还没有任何分支，第一次备份时会自动建） */
  branchExists: boolean
}

/** 一次提交里新增或修改的文件 */
export interface SyncFileAddition {
  /** 仓库里的路径，例如 notebooks/20261217-js-notes.json */
  path: string
  /** 文本内容（按 UTF-8 写入），或者二进制（图片） */
  content: string | Blob
}

export interface SyncCommitResult {
  /** 新提交的 oid（sha） */
  oid: string
  /** 在 GitHub 上查看这次提交的地址 */
  url: string
}

/** 仓库里的一个文件（恢复时列出来用） */
export interface SyncRepoFile {
  path: string
  /** blob 的 oid，用它直接读文件内容，不用再按路径查一次 */
  oid: string
}

/** 和 GitHub 打交道的接口。github.ts 是真的实现，测试和开发时可以换成假的 */
export interface GitHubClient {
  readonly target: SyncTarget
  /** 检查令牌能不能用、仓库在不在、有没有写权限、是不是私有；不行就抛出 SyncError */
  verify(): Promise<SyncViewer>
  /** 分支最新一次提交的 oid；仓库还是空的（一个提交都没有）时返回 null */
  headOid(): Promise<string | null>
  /** 空仓库：建第一个提交（放一个说明用的 README） */
  ensureBranch(): Promise<void>
  /**
   * 一次提交多个文件的新增、修改和删除，要么全成功要么全不生效。
   * 给了 expectedHeadOid 时，分支在这期间被别处改过就失败，抛出 code 为 conflict 的 SyncError
   */
  commit(input: {
    message: string
    additions: SyncFileAddition[]
    deletions?: string[]
    expectedHeadOid?: string
  }): Promise<SyncCommitResult>
  /** 读一个文本文件；不存在时返回 null */
  readText(path: string): Promise<string | null>
  /** 递归列出分支上的所有文件 */
  listFiles(): Promise<SyncRepoFile[]>
  /** 按 oid 读一个文件的字节 */
  readBlob(oid: string): Promise<Blob>
}

export type SyncErrorCode =
  | 'unauthorized' // 令牌无效或过期
  | 'forbidden' // 令牌没有这个仓库的权限
  | 'not_found' // 仓库、分支或文件不存在
  | 'conflict' // 分支在这期间被别处改过
  | 'rate_limited' // 请求太多，被 GitHub 限制
  | 'network' // 网络不通
  | 'invalid' // 填写有误：仓库地址不对等
  | 'unknown'

/** 备份模块的错误，message 是可以直接给用户看的中文说明 */
export class SyncError extends Error {
  readonly code: SyncErrorCode
  constructor(code: SyncErrorCode, message: string) {
    super(message)
    this.name = 'SyncError'
    this.code = code
  }
}

/** manifest.json：备份的目录，恢复时先看它 */
export interface BackupManifest {
  app: 'inknote'
  /** 备份格式的版本，以后改了格式好认 */
  format: number
  /** 备份的时间（毫秒） */
  backedUpAt: number
  notebooks: number
  pages: number
  images: number
  backgrounds: number
  /** 图片的大小等信息（图片文件本身是原样的字节，这些信息放在这里） */
  imageMeta: { src: string; width: number; height: number; ext: string; updated: number }[]
  backgroundMeta: { src: string; width: number; height: number; ext: string }[]
}

/** 上次备份的记录：每个文件的内容指纹，用来只备份有变化的 */
export interface BackupState {
  /** 哪份仓库（owner/repo#branch）；换了仓库就当作第一次备份 */
  targetKey: string
  /** 备份的时间（毫秒） */
  time: number
  /** 仓库路径 → 内容指纹 */
  files: Record<string, string>
}

/** 备份、恢复的进度 */
export interface SyncProgress {
  phase: 'prepare' | 'upload' | 'download' | 'apply'
  /** 做完的步数（第几批、下载了几个文件） */
  done: number
  /** 一共多少步 */
  total: number
}
