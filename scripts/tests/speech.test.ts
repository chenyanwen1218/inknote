/*
 * 语音输入（src/ink/editor/speech.ts）里「算」的部分的测试：
 * 识别结果怎么拆、怎么接到已写的文字后面、出错显示哪句话、
 * 识别器（给一个假的）开始、接字、自动接着听、出错停下。
 * 运行：npm test
 */
import { src } from './_setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const lib = await import(src('ink/editor/speech'))

/* ---------------- 语言 ---------------- */

test('语言：普通话、粤语、English 三种，默认普通话', () => {
  assert.deepEqual(
    lib.SPEECH_LANGS.map((l: { id: string; name: string }) => `${l.id}=${l.name}`),
    ['zh-CN=普通话', 'zh-HK=粤语', 'en-US=English']
  )
  assert.equal(lib.DEFAULT_SPEECH_LANG, 'zh-CN')
  assert.equal(lib.isSpeechLang('zh-HK'), true)
  assert.equal(lib.isSpeechLang('fr-FR'), false)
  assert.equal(lib.isSpeechLang(null), false)
})

/* ---------------- 支不支持 ---------------- */

test('支不支持：webkit 前缀的也认，都没有返回 null', () => {
  class Fake {}
  assert.equal(lib.speechRecognition({}), null)
  assert.equal(lib.speechRecognition(null), null)
  assert.equal(lib.speechRecognition(undefined), null)
  assert.equal(lib.speechRecognition({ webkitSpeechRecognition: Fake }), Fake)
  assert.equal(lib.speechRecognition({ SpeechRecognition: Fake }), Fake)
  // 两个都有时用标准的
  class Other {}
  assert.equal(lib.speechRecognition({ SpeechRecognition: Fake, webkitSpeechRecognition: Other }), Fake)
})

/* ---------------- 结果的拆分 ---------------- */

const seg = (transcript: string, isFinal: boolean) => ({ isFinal, 0: { transcript } })

test('多段 final 都在 finals 里，interim 不进 finals', () => {
  const r = lib.splitSpeechSegments([seg('今天天气', true), seg('不错', true), seg('我们出去', false)])
  assert.deepEqual(r.finals, ['今天天气', '不错'])
  assert.equal(r.interim, '我们出去')
})

test('没有字、没有结果的片段跳过', () => {
  const r = lib.splitSpeechSegments([seg('', true), { isFinal: true }, seg('  ', false), seg('你好', false)])
  assert.deepEqual(r.finals, [])
  assert.equal(r.interim, '你好')
  assert.deepEqual(lib.splitSpeechSegments(null), { finals: [], interim: '' })
})

/* ---------------- 拼接 ---------------- */

test('拼接：中文和中文不加空格', () => {
  assert.equal(lib.joinSpeech('', '你好'), '你好')
  assert.equal(lib.joinSpeech('你好', '世界'), '你好世界')
  assert.equal(lib.joinSpeech('你好，', '世界'), '你好，世界')
})

test('拼接：英文单词之间、中英文之间加一个空格', () => {
  assert.equal(lib.joinSpeech('hello', 'world'), 'hello world')
  assert.equal(lib.joinSpeech('你好', 'world'), '你好 world')
  assert.equal(lib.joinSpeech('world', '你好'), 'world 你好')
  assert.equal(lib.joinSpeech('hello', '123'), 'hello 123')
})

test('拼接：一边自带空格就不再加，两边都有就并成一个', () => {
  assert.equal(lib.joinSpeech('hello', ' world'), 'hello world')
  assert.equal(lib.joinSpeech('hello ', 'world'), 'hello world')
  assert.equal(lib.joinSpeech('hello ', ' world'), 'hello world')
  assert.equal(lib.joinSpeech('', ' hello'), 'hello')
  assert.equal(lib.joinSpeech('你好', ''), '你好')
})

/* ---------------- 出错的提示 ---------------- */

test('出错：每种错误都有一句中文，认不出的也有兜底', () => {
  assert.match(lib.speechErrorText('not-allowed'), /麦克风权限/)
  assert.match(lib.speechErrorText('not-allowed'), /麦克风图标/)
  assert.match(lib.speechErrorText('service-not-allowed'), /麦克风权限/)
  assert.match(lib.speechErrorText('no-speech'), /没听到声音/)
  assert.match(lib.speechErrorText('network'), /网络/)
  assert.match(lib.speechErrorText('aborted'), /被打断/)
  assert.match(lib.speechErrorText('audio-capture'), /麦克风/)
  assert.match(lib.speechErrorText('something-else'), /再试一次/)
})

test('隐私说明写在模块里，给用户看', () => {
  assert.match(lib.SPEECH_PRIVACY, /浏览器的服务商/)
  assert.match(lib.SPEECH_PRIVACY, /不会保存录音/)
})

/* ---------------- 识别器（假的） ---------------- */

class FakeRec {
  lang = ''
  continuous = false
  interimResults = false
  started = 0
  stopped = 0
  onresult: ((ev: { results: unknown[] }) => void) | null = null
  onerror: ((ev: { error?: string }) => void) | null = null
  onend: (() => void) | null = null
  start() {
    this.started++
  }
  stop() {
    this.stopped++
  }
  result(results: unknown[]) {
    this.onresult?.({ results })
  }
  error(error: string) {
    this.onerror?.({ error })
  }
  end() {
    this.onend?.()
  }
}

