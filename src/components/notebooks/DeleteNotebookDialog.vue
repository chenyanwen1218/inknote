<script setup lang="ts">
/* 删掉一本笔记本（先问一句）。页、页里的图片、只给它用的 PDF 背景图一起删 */
import { ref } from 'vue'
import Trash2 from 'lucide-vue-next/dist/esm/icons/trash-2.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import { errorText } from '@/store/state'
import { store } from '@/store/db'
import type { Notebook } from '@/store/types'

const props = defineProps<{ notebook: Notebook }>()
const emit = defineEmits<{ close: []; deleted: [] }>()

const working = ref(false)
const error = ref('')

async function remove() {
  if (working.value) return
  working.value = true
  error.value = ''
  try {
    await store.deleteNotebook(props.notebook.id)
    emit('deleted')
    emit('close')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    working.value = false
  }
}
</script>

<template>
  <UiDialog title="删除笔记本" :busy="working" @close="emit('close')">
    <p class="ui-text">
      确定删除「{{ notebook.title }}」吗？它的 {{ notebook.pageOrder.length }} 页手写也会一起没了，删掉以后找不回来。
    </p>
    <p class="ui-note ui-gap">有备份的话，可以从备份里恢复。</p>
    <p v-if="error" class="ui-error ui-gap" role="alert">{{ error }}</p>
    <template #footer>
      <button type="button" class="blog-btn is-ghost ui-btn" :disabled="working" data-autofocus @click="emit('close')">算了</button>
      <button type="button" class="blog-btn ui-btn ui-btn--danger" :disabled="working" @click="remove">
        <component :is="working ? LoaderCircle : Trash2" :class="{ 'ui-spin': working }" :size="16" aria-hidden="true" />
        <span>{{ working ? '正在删除…' : '删除笔记本' }}</span>
      </button>
    </template>
  </UiDialog>
</template>
