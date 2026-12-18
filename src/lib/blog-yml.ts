/*
 * 一个够用的小 YAML 解析器：只认博客里笔记本 yml 用到的写法（docs/data/notebooks/*.yml）：
 * - 「键: 值」「键:」下面缩进一层是它的内容（对象）；
 * - 数组用「- 」开头，一项可以是一个值，也可以是一个对象（第一个字段写在「- 」后面）；
 * - 值是字符串、数字、true / false、空（不写），字符串可以用双引号、单引号括起来；
 * - 「#」到行尾是注释（引号里的不算）。
 * 多行的字符串（|、>）、锚点、写在方括号里的数组这些都不认——博客的 yml 里没有。
 * 不用 yaml 库：这一个功能就为了几十行 yml，不值得多带一个包。
 * 只是算，不存、不连网、不引入 Vue，Node 里的测试也能用（scripts/tests/blog-yml.test.ts）。
 */

export type YmlValue = string | number | boolean | null | YmlValue[] | YmlObject
export interface YmlObject {
  [key: string]: YmlValue
}

/** 拆出来的一行：缩进几个空格、去掉缩进后的内容 */
interface Line {
  indent: number
  text: string
}

/** 把一行行整理好：去掉空行和整行注释；只认空格缩进（tab 换成两个空格） */
function toLines(src: string): Line[] {
  const out: Line[] = []
  for (const raw of src.split(/\r\n|\r|\n/)) {
    const text = raw.replace(/\t/g, '  ')
    const trimmed = text.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    out.push({ indent: text.length - text.trimStart().length, text: trimmed })
  }
  return out
}

const KEY_RE = /^([^:[\]{}#]+?):(?:\s+(.*))?$/

/** 一行「键: 值」；不是这种写法返回 null */
function keyValue(text: string): { key: string; rest: string } | null {
  const m = KEY_RE.exec(text)
  if (!m) return null
  const key = m[1].trim()
  if (!key) return null
  return { key: unquote(key), rest: (m[2] ?? '').trim() }
}

/** 去掉行尾的注释（值没有加引号时：「 #」后面的是注释） */
function stripComment(rest: string): string {
  if (rest.startsWith('"') || rest.startsWith("'")) return rest
  const i = rest.search(/\s#/)
  return i === -1 ? rest : rest.slice(0, i).trim()
}

/** 去掉两头的引号（双引号里的 \" \\ \n 这些换成真的字符） */
function unquote(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s
      .slice(1, -1)
      .replace(/\\(["\\nt])/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'")
  return s
}

/** 一个值该是什么：true / false、空、数字，别的都当字符串 */
function scalar(raw: string): YmlValue {
  const s = stripComment(raw.trim())
  if (!s || s === 'null' || s === '~') return null
  if (s === 'true') return true
  if (s === 'false') return false
  if (s.startsWith('"') || s.startsWith("'")) {
    // 带引号：只取引号里的（后面就算跟着注释也不管）
    const end = s[0] === '"' ? findDoubleQuoteEnd(s) : findSingleQuoteEnd(s)
    return unquote(end === -1 ? s : s.slice(0, end + 1))
  }
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s)
  return s
}

/** 双引号字符串结束的位置（跳过 \" 转义）；没找到返回 -1 */
function findDoubleQuoteEnd(s: string): number {
  for (let i = 1; i < s.length; i++) {
    if (s[i] === '\\') i++
    else if (s[i] === '"') return i
  }
  return -1
}

function findSingleQuoteEnd(s: string): number {
  for (let i = 1; i < s.length; i++) {
    if (s[i] === "'") {
      if (s[i + 1] === "'") i++
      else return i
    }
  }
  return -1
}

/**
 * 解析一段 yml：最上面是一个对象（博客的笔记本 yml 都是）。
 * 读不懂的行（比如缩进乱了）直接跳过，不为一行小问题让整本笔记本搬不过来。
 */
export function parseYml(src: string): YmlObject {
  const lines = toLines(src)
  if (!lines.length) return {}
  // 最上面一行是「- 」时整份是个数组，这里不认（笔记本 yml 不会这样），也当空对象
  if (isSeqLine(lines[0].text)) return {}
  const [value] = parseMap(lines, 0, lines[0].indent)
  return value
}

function isSeqLine(text: string): boolean {
  return text === '-' || text.startsWith('- ')
}

/** 解析一个对象：从第 i 行开始，缩进都是 indent。返回 [对象, 下一行的位置] */
function parseMap(lines: Line[], start: number, indent: number): [YmlObject, number] {
  const out: YmlObject = {}
  let i = start
  while (i < lines.length) {
    const line = lines[i]
    if (line.indent < indent) break
    if (line.indent > indent || isSeqLine(line.text)) {
      // 缩进对不上：跳过这一行
      i++
      continue
    }
    const kv = keyValue(line.text)
    if (!kv) {
      i++
      continue
    }
    const rest = stripComment(kv.rest)
    if (rest === '') {
      // 「键:」：内容在下面缩进的一块
      const next = lines[i + 1]
      if (next && next.indent > indent) {
        const [value, j] = parseBlock(lines, i + 1, next.indent)
        out[kv.key] = value
        i = j
      } else {
        out[kv.key] = null
        i++
      }
    } else {
      out[kv.key] = scalar(kv.rest)
      i++
    }
  }
  return [out, i]
}

/** 解析「键:」下面的一块：是「- 」开头的就是数组，别的都是对象 */
function parseBlock(lines: Line[], start: number, indent: number): [YmlValue, number] {
  if (isSeqLine(lines[start].text)) return parseSeq(lines, start, indent)
  return parseMap(lines, start, indent)
}

/** 解析一个数组：从第 i 行开始，每一行都是「- 」 */
function parseSeq(lines: Line[], start: number, indent: number): [YmlValue[], number] {
  const out: YmlValue[] = []
  let i = start
  while (i < lines.length && lines[i].indent === indent && isSeqLine(lines[i].text)) {
    const line = lines[i]
    const rest = line.text === '-' ? '' : line.text.slice(1).trim()
    const bare = stripComment(rest)
    if (bare === '') {
      // 「-」：这一项的内容在下面缩进的一块
      const next = lines[i + 1]
      if (next && next.indent > indent) {
        const [value, j] = parseBlock(lines, i + 1, next.indent)
        out.push(value)
        i = j
      } else {
        out.push(null)
        i++
      }
    } else if (keyValue(bare)) {
      // 「- 键: 值」：这一项是个对象，第一个字段写在了「- 」后面，后面的字段缩进对齐它
      // 把这一行当作缩进多两格的一行，和后面的字段一起按对象解析
      const asMapLine: Line = { indent: indent + 2, text: rest }
      const rest2 = [asMapLine, ...lines.slice(i + 1)]
      const [value, consumed] = parseMap(rest2, 0, indent + 2)
      out.push(value)
      i += consumed
    } else {
      out.push(scalar(rest))
      i++
    }
  }
  return [out, i]
}

/** 读一个字段当字符串用：不是字符串（缺了、是数字）时返回 fallback */
export function ymlString(v: YmlValue | undefined, fallback = ''): string {
  return typeof v === 'string' && v.trim() ? v.trim() : fallback
}

/** 读一个字段当数字用：不是数字时返回 fallback */
export function ymlNumber(v: YmlValue | undefined, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

export function ymlBool(v: YmlValue | undefined): boolean {
  return v === true
}

export function ymlObject(v: YmlValue | undefined): YmlObject {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
}

export function ymlArray(v: YmlValue | undefined): YmlValue[] {
  return Array.isArray(v) ? v : []
}
