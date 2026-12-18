<script setup lang="ts">
/*
 * 「从备份文件导入」弹窗：选一个 .inknote 文件 → 先读清单给用户看 → 选「合并」还是「替换」→ 导回本机。
 * - 合并（默认）：这台设备上已经有的笔记本不动，只加上文件里这台设备没有的（按笔记本的编号判断）
 * - 替换：清掉这台设备，换成文件里的全部内容（要再确认一次，不能撤销）
 * 先把整个文件读完、每一张图都核对过，才动本机的数据；读的时候坏了、或者中途取消了，本机一点不变。
 * 这是和「备份到 GitHub」并存的另一套：文件存在自己的设备上，不用网络。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useId } from 'vue'
import Check from 'lucide-vue-next/dist/esm/icons/check.js'
import CircleAlert from 'lucide-vue-next/dist/esm/icons/circle-alert.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import Upload from 'lucide-vue-next/dist/esm/icons/upload.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import {
  applyMerge,
  applyReplace,
  backupFileErrorText,
  isCancelled,
  loadBackupFile,
  openBackupFile,
  planMerge,
  sizeText,
  type BackupProgress,
  type MergePlan,
  type OpenedBackup
} from '@/lib/backup-file'
import { showDate } from '@/lib/notebook'
import { store } from '@/store/db'
import { backgroundHere } from '@/store/state'
import { hasBackground } from '@/ink/pdf/backgrounds'
import { clearThumbs } from './thumbs'
import '@/styles/ui.css'

const emit = defineEmits<{ close: []; imported: [] }>()

type Phase = 'pick' | 'choose' | 'confirm' | 'working' | 'keep' | 'done'
const phase = ref<Phase>('pick')
const picker = ref<HTMLInputElement>()
const file = ref<File | null>(null)
/** 读出来的清单。用 shallowRef：里面的笔记本、页以后要原样存进 IndexedDB，不能被 Vue 包成响应式的（包了存不进去） */
const opened = shallowRef<OpenedBackup | null>(null)
/** 正在读清单（很快，读的时候按钮不能重复点） */
const reading = ref(false)
const choice = ref<'merge' | 'replace'>('merge')
const error = ref('')
const progress = ref<BackupProgress | null>(null)
/** 替换已经开始写了（这一步很快，中途不停） */
const replacing = ref(false)
const result = ref('')
const notes = ref<string[]>([])
/** 这台设备上现在有多少（替换前的说明里用） */
const localCounts = ref<{ notebooks: number; pages: number } | null>(null)
let plan: MergePlan | null = null
let controller: AbortController | null = null
const uid = useId()

const info = computed(() => opened.value?.info ?? null)
const percent = computed(() => (progress.value?.total ? Math.round((progress.value.done / progress.value.total) * 100) : 0))
const canCancel = computed(() => !replacing.value)

onMounted(() => void readLocalCounts())
onBeforeUnmount(() => controller?.abort())

async function readLocalCounts() {
  try {
    const list = await store.listNotebooks()
    let pages = 0
    for (const nb of list) pages += (await store.listPages(nb.id)).length
    localCounts.value = { notebooks: list.length, pages }
  } catch {
    localCounts.value = null
  }
}

/* ---------- 选文件、读清单 ---------- */

async function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  const picked = input.files?.[0]
  // 清掉值：同一个文件还能再选一次
  input.value = ''
  if (!picked || reading.value) return
  error.value = ''
  reading.value = true
  const c = new AbortController()
  controller = c
  try {
    opened.value = await openBackupFile(picked, { signal: c.signal })
    file.value = picked
    phase.value = 'choose'
  } catch (err) {
    if (!isCancelled(err)) error.value = backupFileErrorText(err)
  } finally {
    reading.value = false
    controller = null
  }
}

/** 换一个文件：回到选文件那一步 */
function pickAgain() {
  opened.value = null
  file.value = null
  error.value = ''
  phase.value = 'pick'
}

/* ---------- 导回来 ---------- */

async function start() {
  if (choice.value === 'replace') {
    phase.value = 'confirm'
    return
  }
  await runMerge()
}