function makeInput() {
  const calls = { final: [] as string[], interim: [] as string[], error: [] as string[], change: [] as boolean[] }
  const hooks = {
    final: (t: string) => calls.final.push(t),
    interim: (t: string) => calls.interim.push(t),
    error: (t: string) => calls.error.push(t),
    change: (on: boolean) => calls.change.push(on)
  }
  let rec: FakeRec | null = null
  const input = new lib.SpeechInput(hooks, () => {
    const Ctor = function (this: unknown) {
      rec = new FakeRec()
      return rec
    } as unknown as new () => typeof FakeRec.prototype
    return Ctor
  })
  return { input, calls, rec: () => rec! }
}

test('不支持时 start 返回 false，给出提示', () => {
  const calls: string[] = []
  const input = new lib.SpeechInput(
    { final: () => {}, interim: () => {}, error: (t: string) => calls.push(t), change: () => {} },
    () => null
  )
  assert.equal(input.start('zh-CN'), false)
  assert.deepEqual(calls, [lib.SPEECH_UNSUPPORTED])
  assert.equal(input.listening, false)
})

test('开始：语言、连续识别、中间结果都配好，change(true)', () => {
  const { input, calls, rec } = makeInput()
  assert.equal(input.start('zh-HK'), true)
  assert.equal(input.listening, true)
  assert.deepEqual(calls.change, [true])
  const r = rec()
  assert.equal(r.lang, 'zh-HK')
  assert.equal(r.continuous, true)
  assert.equal(r.interimResults, true)
  assert.equal(r.started, 1)
})

test('说话：interim 先给预览，变成 final 只接一次', () => {
  const { input, calls, rec } = makeInput()
  input.start('zh-CN')
  const r = rec()
  r.result([seg('今天', false)])
  assert.deepEqual(calls.interim, ['今天'])
  assert.deepEqual(calls.final, [])
  r.result([seg('今天天气不错', true), seg('我们', false)])
  assert.deepEqual(calls.final, ['今天天气不错'])
  assert.equal(calls.interim[calls.interim.length - 1], '我们')
  // 再攒一段 final：第一段不再重复
  r.result([seg('今天天气不错', true), seg('我们出去玩', true)])
  assert.deepEqual(calls.final, ['今天天气不错', '我们出去玩'])
})

test('停止：change(false)，清空预览，之后不再接字也不接着听', () => {
  const { input, calls, rec } = makeInput()
  input.start('zh-CN')
  const r = rec()
  r.result([seg('你好', true)])
  input.stop()
  assert.equal(input.listening, false)
  assert.deepEqual(calls.change, [true, false])
  assert.equal(calls.interim[calls.interim.length - 1], '')
  assert.equal(r.stopped, 1)
  // 浏览器停止时还会来一次 onend、没来得及的结果：都不理
  r.end()
  r.result([seg('还在说', true)])
  assert.deepEqual(calls.final, ['你好'])
  assert.equal(r.started, 1)
})

test('自动接着听：说完一句浏览器自己停了（onend 没报错），没点停止就重新开始', () => {
  const { input, calls, rec } = makeInput()
  input.start('zh-CN')
  const r = rec()
  r.result([seg('你好', true)])
  r.end()
  assert.equal(r.started, 2)
  assert.equal(input.listening, true)
  assert.deepEqual(calls.error, [])
  // 重新听以后片段从头数，说新的话照样接进去
  r.result([seg('你好', true)])
  assert.deepEqual(calls.final, ['你好', '你好'])
})

test('权限没给：提示去哪开，停下来，不再接着听', () => {
  const { input, calls, rec } = makeInput()
  input.start('zh-CN')
  const r = rec()
  r.error('not-allowed')
  assert.equal(calls.error.length, 1)
  assert.match(calls.error[0], /麦克风图标/)
  assert.deepEqual(calls.change, [true, false])
  assert.equal(input.listening, false)
  r.end()
  assert.equal(r.started, 1)
})

test('网络不好：提示要联网，停下来', () => {
  const { input, calls, rec } = makeInput()
  input.start('en-US')
  rec().error('network')
  assert.match(calls.error[0], /联网/)
  assert.equal(input.listening, false)
})

test('没听到声音：一次两次接着听，三次都没声音就停下来提示', () => {
  const { input, calls, rec } = makeInput()
  input.start('zh-CN')
  const r = rec()
  r.error('no-speech')
  r.end()
  assert.equal(input.listening, true)
  r.error('no-speech')
  r.end()
  assert.equal(input.listening, true)
  r.error('no-speech')
  r.end()
  assert.equal(input.listening, false)
  assert.match(calls.error[0], /没听到声音/)
  assert.equal(r.started, 3)
})

test('听到过话以后没声音：不停，接着听', () => {
  const { input, calls, rec } = makeInput()
  input.start('zh-CN')
  const r = rec()
  r.result([seg('你好', true)])
  for (let i = 0; i < 5; i++) {
    r.error('no-speech')
    r.end()
  }
  assert.equal(input.listening, true)
  assert.deepEqual(calls.error, [])
})

test('被打断（aborted）：不停，接着听，不报错', () => {
  const { input, calls, rec } = makeInput()
  input.start('zh-CN')
  const r = rec()
  r.error('aborted')
  r.end()
  assert.equal(input.listening, true)
  assert.deepEqual(calls.error, [])
  assert.equal(r.started, 2)
})
