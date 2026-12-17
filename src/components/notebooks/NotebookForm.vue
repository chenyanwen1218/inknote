<script lang="ts">
/** 表单里填的东西（定义在 lib/notebook.ts）。这里再导出一次：别的地方 import type { NotebookFormValue } from './NotebookForm.vue' 也能用 */
export type { NotebookFormValue } from '@/lib/notebook'
</script>

<script setup lang="ts">
/*
 * 新建笔记本、改笔记本信息共用的表单：名字、介绍、网址名（只有新建时有）、封面颜色和花纹、纸、页面大小。
 * 右边（手机上是上面）实时显示封面的样子。form 由外面传进来，这里直接改它。
 * 从博客里的 NotebookForm.vue 搬过来的，去掉了发布、仓库这些东西。
 */
import { computed, useId } from 'vue'
import NotebookCover from './NotebookCover.vue'
import {
  COVER_COLORS,
  COVER_STYLES,
  DESCRIPTION_MAX,
  PAGE_SIZE_OPTIONS,
  PAPER_COLORS,
  PAPER_KINDS,
  SLUG_MAX,
  TITLE_MAX,
  type NotebookFormValue
} from '@/lib/notebook'
import type { Notebook } from '@/store/types'

const props = defineProps<{
  form: NotebookFormValue
  /** 新建时可以填网址名 */
  withSlug?: boolean
  slugError?: string
  titleError?: string
  /** 点过「新建」「保存」以后才显示名字的错误 */
  tried?: boolean
  formId: string
}>()
const emit = defineEmits<{ submit: []; 'slug-input': [value: string]; 'title-input': [value: string] }>()

const ids = { slugHint: useId(), slugError: useId(), titleError: useId(), sizeHint: useId() }
const name = useId()

/** 右边显示的封面：用现在填的内容临时拼一本 */
const preview = computed<Notebook>(() => ({
  id: 'preview',
  slug: props.form.slug || 'new',
  title: props.form.title.trim() || '新的笔记本',
  cover: props.form.cover,
  paper: props.form.paper,
  size: props.form.size,
  created: 0,
  updated: 0,
  pageOrder: []
}))
</script>

<template>
  <form :id="formId" class="ui-form nb-form" novalidate @submit.prevent="emit('submit')">
    <div class="nb-form__preview" aria-hidden="true">
      <NotebookCover :notebook="preview" :count="0" />
    </div>

    <div class="nb-form__fields">
      <label class="ui-field">
        <span class="ui-field__label">笔记本的名字</span>
        <input
          v-model="form.title"
          class="ui-input"
          :maxlength="TITLE_MAX"
          placeholder="例如：JavaScript 学习笔记"
          data-autofocus
          :aria-invalid="tried && !!titleError"
          :aria-describedby="tried && titleError ? ids.titleError : undefined"
          @input="emit('title-input', ($event.target as HTMLInputElement).value)"
        />
        <span v-if="tried && titleError" :id="ids.titleError" class="ui-field__error">{{ titleError }}</span>
      </label>

      <label class="ui-field">
        <span class="ui-field__label">一句话介绍 <small>（可以不写）</small></span>
        <textarea v-model="form.description" class="ui-input ui-textarea" rows="2" :maxlength="DESCRIPTION_MAX" />
      </label>

      <label v-if="withSlug" class="ui-field">
        <span class="ui-field__label">网址名</span>
        <input
          :value="form.slug"
          class="ui-input"
          inputmode="url"
          autocapitalize="off"
          autocomplete="off"
          spellcheck="false"
          :maxlength="SLUG_MAX"
          :aria-invalid="!!slugError"
          :aria-describedby="slugError ? `${ids.slugError} ${ids.slugHint}` : ids.slugHint"
          @input="emit('slug-input', ($event.target as HTMLInputElement).value)"
        />
        <span v-if="slugError" :id="ids.slugError" class="ui-field__error">{{ slugError }}</span>
        <span :id="ids.slugHint" class="ui-field__hint">这本的地址是 #/n/{{ form.slug || '…' }}，也是备份时文件用的名字，建好以后不能改</span>
      </label>
    </div>

    <fieldset class="nb-choice">
      <legend class="ui-field__label">封面颜色</legend>
      <div class="nb-choice__row">
        <label v-for="c in COVER_COLORS" :key="c.value" class="nb-swatch" :title="c.label">
          <input v-model="form.cover.color" type="radio" :name="`${name}-cc`" :value="c.value" class="sr-only" />
          <span class="nb-swatch__dot" :style="{ background: c.value }" />
          <span class="sr-only">{{ c.label }}</span>
        </label>
      </div>
    </fieldset>

    <fieldset class="nb-choice">
      <legend class="ui-field__label">封面花纹</legend>
      <div class="nb-choice__row">
        <label v-for="s in COVER_STYLES" :key="s.value" class="nb-pill">
          <input v-model="form.cover.style" type="radio" :name="`${name}-cs`" :value="s.value" class="sr-only" />
          <span>{{ s.label }}</span>
        </label>
      </div>
    </fieldset>

    <fieldset class="nb-choice">
      <legend class="ui-field__label">纸 <small>（新加的页用这种纸）</small></legend>
      <div class="nb-choice__row">
        <label v-for="k in PAPER_KINDS" :key="k.value" class="nb-pill nb-pill--paper">
          <input v-model="form.paper.kind" type="radio" :name="`${name}-pk`" :value="k.value" class="sr-only" />
          <span class="nb-paper-mini" :class="`is-${k.value}`" :style="{ backgroundColor: form.paper.color }" aria-hidden="true" />
          <span>{{ k.label }}</span>
        </label>
      </div>
      <div class="nb-choice__row">
        <label v-for="c in PAPER_COLORS" :key="c.value" class="nb-swatch nb-swatch--paper" :title="`${c.label}色的纸`">
          <input v-model="form.paper.color" type="radio" :name="`${name}-pc`" :value="c.value" class="sr-only" />
          <span class="nb-swatch__dot" :style="{ background: c.value }" />
          <span class="sr-only">{{ c.label }}色的纸</span>
        </label>
      </div>
    </fieldset>

    <fieldset class="nb-choice" :aria-describedby="ids.sizeHint">
      <legend class="ui-field__label">页面大小</legend>
      <div class="nb-choice__row">
        <label v-for="s in PAGE_SIZE_OPTIONS" :key="s.value" class="nb-pill">
          <input v-model="form.size" type="radio" :name="`${name}-sz`" :value="s.value" class="sr-only" />
          <span class="nb-size-mini" :class="`is-${s.value}`" aria-hidden="true" />
          <span>{{ s.label }}</span>
        </label>
      </div>
      <span :id="ids.sizeHint" class="ui-field__hint">纸和页面大小只管以后新加的页，已经写好的页不变。</span>
    </fieldset>
  </form>
