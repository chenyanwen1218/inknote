<script setup lang="ts">
/*
 * 应用的外壳：顶栏（名字、明暗切换、备份状态）+ 当前页面 + 盖在最上面的画板。
 * 明暗：第一次打开跟系统；点过按钮以后记住（localStorage 的 inknote-theme）
 */
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { route } from './router'
import ShelfView from './views/ShelfView.vue'

// 画板很大，打开写东西的时候才下载
const InkHost = defineAsyncComponent(() => import('./host/InkHost.vue'))

type Theme = 'light' | 'dark'
const theme = ref<Theme>('light')
const drawing = ref(false)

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
      <span class="app__sync" title="备份到 GitHub 的状态">还没备份</span>
      <button type="button" class="app__icon" :aria-label="theme === 'dark' ? '换成浅色' : '换成深色'" @click="toggleTheme">
        <span aria-hidden="true">{{ theme === 'dark' ? '☀' : '☾' }}</span>
      </button>
    </header>

    <main class="app__main">
      <ShelfView v-if="page === 'shelf'" @try="drawing = true" />
      <p v-else class="app__todo">笔记本页面还没搬过来</p>
    </main>

    <InkHost v-if="drawing" @close="drawing = false" />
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
.app__sync {
  margin-left: auto;
  font-size: 13px;
  color: var(--blog-text-3);
}
.app__icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: var(--blog-radius-sm);
  font-size: 18px;
}
.app__icon:hover {
  background: var(--blog-accent-soft);
}
.app__main {
  flex: 1;
  width: 100%;
  max-width: var(--blog-max-w);
  margin: 0 auto;
  padding: var(--blog-gap) 16px 40px;
}
.app__todo {
  color: var(--blog-text-3);
}
</style>
