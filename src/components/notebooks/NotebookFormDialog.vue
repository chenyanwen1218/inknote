<script setup lang="ts">
/*
 * 新建笔记本、改笔记本信息的弹窗（共用）。
 * 新建时可以填网址名（地址 #/n/<网址名>，也是备份时文件用的名字），建好以后不能改。
 */
import { computed, reactive, ref } from 'vue'
import Check from 'lucide-vue-next/dist/esm/icons/check.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import NotebookForm from './NotebookForm.vue'
import { emptyNotebookForm, slugFromTitle, slugProblem, uniqueSlug, type NotebookFormValue } from '@/lib/notebook'
import { notebookDefaults } from '@/lib/prefs'
import { errorText, notebooks } from '@/store/state'
import { store } from '@/store/db'
import type { Notebook } from '@/store/types'

const props = defineProps<{ notebook?: Notebook }>()
const emit = defineEmits<{ close: []; saved: [notebook: Notebook] }>()

const creating = !props.notebook
const taken = computed(() => new Set(notebooks.value.map((n) => n.slug)))

function initial(): NotebookFormValue {
  if (props.notebook) {
    const n = props.notebook
    return { title: n.title, description: n.description ?? '', slug: n.slug, cover: { ...n.cover }, paper: { ...n.paper }, size: n.size }
  }
  // 纸、纸的颜色、页面大小默认用设置里的（lib/prefs.ts），在表单里还能改
  return emptyNotebookForm(taken.value, Date.now(), notebookDefaults())
}

const form = reactive<NotebookFormValue>(initial())
const saving = ref(false)
const tried = ref(false)
const error = ref('')
/** 自己改过网址名以后，就不再跟着名字自动变 */
const slugTouched = ref(false)

const titleError = computed(() => (form.title.trim() ? '' : '给笔记本起个名字吧。'))
const slugError = computed(() => (creating ? slugProblem(form.slug.trim(), taken.value) : ''))

function onSlugInput(value: string) {
  slugTouched.value = true
  form.slug = value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40)
}

/** 名字改了、网址名没自己改过：网址名跟着名字变（中文名字转不出来，就用日期） */
function onTitleInput(value: string) {
  if (creating && !slugTouched.value) form.slug = uniqueSlug(slugFromTitle(value), taken.value)
}

async function save() {
  tried.value = true
  if (titleError.value || slugError.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    if (creating) {
      const nb = await store.createNotebook({
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        slug: form.slug.trim(),
        cover: { ...form.cover },
        paper: { ...form.paper },
        size: form.size
      })
      emit('saved', nb)
    } else {
      const nb = await store.updateNotebook(props.notebook!.id, {
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        cover: { ...form.cover },
        paper: { ...form.paper },
        size: form.size
      })
      emit('saved', nb)
    }
    emit('close')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiDialog :title="creating ? '新建笔记本' : '改笔记本的信息'" :width="620" :busy="saving" @close="emit('close')">
    <NotebookForm
      :form="form"
      :with-slug="creating"
      :slug-error="slugError"
      :title-error="titleError"
      :tried="tried"
      form-id="notebook-form"
      @submit="save"
      @slug-input="onSlugInput"
      @title-input="onTitleInput"
    />
    <p v-if="error" class="ui-error ui-gap" role="alert">{{ error }}</p>
    <template #footer>
      <button type="button" class="blog-btn is-ghost ui-btn" :disabled="saving" @click="emit('close')">取消</button>
      <button type="submit" form="notebook-form" class="blog-btn ui-btn" :disabled="saving">
        <component :is="saving ? LoaderCircle : Check" :class="{ 'ui-spin': saving }" :size="16" aria-hidden="true" />
        <span>{{ saving ? '正在保存…' : creating ? '建好了' : '保存' }}</span>
      </button>
    </template>
  </UiDialog>
</template>
