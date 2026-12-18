/*
 * 这台设备上的偏好设置（设置页 #/settings），存在 localStorage 里，键名是 inknote:pref:<名字>。
 * 每一项只能是列出的那几个值：读出来不对（被别的东西写坏了、旧版本留下的怪值）就退回默认值；
 * 默认值和以前写死的一样，所以什么都不设置时，应用的行为和以前一模一样。
 * 读、写都不抛错：拿不到 localStorage（隐私模式、Node 测试）时，这次打开里照常能改，只是刷新就忘。
 *
 * 测试：scripts/tests/prefs.test.ts
 */
import { reactive } from 'vue'
import { PAGE_SIZE_OPTIONS, PAPER_COLORS, PAPER_KINDS, DEFAULT_NOTEBOOK } from './notebook'
import type { PageSizeKind, PaperKind } from '../ink/types'
import type { Notebook } from '../store/types'

export const PREF_PREFIX = 'inknote:pref:'

/* ---------- 每一项能选什么（设置页照着这个列出来） ---------- */

export const THEME_OPTIONS: { value: 'system' | 'light' | 'dark'; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' }
]

export const AUTOSAVE_OPTIONS: { value: number; label: string }[] = [
  { value: 600, label: '0.6 秒' },
  { value: 2000, label: '2 秒' },
  { value: 5000, label: '5 秒' }
]

export const BACKUP_POLL_OPTIONS: { value: number; label: string }[] = [
  { value: 30_000, label: '30 秒' },
  { value: 60_000, label: '1 分钟' },
  { value: 300_000, label: '5 分钟' }
]

export const BACKUP_DEBOUNCE_OPTIONS: { value: number; label: string }[] = [
  { value: 2000, label: '2 秒' },
  { value: 10_000, label: '10 秒' },
  { value: 60_000, label: '1 分钟' }
]

/** 导出 PDF 时每页位图的宽（像素）。名字是给设置页看的 */
export const EXPORT_WIDTH_OPTIONS: { value: number; label: string }[] = [
  { value: 1200, label: '省空间' },
  { value: 1600, label: '标准' },
  { value: 2000, label: '更清楚' }
]

/* ---------- 全部设置 ---------- */

export type ThemePref = 'system' | 'light' | 'dark'

export interface Prefs {
  /** 浅色、深色，还是跟着系统变 */
  theme: ThemePref
  /** 新建笔记本时默认用哪种纸 */
  paperKind: PaperKind
  /** 新建笔记本时默认用什么颜色的纸 */
  paperColor: string
  /** 新建笔记本时默认用多大的页 */
  pageSize: PageSizeKind
  /** 写字停下来多久以后存进这台设备（毫秒） */
  autosaveMs: number
  /** 自动备份：隔多久看一眼有没有没备份的改动（毫秒） */
  backupPollMs: number
  /** 自动备份：变了以后等这么久没有新改动再备份（毫秒） */
  backupDebounceMs: number
  /** 导出 PDF：每页位图的宽（像素） */
  exportWidth: number
}

export type PrefName = keyof Prefs

/** 默认值：以前写死的那些 */
export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  paperKind: DEFAULT_NOTEBOOK.paper.kind,
  paperColor: DEFAULT_NOTEBOOK.paper.color,
  pageSize: DEFAULT_NOTEBOOK.size,
  autosaveMs: 600,
  backupPollMs: 30_000,
  backupDebounceMs: 2000,
  exportWidth: 1600
}

/** 每一项存在哪个键里（inknote:pref: 后面那一截） */
export const PREF_KEYS: Record<PrefName, string> = {
  theme: 'theme',
  paperKind: 'paper-kind',
  paperColor: 'paper-color',
  pageSize: 'page-size',
  autosaveMs: 'autosave-ms',
  backupPollMs: 'backup-poll-ms',
  backupDebounceMs: 'backup-debounce-ms',
  exportWidth: 'export-width'
}

