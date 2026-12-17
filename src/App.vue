<script setup lang="ts">
/*
 * 应用的外壳：顶栏（名字、备份状态、明暗切换）+ 当前页面（书架 / 一本笔记本）+ 提示条。
 * 明暗：第一次打开跟系统；点过按钮以后记住（localStorage 的 inknote-theme）
 * 本机存不了东西时（无痕模式、空间满了）在顶栏下面一直提示：这次写的东西刷新就没了
 */
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import CircleAlert from 'lucide-vue-next/dist/esm/icons/circle-alert.js'
import Moon from 'lucide-vue-next/dist/esm/icons/moon.js'
import Sun from 'lucide-vue-next/dist/esm/icons/sun.js'
import { route } from './router'
import ShelfView from './views/ShelfView.vue'
import SyncStatus from './components/sync/SyncStatus.vue'
import UiToastHost from './components/ui/UiToastHost.vue'
import { mode } from './store/state'

// 一本笔记本的页面只在打开它时才下载
const NotebookView = defineAsyncComponent(() => import('./views/NotebookView.vue'))

type Theme = 'light' | 'dark'
const theme = ref<Theme>('light')

function apply(t: Theme) {
  theme.value = t
  document.documentElement.classList.toggle('dark', t === 'dark')
}

onMounted(() => {
  const saved = localStorage.getItem('inknote-theme') as Theme | null
  const system: Theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  apply(saved ?? system)
})

function toggleTheme() {
  const next: Theme = theme.value === 'dark' ? 'light' : 'dark'
  localStorage.setItem('inknote-theme', next)
  apply(next)
}

const page = computed(() => route.value.name)
</script>

<template>
  <div class="app">
    <header class="app__bar">
      <a class="app__brand" href="#/">画板笔记</a>
      <SyncStatus />
      <button type="button" class="app__icon" :aria-label="theme === 'dark' ? '换成浅色' : '换成深色'" @click="toggleTheme">
        <component :is="theme === 'dark' ? Sun : Moon" :size="18" aria-hidden="true" />
      </button>
    </header>

    <p v-if="mode === 'memory'" class="app__warn" role="alert">
      <CircleAlert :size="16" aria-hidden="true" />
      <span>这个浏览器存不了东西（可能开着无痕模式，或者空间满了）：这次写的刷新页面就没了。写完可以导出 PDF 留一份。</span>
    </p>

    <main class="app__main">
      <ShelfView v-if="page === 'shelf'" />
      <NotebookView v-else />
    </main>

    <UiToastHost />
  </div>
</template>

<style scoped>
.app {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
}
.app__bar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 12px;
  height: var(--blog-nav-h);
  padding: 0 16px;
  background: color-mix(in srgb, var(--blog-card) 92%, transparent);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--blog-border);
}
.app__brand {
  font-family: var(--blog-font-display);
  font-size: 20px;
  letter-spacing: 0.04em;
}
.app__bar :deep(.sync-status) {
  margin-left: auto;
}
.app__icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: var(--blog-radius-sm);
  color: var(--blog-text-2);
}
.app__icon:hover {
  background: var(--blog-accent-soft);
  color: var(--blog-accent);
}
.app__warn {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  max-width: var(--blog-max-w);
  margin: 12px auto 0;
  padding: 10px 14px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--ui-danger) 10%, transparent);
  color: var(--ui-danger);
  font-size: 14px;
  line-height: 1.7;
}
.app__main {
  flex: 1;
  width: 100%;
  max-width: var(--blog-max-w);
  margin: 0 auto;
  padding: var(--blog-gap) 16px 40px;
}
</style>
