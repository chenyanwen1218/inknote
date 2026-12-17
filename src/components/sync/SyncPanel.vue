<script setup lang="ts">
/*
 * 备份设置（弹窗）：填 GitHub 令牌和仓库、测试连接、立即备份、从备份恢复、退出登录。
 * 从顶栏的备份状态点开。令牌只存在这台设备的浏览器里（localStorage），不会写进代码。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  backupNow,
  cancelSync,
  dismissRestoreOffer,
  restoreNow,
  saveSettings,
  signOut,
  syncState,
  testConnection
} from '@/sync/manager'
import { isUsingFake, loadToken, parseRepoInput } from '@/sync/settings'

const emit = defineEmits<{ close: [] }>()

const token = ref(loadToken())
const repoInput = ref(`${syncState.target.owner}/${syncState.target.repo}`)
const branch = ref(syncState.target.branch)
const formError = ref('')
const savedOk = ref(false)
const confirmRestore = ref(false)
const restoredOk = ref(false)
let savedTimer: ReturnType<typeof setTimeout> | null = null

const usingFake = isUsingFake()

onMounted(() => {
  window.addEventListener('keydown', onKey)
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKey)
  if (savedTimer) clearTimeout(savedTimer)
})

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}

/** 表单里的仓库地址 → target；不对时写 formError 并返回 null */
function formTarget() {
  const repo = parseRepoInput(repoInput.value)
  if (!repo) {
    formError.value = '仓库地址不对：请填「用户名/仓库名」，例如 chenyanwen1218/inknote-backup。'
    return null
  }
  const b = branch.value.trim() || 'main'
  if (!/^[A-Za-z0-9_./-]+$/.test(b)) {
    formError.value = '分支名不对：只能是字母、数字和 - _ . /。'
    return null
  }
  formError.value = ''
  return { ...repo, branch: b }
}

async function onTest() {
  const target = formTarget()
  if (!target) return
  if (!token.value.trim()) {
    formError.value = '先粘贴一个令牌（怎么建看下面的说明）。'
    return
  }
  await testConnection(token.value.trim(), target)
}

function onSave() {
  const target = formTarget()
  if (!target) return
  saveSettings({ token: token.value.trim(), target })
  savedOk.value = true
  if (savedTimer) clearTimeout(savedTimer)
  savedTimer = setTimeout(() => (savedOk.value = false), 2500)
}

function onSignOut() {
  signOut()
  token.value = ''
}

function onRestore() {
  confirmRestore.value = false
  restoredOk.value = false
  void restoreNow()
}

// 恢复成功（restoring 从 true 变 false 且没有出错）时说一声
watch(
  () => syncState.restoring,
  (now, before) => {
    if (before && !now && !syncState.lastError) restoredOk.value = true
  }
)

const fmt = (ts: number) =>
  new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const progressText = computed(() => {
  const p = syncState.progress
  if (!p) return ''
  if (p.phase === 'prepare') return '正在准备…'
  if (p.phase === 'upload') return p.total > 1 ? `正在备份：第 ${Math.min(p.done + 1, p.total)} 批，共 ${p.total} 批` : '正在备份…'
  if (p.phase === 'download') return `正在下载备份：${p.done}/${p.total}`
  return '正在写回这台设备…'
})

const busy = computed(() => syncState.backingUp || syncState.restoring)
</script>