async function runMerge() {
  const picked = file.value
  const open = opened.value
  if (!picked || !open) return
  phase.value = 'working'
  error.value = ''
  notes.value = []
  progress.value = null
  plan = null
  const c = new AbortController()
  controller = c
  try {
    const { data, warnings } = await loadBackupFile(picked, { opened: open, signal: c.signal, onProgress: (p) => (progress.value = p) })
    // 本机现在有哪些：决定哪些本要跳过
    const mine = await store.listNotebooks()
    const pageIds = new Set<string>()
    for (const nb of mine) for (const p of await store.listPages(nb.id)) pageIds.add(p.id)
    plan = planMerge({ notebooks: mine, pageIds }, data)
    await applyMerge(store, plan, { signal: c.signal, onProgress: (p) => (progress.value = p) })

    // 文件里没有、本机也找不到的图：数出来跟用户说一声
    let missing = 0
    for (const src of plan.missingImageSrcs) if (!(await store.getImage(src))) missing++
    for (const src of plan.missingBackgroundSrcs) if (!(await hasBackground(src))) missing++

    markBackgrounds(plan.data.backgrounds.map((b) => b.src))
    const added = plan.added.length
    const parts = [added ? `加进来了 ${added} 本笔记本、${plan.pages} 页。` : '这台设备上已经有文件里的全部笔记本了，什么都没加。']
    if (plan.skipped.length) parts.push(`跳过 ${plan.skipped.length} 本，这台设备上已经有。`)
    if (plan.backgrounds) parts.push(`带了 ${plan.backgrounds} 张 PDF 背景图。`)
    if (missing) parts.push(`有 ${missing} 张图本机上也找不到，那几页上会是空白 / 只剩纸的颜色。`)
    finish(parts.join(''), warnings)
  } catch (e) {
    if (isCancelled(e)) {
      // 还没往本机写东西：回到选那一步，本机一点没变
      if (plan?.added.length) phase.value = 'keep'
      else {
        phase.value = 'choose'
        error.value = '已经取消，这台设备上什么都没变。'
      }
      return
    }
    // 没预料到的错：留一条在控制台，方便对着查
    console.error('从备份文件导入出错了', e)
    error.value = backupFileErrorText(e)
    phase.value = 'choose'
  } finally {
    controller = null
  }
}

async function runReplace() {
  const picked = file.value
  const open = opened.value
  if (!picked || !open) return
  phase.value = 'working'
  error.value = ''
  notes.value = []
  progress.value = null
  const c = new AbortController()
  controller = c
  try {
    // 先整个读完、每张图核对过；读不成的话本机一点没动
    const { data, warnings } = await loadBackupFile(picked, { opened: open, signal: c.signal, onProgress: (p) => (progress.value = p) })
    replacing.value = true
    await applyReplace(store, data, { onProgress: (p) => (progress.value = p) })
    markBackgrounds(data.backgrounds.map((b) => b.src))
    const parts = [`换成备份里的内容了：${data.notebooks.length} 本笔记本、${data.pages.length} 页。`]
    if (data.backgrounds.length) parts.push(`里面有 ${data.backgrounds.length} 张 PDF 背景图。`)
    finish(parts.join(''), warnings)
  } catch (e) {
    if (isCancelled(e)) {
      phase.value = 'choose'
      error.value = '已经取消，这台设备上什么都没变。'
      return
    }
    error.value = backupFileErrorText(e)
    phase.value = 'choose'
  } finally {
    replacing.value = false
    controller = null
  }
}

/** 导入的背景图记成「在这台设备上」，缩略图重新画 */
function markBackgrounds(srcs: string[]) {
  const next = { ...backgroundHere.value }
  for (const src of srcs) next[src] = true
  backgroundHere.value = next
  clearThumbs()
}

function finish(text: string, warnings: string[]) {
  result.value = text
  notes.value = warnings
  phase.value = 'done'
  emit('imported')
}

/* ---------- 取消以后：加进来的部分留不留 ---------- */

function keepSoFar() {
  const n = plan?.added.length ?? 0
  result.value = `已经取消。取消前加进来的 ${n} 本（${plan?.pages ?? 0} 页）留在了书架上。`
  notes.value = []
  phase.value = 'done'
  emit('imported')
}

async function removeSoFar() {
  for (const nb of plan?.added ?? []) {
    try {
      if (await store.getNotebook(nb.id)) await store.deleteNotebook(nb.id)
    } catch {
      // 删不掉就留着
    }
  }
  result.value = '已经取消，这次加进来的都删掉了，这台设备回到导入前的样子。'
  notes.value = []
  phase.value = 'done'
  emit('imported')
}

function cancel() {
  if (canCancel.value) controller?.abort()
}
</script>

