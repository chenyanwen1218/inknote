<script setup lang="ts">
/*
 * 顶栏上的备份状态：一句话 + 一个小图标，点一下打开备份设置（SyncPanel）。
 * 顺带在启动时把本机存储（store）交给备份的总管（attachStore），自动备份从这里开始转。
 * 手机上顶栏地方小：只显示图标，文字放不下就省略（title 里是完整的）
 */
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import { store } from '@/store/db'
import { attachStore, syncState } from '@/sync/manager'

const SyncPanel = defineAsyncComponent(() => import('./SyncPanel.vue'))

const open = ref(false)
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  attachStore(store)
  timer = setInterval(() => (now.value = Date.now()), 30_000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})

/** 「刚刚 / 3 分钟前 / 2 小时前 / 昨天 / 5 天前」 */
function rel(ts: number): string {
  const s = Math.max(0, (now.value - ts) / 1000)
  if (s < 60) return '刚刚'
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`
  const d = Math.floor(s / 86400)
  return d === 1 ? '昨天' : `${d} 天前`
}

type Kind = 'off' | 'busy' | 'error' | 'dirty' | 'ok' | 'offer'

const kind = computed<Kind>(() => {
  const s = syncState
  if (s.backingUp || s.restoring) return 'busy'
  if (!s.hasToken) return 'off'
  if (s.offerRestore) return 'offer'
  if (s.lastError) return 'error'
  if (s.dirty) return 'dirty'
  return 'ok'
})

const text = computed(() => {
  const s = syncState
  switch (kind.value) {
    case 'off':
      return '备份'
    case 'busy': {
      const p = s.progress
      if (s.restoring) return p && p.phase === 'download' && p.total > 1 ? `恢复中 ${p.done}/${p.total}` : '恢复中…'
      return p && p.phase === 'upload' && p.total > 1 ? `备份中 ${p.done}/${p.total}` : '备份中…'
    }
    case 'offer':
      return '发现备份'
    case 'error':
      return '备份失败'
    case 'dirty':
      return '有没备份的改动'
    default:
      return s.lastBackupAt ? `已备份 · ${rel(s.lastBackupAt)}` : '还没备份'
  }
})

/** 鼠标停上去（和读屏）看到的完整说明 */
const title = computed(() => {
  const s = syncState
  if (kind.value === 'off') return '备份到 GitHub：还没设置，点这里设置'
  if (kind.value === 'error') return `备份失败：${s.lastError ?? ''}点这里查看`
  if (kind.value === 'offer') return '这台设备上没有笔记，仓库里有备份，点这里恢复'
  if (kind.value === 'dirty') return '有还没备份到 GitHub 的改动，点这里可以立即备份'
  if (kind.value === 'ok' && s.lastBackupAt) return `上次备份：${rel(s.lastBackupAt)}，点这里打开备份设置`
  return `${text.value}，点这里打开备份设置`
})
</script>

<template>
  <button type="button" class="sync-status" :class="`is-${kind}`" :title="title" :aria-label="title" @click="open = true">
    <span class="sync-status__icon" aria-hidden="true">
      <!-- 云 -->
      <svg v-if="kind === 'off'" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M6 15.5h8a3.5 3.5 0 0 0 .7-6.93A5 5 0 0 0 5.1 7.6 4 4 0 0 0 6 15.5Z" />
        <path d="m3 3 14 14" />
      </svg>
      <!-- 转圈 -->
      <svg v-else-if="kind === 'busy'" class="sync-status__spin" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <path d="M10 2.5a7.5 7.5 0 1 1-7.3 9.2" />
      </svg>
      <!-- 叹号 -->
      <svg v-else-if="kind === 'error'" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M10 2.8 18 16.5H2L10 2.8Z" />
        <path d="M10 8v3.6" />
        <circle cx="10" cy="14" r="0.4" fill="currentColor" />
      </svg>
      <!-- 向上的箭头 -->
      <svg v-else-if="kind === 'dirty'" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M6 15.5h8a3.5 3.5 0 0 0 .7-6.93A5 5 0 0 0 5.1 7.6 4 4 0 0 0 6 15.5Z" />
        <path d="M10 13.5V8.8m0 0L8.2 10.6M10 8.8l1.8 1.8" />
      </svg>
      <!-- 向下的箭头（发现备份） -->
      <svg v-else-if="kind === 'offer'" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M6 15.5h8a3.5 3.5 0 0 0 .7-6.93A5 5 0 0 0 5.1 7.6 4 4 0 0 0 6 15.5Z" />
        <path d="M10 8.8v4.7m0 0 1.8-1.8M10 13.5l-1.8-1.8" />
      </svg>
      <!-- 对勾 -->
      <svg v-else viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M6 15.5h8a3.5 3.5 0 0 0 .7-6.93A5 5 0 0 0 5.1 7.6 4 4 0 0 0 6 15.5Z" />
        <path d="m7.8 11.4 1.7 1.7 3-3.2" />
      </svg>
    </span>
    <span class="sync-status__text">{{ text }}</span>
  </button>
  <SyncPanel v-if="open" @close="open = false" />
</template>

<style scoped>
.sync-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--blog-border);
  border-radius: 999px;
  background: color-mix(in srgb, var(--blog-card) 80%, transparent);
  color: var(--blog-text-3);
  font-size: 13px;
  line-height: 1;
  /* 顶栏地方小：文字太长就省略，不把别的挤掉 */
  min-width: 0;
  max-width: 46vw;
}
.sync-status:hover {
  border-color: var(--blog-border-strong);
  color: var(--blog-text-2);
}
.sync-status__icon {
  display: grid;
  place-items: center;
  flex: none;
}
.sync-status__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sync-status.is-busy {
  color: var(--blog-accent);
  border-color: var(--blog-border-glow);
}
.sync-status.is-dirty {
  color: var(--blog-accent);
  border-color: var(--blog-border-glow);
}
.sync-status.is-offer {
  color: var(--blog-on-accent);
  background: var(--blog-accent);
  border-color: var(--blog-accent);
}
.sync-status.is-offer:hover {
  background: var(--blog-accent-hover);
  color: var(--blog-on-accent);
}
.sync-status.is-error {
  color: #b3261e;
  border-color: color-mix(in srgb, #b3261e 35%, transparent);
  background: color-mix(in srgb, #b3261e 8%, var(--blog-card));
}
/* 手机上只留图标 */
@media (max-width: 560px) {
  .sync-status {
    padding: 0 9px;
  }
  .sync-status__text {
    display: none;
  }
}
</style>

<style>
/* 深色的出错红；转圈的动画。不放 scoped 里：html.dark 在组件外面 */
html.dark .sync-status.is-error {
  color: #ffb4ab;
  border-color: color-mix(in srgb, #ffb4ab 35%, transparent);
  background: color-mix(in srgb, #ffb4ab 10%, var(--blog-card));
}
.sync-status__spin {
  animation: sync-spin 1s linear infinite;
}
@keyframes sync-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .sync-status__spin {
    animation-duration: 2.4s !important;
    animation-iteration-count: infinite !important;
  }
}
</style>
