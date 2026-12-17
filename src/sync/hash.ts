/*
 * 内容指纹：判断一个文件和上次备份比有没有变。
 * 用 SHA-256（浏览器的 crypto.subtle，https 页面和 localhost 都有）；没有的话退到一个简单的 FNV-1a，
 * 只是用来判断「变没变」，不是用来防篡改。Node 里（测试）也有 crypto.subtle。
 */

function fnv1a(bytes: Uint8Array): string {
  // 两个不同起点的 32 位 FNV-1a 拼在一起，撞上的机会小一些
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i]
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= bytes[i] + i
    h2 = Math.imul(h2, 0x01000193)
  }
  return `fnv-${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}-${bytes.length}`
}

export async function hashBytes(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle
  if (subtle) {
    try {
      const buf = await subtle.digest('SHA-256', bytes as unknown as BufferSource)
      return 'sha256-' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
    } catch {
      // 退到下面的简单算法
    }
  }
  return fnv1a(bytes)
}

export async function hashText(text: string): Promise<string> {
  return hashBytes(new TextEncoder().encode(text))
}

export async function hashBlob(blob: Blob): Promise<string> {
  return hashBytes(new Uint8Array(await blob.arrayBuffer()))
}
