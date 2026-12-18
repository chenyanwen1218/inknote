<script setup lang="ts">
/*
 * 调大小的那几排按钮：
 * - 图片：小、中、大、铺满宽度；滑块（页面宽度的 5% ~ 150%）；转 90°、摆正、恢复原比例。
 * - 文字：字体；小、中、大、特大四档字号；滑块（字号）。
 * 选中一张图片、选中文字框（套索）、或者正在写文字框时显示。滑块拖一次只记一步撤销。
 */
import { computed } from 'vue'
import type { EditorController } from './controller'
import { icons } from './icons'
import {
  IMAGE_PRESETS,
  TEXT_PRESETS,
  TEXT_SIZE_MAX,
  TEXT_SIZE_MIN,
  WIDTH_PCT_MAX,
  WIDTH_PCT_MIN
} from './sizing'
import { SPEECH_LANGS, SPEECH_PRIVACY } from './speech'
import InkFontStrip from './InkFontStrip.vue'
import InkSlider from './InkSlider.vue'

const props = defineProps<{ ctl: EditorController; kind: 'image' | 'text' }>()
const ui = props.ctl.ui
const speech = ui.speech

const image = computed(() => (ui.sel?.single?.type === 'image' ? ui.sel.single : null))
const fontSize = computed(() => ui.text?.fontSize ?? (ui.sel?.single?.type === 'text' ? ui.sel.single.fontSize : 28))
const font = computed(() => (ui.text ? (ui.text.font ?? 'sans') : ui.sel?.single?.type === 'text' ? ui.sel.single.font : props.ctl.settings.font))

/** 现在是第几档（差不多一样就算） */
function presetOn(frac: number, id: string) {
  const p = image.value?.pct ?? 0
  if (id === 'fill') return Math.abs(p - Math.round(((props.ctl.doc.width - 80) / props.ctl.doc.width) * 100)) <= 0
  return Math.abs(p - frac * 100) <= 0
}

const live = () => props.ctl.beginLive()
const done = () => props.ctl.endLive()
</script>

<template>
  <template v-if="kind === 'image' && image">
    <div class="ink-menu__row" role="group" aria-label="图片大小">
      <button
        v-for="p in IMAGE_PRESETS"
        :key="p.id"
        type="button"
        class="ink-btn ink-btn--menu ink-preset"
        :aria-pressed="presetOn(p.frac, p.id)"
        :title="p.id === 'fill' ? '和页面一样宽（两边留一点边）' : `页面宽度的 ${p.frac * 100}%`"
        @click="ctl.imagePreset(p.id)"
      >
        {{ p.name }}
      </button>
    </div>
    <div class="ink-menu__row">
      <InkSlider
        :value="image.pct"
        :min="WIDTH_PCT_MIN"
        :max="WIDTH_PCT_MAX"
        :step="5"
        label="图片宽度"
        :text="`${image.pct}%`"
        @start="live"
        @input="(v) => ctl.imageWidth(v, true)"
        @end="done"
      />
    </div>
    <div class="ink-menu__row">
      <button type="button" class="ink-btn ink-btn--menu" title="顺时针转 90°" @click="ctl.rotateImage()">
        <component :is="icons.rotate" :size="18" aria-hidden="true" />
        <span>旋转 90°</span>
      </button>
      <button v-if="image.rotation" type="button" class="ink-btn ink-btn--menu" title="角度回到 0°" @click="ctl.straightenImage()">
        <component :is="icons.straight" :size="18" aria-hidden="true" />
        <span>摆正</span>
      </button>
      <button v-if="image.stretched" type="button" class="ink-btn ink-btn--menu" title="按原图的宽高比，不再被拉扁拉长" @click="ctl.restoreImageAspect()">
        <component :is="icons.ratio" :size="18" aria-hidden="true" />
        <span>恢复原比例</span>
      </button>
    </div>
  </template>
  <template v-else-if="kind === 'text'">
    <div class="ink-menu__row">
      <InkFontStrip :current="font" :loading="ui.fontLoading" @pick="(f) => ctl.setFont(f)" />
    </div>
    <div class="ink-menu__row" role="group" aria-label="字号" data-ink-keep-text>
      <button
        v-for="p in TEXT_PRESETS"
        :key="p.size"
        type="button"
        class="ink-btn ink-btn--menu ink-preset"
        :aria-pressed="Math.round(fontSize) === p.size"
        :title="`字号 ${p.size}`"
        @pointerdown.prevent
        @mousedown.prevent
        @click="ctl.setTextSize(p.size)"
      >
        {{ p.name }}
      </button>
    </div>
    <div class="ink-menu__row">
      <InkSlider
        :value="fontSize"
        :min="TEXT_SIZE_MIN"
        :max="TEXT_SIZE_MAX"
        :step="2"
        label="字号"
        :text="`${Math.round(fontSize)}`"
        @start="live"
        @input="(v) => ctl.setTextSize(v, true)"
        @end="done"
      />
    </div>
    <!-- 语音输入：说话变成字，接在文字框的文字后面 -->
    <p v-if="!ctl.speechSupported" class="ink-speech-note ink-speech-note--off">{{ '这个浏览器不支持语音输入（iPad 上用 Safari 可以）' }}</p>
    <template v-else>
      <div class="ink-menu__row ink-speech-row" role="group" aria-label="语音输入" data-ink-keep-text>
        <button
          type="button"
          class="ink-btn ink-btn--menu ink-speech-btn"
          :class="{ 'is-listening': speech.listening }"
          :aria-pressed="speech.listening"
          :title="speech.listening ? '停止语音输入（Esc 也行）' : '说话变成字，接在文字框的文字后面'"
          @pointerdown.prevent
          @mousedown.prevent
          @click="ctl.toggleSpeech()"
        >
          <component :is="speech.listening ? icons.micOff : icons.mic" :size="18" aria-hidden="true" />
          <span>{{ speech.listening ? '停止' : '语音输入' }}</span>
          <span v-if="speech.listening" class="ink-speech-dot" aria-hidden="true" />
        </button>
        <div class="ink-seg ink-speech-langs" role="radiogroup" aria-label="语音输入的语言">
          <button
            v-for="l in SPEECH_LANGS"
            :key="l.id"
            type="button"
            class="ink-btn ink-btn--label"
            role="radio"
            :aria-checked="ctl.settings.speechLang === l.id"
            :title="`语音输入的语言：${l.name}`"
            @pointerdown.prevent
            @mousedown.prevent
            @click="ctl.setSpeechLang(l.id)"
          >
            {{ l.name }}
          </button>
        </div>
      </div>
      <p class="ink-speech-note">{{ SPEECH_PRIVACY }}</p>
      <p v-if="speech.interim" class="ink-speech-interim" aria-live="polite">{{ speech.interim }}</p>
      <p v-if="speech.error" class="ink-speech-error" role="alert">{{ speech.error }}</p>
    </template>
  </template>
</template>
