<script setup lang="ts">
/*
 * 「复制这一页 / 这 N 页」和「移到别的本」共用的弹窗：列出笔记本，点一本就做，不用再确认一次。
 * 复制：所有的本都能选（这些页所在的那本标「这本」），复制出来的页加在目标的最后，原来的页不动；
 * 移动：只列别的本（同一本里挪位置用页下面的「往前挪 / 往后挪」），这些页从这本拿掉。
 * 图片和 PDF 背景图两边引用同一份，不复制文件。
 * 一页（每页工具里的按钮）和选多页（底部操作条）走的是同一个弹窗、同一套批量方法，只是文案不一样。
 */
import { computed, onMounted, ref } from 'vue'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import UiDialog from '@/components/ui/UiDialog.vue'
import { errorText, notebooks as allNotebooks, refreshNotebooks } from '@/store/state'
import { store } from '@/store/db'
import type { Notebook, PageRecord } from '@/store/types'
import '@/styles/ui.css'

const props = defineProps<{
  /** 复制还是移动 */
  mode: 'copy' | 'move'
  /** 这些页现在在哪本 */
  notebook: Notebook
  /** 要处理的页（一页或选了多页），按笔记本里的顺序 */
  pages: PageRecord[]
  /** 只有一页时它是第几页（说明文字里用） */
  n?: number
}>()
const emit = defineEmits<{
  close: []
  /** 做好了。notebook 是放进去的那本；pages 是复制 / 移动好了的页 */
  done: [result: { mode: 'copy' | 'move'; notebook: Notebook; pages: PageRecord[] }]
}>()

const copying = computed(() => props.mode === 'copy')
const many = computed(() => props.pages.length > 1)
const title = computed(() => {
  if (copying.value) return many.value ? `复制这 ${props.pages.length} 页` : '复制这一页'
  return many.value ? `移动这 ${props.pages.length} 页` : '移到别的本'
})
const targets = computed(() => (copying.value ? allNotebooks.value : allNotebooks.value.filter((nb) => nb.id !== props.notebook.id)))

const working = ref(false)
/** 正在放进去的那本的 id（那一行上转圈） */
const busyId = ref('')
const error = ref('')

// 页数是最新的（读的是打开笔记本时读的列表，可能旧了）
onMounted(() => void refreshNotebooks())

async function pick(target: Notebook) {
  if (working.value) return
  working.value = true
  busyId.value = target.id
  error.value = ''
  try {
    const ids = props.pages.map((p) => p.id)
    const pages = copying.value ? await store.copyPages(ids, target.id) : await store.movePages(ids, target.id)
    emit('done', { mode: props.mode, notebook: target, pages })
    emit('close')
  } catch (e) {
    error.value = errorText(e)
    working.value = false
    busyId.value = ''
  }
}
</script>

<template>
  <UiDialog :title="title" :busy="working" @close="emit('close')">
    <p class="ui-text">
      <template v-if="copying">
        <template v-if="many">把这 {{ pages.length }} 页各复制一份，放进哪本笔记本？复制出来的页按原来的顺序加在那本的最后，原来的页不动。</template>
        <template v-else>把第 {{ n }} 页复制一份，放进哪本笔记本？复制出来的一页加在那本的最后，这一页不动。</template>
      </template>
      <template v-else>
        <template v-if="many">把这 {{ pages.length }} 页移到哪本笔记本？它们会从「{{ notebook.title }}」拿掉，按原来的顺序加在那本的最后。</template>
        <template v-else>把第 {{ n }} 页移到哪本笔记本？这一页会从「{{ notebook.title }}」拿掉，加在那本的最后。</template>
      </template>
    </p>
    <ul class="cmp-list">
      <li v-for="nb in targets" :key="nb.id">
        <button type="button" class="cmp-item" :disabled="working" @click="pick(nb)">
          <span class="cmp-swatch" :style="{ background: nb.cover.color }" aria-hidden="true" />
          <span class="cmp-body">
            <span class="cmp-name">{{ nb.title }}</span>
            <span class="cmp-meta">
              <span>{{ nb.pageOrder.length }} 页</span>
              <span v-if="nb.id === notebook.id" class="cmp-here">这本</span>
            </span>
          </span>
          <LoaderCircle v-if="busyId === nb.id" class="ui-spin" :size="18" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <p v-if="error" class="ui-error ui-gap" role="alert">{{ error }}</p>
    <p class="ui-note ui-gap">页里插的图片两边用同一份，不占双份地方。</p>
    <template #footer>
      <button type="button" class="blog-btn is-ghost ui-btn" :disabled="working" data-autofocus @click="emit('close')">算了</button>
    </template>
  </UiDialog>
</template>

<style scoped>
.cmp-list {
  display: grid;
  gap: 8px;
  margin: 14px 0 4px;
  padding: 0;
  list-style: none;
}
.cmp-item {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 56px;
  padding: 8px 12px;
  border: 1px solid var(--blog-border);
  border-radius: 12px;
  background: var(--blog-card);
  color: var(--blog-text);
  text-align: left;
  transition: border-color 0.2s, background 0.2s;
}
.cmp-item:not(:disabled):hover {
  border-color: var(--blog-border-glow);
  background: var(--blog-accent-softer);
}
.cmp-item:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.cmp-item:focus-visible {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
/* 封面色块：左边一道深一点的书脊，像书架上那本书 */
.cmp-swatch {
  flex: 0 0 auto;
  width: 30px;
  height: 38px;
  border-radius: 5px;
  background-image: linear-gradient(90deg, rgba(60, 20, 40, 0.28) 0 18%, transparent 18%);
  box-shadow: inset 0 0 0 1px rgba(60, 20, 40, 0.12), 0 1px 2px rgba(110, 40, 70, 0.14);
}
.cmp-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.cmp-name {
  overflow: hidden;
  font-family: var(--blog-font-display);
  font-size: 15px;
  letter-spacing: 0.03em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmp-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--blog-text-3);
  font-variant-numeric: tabular-nums;
}
.cmp-here {
  padding: 0 8px;
  border-radius: 999px;
  background: var(--blog-accent-soft);
  color: var(--blog-accent);
  font-size: 12px;
  line-height: 1.6;
}
</style>
