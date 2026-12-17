<script setup lang="ts">
/* 提示条。外面那层一直在（读屏软件才会念出后来放进去的文字），点一下提示条就关掉 */
import CircleAlert from 'lucide-vue-next/dist/esm/icons/circle-alert.js'
import CircleCheck from 'lucide-vue-next/dist/esm/icons/circle-check.js'
import { hideToast, toast } from './toast'
import '@/styles/ui.css'
</script>

<template>
  <Teleport to="body">
    <div class="ui-toast-host" role="status" aria-live="polite">
      <div v-if="toast" :key="toast.id" class="ui-toast" :class="{ 'is-error': toast.error }" @click="hideToast">
        <component :is="toast.error ? CircleAlert : CircleCheck" :size="16" aria-hidden="true" />
        <span>{{ toast.text }}</span>
      </div>
    </div>
  </Teleport>
</template>