<template>
  <UiDialog title="从备份文件导入" :width="560" :busy="phase === 'working'" @close="emit('close')">
    <!-- 选文件 -->
    <template v-if="phase === 'pick'">
      <p class="ui-text">选一个从「画板笔记」导出的 <b>.inknote</b> 文件。</p>
      <p class="ui-note ui-gap">
        文件先在这台设备上读一遍，检查过了才动本机的数据。不用网络，也不用登录 GitHub。
      </p>
      <input ref="picker" class="sr-only" type="file" tabindex="-1" @change="onPick" />
      <p v-if="reading" class="bk-status" role="status">
        <LoaderCircle class="ui-spin" :size="16" aria-hidden="true" />
        <span>正在读清单…</span>
      </p>
      <p v-if="error" class="ui-error ui-gap" role="alert">
        <CircleAlert :size="16" aria-hidden="true" />
        <span>{{ error }}</span>
      </p>
    </template>

    <!-- 读好了：给用户看一眼，再选合并还是替换 -->
    <template v-else-if="phase === 'choose'">
      <div v-if="info" class="bk-file">
        <p class="bk-file__name">{{ file?.name }}</p>
        <p class="bk-file__meta">导出于 {{ showDate(info.exportedAt) }} · {{ sizeText(info.bytes) }}</p>
        <p class="bk-file__counts">
          {{ info.notebooks }} 本笔记本 · {{ info.pages }} 页 · {{ info.images }} 张图片
          <template v-if="info.backgrounds"> · {{ info.backgrounds }} 张 PDF 背景图</template>
        </p>
        <p v-if="info.titles.length" class="bk-file__titles">{{ info.titles.join('、') }}</p>
      </div>

      <fieldset class="bk-way" :aria-describedby="`${uid}-way`">
        <legend class="ui-field__label">怎么导回来</legend>
        <label class="bk-opt" :class="{ 'is-on': choice === 'merge' }">
          <input v-model="choice" class="sr-only" type="radio" :name="`${uid}-way`" value="merge" />
          <Check class="bk-opt__check" :class="{ 'is-hidden': choice !== 'merge' }" :size="16" aria-hidden="true" />
          <span class="bk-opt__text">
            <span class="bk-opt__title">合并<span class="bk-badge">默认</span></span>
            <span class="bk-opt__desc">这台设备上已经有的笔记本不动，只加上文件里这台设备没有的。</span>
          </span>
        </label>
        <label class="bk-opt" :class="{ 'is-on': choice === 'replace' }">
          <input v-model="choice" class="sr-only" type="radio" :name="`${uid}-way`" value="replace" />
          <Check class="bk-opt__check" :class="{ 'is-hidden': choice !== 'replace' }" :size="16" aria-hidden="true" />
          <span class="bk-opt__text">
            <span class="bk-opt__title">替换</span>
            <span class="bk-opt__desc">清掉这台设备上的全部笔记，换成文件里的内容。不能撤销。</span>
          </span>
        </label>
        <p :id="`${uid}-way`" class="ui-field__hint">想两台设备的笔记并在一起就用「合并」；这台设备要回到备份时的样子就用「替换」。</p>
      </fieldset>

      <p v-if="error" class="ui-error ui-gap" role="alert">
        <CircleAlert :size="16" aria-hidden="true" />
        <span>{{ error }}</span>
      </p>
    </template>

    <!-- 替换：再问一次 -->
    <template v-else-if="phase === 'confirm'">
      <p class="ui-text">
        确定用备份文件替换这台设备上的全部笔记吗？<b>不能撤销。</b>
      </p>
      <p v-if="localCounts" class="ui-note ui-gap">
        这台设备上现在的 {{ localCounts.notebooks }} 本笔记本、{{ localCounts.pages }} 页手写会被清掉，换成文件里的
        {{ info?.notebooks ?? 0 }} 本、{{ info?.pages ?? 0 }} 页。
      </p>
      <p class="ui-note ui-gap">点「替换」以前还会先把整个文件读完、核对一遍；文件是坏的就不会动本机的数据。</p>
    </template>

    <!-- 正在导 -->
    <div v-else-if="phase === 'working'" class="bk-progress">
      <p class="ui-status" role="status">
        <LoaderCircle class="ui-spin" :size="16" aria-hidden="true" />
        <span>{{ progress?.label || '正在读这个备份文件…' }}</span>
      </p>
      <div class="ui-progress" role="progressbar" aria-label="导入进度" :aria-valuenow="percent" :aria-valuemin="0" :aria-valuemax="100">
        <div class="ui-progress__bar" :style="{ width: `${Math.max(4, percent)}%` }" />
      </div>
      <p v-if="replacing" class="bk-hint">正在替换这台设备上的笔记，这一步不能取消，很快就好。</p>
    </div>

    <!-- 取消了：已经加进来的留不留 -->
    <template v-else-if="phase === 'keep'">
      <p class="ui-text">导入取消了。取消前加进来的部分要留下吗？</p>
      <p class="ui-note ui-gap">
        留下：这次加进来的 {{ plan?.added.length ?? 0 }} 本（{{ plan?.pages ?? 0 }} 页）放在书架上。删掉：当这次没导过。
      </p>
    </template>

    <!-- 结果 -->
    <template v-else>
      <p class="bk-result">
        <Check :size="18" aria-hidden="true" />
        <span>{{ result }}</span>
      </p>
      <div v-if="notes.length" class="bk-issues">
        <p class="bk-issues__title">文件里这些东西跳过了：</p>
        <ul>
          <li v-for="(note, i) in notes" :key="i">{{ note }}</li>
        </ul>
      </div>
    </template>

    <template #footer>
      <template v-if="phase === 'pick'">
        <button type="button" class="blog-btn is-ghost ui-btn" @click="emit('close')">算了</button>
        <button type="button" class="blog-btn ui-btn" data-autofocus :disabled="reading" @click="picker?.click()">
          <Upload :size="16" aria-hidden="true" />
          <span>{{ reading ? '正在读…' : '选择备份文件' }}</span>
        </button>
      </template>
      <template v-else-if="phase === 'choose'">
        <button type="button" class="blog-btn is-ghost ui-btn" @click="pickAgain">换一个文件</button>
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="start">
          <Upload :size="16" aria-hidden="true" />
          <span>{{ choice === 'replace' ? '替换…' : '合并导入' }}</span>
        </button>
      </template>
      <template v-else-if="phase === 'confirm'">
        <button type="button" class="blog-btn is-ghost ui-btn" data-autofocus @click="phase = 'choose'">算了</button>
        <button type="button" class="blog-btn ui-btn ui-btn--danger" @click="runReplace">
          <Upload :size="16" aria-hidden="true" />
          <span>替换</span>
        </button>
      </template>
      <template v-else-if="phase === 'working'">
        <button type="button" class="blog-btn is-ghost ui-btn" :disabled="!canCancel" @click="cancel">取消导入</button>
      </template>
      <template v-else-if="phase === 'keep'">
        <button type="button" class="blog-btn is-ghost ui-btn ui-btn--danger" @click="removeSoFar">不要了，删掉</button>
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="keepSoFar">留下</button>
      </template>
      <template v-else>
        <button type="button" class="blog-btn ui-btn" data-autofocus @click="emit('close')">好了</button>
      </template>
    </template>
  </UiDialog>
