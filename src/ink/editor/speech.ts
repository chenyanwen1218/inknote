/*
 * 语音输入：对着麦克风说话，字接到文字框的文字后面（不想在 iPad 上打字的时候用）。
 * 这里只放「算」的部分和识别器的用法：
 * - 说话 → 识别结果拆成「确定的字」和「还在猜的字」（splitSpeechSegments）
 * - 确定的字怎么接到已经写的文字后面（joinSpeech：中文之间不加空格，中英文之间加一个）
 * - 出错的代码 → 一句中文（speechErrorText）
 * - SpeechInput：包一层浏览器的 SpeechRecognition（webkit 前缀的也认）。
 *   识别器的构造函数从外面传进来，Node 里的测试给一个假的就能跑，不用真麦克风。
 *
 * 隐私：语音交给浏览器的服务商（苹果 / 谷歌 / 微软）转成文字，只把文字写进这一页，不保存录音。
 */
/** 语音输入能选的语言 */
export const SPEECH_LANGS = [
  { id: 'zh-CN', name: '普通话' },
  { id: 'zh-HK', name: '粤语' },
  { id: 'en-US', name: 'English' }
] as const
export type SpeechLang = (typeof SPEECH_LANGS)[number]['id']
export const DEFAULT_SPEECH_LANG: SpeechLang = 'zh-CN'

/** 按钮旁边写的那句话，给用户看的 */
export const SPEECH_PRIVACY = '语音由浏览器的服务商（苹果 / 谷歌 / 微软）转成文字，只把文字写进这一页，不会保存录音'

/** 浏览器没有语音识别（例如 Firefox）时显示的提示 */
export const SPEECH_UNSUPPORTED = '这个浏览器不支持语音输入（iPad 上用 Safari 可以）'

export function isSpeechLang(v: unknown): v is SpeechLang {
  return SPEECH_LANGS.some((l) => l.id === v)
}

/** 这个浏览器有没有语音识别：有就返回它的构造函数，没有返回 null */
export function speechRecognition(win: { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown } | null | undefined): SpeechLikeCtor | null {
  const c = win && (win.SpeechRecognition ?? win.webkitSpeechRecognition)
  return typeof c === 'function' ? (c as SpeechLikeCtor) : null
}

/** 一段识别结果（真的 SpeechRecognitionEvent 和测试里的假结果都长这样） */
export interface SpeechResultLike {
  isFinal: boolean
  0?: { transcript?: string }
}
export interface SpeechResultEvent {
  results: ArrayLike<SpeechResultLike>
}
export interface SpeechErrorEvent {
  error?: string
}

/**
 * 把一次结果事件里所有片段重新拆成「确定的字」和「还在猜的字」。
 * 每次都从头算全部片段（不是只算 resultIndex 以后的）：interim 变成 final 时不会算两次，中途插结果也不会乱
 */
export function splitSpeechSegments(results: ArrayLike<SpeechResultLike> | null | undefined): { finals: string[]; interim: string } {
  const finals: string[] = []
  let interim = ''
  if (!results) return { finals, interim }
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    const t = r?.[0]?.transcript ?? ''
    if (!t) continue
    if (r.isFinal) finals.push(t)
    else interim = joinSpeech(interim, t)
  }
  return { finals, interim }
}

const CJK = /[\u3000-\u9fff\uf900-\ufaff]/
const WORD = /[A-Za-z0-9]/

/** 把新的一段话接到已经写的文字后面：中文和中文之间不加空格，中英文之间、英文单词之间加一个空格 */
export function joinSpeech(base: string, add: string): string {
  if (!add) return base
  if (!base) return add.replace(/^\s+/u, '')
  // 有一边自带空格：并成一个
  if (/\s$/.test(base) && /^\s/.test(add)) return base + add.replace(/^\s+/u, '')
  if (/\s$/.test(base) || /^\s/.test(add)) return base + add
  const a = base.slice(-1)
  const b = add.slice(0, 1)
  const latin = WORD.test(a) && WORD.test(b)
  const cross = (WORD.test(a) && CJK.test(b)) || (CJK.test(a) && WORD.test(b))
  return latin || cross ? `${base} ${add}` : base + add
}

const SPEECH_ERRORS: Record<string, string> = {
  'not-allowed': '没给麦克风权限。点浏览器地址栏左边的麦克风图标，选「允许」，再点一次语音输入',
  'service-not-allowed': '没给麦克风权限。点浏览器地址栏左边的麦克风图标，选「允许」，再点一次语音输入',
  'audio-capture': '没找到麦克风，检查一下麦克风接好了没有',
  'no-speech': '没听到声音，靠近一点再说',
  network: '网络不好，语音识别要联网，等网好了再试',
  aborted: '语音输入被打断了，再说一次就行'
}

