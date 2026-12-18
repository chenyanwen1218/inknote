/*
 * 备份的「总管」：顶栏状态（SyncStatus.vue）和设置面板（SyncPanel.vue）都看这里的 syncState。
 * - 隔一会儿看一眼笔记本有没有变（updated、页的数量），变了就在没有新改动以后自动备份。
 *   这两段时间在设置页里可以调（lib/prefs.ts 的 backupPollMs、backupDebounceMs），默认 30 秒 / 2 秒，改了马上生效
 * - 页面切到后台前如果有没备份的改动，立刻备份一次（visibilitychange）
 * - 失败不刷屏：错误记在 syncState.lastError，自动重试隔 5 分钟起
 * 本机存储（src/store/db.ts 的 store）由界面在启动时用 attachStore 交进来，这里不直接 import，
 * 测试里可以换成假的 store。令牌只存在 localStorage（settings.ts）。
 */
import { reactive, watch } from 'vue'
import type { StoreApi } from '../store/types'
import type { BackupState, SyncProgress, SyncTarget, SyncViewer } from './types'
import { runBackup, checkAborted, buildBackupFiles, fingerprintFiles } from './backup'
import { downloadBackup, peekBackup } from './restore'
import { syncErrorMessage } from './github'
import { inkEditing } from '../lib/flags'
import { prefs } from '../lib/prefs'
import {
  clearToken,
  createClient,
  loadBackupState,
  loadRestoreDismissed,
  loadTarget,
  loadToken,
  saveBackupState,
  saveRestoreDismissed,
  saveTarget,
  saveToken,
  targetKey
} from './settings'

/** 自动备份失败后，隔这么久才再自动试（手动「立即备份」不受限制） */
const ERROR_BACKOFF_MS = 5 * 60_000
/** 上次同步到哪儿了（判断「有没备份的改动」的基准），存在本机 */
const SIG_KEY = 'inknote:sync-sig'

export interface SyncUiState {
  /** attachStore 调过没有 */
  started: boolean
  hasToken: boolean
  target: SyncTarget
  /** 上次备份成功的时间（毫秒）；没备份过是 null */
  lastBackupAt: number | null
  backingUp: boolean
  restoring: boolean
  /** 备份、恢复的进度（第几批、下载了几个） */
  progress: SyncProgress | null
  /** 本机有还没备份的改动 */
  dirty: boolean
  /** 最近一次备份失败的中文说明；成功后清掉 */
  lastError: string | null
  /** 这次备份跳过了什么（名字不合规定的页、图片等） */
  lastWarnings: string[]
  /** 测试连接 */
  testing: boolean
  testResult: { ok: true; viewer: SyncViewer } | { ok: false; error: string } | null
  /** 本机没有笔记本、仓库里有备份：问用户要不要恢复 */
  offerRestore: { notebooks: number; pages: number; backedUpAt: number } | null
}

export const syncState = reactive<SyncUiState>({
  started: false,
  hasToken: false,
  target: loadTarget(),
  lastBackupAt: null,
  backingUp: false,
  restoring: false,
  progress: null,
  dirty: false,
  lastError: null,
  lastWarnings: [],
  testing: false,
  testResult: null,
  offerRestore: null
})

let store: StoreApi | null = null
let lastSig: string | null = readSig()
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let nextAutoTryAt = 0
let abort: AbortController | null = null

function readSig(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(SIG_KEY)
  } catch {
    return null
  }
}

function writeSig(sig: string | null): void {
  lastSig = sig
  try {
    if (typeof localStorage === 'undefined') return
    if (sig === null) localStorage.removeItem(SIG_KEY)
    else localStorage.setItem(SIG_KEY, sig)
  } catch {
    // 存不下就算了：下次打开会当成有改动，多备份一次而已
  }
}

/** 本机数据的「样子」：笔记本的改动时间、页的数量。便宜，不读图的内容 */
async function signature(): Promise<string> {
  if (!store) return ''
  const notebooks = await store.listNotebooks()
  return notebooks
    .map((n) => [n.id, n.updated, n.slug, n.title, n.pageOrder.length].join('|'))
    .sort()
    .join('\n')
}

function currentClient() {
  return createClient(syncState.target, loadToken())
}

function refreshLastBackupAt(): void {
  const s = loadBackupState()
  syncState.lastBackupAt = s && s.targetKey === targetKey(syncState.target) ? s.time : null
}

