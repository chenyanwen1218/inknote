<script setup lang="ts">
/*
 * 设置（#/settings）：把以前写死的几个参数变成能调的。一页分区，改了马上生效、马上记住，没有「保存」按钮。
 * 每一项记在 localStorage（inknote:pref:<名字>），读写在 lib/prefs.ts；这里只管显示和改。
 * 底下「本机数据」数一数这台设备上有多少东西，能导出 / 导入备份文件（一个 .inknote 文件，存在自己的设备上），
 * 还能清掉没用的图片、导入 PDF 的背景图（清掉前先问一句）。
 */
import { computed, onMounted, ref, useId } from 'vue'
import ArrowLeft from 'lucide-vue-next/dist/esm/icons/arrow-left.js'
import Settings from 'lucide-vue-next/dist/esm/icons/settings.js'
import Sun from 'lucide-vue-next/dist/esm/icons/sun.js'
import Moon from 'lucide-vue-next/dist/esm/icons/moon.js'
import Monitor from 'lucide-vue-next/dist/esm/icons/monitor.js'
import LoaderCircle from 'lucide-vue-next/dist/esm/icons/loader-circle.js'
import Sparkles from 'lucide-vue-next/dist/esm/icons/sparkles.js'
import Eraser from 'lucide-vue-next/dist/esm/icons/eraser.js'
import FileDown from 'lucide-vue-next/dist/esm/icons/file-down.js'
import FileUp from 'lucide-vue-next/dist/esm/icons/file-up.js'
import CardHead from '@/components/ui/CardHead.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import ExportBackupDialog from '@/components/notebooks/ExportBackupDialog.vue'
import ImportBackupDialog from '@/components/notebooks/ImportBackupDialog.vue'
import { clearThumbs } from '@/components/notebooks/thumbs'
import {
  AUTOSAVE_OPTIONS,
  BACKUP_DEBOUNCE_OPTIONS,
  BACKUP_POLL_OPTIONS,
  EXPORT_WIDTH_OPTIONS,
  THEME_OPTIONS,
  prefs,
  setPref
} from '@/lib/prefs'
import { PAGE_SIZE_OPTIONS, PAPER_COLORS, PAPER_KINDS } from '@/lib/notebook'
import { countLocalData, store, type LocalCounts } from '@/store/db'
import { backgroundHere, errorText, mode } from '@/store/state'
import { deleteBackgrounds, listBackgrounds } from '@/ink/pdf/backgrounds'
import '@/styles/ui.css'

/** 单选框分组的名字（一页里每个分组的名字不能重复） */
const uid = useId()
const group = (part: string) => `st-${uid}-${part}`

const themeIcon = { system: Monitor, light: Sun, dark: Moon }

/** 纸：设置页上短一点（「康奈尔笔记」写成「康奈尔」） */
const paperKinds = PAPER_KINDS.map((k) => ({ value: k.value, label: k.value === 'cornell' ? '康奈尔' : k.label }))

/** 导出 PDF 的清晰度：把像素数也写上 */
const widthOptions = EXPORT_WIDTH_OPTIONS.map((o) => ({ value: o.value, label: o.label, px: `${o.value} 像素` }))
const widthLabel = computed(() => EXPORT_WIDTH_OPTIONS.find((o) => o.value === prefs.exportWidth)?.label ?? '')

/* ---------- 本机数据 ---------- */

interface Counts extends LocalCounts {
  /** 导入 PDF 的背景图 */
  backgrounds: number
}

const counts = ref<Counts | null>(null)
const countError = ref('')
/** 正在做哪件事：清图片、清背景图（做的时候按钮不能重复点） */
const working = ref<'' | 'images' | 'backgrounds'>('')
const message = ref('')
const error = ref('')
const asking = ref(false)
/** 导出 / 导入备份文件的弹窗 */
const exporting = ref(false)
const importing = ref(false)

async function refreshCounts() {
  try {
    const [local, backgrounds] = await Promise.all([countLocalData(), listBackgrounds()])
    counts.value = { ...local, backgrounds: backgrounds.length }
    countError.value = ''
  } catch (e) {
    countError.value = errorText(e)
  }
}

