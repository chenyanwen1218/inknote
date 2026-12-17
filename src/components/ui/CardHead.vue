<script setup lang="ts">
/*
 * 一页上面的一行标题：图标、名字、旁边一句说明，右边可以放一个链接或者按钮。
 * 从博客里的 CardHead 搬过来的，图标换成 lucide 的组件（用哪个由外面传进来）。
 */
import type { Component } from 'vue'

defineProps<{ title: string; meta?: string; icon?: Component }>()
</script>

<template>
  <div class="head">
    <component :is="icon" v-if="icon" class="head__icon" :size="22" :stroke-width="1.8" aria-hidden="true" />
    <h1 class="head__title">{{ title }}</h1>
    <span v-if="meta" class="head__meta">{{ meta }}</span>
    <span class="head__end"><slot name="end" /></span>
  </div>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
}
.head__icon {
  flex: none;
  color: var(--blog-accent);
}
.head__title {
  margin: 0;
  font-family: var(--blog-font-display);
  font-size: 24px;
  font-weight: 400;
  letter-spacing: 0.03em;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.head__meta {
  flex: none;
  font-size: 13px;
  color: var(--blog-text-3);
}
.head__end {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
@media (max-width: 560px) {
  .head__title {
    font-size: 21px;
  }
}
</style>