/* ---------- 自动备份 ---------- */

async function poll(): Promise<void> {
  if (!syncState.hasToken || !store || syncState.backingUp || syncState.restoring) return
  let sig: string
  try {
    sig = await signature()
  } catch {
    return // 本机存储暂时读不了，等下一轮
  }
  if (sig === lastSig) {
    syncState.dirty = false
    return
  }
  syncState.dirty = true
  scheduleAutoBackup()
}

function scheduleAutoBackup(): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void autoBackup()
  }, backupTiming().debounceMs)
}

/**
 * 自动备份现在用的两个时间：隔多久看一眼、变了以后等多久再备份。
 * 都来自设置（lib/prefs.ts），设置页改了这里马上跟着变。单独拿出来，测试里能直接看
 */
export function backupTiming(): { pollMs: number; debounceMs: number } {
  return { pollMs: prefs.backupPollMs, debounceMs: prefs.backupDebounceMs }
}

async function autoBackup(): Promise<void> {
  if (!syncState.hasToken || !store || syncState.backingUp || syncState.restoring) return
  // 正在写字：不抢 iPad 的算力，写完画板关了下一轮再备份
  if (inkEditing.value) return
  if (Date.now() < nextAutoTryAt) return
  await backupNow()
}

/**
 * 备份一次（手动「立即备份」也走这里）。返回成没成功。
 * 出错不抛出：错误记在 syncState.lastError 里，顶栏显示
 */
export async function backupNow(): Promise<boolean> {
  if (!store || syncState.backingUp || syncState.restoring) return false
  if (!syncState.hasToken) return false
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  syncState.backingUp = true
  syncState.progress = { phase: 'prepare', done: 0, total: 1 }
  abort = new AbortController()
  try {
    const snapshot = await store.snapshot()
    const result = await runBackup({
      snapshot,
      client: currentClient(),
      last: loadBackupState(),
      onProgress: (p) => (syncState.progress = p),
      signal: abort.signal
    })
    if (result.state) saveBackupState(result.state)
    syncState.lastBackupAt = result.changed ? (result.state?.time ?? Date.now()) : (loadBackupState()?.time ?? syncState.lastBackupAt)
    syncState.lastWarnings = result.warnings
    syncState.lastError = null
    nextAutoTryAt = 0
    // 备份期间可能又改了：重新看一眼，还是新的样子才算「都备份过了」
    writeSig(await signature())
    syncState.dirty = false
    return true
  } catch (e) {
    if ((e as Error)?.name !== 'AbortError') {
      syncState.lastError = syncErrorMessage(e)
      nextAutoTryAt = Date.now() + ERROR_BACKOFF_MS
      syncState.dirty = true
    }
    return false
  } finally {
    syncState.backingUp = false
    syncState.progress = null
    abort = null
  }
}

/** 取消正在进行的备份或恢复 */
export function cancelSync(): void {
  abort?.abort()
}

/* ---------- 恢复 ---------- */

/** 本机没有笔记本、仓库里有备份时，问用户要不要恢复 */
export async function checkRestoreOffer(): Promise<void> {
  if (!syncState.hasToken || !store) {
    syncState.offerRestore = null
    return
  }
  try {
    const notebooks = await store.listNotebooks()
    if (notebooks.length > 0) {
      syncState.offerRestore = null
      return
    }
    const manifest = await peekBackup(currentClient())
    if (manifest && manifest.backedUpAt > loadRestoreDismissed()) {
      syncState.offerRestore = { notebooks: manifest.notebooks, pages: manifest.pages, backedUpAt: manifest.backedUpAt }
    } else {
      syncState.offerRestore = null
    }
  } catch {
    // 连不上 GitHub 之类：不打扰，用户可以在设置里手动恢复
  }
}

/** 「不用恢复」：这份备份不再问（更新的备份还会问） */
export function dismissRestoreOffer(): void {
  if (syncState.offerRestore) saveRestoreDismissed(syncState.offerRestore.backedUpAt)
  syncState.offerRestore = null
}

/**
 * 从备份恢复。会用备份里的内容替换这台设备上的全部笔记——界面必须先让用户确认过再调。
 * 出错不抛出：错误记在 syncState.lastError 里。返回成没成功
 */
