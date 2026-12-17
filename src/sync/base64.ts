/* base64 和 UTF-8 的互相转换。只用浏览器自带的 btoa/atob、TextEncoder/TextDecoder，Node 里也能跑 */

/** 每次转换 32K 个字节：一次把整个数组传给 String.fromCharCode，大图片会让调用栈溢出 */
const CHUNK = 0x8000

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[])
  }
  return btoa(bin)
}

export function base64ToBytes(base64: string): Uint8Array {
  // GitHub 返回的 base64 每 60 个字符换一行，先去掉空白
  const bin = atob(base64.replace(/\s+/g, ''))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

export function textToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text))
}

export function base64ToText(base64: string): string {
  return new TextDecoder().decode(base64ToBytes(base64))
}

/** 提交用：文本按 UTF-8 编码，图片按原样的字节 */
export async function contentToBase64(content: string | Blob): Promise<string> {
  if (typeof content === 'string') return textToBase64(content)
  return bytesToBase64(new Uint8Array(await content.arrayBuffer()))
}