/** 清掉再也没有页用到的图片（删页时顺手也会清，这里是手动再来一遍） */
async function cleanImages() {
  if (working.value) return
  working.value = 'images'
  message.value = ''
  error.value = ''
  try {
    const removed = await store.cleanupImages()
    message.value = removed ? `清掉了 ${removed} 张没用到的图片。` : '没有没用到的图片，什么都没清。'
    await refreshCounts()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    working.value = ''
  }
}

/** 清掉这台设备上的 PDF 背景图（问过以后才调）：那些页只剩纸的颜色，重新导入 PDF 就能补上 */
async function cleanBackgrounds() {
  if (working.value) return
  working.value = 'backgrounds'
  message.value = ''
  error.value = ''
  try {
    const list = await listBackgrounds()
    await deleteBackgrounds(list.map((b) => b.src))
    // 别的地方记着「背景图在不在」：改成不在，缩略图重新画（没有背景的版本）
    const next = { ...backgroundHere.value }
    for (const b of list) next[b.src] = false
    backgroundHere.value = next
    clearThumbs()
    message.value = list.length ? `清掉了 ${list.length} 张背景图。` : '这台设备上没有背景图。'
  } catch (e) {
    error.value = errorText(e)
  } finally {
    working.value = ''
    asking.value = false
    await refreshCounts()
  }
}

onMounted(() => void refreshCounts())

const canClearBackgrounds = computed(() => !!counts.value?.backgrounds)
</script>

