<script setup lang="ts">
/*
 * 「导出备份文件」弹窗：把这台设备上的全部笔记（笔记本、页、页里插的图片、导入 PDF 的背景图）
 * 打包成一个 .inknote 文件，下载到设备上。不连网、不上传，断网也能用。
 * 打包有进度、能取消；做好以后下载，iPad 上的 Safari 忽略了 download 就在新标签页里打开（和导出 PDF 一样）。
 * 这是和「备份到 GitHub」并存的另一套：那个在顶栏的备份状态里，自动传进自己的私有仓库。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import FileDown from 'lucide-vue-next/dist/esm/icons/file-down.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import CircleCheck from 'lucide-vue-next/dist/esm/icons/circle-check.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import { backupFileName, packBackupFile, sizeText, type BackupProgress } from '@/lib/backup-file'
import { countLocalData, store } from '@/store/db'
import { errorText } from '@/store/state'
import { listBackgrounds } from '@/ink/pdf/backgrounds'
import '@/styles/ui.css'

const emit = defineEmits<{ close: [] }>()

type Phase = 'ready' | 'working' | 'done' | 'error'
const phase = ref<Phase>('ready')
const message = ref('')
const progress = ref<BackupProgress | null>(null)
const counts = ref<{ notebooks: number; pages: number; images: number; backgrounds: number } | null>(null)
let abort: AbortController | null = null
/** 做好的文件的临时地址；没下载下来时可以再点一次 */
let url = ''

const name = backupFileName()
const working = computed(() => phase.value === 'working')
const percent = computed(() => (progress.value?.total ? Math.round((progress.value.done / progress.value.total) * 100) : 0))
const status = computed(() => progress.value?.label || '正在读这台设备上的笔记…')

async function readCounts() {
  try {
    const [local, backgrounds] = await Promise.all([countLocalData(), listBackgrounds()])
    counts.value = { ...local, backgrounds: backgrounds.length }
  } catch {
    counts.value = null
  }
}

function download() {
  if (!url) return
  const a = document.createElement('a')
  if ('download' in a) {
    a.href = url
    a.download = name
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
  if (working.value) return
  phase.value = 'working'
  message.value = ''
  progress.value = null
  abort = new AbortController()
  const signal = abort.signal
  try {
    const snapshot = await store.snapshot()
    const blob = await packBackupFile(snapshot, { signal, onProgress: (p) => (progress.value = p) })
    if (signal.aborted) throw new DOMException('取消了', 'AbortError')
    if (url) URL.revokeObjectURL(url)
    url = URL.createObjectURL(blob)
    download()
    message.value = `做好了「${name}」（${sizeText(blob.size)}）。没看到下载的话，点「再下载一次」。`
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

onMounted(() => {
  void readCounts()
  window.addEventListener('beforeunload', onBeforeUnload)
})
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (!working.value) return
  e.preventDefault()
  e.returnValue = ''
}
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  abort?.abort()
  // 下载、分享面板可能还在读它，过一会儿再收回
  const u = url
  if (u) setTimeout(() => URL.revokeObjectURL(u), 60_000)
})
</script>

<template>
  <UiDialog title="导出备份文件" :width="520" :busy="working" @close="emit('close')">
    <template v-if="phase === 'ready' || phase === 'error'">
      <p class="ui-text">
        把这台设备上的笔记打包成一个文件：<b>{{ name }}</b>。
      </p>
      <p class="ui-note ui-gap" v-if="counts">
        里面有 {{ counts.notebooks }} 本笔记本、{{ counts.pages }} 页手写、{{ counts.images }} 张图片<template v-if="counts.backgrounds">、{{ counts.backgrounds }} 张导入 PDF 的背景图</template>。
      </p>
      <p class="ui-note ui-gap">
        文件里有你的全部笔记和导入的 PDF 背景图，下载到这台设备上，不会上传。断网也能导出。想放进网盘、或者存到电脑上也行，这个文件随时能从「从备份文件导入」导回来。
      </p>
      <p v-if="phase === 'error'" class="ui-error ui-gap" role="alert">{{ message }}</p>
    </template>

    <div v-else-if="working" class="bk-progress">
      <p class="ui-status" role="status">
        <LoaderCircle class="ui-spin" :size="16" aria-hidden="true" />
        <span>{{ status }}</span>
      </p>
      <div class="ui-progress" role="progressbar" aria-label="打包进度" :aria-valuenow="percent" :aria-valuemin="0" :aria-valuemax="100">
        <div class="ui-progress__bar" :style="{ width: `${Math.max(4, percent)}%` }" />
      </div>
    </div>

    <p v-else class="ui-status" role="status">
      <CircleCheck :size="18" aria-hidden="true" />
      <span>{{ message }}</span>
    </p>

    <template #footer>
      <button v-if="working" type="button" class="blog-btn is-ghost ui-btn" @click="abort?.abort()">取消导出</button>
      <template v-else-if="phase === 'done'">
        <button type="button" class="blog-btn is-ghost ui-btn" @click="download">
          <FileDown :size="16" aria-hidden="true" />
          <span>再下载一次</span>
        </button>
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="emit('close')">好的</button>
      </template>
      <template v-else>
        <button type="button" class="blog-btn is-ghost ui-btn" @click="emit('close')">{{ phase === 'error' ? '关闭' : '算了' }}</button>
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="run">
          <FileDown :size="16" aria-hidden="true" />
          <span>{{ phase === 'error' ? '再试一次' : '导出' }}</span>
        </button>
      </template>
    </template>
  </UiDialog>
</template>

<style scoped>
.bk-progress {
  display: grid;
  gap: 10px;
  padding: 6px 0 10px;
}
</style>
