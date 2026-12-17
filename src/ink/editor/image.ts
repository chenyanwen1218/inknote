/*
 * 插入图片前先处理一下：长边缩到 1600 以内，重新编码成 WebP（iPad 上的 Safari 存不了 WebP，就用 JPEG）。
 * 重新编码以后照片里的拍摄地点（GPS）、相机信息这些 EXIF 都没了，不会跟着发布出去。
 * 手机拍的照片带的「旋转方向」在解码时就用上了，图片不会躺倒。
 */

import { canEncodeWebp } from '../core/export'

/** 长边最多多少像素 */
export const IMAGE_MAX_SIDE = 1600

export interface PreparedImage {
  blob: Blob
  width: number
  height: number
  /** 处理好的图，直接拿来画（不用再去读一次） */
  bitmap: CanvasImageSource
}

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close?: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions)
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() }
    } catch {
      /* 有的浏览器不认这个选项或者格式：换成 <img> 再试 */
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return { source: img, width: img.naturalWidth, height: img.naturalHeight }
  } finally {
    // 解码完就能释放地址，图已经在 img 里了
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality))
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** 选好的图片文件 → 压缩好的 Blob 和尺寸 */
export async function prepareImage(file: Blob): Promise<PreparedImage> {
  if (file.type && !file.type.startsWith('image/')) throw new Error('这个文件不是图片。')
  let decoded
  try {
    decoded = await decode(file)
  } catch {
    throw new Error('这张图片打不开（格式不支持，或者文件坏了）。')
  }
  const { source, width: sw, height: sh } = decoded
  if (!sw || !sh) throw new Error('这张图片打不开。')
  const k = Math.min(1, IMAGE_MAX_SIDE / Math.max(sw, sh))
  const w = Math.max(1, Math.round(sw * k))
  const h = Math.max(1, Math.round(sh * k))

  // 缩得很小时一半一半地缩，比一次缩到位更清楚
  let src: CanvasImageSource = source
  let cw = sw
  let ch = sh
  const temps: HTMLCanvasElement[] = []
  while (cw / 2 >= w * 1.0001 && ch / 2 >= h * 1.0001) {
    const half = makeCanvas(Math.round(cw / 2), Math.round(ch / 2))
    const hctx = half.getContext('2d')!
    hctx.imageSmoothingQuality = 'high'
    hctx.drawImage(src, 0, 0, half.width, half.height)
    src = half
    cw = half.width
    ch = half.height
    temps.push(half)
  }
  const canvas = makeCanvas(w, h)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器处理不了图片（canvas 不能用）。')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, w, h)
  decoded.close?.()
  // 用完的中间画布马上放掉（iPad 上的 Safari 画布内存很紧）
  for (const t of temps) {
    t.width = 0
    t.height = 0
  }

  // 先问一下能不能存 WebP（只试一次 1×1 的小图）：Safari 存不了，硬存会白白编码一张大 PNG
  let blob = (await canEncodeWebp()) ? await toBlob(canvas, 'image/webp', 0.85) : null
  if (blob?.type !== 'image/webp') {
    // 存不了 WebP（iPad 上的 Safari）：用 JPEG。JPEG 没有透明，先垫一层白底
    const flat = makeCanvas(w, h)
    const fctx = flat.getContext('2d')!
    fctx.fillStyle = '#ffffff'
    fctx.fillRect(0, 0, w, h)
    fctx.drawImage(canvas, 0, 0)
    canvas.width = 0
    canvas.height = 0
    blob = await toBlob(flat, 'image/jpeg', 0.88)
    if (blob?.type !== 'image/jpeg') throw new Error('浏览器没能把图片压缩好。')
    return { blob, width: w, height: h, bitmap: flat }
  }
  return { blob, width: w, height: h, bitmap: canvas }
}
