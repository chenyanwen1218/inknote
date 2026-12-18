<script setup lang="ts">
/*
 * 一页的小缩略图：滚到看得见的地方才画，画好之前是一张纸的样子。
 * 页面目录、画板里的页面列表都用它（同一页只画一次，见 thumbs.ts）。
 * 「滚到了」用的是整个页面共用的观察器（lib/near-screen.ts）：100 页的目录也只有一个，不是一页一个。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { whenThumbNear } from '@/lib/near-screen'
import type { PageRecord } from '@/store/types'
import { cachedThumb, loadThumb } from './thumbs'

const props = defineProps<{ page: PageRecord }>()

const host = ref<HTMLElement | null>(null)
const src = ref(cachedThumb(props.page))
const ratio = `${props.page.doc.width} / ${props.page.doc.height}`
let stopNear: (() => void) | null = null
let disposed = false

function want() {
  if (src.value || disposed) return
  loadThumb(props.page)
    .then((url) => {
      if (!disposed) src.value = url
    })
    .catch(() => {})
}

onMounted(() => {
  if (src.value || !host.value) return
  stopNear = whenThumbNear(host.value, want)
})

// 这一页改过：重新画
watch(
  () => props.page.updated,
  () => {
    src.value = cachedThumb(props.page)
    want()
  }
)

onBeforeUnmount(() => {
  disposed = true
  stopNear?.()
})
</script>

<template>
  <span ref="host" class="thumb" :style="{ aspectRatio: ratio }">
    <img v-if="src" :src="src" alt="" decoding="async" />
  </span>
</template>

<style scoped>
.thumb {
  display: block;
  height: 100%;
  overflow: hidden;
  border-radius: 4px;
  background: #fffefc;
}
.thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
