/*
 * 备份的设置和记录，都存在浏览器里：
 *   localStorage['inknote:token']          GitHub 令牌（和博客的写作台一样，只存本机，不进代码）
 *   localStorage['inknote:sync']           仓库地址和分支 { owner, repo, branch }
 *   localStorage['inknote:backup-state']   上次备份的记录（每个文件的内容指纹，只备份有变化的）
 *   localStorage['inknote:restore-dismissed']  用户对哪份备份（备份时间）说过「不用恢复」
 * 拿不到 localStorage（隐私模式、Node 测试）时当作没有设置，不报错。
 */
import type { BackupState, GitHubClient, SyncTarget } from './types'
import { createGitHubClient } from './github'

const TOKEN_KEY = 'inknote:token'
const SETTINGS_KEY = 'inknote:sync'
const BACKUP_STATE_KEY = 'inknote:backup-state'
const RESTORE_DISMISSED_KEY = 'inknote:restore-dismissed'

export const DEFAULT_TARGET: SyncTarget = { owner: 'chenyanwen1218', repo: 'inknote-backup', branch: 'main' }

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function read(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null
  } catch {
    return null
  }
}

function write(key: string, value: string | null): void {
  try {
    const s = storage()
    if (!s) return
    if (value === null) s.removeItem(key)
    else s.setItem(key, value)
  } catch {
    // 存不下就算了，下次再存
  }
}

export function targetKey(t: SyncTarget): string {
  return `${t.owner}/${t.repo}#${t.branch}`
}

/* ---------- 令牌 ---------- */

export function loadToken(): string {
  return (read(TOKEN_KEY) ?? '').trim()
}

export function saveToken(token: string): void {
  write(TOKEN_KEY, token.trim() || null)
}

export function clearToken(): void {
  write(TOKEN_KEY, null)
}

/* ---------- 仓库设置 ---------- */

const OWNER_REPO_RE = /^[A-Za-z0-9_.-]+$/

/** 用户填的仓库：owner/repo，或者整个 https://github.com/owner/repo 地址 */
export function parseRepoInput(input: string): { owner: string; repo: string } | null {
  let s = String(input ?? '').trim()
  s = s.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '')
  const parts = s.split('/')
  if (parts.length !== 2 || !OWNER_REPO_RE.test(parts[0]) || !OWNER_REPO_RE.test(parts[1])) return null
  return { owner: parts[0], repo: parts[1] }
}

const BRANCH_RE = /^[A-Za-z0-9_./-]+$/

export function loadTarget(): SyncTarget {
  try {
    const saved = JSON.parse(read(SETTINGS_KEY) ?? 'null') as Partial<SyncTarget> | null
    if (saved && typeof saved.owner === 'string' && typeof saved.repo === 'string' && typeof saved.branch === 'string') {
      if (OWNER_REPO_RE.test(saved.owner) && OWNER_REPO_RE.test(saved.repo) && BRANCH_RE.test(saved.branch)) {
        return { owner: saved.owner, repo: saved.repo, branch: saved.branch }
      }
    }
  } catch {
    // 存的读不懂，用默认的
  }
  return { ...DEFAULT_TARGET }
}

export function saveTarget(t: SyncTarget): void {
  write(SETTINGS_KEY, JSON.stringify(t))
}

/* ---------- 上次备份的记录 ---------- */

export function loadBackupState(): BackupState | null {
  try {
    const s = JSON.parse(read(BACKUP_STATE_KEY) ?? 'null') as BackupState | null
    if (s && typeof s.targetKey === 'string' && typeof s.time === 'number' && s.files && typeof s.files === 'object') return s
  } catch {
    // 读不懂当作第一次备份
  }
  return null
}

export function saveBackupState(state: BackupState | null): void {
  write(BACKUP_STATE_KEY, state ? JSON.stringify(state) : null)
}

/* ---------- 「不用恢复」记到哪份备份 ---------- */

export function loadRestoreDismissed(): number {
  return Number(read(RESTORE_DISMISSED_KEY) ?? 0) || 0
}

export function saveRestoreDismissed(backedUpAt: number): void {
  write(RESTORE_DISMISSED_KEY, String(backedUpAt))
}

/* ---------- 客户端 ---------- */

/**
 * 建一个和 GitHub 打交道的客户端。
 * 开发时（npm run dev）页面上放了 window.__inknoteSyncFake 就用那个假的（浏览器验证用），正式构建里不看它
 */
export function createClient(target: SyncTarget, token: string): GitHubClient {
  const fake = devFake()
  if (fake) return fake
  return createGitHubClient(target, token)
}

/** 现在用的是不是测试用的假 GitHub（开发时才有） */
export function isUsingFake(): boolean {
  return devFake() !== null
}

function devFake(): GitHubClient | null {
  const dev = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true
  const fake = dev ? (globalThis as { __inknoteSyncFake?: GitHubClient }).__inknoteSyncFake : undefined
  return fake ?? null
}
