<script setup lang="ts">
/*
 * 打开画板（还没接笔记本）：新建一页空白的，图片先放在内存里。
 * 以后这一层换成真正的笔记本：从 IndexedDB 里读这一页，写完存回去（见 README 里的计划）
 */
import { ref } from 'vue'
import InkEditor from '@/ink/editor/InkEditor.vue'
import { createDoc, randomInkId } from '@/ink/core/doc'

const emit = defineEmits<{ close: [] }>()

const pageKey = `try-${randomInkId()}`
const doc = ref(createDoc('a4-portrait'))

/** 这一页里插的图片：现在先放在内存里，刷新就没了 */
const images = new Map<string, Blob>()

async function resolveImage(src: string): Promise<Blob | string | null> {
  return images.get(src) ?? null
}

async function storeImage(blob: Blob): Promise<string> {
  const src = `/ink/images/${randomInkId()}.webp`
  images.set(src, blob)
  return src
}
</script>

<template>
  <InkEditor
    v-model="doc"
    :page-key="pageKey"
    :resolve-image="resolveImage"
    :store-image="storeImage"
    title="试写"
    @close="emit('close')"
  />
</template>