<template>
  <Teleport to="body">
    <div class="sync-panel__overlay" @click.self="emit('close')">
      <section class="sync-panel" role="dialog" aria-modal="true" aria-label="备份设置">
        <header class="sync-panel__head">
          <h2 class="sync-panel__title">备份到 GitHub</h2>
          <button type="button" class="sync-panel__close" aria-label="关闭" @click="emit('close')">×</button>
        </header>

        <p v-if="usingFake" class="sync-panel__fake">现在用的是测试用的假 GitHub（只在开发时这样），不会真的联网。</p>

        <!-- 发现备份：问一句要不要恢复 -->
        <div v-if="syncState.offerRestore" class="sync-panel__offer">
          <p class="sync-panel__offer-text">
            这台设备上还没有笔记。要从备份恢复吗？备份里有 {{ syncState.offerRestore.notebooks }} 本笔记本、{{
              syncState.offerRestore.pages
            }} 页（{{ fmt(syncState.offerRestore.backedUpAt) }} 备份的）。
          </p>
          <div class="sync-panel__actions">
            <button type="button" class="blog-btn" :disabled="busy" @click="confirmRestore = true">恢复</button>
            <button type="button" class="blog-btn is-ghost" @click="dismissRestoreOffer">不用了</button>
          </div>
        </div>

        <!-- 连接设置 -->
        <section class="sync-panel__section">
          <h3 class="sync-panel__h3">连接</h3>
          <label class="sync-panel__field">
            <span class="sync-panel__label">GitHub 令牌（fine-grained，只要这一个仓库的权限）</span>
            <input v-model="token" class="sync-panel__input" type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…" />
          </label>
          <div class="sync-panel__row">
            <label class="sync-panel__field sync-panel__field--grow">
              <span class="sync-panel__label">仓库</span>
              <input v-model="repoInput" class="sync-panel__input" type="text" autocomplete="off" spellcheck="false" placeholder="chenyanwen1218/inknote-backup" />
            </label>
            <label class="sync-panel__field">
              <span class="sync-panel__label">分支</span>
              <input v-model="branch" class="sync-panel__input sync-panel__input--branch" type="text" autocomplete="off" spellcheck="false" placeholder="main" />
            </label>
          </div>
          <p v-if="formError" class="sync-panel__msg is-error">{{ formError }}</p>
          <p v-if="syncState.testResult" class="sync-panel__msg" :class="syncState.testResult.ok ? 'is-ok' : 'is-error'">
            <template v-if="syncState.testResult.ok">
              连接成功：登录为 {{ syncState.testResult.viewer.login }}。
              <template v-if="syncState.testResult.viewer.isPrivate">仓库是私有的，可以放心备份。</template>
              <template v-else>这个仓库不是私有的，笔记会被别人看到，建议先在 GitHub 上改成私有。</template>
              <template v-if="!syncState.testResult.viewer.branchExists">分支还不存在：新建的空仓库没关系，第一次备份时会自动建好；如果分支名填错了，请改一下。</template>
            </template>
            <template v-else>{{ syncState.testResult.error }}</template>
          </p>
          <div class="sync-panel__actions">
            <button type="button" class="blog-btn is-ghost" :disabled="syncState.testing || busy" @click="onTest">
              {{ syncState.testing ? '正在测试…' : '测试连接' }}
            </button>
            <button type="button" class="blog-btn" :disabled="busy" @click="onSave">{{ savedOk ? '已保存' : '保存' }}</button>
            <button v-if="syncState.hasToken" type="button" class="sync-panel__link" @click="onSignOut">退出登录（清掉令牌）</button>
          </div>
        </section>

        <!-- 备份 -->
        <section class="sync-panel__section">
          <h3 class="sync-panel__h3">备份</h3>
          <p class="sync-panel__msg">
            <template v-if="!syncState.hasToken">设置好令牌以后，笔记会自动备份到这个私有仓库：改完 2 秒没有新改动就备份一次。</template>
            <template v-else-if="syncState.lastBackupAt">上次备份：{{ fmt(syncState.lastBackupAt) }}。改完会自动备份，切到后台前也会备份一次。</template>
            <template v-else>还没备份过。点「立即备份」试一次。</template>
          </p>
          <p v-if="syncState.backingUp" class="sync-panel__msg is-busy">{{ progressText }}</p>
          <p v-if="syncState.lastError" class="sync-panel__msg is-error">{{ syncState.lastError }}</p>
          <ul v-if="syncState.lastWarnings.length" class="sync-panel__warnings">
            <li v-for="(w, i) in syncState.lastWarnings" :key="i">{{ w }}</li>
          </ul>
          <div class="sync-panel__actions">
            <button type="button" class="blog-btn" :disabled="!syncState.hasToken || busy" @click="backupNow">
              {{ syncState.backingUp ? '备份中…' : '立即备份' }}
            </button>
            <button v-if="syncState.backingUp" type="button" class="blog-btn is-ghost" @click="cancelSync">取消</button>
          </div>
        </section>

        <!-- 恢复 -->
        <section class="sync-panel__section">
          <h3 class="sync-panel__h3">恢复</h3>
          <p class="sync-panel__msg">换了设备、或者这台设备上的笔记被浏览器清掉了：从备份仓库里把它们拿回来。</p>
          <p v-if="syncState.restoring" class="sync-panel__msg is-busy">{{ progressText }}</p>
          <p v-if="restoredOk && !syncState.restoring" class="sync-panel__msg is-ok">恢复好了。</p>
          <div v-if="confirmRestore" class="sync-panel__confirm">
            <p class="sync-panel__confirm-text">会用备份里的内容替换这台设备上的全部笔记，不能撤销。确定吗？</p>
            <div class="sync-panel__actions">
              <button type="button" class="blog-btn is-danger" @click="onRestore">确定，恢复</button>
              <button type="button" class="blog-btn is-ghost" @click="confirmRestore = false">先不了</button>
            </div>
          </div>
          <div v-else class="sync-panel__actions">
            <button type="button" class="blog-btn is-ghost" :disabled="!syncState.hasToken || busy" @click="confirmRestore = true">从备份恢复…</button>
            <button v-if="syncState.restoring" type="button" class="blog-btn is-ghost" @click="cancelSync">取消</button>
          </div>
        </section>

        <!-- 怎么建令牌 -->
        <details class="sync-panel__help" :open="!syncState.hasToken">
          <summary>怎么建令牌？</summary>
          <ol class="sync-panel__steps">
            <li>先建一个<b>私有</b>仓库放备份：GitHub 右上角 + → New repository，名字比如 inknote-backup，选 Private。</li>
            <li>打开 GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token。</li>
            <li>Repository access 选 Only select repositories，勾上刚建的备份仓库。</li>
            <li>Permissions（Repository permissions）里把 Contents 设成 Read and write。别的都不用动。</li>
            <li>Generate token，复制出来（以 github_pat_ 开头），粘贴到上面，点「测试连接」再「保存」。</li>
          </ol>
          <p class="sync-panel__msg">令牌只存在这台设备的浏览器里（localStorage），不会写进网页代码。换设备要重新填一次。</p>
        </details>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.sync-panel__overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(30, 10, 20, 0.4);
  backdrop-filter: blur(3px);
}
.sync-panel {
  width: min(560px, 100%);
  max-height: min(86dvh, 780px);
  overflow: auto;
  background: var(--blog-card);
  border: 1px solid var(--blog-border);
  border-radius: var(--blog-radius);
  box-shadow: var(--blog-shadow-hover);
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.sync-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.sync-panel__title {
  margin: 0;
  font-family: var(--blog-font-display);
  font-size: 20px;
  font-weight: 400;
}
.sync-panel__close {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  font-size: 22px;
  line-height: 1;
  color: var(--blog-text-3);
}
.sync-panel__close:hover {
  background: var(--blog-accent-soft);
  color: var(--blog-text);
}
.sync-panel__fake {
  margin: 0;
  padding: 8px 12px;
  border-radius: var(--blog-radius-sm);
  background: var(--blog-accent-softer);
  color: var(--blog-text-2);
  font-size: 13px;
}
.sync-panel__offer {
  padding: 12px 14px;
  border: 1px solid var(--blog-border-glow);
  border-radius: var(--blog-radius-sm);
  background: var(--blog-accent-softer);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sync-panel__offer-text {
  margin: 0;
  font-size: 14px;
}
.sync-panel__section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--blog-border);
}
.sync-panel__h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.sync-panel__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sync-panel__field--grow {
  flex: 1;
  min-width: 0;
}
.sync-panel__row {
  display: flex;
  gap: 10px;
}
.sync-panel__label {
  font-size: 13px;
  color: var(--blog-text-3);
}
.sync-panel__input {
  height: 40px;
  padding: 0 12px;
  border: 1px solid var(--blog-border-strong);
  border-radius: var(--blog-radius-sm);
  background: var(--blog-bg);
  font-size: 14px;
  min-width: 0;
}
.sync-panel__input:focus-visible {
  outline: 2px solid var(--blog-accent);
  outline-offset: 1px;
}
.sync-panel__input--branch {
  width: 110px;
}
.sync-panel__actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.sync-panel__link {
  font-size: 13px;
  color: var(--blog-text-3);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.sync-panel__link:hover {
  color: var(--blog-accent);
}
.sync-panel__msg {
  margin: 0;
  font-size: 14px;
  color: var(--blog-text-2);
}
.sync-panel__msg.is-ok {
  color: #2e7d44;
}
.sync-panel__msg.is-error {
  color: #b3261e;
}
.sync-panel__msg.is-busy {
  color: var(--blog-accent);
}
.sync-panel__warnings {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  color: var(--blog-text-3);
}
.sync-panel__confirm {
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, #b3261e 35%, transparent);
  border-radius: var(--blog-radius-sm);
  background: color-mix(in srgb, #b3261e 7%, var(--blog-card));
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sync-panel__confirm-text {
  margin: 0;
  font-size: 14px;
  color: #b3261e;
}
.sync-panel__help {
  padding-top: 14px;
  border-top: 1px solid var(--blog-border);
  font-size: 14px;
}
.sync-panel__help summary {
  cursor: pointer;
  color: var(--blog-text-2);
  font-weight: 600;
}
.sync-panel__steps {
  margin: 10px 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--blog-text-2);
}
.blog-btn.is-danger {
  background: #b3261e;
  color: #fff;
}
.blog-btn.is-danger:hover {
  background: #93201a;
}
.blog-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
/* 深色下的绿色、红色调亮一点 */
</style>

<style>
html.dark .sync-panel__msg.is-ok {
  color: #8fd19e;
}
html.dark .sync-panel__msg.is-error {
  color: #ffb4ab;
}
html.dark .sync-panel__confirm {
  border-color: color-mix(in srgb, #ffb4ab 40%, transparent);
  background: color-mix(in srgb, #ffb4ab 8%, var(--blog-card));
}
html.dark .sync-panel__confirm-text {
  color: #ffb4ab;
}
html.dark .sync-panel .blog-btn.is-danger {
  background: #e5484d;
  color: #2b0d0e;
}
</style>
