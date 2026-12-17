<script setup lang="ts">
/*
 * 「导出 PDF」弹窗：把这本的每一页（按现在的顺序）连同背景图、笔迹做成一个 PDF，页签的链接也带上，
 * 在别的笔记软件里还能点着跳页。做好以后下载成 <名字>.pdf；iPad 上的 Safari 如果忽略了 download，就在新标签页里打开。
 * 从博客里的 ExportPdfDialog.vue 搬过来的：页直接从本机存储里拿，没有草稿这一步。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import FileDown from 'lucide-vue-next/dist/esm/icons/file-down.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import CircleCheck from 'lucide-vue-next/dist/esm/icons/circle-check.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import { pdfFileName } from '@/lib/notebook'
import { errorText, resolveImage } from '@/store/state'
import type { Notebook, PageRecord } from '@/store/types'

const props = defineProps<{ notebook: Notebook; pages: PageRecord[] }>()
const emit = defineEmits<{ close: [] }>()

type Phase = 'ready' | 'working' | 'done' | 'error'
const phase = ref<Phase>('ready')
const message = ref('')
const done = ref(0)
const total = ref(0)
let abort: AbortController | null = null
/** 做好的 PDF 的临时地址；没下载下来时可以再点一次 */
let url = ''
const name = computed(() => pdfFileName(props.notebook.title))

const working = computed(() => phase.value === 'working')
const percent = computed(() => (total.value ? Math.round((done.value / total.value) * 100) : 0))
const status = computed(() => `正在画第 ${Math.min(total.value, done.value + 1)} 页，共 ${total.value} 页…`)

function download() {
  if (!url) return
  const a = document.createElement('a')
  if ('download' in a) {
    a.href = url
    a.download = name.value
    a.rel = 'noopener'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
  } else {
    window.open(url, '_blank', 'noopener')
  }
}

async function run() {
  if (working.value || !props.pages.length) return
  phase.value = 'working'
  done.value = 0
  total.value = props.pages.length
  abort = new AbortController()
  const signal = abort.signal
  try {
    // 写 PDF 的代码不小，点「导出 PDF」时才下载
    const { exportPdf } = await import('@/ink/pdf/export')
    const blob = await exportPdf(
      props.pages.map((p) => ({ id: p.id, doc: p.doc })),
      resolveImage,
      {
        title: props.notebook.title,
        includeBackground: true,
        signal,
        onProgress: (d, t) => {
          done.value = d
          total.value = t
        }
      }
    )
    if (signal.aborted) throw new DOMException('取消了', 'AbortError')
    if (url) URL.revokeObjectURL(url)
    url = URL.createObjectURL(blob)
    download()
    message.value = `做好了「${name.value}」（${props.pages.length} 页，${(blob.size / 1024 / 1024).toFixed(1)} MB）。没看到下载的话，点「再下载一次」。`
    phase.value = 'done'
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') {
      phase.value = 'ready'
      return
    }
    message.value = errorText(e)
    phase.value = 'error'
  } finally {
    abort = null
  }
}

function cancel() {
  abort?.abort()
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (!working.value) return
  e.preventDefault()
  e.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  abort?.abort()
  // 下载、分享面板可能还在读它，过一会儿再收回
  const u = url
  if (u) setTimeout(() => URL.revokeObjectURL(u), 60_000)
})
</script>

<template>
  <UiDialog title="导出 PDF" :width="480" :busy="working" @close="emit('close')">
    <template v-if="phase === 'ready' || phase === 'error'">
      <p class="ui-text">
        把这本的 {{ pages.length }} 页按现在的顺序做成一个 PDF（「{{ name }}」）：PDF 背景、写的字都在上面，页签点一下还能跳页，可以放到别的笔记软件里用。
      </p>
      <p class="ui-note ui-gap">PDF 直接下载到这台设备，不会上传。背景图不在这台设备上的页，只有纸的颜色。</p>
      <p v-if="phase === 'error'" class="ui-error ui-gap" role="alert">{{ message }}</p>
    </template>

    <div v-else-if="working" class="pdf-progress">
      <p class="ui-status" role="status">
        <LoaderCircle class="ui-spin" :size="16" aria-hidden="true" />
        <span>{{ status }}</span>
      </p>
      <div class="ui-progress" role="progressbar" aria-label="导出进度" :aria-valuenow="percent" :aria-valuemin="0" :aria-valuemax="100">
        <div class="ui-progress__bar" :style="{ width: `${Math.max(4, percent)}%` }" />
      </div>
    </div>

    <p v-else class="ui-status" role="status">
      <CircleCheck :size="18" aria-hidden="true" />
      <span>{{ message }}</span>
    </p>

    <template #footer>
      <button v-if="working" type="button" class="blog-btn is-ghost ui-btn" @click="cancel">取消导出</button>
      <template v-else-if="phase === 'done'">
        <button type="button" class="blog-btn is-ghost ui-btn" @click="download">
          <FileDown :size="16" aria-hidden="true" />
          <span>再下载一次</span>
        </button>
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="emit('close')">好的</button>
      </template>
      <template v-else>
        <button type="button" class="blog-btn is-ghost ui-btn" @click="emit('close')">{{ phase === 'error' ? '关闭' : '算了' }}</button>
        <button type="button" class="blog-btn ui-btn" data-autofocus :disabled="!pages.length" @click="run">
          <FileDown :size="16" aria-hidden="true" />
          <span>{{ phase === 'error' ? '再试一次' : '导出' }}</span>
        </button>
      </template>
    </template>
  </UiDialog>
</template>

<style scoped>
.pdf-progress {
  display: grid;
  gap: 10px;
  padding: 6px 0 10px;
}
</style>