</template>

<style scoped>
.bk-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 0 0;
  font-size: 14px;
  color: var(--blog-text-2);
}

/* ---------- 文件里有什么 ---------- */
.bk-file {
  display: grid;
  gap: 4px;
  margin: 0 0 16px;
  padding: 12px 14px;
  border: 1px solid var(--blog-border);
  border-radius: 12px;
  background: var(--blog-accent-softer);
}
.bk-file__name {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bk-file__meta,
.bk-file__counts,
.bk-file__titles {
  margin: 0;
  font-size: 13px;
  color: var(--blog-text-2);
  overflow-wrap: anywhere;
}
.bk-file__titles {
  color: var(--blog-text-3);
}

/* ---------- 合并还是替换 ---------- */
.bk-way {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
.bk-way .ui-field__label {
  padding: 0;
}
.bk-way .ui-field__hint {
  margin: 2px 0 0;
}
.bk-opt {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid var(--blog-border);
  border-radius: 12px;
  cursor: pointer;
  transition: border-color 0.2s, background-color 0.2s;
}
.bk-opt:hover {
  border-color: var(--blog-border-strong);
}
.bk-opt.is-on {
  border-color: var(--blog-accent);
  background: var(--blog-accent-softer);
}
.bk-opt:has(input:focus-visible) {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
.bk-opt__check {
  flex: none;
  margin-top: 2px;
  color: var(--blog-accent);
}
.bk-opt__check.is-hidden {
  visibility: hidden;
}
.bk-opt__text {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.bk-opt__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 15px;
  color: var(--blog-text);
}
.bk-badge {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--blog-accent-soft);
  color: var(--blog-accent);
  font-size: 12px;
}
.bk-opt__desc {
  font-size: 13px;
  line-height: 1.6;
  color: var(--blog-text-2);
}

/* ---------- 进度、结果 ---------- */
.bk-progress {
  display: grid;
  gap: 10px;
  padding: 6px 0 10px;
}
.bk-hint {
  margin: 0;
  font-size: 13px;
  color: var(--blog-text-3);
}
.bk-result {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  font-size: 16px;
  color: var(--blog-text);
}
.bk-result svg {
  flex: none;
  margin-top: 3px;
  color: var(--blog-accent);
}
.bk-issues {
  margin: 12px 0 0;
}
.bk-issues__title {
  margin: 0 0 4px;
  font-size: 14px;
  color: var(--blog-text-2);
}
.bk-issues ul {
  margin: 0;
  padding-left: 20px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ui-danger);
}

@media (prefers-reduced-motion: reduce) {
  .bk-opt {
    transition: none;
  }
}
</style>