</template>

<style scoped>
.nb-form {
  grid-template-columns: minmax(0, 1fr);
}
.nb-form__fields {
  display: grid;
  gap: 14px;
}
.nb-form__preview {
  justify-self: center;
  width: 132px;
}
.nb-choice {
  margin: 0;
  padding: 0;
  border: 0;
}
.nb-choice__row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}
.nb-swatch {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  cursor: pointer;
}
.nb-swatch__dot {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px rgba(60, 20, 40, 0.18);
}
.nb-swatch--paper .nb-swatch__dot {
  box-shadow: inset 0 0 0 1px rgba(60, 20, 40, 0.22);
}
.nb-swatch input:checked + .nb-swatch__dot {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
.nb-swatch input:focus-visible + .nb-swatch__dot {
  outline: 2px solid var(--blog-accent);
  outline-offset: 3px;
}
.nb-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 14px;
  border: 1px solid var(--blog-border-strong);
  border-radius: 999px;
  font-size: 14px;
  cursor: pointer;
}
.nb-pill:has(input:checked) {
  border-color: var(--blog-accent);
  background: var(--blog-accent-soft);
  color: var(--blog-accent);
}
.nb-pill:has(input:focus-visible) {
  outline: 2px solid var(--blog-accent);
  outline-offset: 2px;
}
.nb-paper-mini {
  width: 22px;
  height: 28px;
  border-radius: 3px;
  box-shadow: inset 0 0 0 1px rgba(60, 20, 40, 0.18);
}
.nb-paper-mini.is-lined {
  background-image: repeating-linear-gradient(180deg, transparent 0 6px, rgba(70, 90, 120, 0.35) 6px 7px);
}
.nb-paper-mini.is-grid {
  background-image:
    repeating-linear-gradient(180deg, transparent 0 6px, rgba(70, 90, 120, 0.25) 6px 7px),
    repeating-linear-gradient(90deg, transparent 0 6px, rgba(70, 90, 120, 0.25) 6px 7px);
}
.nb-paper-mini.is-dotted {
  background-image: radial-gradient(circle, rgba(70, 90, 120, 0.5) 0 1px, transparent 1px);
  background-size: 6px 6px;
}
.nb-paper-mini.is-cornell {
  background-image:
    linear-gradient(90deg, transparent 0 30%, rgba(70, 90, 120, 0.45) 30% 34%, transparent 34%),
    linear-gradient(180deg, transparent 0 12%, rgba(70, 90, 120, 0.45) 12% 15%, transparent 15% 84%, rgba(70, 90, 120, 0.45) 84% 87%, transparent 87%);
}
.nb-size-mini {
  display: inline-block;
  height: 26px;
  border-radius: 2px;
  background: var(--blog-accent-soft);
  box-shadow: inset 0 0 0 1px var(--blog-border-strong);
}
.nb-size-mini.is-a4-portrait {
  width: 18px;
}
.nb-size-mini.is-a4-landscape {
  width: 26px;
  height: 18px;
}
.nb-size-mini.is-wide {
  width: 30px;
  height: 17px;
}

@media (min-width: 560px) {
  .nb-form {
    grid-template-columns: 150px minmax(0, 1fr);
    align-items: start;
  }
  .nb-form__preview {
    grid-row: span 2;
    width: 150px;
  }
  .nb-choice {
    grid-column: 1 / -1;
  }
}
</style>