/** 每一项能取的值（不在里面的当作没设置，用默认值） */
export const PREF_OPTIONS: { [K in PrefName]: readonly { value: Prefs[K] }[] } = {
  theme: THEME_OPTIONS,
  paperKind: PAPER_KINDS,
  paperColor: PAPER_COLORS,
  pageSize: PAGE_SIZE_OPTIONS,
  autosaveMs: AUTOSAVE_OPTIONS,
  backupPollMs: BACKUP_POLL_OPTIONS,
  backupDebounceMs: BACKUP_DEBOUNCE_OPTIONS,
  exportWidth: EXPORT_WIDTH_OPTIONS
}

export function prefKey(name: PrefName): string {
  return PREF_PREFIX + PREF_KEYS[name]
}

/* ---------- 读、写 ---------- */

type PrefStorage = Pick<Storage, 'getItem' | 'setItem'>

function defaultStorage(): PrefStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** 存下来的都是字符串：数字的换成数字，别的原样 */
function parse(name: PrefName, raw: string | null): unknown {
  if (raw === null) return undefined
  return typeof DEFAULT_PREFS[name] === 'number' ? (raw.trim() === '' ? NaN : Number(raw)) : raw
}

/** 这个值能不能用 */
export function isPrefValue<K extends PrefName>(name: K, value: unknown): value is Prefs[K] {
  return PREF_OPTIONS[name].some((o) => o.value === value)
}

/**
 * 读一项：没存过、存的读不懂、不在能选的值里，都返回默认值。
 * 明暗（theme）以前记在老键 inknote-theme 里（点过顶栏的按钮才写），没设置过新键时接着用它
 */
export function readPref<K extends PrefName>(name: K, storage: PrefStorage | null = defaultStorage()): Prefs[K] {
  const fallback = DEFAULT_PREFS[name]
  if (!storage) return fallback
  let raw: string | null = null
  try {
    raw = storage.getItem(prefKey(name))
    if (raw === null && name === 'theme') raw = storage.getItem(LEGACY_THEME_KEY)
  } catch {
    return fallback
  }
  const value = parse(name, raw)
  return isPrefValue(name, value) ? (value as Prefs[K]) : fallback
}

/** 全部读一遍 */
export function loadPrefs(storage: PrefStorage | null = defaultStorage()): Prefs {
  const out = { ...DEFAULT_PREFS }
  for (const name of Object.keys(PREF_KEYS) as PrefName[]) (out as Record<PrefName, unknown>)[name] = readPref(name, storage)
  return out
}

/** 以前明暗记在哪（App.vue 点顶栏按钮时写的） */
export const LEGACY_THEME_KEY = 'inknote-theme'

/** 写一项：写不进去就算了（这次打开里照样生效） */
function write(name: PrefName, value: unknown, storage: PrefStorage | null = defaultStorage()): void {
  if (!storage) return
  try {
    storage.setItem(prefKey(name), String(value))
  } catch {
    // 存不下就算了，下次再存
  }
}

/** 新建笔记本时默认用的纸和页面大小（给 lib/notebook.ts 的 emptyNotebookForm 用；表单里还能改） */
export function notebookDefaults(): Pick<Notebook, 'paper' | 'size'> {
  return { paper: { kind: prefs.paperKind, color: prefs.paperColor }, size: prefs.pageSize }
}

/** 现在这台设备上的设置（响应式：界面改了这里，读的地方跟着变） */
export const prefs: Prefs = reactive(loadPrefs()) as Prefs

/**
 * 改一项：不在能选的值里就不改（返回 false），能用的马上生效并记下来（返回 true）。
 * 不用「保存」按钮，点一下就存好了
 */
export function setPref<K extends PrefName>(name: K, value: Prefs[K], storage: PrefStorage | null = defaultStorage()): boolean {
  if (!isPrefValue(name, value)) return false
  ;(prefs as Record<PrefName, unknown>)[name] = value
  write(name, value, storage)
  return true
}