/** 识别出错时给用户看的一句话 */
export function speechErrorText(code: string): string {
  return SPEECH_ERRORS[code] ?? '语音输入出了点问题，再试一次'
}

/* ---------- 包一层浏览器的识别器 ---------- */

/** 真的 SpeechRecognition 和测试里假的都要长成这个样子 */
export interface SpeechLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  start(): void
  stop(): void
  onresult: ((ev: SpeechResultEvent) => void) | null
  onerror: ((ev: SpeechErrorEvent) => void) | null
  onend: (() => void) | null
}
export type SpeechLikeCtor = new () => SpeechLike

export interface SpeechHooks {
  /** 新确定的一段字（接进文字框） */
  final(text: string): void
  /** 还在猜的字（浅色的预览），没有就给空 */
  interim(text: string): void
  /** 出了要告诉用户的错 */
  error(text: string): void
  /** 开始听 / 停了 */
  change(listening: boolean): void
}

/** 说完一句自己停、停了一会儿没说话：这些不算出错，接着听 */
const SOFT_ERRORS = new Set(['aborted', 'no-speech'])

export class SpeechInput {
  private rec: SpeechLike | null = null
  /** 用户想让它听着（没点停止） */
  private want = false
  /** 这次识别已经接进去几段确定的字（识别器的片段是越攒越多的，只把新的交出去） */
  private sent = 0
  /** 这次听的过程中听到过确定的字 */
  private heard = false
  /** 「没听到声音」以后接着听了几次（一直没声音就别无限听下去了） */
  private quietEnds = 0
  /** 这一轮结束时是不是「说完一句自己停」之类的软情况 */
  private soft = false
  private hooks: SpeechHooks
  private ctorOf: () => SpeechLikeCtor | null

  constructor(hooks: SpeechHooks, ctorOf: () => SpeechLikeCtor | null) {
    this.hooks = hooks
    this.ctorOf = ctorOf
  }

  get listening(): boolean {
    return this.want
  }

  start(lang: string): boolean {
    if (this.want) return true
    const Ctor = this.ctorOf()
    if (!Ctor) {
      this.hooks.error(SPEECH_UNSUPPORTED)
      return false
    }
    this.want = true
    this.heard = false
    this.quietEnds = 0
    this.sent = 0
    this.soft = false
    try {
      this.rec = new Ctor()
      this.rec.lang = lang
      this.rec.continuous = true
      this.rec.interimResults = true
      this.rec.onresult = (ev) => this.onResult(ev)
      this.rec.onerror = (ev) => this.onError(ev)
      this.rec.onend = () => this.onEnd()
      this.rec.start()
    } catch {
      this.rec = null
      this.want = false
      this.hooks.error(speechErrorText(''))
      this.hooks.change(false)
      return false
    }
    this.hooks.change(true)
    return true
  }

  /** 用户点了停止（或者换了页、关了编辑器） */
  stop() {
    if (!this.want) return
    this.want = false
    try {
      this.rec?.stop()
    } catch {
      /* 已经停了 */
    }
    this.hooks.change(false)
    this.hooks.interim('')
  }

  private onResult(ev: SpeechResultEvent) {
    if (!this.want) return
    const { finals, interim } = splitSpeechSegments(ev.results)
    // 重新听过以后片段从头数
    if (finals.length < this.sent) this.sent = 0
    for (let i = this.sent; i < finals.length; i++) this.hooks.final(finals[i])
    this.sent = finals.length
    if (finals.length) this.heard = true
    this.hooks.interim(interim)
  }

  private onError(ev: SpeechErrorEvent) {
    if (!this.want) return
    const code = ev.error ?? ''
    if (SOFT_ERRORS.has(code)) {
      // 说完一句自己停（iPad 上的 Safari 常这样）、或者停了一会儿没说话：onend 里接着听
      this.soft = true
      return
    }
    this.want = false
    this.hooks.error(speechErrorText(code))
    this.hooks.change(false)
  }

  private onEnd() {
    if (!this.want) return
    // 出错停下来的在 onError 里已经停了；没点停止就接着听（用同一个识别器，不会反复弹权限）
    if (this.soft) {
      this.quietEnds++
      this.soft = false
      if (!this.heard && this.quietEnds > 2) {
        this.want = false
        this.hooks.error(speechErrorText('no-speech'))
        this.hooks.change(false)
        return
      }
    }
    this.sent = 0
    try {
      this.rec?.start()
    } catch {
      this.want = false
      this.hooks.error(speechErrorText(''))
      this.hooks.change(false)
    }
  }
}