<template>
  <section class="blog-card st">
    <CardHead :icon="Settings" title="设置">
      <template #end>
        <a class="blog-btn is-ghost ui-btn" href="#/">
          <ArrowLeft :size="16" aria-hidden="true" />
          <span>回书架</span>
        </a>
      </template>
    </CardHead>
    <p class="st__hint">改了马上生效、马上记住，不用点保存。</p>

    <!-- 外观 -->
    <section class="st-sec" aria-labelledby="st-look">
      <h2 id="st-look" class="st-sec__title">外观</h2>
      <fieldset class="st-group" aria-describedby="st-look-hint">
        <legend class="ui-field__label">浅色还是深色</legend>
        <div class="st-row">
          <label v-for="o in THEME_OPTIONS" :key="o.value" class="st-opt" :class="{ 'is-on': prefs.theme === o.value }">
            <input
              class="sr-only"
              type="radio"
              :name="group('theme')"
              :value="o.value"
              :checked="prefs.theme === o.value"
              @change="setPref('theme', o.value)"
            />
            <component :is="themeIcon[o.value]" :size="16" aria-hidden="true" />
            <span>{{ o.label }}</span>
          </label>
        </div>
        <p id="st-look-hint" class="ui-field__hint">
          「跟随系统」时，系统切成深色这里就跟着变。顶栏的太阳、月亮按钮点一下也会记住（想跟系统，回这里选回来）。
        </p>
      </fieldset>
    </section>

    <!-- 新建笔记本时默认用 -->
    <section class="st-sec" aria-labelledby="st-new">
      <h2 id="st-new" class="st-sec__title">新建笔记本时默认用</h2>
      <p class="ui-note st-sec__lead">只管以后新建的笔记本；新建时在表单里还能改，已经建好的笔记本不受影响。</p>

      <fieldset class="st-group">
        <legend class="ui-field__label">纸</legend>
        <div class="st-row">
          <label v-for="k in paperKinds" :key="k.value" class="st-opt" :class="{ 'is-on': prefs.paperKind === k.value }">
            <input
              class="sr-only"
              type="radio"
              :name="group('paper')"
              :value="k.value"
              :checked="prefs.paperKind === k.value"
              @change="setPref('paperKind', k.value)"
            />
            <span class="st-paper" :class="`is-${k.value}`" :style="{ backgroundColor: prefs.paperColor }" aria-hidden="true" />
            <span>{{ k.label }}</span>
          </label>
        </div>
      </fieldset>

      <fieldset class="st-group">
        <legend class="ui-field__label">纸的颜色</legend>
        <div class="st-row">
          <label v-for="c in PAPER_COLORS" :key="c.value" class="st-swatch" :title="`${c.label}色的纸`" :class="{ 'is-on': prefs.paperColor === c.value }">
            <input
              class="sr-only"
              type="radio"
              :name="group('paper-color')"
              :value="c.value"
              :checked="prefs.paperColor === c.value"
              :aria-label="`${c.label}色的纸`"
              @change="setPref('paperColor', c.value)"
            />
            <span class="st-swatch__dot" :style="{ background: c.value }" />
            <span class="sr-only">{{ c.label }}色的纸</span>
          </label>
        </div>
      </fieldset>

      <fieldset class="st-group">
        <legend class="ui-field__label">页面大小</legend>
        <div class="st-row">
          <label v-for="s in PAGE_SIZE_OPTIONS" :key="s.value" class="st-opt" :class="{ 'is-on': prefs.pageSize === s.value }">
            <input
              class="sr-only"
              type="radio"
              :name="group('size')"
              :value="s.value"
              :checked="prefs.pageSize === s.value"
              @change="setPref('pageSize', s.value)"
            />
            <span>{{ s.label }}</span>
          </label>
        </div>
      </fieldset>
    </section>

    <!-- 写字时 -->
    <section class="st-sec" aria-labelledby="st-write">
      <h2 id="st-write" class="st-sec__title">写字时</h2>
      <fieldset class="st-group" aria-describedby="st-save-hint">
        <legend class="ui-field__label">停下来多久以后自动保存</legend>
        <div class="st-row">
          <label v-for="o in AUTOSAVE_OPTIONS" :key="o.value" class="st-opt" :class="{ 'is-on': prefs.autosaveMs === o.value }">
            <input
              class="sr-only"
              type="radio"
              :name="group('autosave')"
              :value="o.value"
              :checked="prefs.autosaveMs === o.value"
              @change="setPref('autosaveMs', o.value)"
            />
            <span>{{ o.label }}</span>
          </label>
        </div>
        <p id="st-save-hint" class="ui-field__hint">
          写一笔停下来这么久，就存进这台设备一次（顶栏会显示「正在保存…」）。换页、关掉画板、切到别的应用时不用等，马上就存。
        </p>
      </fieldset>
    </section>

    <!-- 备份 -->
    <section class="st-sec" aria-labelledby="st-backup">
      <h2 id="st-backup" class="st-sec__title">备份</h2>
      <p class="ui-note st-sec__lead">要备份的仓库和令牌在上面的「备份」里设置，这里只管多久备份一次。</p>

      <fieldset class="st-group" aria-describedby="st-poll-hint">
        <legend class="ui-field__label">多久看一眼有没有改动</legend>
        <div class="st-row">
          <label v-for="o in BACKUP_POLL_OPTIONS" :key="o.value" class="st-opt" :class="{ 'is-on': prefs.backupPollMs === o.value }">
            <input
              class="sr-only"
              type="radio"
              :name="group('poll')"
              :value="o.value"
              :checked="prefs.backupPollMs === o.value"
              @change="setPref('backupPollMs', o.value)"
            />
            <span>{{ o.label }}</span>
          </label>
        </div>
        <p id="st-poll-hint" class="ui-field__hint">看得越勤，越早发现有没备份的改动，只是多读几遍本机的数据。</p>
      </fieldset>

      <fieldset class="st-group" aria-describedby="st-debounce-hint">
        <legend class="ui-field__label">改动以后等多久再备份</legend>
        <div class="st-row">
          <label v-for="o in BACKUP_DEBOUNCE_OPTIONS" :key="o.value" class="st-opt" :class="{ 'is-on': prefs.backupDebounceMs === o.value }">
            <input
              class="sr-only"
              type="radio"
              :name="group('debounce')"
              :value="o.value"
              :checked="prefs.backupDebounceMs === o.value"
              @change="setPref('backupDebounceMs', o.value)"
            />
            <span>{{ o.label }}</span>
          </label>
        </div>
        <p id="st-debounce-hint" class="ui-field__hint">
          有改动以后，等这么久没有新改动再备份，免得一边写一边传。切到别的应用前会先备份一次。
        </p>
      </fieldset>
    </section>

    <!-- 导出 PDF -->
    <section class="st-sec" aria-labelledby="st-export">
      <h2 id="st-export" class="st-sec__title">导出 PDF</h2>
      <fieldset class="st-group" aria-describedby="st-width-hint">
        <legend class="ui-field__label">每页的清晰度</legend>
        <div class="st-row">
          <label v-for="o in widthOptions" :key="o.value" class="st-opt" :class="{ 'is-on': prefs.exportWidth === o.value }">
            <input
              class="sr-only"
              type="radio"
              :name="group('export-width')"
              :value="o.value"
              :checked="prefs.exportWidth === o.value"
              @change="setPref('exportWidth', o.value)"
            />
            <span>{{ o.label }}</span>
            <small class="st-opt__dim">{{ o.px }}</small>
          </label>
        </div>
        <p id="st-width-hint" class="ui-field__hint">
          越清楚文件越大、导出越慢。导出弹窗里还能临时换一档（那一次不影响这里的「{{ widthLabel }}」）。
        </p>
      </fieldset>
    </section>

    <!-- 本机数据 -->
    <section class="st-sec" aria-labelledby="st-local">
      <h2 id="st-local" class="st-sec__title">本机数据</h2>
      <p class="st-counts" role="status">
        <template v-if="counts">
          这台设备上现在有
          <b>{{ counts.notebooks }}</b> 本笔记本、<b>{{ counts.pages }}</b> 页手写、<b>{{ counts.images }}</b> 张图片<template v-if="counts.backgrounds">
            、{{ counts.backgrounds }} 张导入 PDF 的背景图</template
          >。
        </template>
        <template v-else-if="countError">{{ countError }}</template>
        <template v-else>正在数…</template>
      </p>
      <p v-if="mode === 'memory'" class="ui-note">
        这个浏览器存不了东西（可能开着无痕模式）：这里写的只放在内存里，刷新页面就没了。
      </p>

      <div class="st-actions">
        <button type="button" class="blog-btn is-ghost ui-btn" @click="exporting = true">
          <FileDown :size="16" aria-hidden="true" />
          <span>导出备份文件</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn" @click="importing = true">
          <FileUp :size="16" aria-hidden="true" />
          <span>从备份文件导入</span>
        </button>
      </div>
      <p class="ui-note">
        「导出备份文件」把全部笔记（包括导入 PDF 的背景图）打包成一个 .inknote 文件，存在这台设备或你的网盘里，不用网络、也不会上传；「从备份文件导入」再把这样的文件导回来，可以只补上这台设备上没有的笔记本（合并），也可以整份换掉（替换）。
        顶栏的「备份」是另一套：自动备份到你自己的 GitHub 私有仓库。两套互不影响，想两个都用也行。
      </p>

      <div class="st-actions">
        <button type="button" class="blog-btn is-ghost ui-btn" :disabled="!!working" @click="cleanImages">
          <component :is="working === 'images' ? LoaderCircle : Sparkles" :class="{ 'ui-spin': working === 'images' }" :size="16" aria-hidden="true" />
          <span>清理没用到的图片</span>
        </button>
        <button type="button" class="blog-btn is-ghost ui-btn ui-btn--danger" :disabled="!!working || !canClearBackgrounds" @click="asking = true">
          <component :is="working === 'backgrounds' ? LoaderCircle : Eraser" :class="{ 'ui-spin': working === 'backgrounds' }" :size="16" aria-hidden="true" />
          <span>清掉背景图</span>
        </button>
      </div>
      <p class="ui-note">
        「清理没用到的图片」把删掉的页留下的图片清掉（还有页在用的不动）。「清掉背景图」只清导入 PDF 的那些页的底图：清掉以后那些页只剩纸的颜色，重新导入 PDF 就能补上。
      </p>
      <p v-if="message" class="st-msg" role="status">{{ message }}</p>
      <p v-if="error" class="ui-error" role="alert">{{ error }}</p>

      <ExportBackupDialog v-if="exporting" @close="exporting = false" />
      <ImportBackupDialog v-if="importing" @close="importing = false" @imported="refreshCounts" />
    </section>

    <p class="st__foot">设置只存在这台设备上。笔记本、写的页、图片也都在这台设备上。</p>

    <UiDialog v-if="asking" title="清掉背景图" :busy="working === 'backgrounds'" @close="asking = false">
      <p class="ui-text">
        确定清掉这台设备上的 {{ counts?.backgrounds ?? 0 }} 张 PDF 背景图吗？清掉以后那些页只剩纸的颜色（写的字还在），重新导入 PDF 就能补上。
      </p>
      <p class="ui-note ui-gap">背景图只存在导入它的这台设备上，不会被备份带走。</p>
      <template #footer>
        <button type="button" class="blog-btn is-ghost ui-btn" :disabled="!!working" data-autofocus @click="asking = false">算了</button>
        <button type="button" class="blog-btn ui-btn ui-btn--danger" :disabled="!!working" @click="cleanBackgrounds">
          <component :is="working === 'backgrounds' ? LoaderCircle : Eraser" :class="{ 'ui-spin': working === 'backgrounds' }" :size="16" aria-hidden="true" />
          <span>{{ working === 'backgrounds' ? '正在清…' : '清掉背景图' }}</span>
        </button>
      </template>
    </UiDialog>
  </section>