export async function restoreNow(): Promise<boolean> {
  if (!store || syncState.restoring || syncState.backingUp) return false
  if (!syncState.hasToken) return false
  syncState.restoring = true
  syncState.progress = { phase: 'download', done: 0, total: 1 }
  abort = new AbortController()
  try {
    const client = currentClient()
    const { data, manifest, warnings } = await downloadBackup(client, {
      onProgress: (p) => (syncState.progress = p),
      signal: abort.signal
    })
    checkAborted(abort.signal)
    syncState.progress = { phase: 'apply', done: 0, total: 1 }
    await store.restore(data)
    // 恢复下来的就是备份里的内容：记成「备份过了」，别马上又原样传一遍
    const now = Date.now()
    const { files } = buildBackupFiles(data, now)
    const fingerprints = await fingerprintFiles(files)
    const state: BackupState = { targetKey: targetKey(syncState.target), time: manifest.backedUpAt, files: fingerprints }
    saveBackupState(state)
    syncState.lastBackupAt = manifest.backedUpAt
    syncState.lastWarnings = warnings
    syncState.lastError = null
    syncState.offerRestore = null
    writeSig(await signature())
    syncState.dirty = false
    return true
  } catch (e) {
    if ((e as Error)?.name !== 'AbortError') syncState.lastError = syncErrorMessage(e)
    return false
  } finally {
    syncState.restoring = false
    syncState.progress = null
    abort = null
  }
}

/* ---------- 设置 ---------- */

/** 用填的令牌和仓库试一下：令牌能用、仓库在、有写权限；结果放在 syncState.testResult */
export async function testConnection(token: string, target: SyncTarget): Promise<void> {
  syncState.testing = true
  syncState.testResult = null
  try {
    const viewer = await createClient(target, token).verify()
    syncState.testResult = { ok: true, viewer }
  } catch (e) {
    syncState.testResult = { ok: false, error: syncErrorMessage(e) }
  } finally {
    syncState.testing = false
  }
}

/** 保存令牌和仓库设置 */
export function saveSettings(input: { token: string; target: SyncTarget }): void {
  const before = targetKey(syncState.target)
  saveToken(input.token)
  saveTarget(input.target)
  syncState.target = { ...input.target }
  syncState.hasToken = !!input.token.trim()
  syncState.testResult = null
  syncState.lastError = null
  nextAutoTryAt = 0
  if (targetKey(input.target) !== before) writeSig(null)
  refreshLastBackupAt()
  if (syncState.hasToken) {
    // 刚设置好：问一句要不要恢复；有改动就备份一次
    void checkRestoreOffer()
    setTimeout(() => void poll(), backupTiming().debounceMs)
  } else {
    syncState.offerRestore = null
  }
}

/** 退出登录：只清掉令牌，仓库设置留着 */
export function signOut(): void {
  clearToken()
  syncState.hasToken = false
  syncState.testResult = null
  syncState.lastError = null
  syncState.offerRestore = null
}

/* ---------- 启动 ---------- */

let listening = false
let pollTimer: ReturnType<typeof setInterval> | null = null

/** 按设置里的间隔起一个「看一眼」的定时器；设置改了重新起一个，马上按新的来 */
function armPoll(): void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = setInterval(() => void poll(), backupTiming().pollMs)
}

/**
 * 界面启动时把本机存储交进来（SyncStatus.vue 调）。只会真的启动一次。
 * 定时看一眼 + 页面切后台前备份一次
 */
export function attachStore(api: StoreApi): void {
  store = api
  if (syncState.started) return
  syncState.started = true
  syncState.hasToken = !!loadToken()
  syncState.target = loadTarget()
  refreshLastBackupAt()

  if (!listening && typeof document !== 'undefined') {
    listening = true
    armPoll()
    watch(() => prefs.backupPollMs, armPoll)
    const onHide = () => {
      if (document.visibilityState === 'hidden' && syncState.dirty) void autoBackup()
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void poll()
      else onHide()
    })
    // iPad 上 Safari 切走时 visibilitychange、pagehide 都可能来，谁先来算谁
    window.addEventListener('pagehide', onHide)
  }

  if (syncState.hasToken) {
    // 刚打开：先看有没有备份可以恢复，再看有没有没备份的改动
    setTimeout(() => {
      void checkRestoreOffer()
      void poll()
    }, 3000)
  }
}

/* 开发时（npm run dev）在页面上留个调试的口子，浏览器验证、排查问题用 */
if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV === true && typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__inknoteSync = {
    state: syncState,
    backupNow,
    restoreNow,
    poll,
    checkRestoreOffer,
    attachStore
  }
}
