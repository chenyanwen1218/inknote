<script setup lang="ts">
/* 书架（还没搬过来）：现在只有一个「试写一页」，打开画板验证能写 */
const emit = defineEmits<{ try: [] }>()
</script>

<template>
  <section class="blog-card shelf">
    <h1 class="shelf__title">书架</h1>
    <p class="shelf__text">笔记本还没搬过来。现在可以先打开画板写两笔试试。</p>
    <button type="button" class="blog-btn" @click="emit('try')">试写一页</button>
  </section>
</template>

<style scoped>
.shelf {
  padding: 28px 24px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
}
.shelf__title {
  margin: 0;
  font-family: var(--blog-font-display);
  font-size: 24px;
  font-weight: 400;
}
.shelf__text {
  margin: 0;
  color: var(--blog-text-2);
  font-size: 15px;
}
</style>