</template>

<style scoped>
.st {
  padding: 24px 28px 28px;
  /* 一屏里一行字别拉太长 */
  max-width: 860px;
  margin: 0 auto;
}
.st__hint {
  margin: 6px 0 4px;
  font-size: 14px;
  color: var(--blog-text-3);
}
.st__foot {
  margin: 22px 0 0;
  padding-top: 14px;
  border-top: 1px solid var(--blog-border);
  font-size: 13px;
  color: var(--blog-text-3);
}

/* ---------- 一节 ---------- */
.st-sec {
  display: grid;
  gap: 14px;
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--blog-border);
}
.st-sec__title {
  margin: 0;
  font-family: var(--blog-font-display);
  font-size: 19px;
  font-weight: 400;
  letter-spacing: 0.02em;
}
.st-sec__lead {
  margin: -6px 0 0;
}
.st-group {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
.st-group .ui-field__hint {
  margin: 0;
}
.st-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* ---------- 一个选项（单选框做成药丸） ---------- */
.st-opt {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--blog-border-strong);
  border-radius: 999px;
  background: var(--blog-card);
  font-size: 14px;
  cursor: pointer;
  transition: border-color 0.2s, background-color 0.2s, color 0.2s;
}
.st-opt:hover {
  border-color: var(--blog-border-glow);
}
.st-opt.is-on {
  border-color: var(--blog-accent);
  background: var(--blog-accent-soft);
  color: var(--blog-accent);
  font-weight: 600;
}
.st-opt:has(input:focus-visible) {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
.st-opt__dim {
  font-size: 12.5px;
  color: var(--blog-text-3);
}
.st-opt.is-on .st-opt__dim {
  color: inherit;
  opacity: 0.8;
}

/* 纸的小样子（和新建笔记本表单里的一样） */
.st-paper {
  flex: none;
  width: 22px;
  height: 28px;
  border-radius: 3px;
  box-shadow: inset 0 0 0 1px rgba(60, 20, 40, 0.18);
}
.st-paper.is-lined {
  background-image: repeating-linear-gradient(180deg, transparent 0 6px, rgba(70, 90, 120, 0.35) 6px 7px);
}
.st-paper.is-grid {
  background-image:
    repeating-linear-gradient(180deg, transparent 0 6px, rgba(70, 90, 120, 0.25) 6px 7px),
    repeating-linear-gradient(90deg, transparent 0 6px, rgba(70, 90, 120, 0.25) 6px 7px);
}
.st-paper.is-dotted {
  background-image: radial-gradient(circle, rgba(70, 90, 120, 0.5) 0 1px, transparent 1px);
  background-size: 6px 6px;
}
.st-paper.is-cornell {
  background-image:
    linear-gradient(90deg, transparent 0 30%, rgba(70, 90, 120, 0.45) 30% 34%, transparent 34%),
    linear-gradient(180deg, transparent 0 12%, rgba(70, 90, 120, 0.45) 12% 15%, transparent 15% 84%, rgba(70, 90, 120, 0.45) 84% 87%, transparent 87%);
}

/* 纸的颜色 */
.st-swatch {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  cursor: pointer;
}
.st-swatch__dot {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px rgba(60, 20, 40, 0.22);
}
.st-swatch.is-on .st-swatch__dot {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
.st-swatch:has(input:focus-visible) {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}

/* ---------- 本机数据 ---------- */
.st-counts {
  margin: 0;
  font-size: 15px;
}
.st-counts b {
  font-variant-numeric: tabular-nums;
}
.st-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.st-msg {
  margin: 0;
  font-size: 14px;
  color: var(--blog-accent);
}

@media (max-width: 640px) {
  .st {
    padding: 18px 14px 22px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .st-opt {
    transition: none;
  }
}
</style>
