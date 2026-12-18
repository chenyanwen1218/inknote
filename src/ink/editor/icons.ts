/*
 * 编辑器用的图标。按单个文件引入（不引入整个图标库），原因见 components/Icon.vue 开头的说明。
 */
import Bandage from 'lucide-vue-next/dist/esm/icons/bandage.js'
import ChevronDown from 'lucide-vue-next/dist/esm/icons/chevron-down.js'
import ClipboardPaste from 'lucide-vue-next/dist/esm/icons/clipboard-paste.js'
import Copy from 'lucide-vue-next/dist/esm/icons/copy.js'
import Eraser from 'lucide-vue-next/dist/esm/icons/eraser.js'
import Expand from 'lucide-vue-next/dist/esm/icons/expand.js'
import Hand from 'lucide-vue-next/dist/esm/icons/hand.js'
import Highlighter from 'lucide-vue-next/dist/esm/icons/highlighter.js'
import ImagePlus from 'lucide-vue-next/dist/esm/icons/image-plus.js'
import Lasso from 'lucide-vue-next/dist/esm/icons/lasso.js'
import LayoutGrid from 'lucide-vue-next/dist/esm/icons/layout-grid.js'
import Mic from 'lucide-vue-next/dist/esm/icons/mic.js'
import MicOff from 'lucide-vue-next/dist/esm/icons/mic-off.js'
import Minus from 'lucide-vue-next/dist/esm/icons/minus.js'
import Move from 'lucide-vue-next/dist/esm/icons/move.js'
import Paintbrush from 'lucide-vue-next/dist/esm/icons/paintbrush.js'
import Palette from 'lucide-vue-next/dist/esm/icons/palette.js'
import Pen from 'lucide-vue-next/dist/esm/icons/pen.js'
import PenTool from 'lucide-vue-next/dist/esm/icons/pen-tool.js'
import Plus from 'lucide-vue-next/dist/esm/icons/plus.js'
import Ratio from 'lucide-vue-next/dist/esm/icons/ratio.js'
import Redo2 from 'lucide-vue-next/dist/esm/icons/redo-2.js'
import RotateCcw from 'lucide-vue-next/dist/esm/icons/rotate-ccw.js'
import RotateCw from 'lucide-vue-next/dist/esm/icons/rotate-cw.js'
import Shapes from 'lucide-vue-next/dist/esm/icons/shapes.js'
import SquareDashed from 'lucide-vue-next/dist/esm/icons/square-dashed.js'
import Trash2 from 'lucide-vue-next/dist/esm/icons/trash-2.js'
import Type from 'lucide-vue-next/dist/esm/icons/type.js'
import Undo2 from 'lucide-vue-next/dist/esm/icons/undo-2.js'
import type { Component } from 'vue'

export const icons = {
  fountain: PenTool,
  ball: Pen,
  brush: Paintbrush,
  highlighter: Highlighter,
  eraser: Eraser,
  lasso: Lasso,
  shape: Shapes,
  tape: Bandage,
  text: Type,
  image: ImagePlus,
  undo: Undo2,
  redo: Redo2,
  paper: LayoutGrid,
  fit: Expand,
  hand: Hand,
  copy: Copy,
  paste: ClipboardPaste,
  trash: Trash2,
  palette: Palette,
  deselect: SquareDashed,
  move: Move,
  more: ChevronDown,
  minus: Minus,
  plus: Plus,
  rotate: RotateCw,
  straight: RotateCcw,
  ratio: Ratio,
  mic: Mic,
  micOff: MicOff
} satisfies Record<string, Component>

export type InkIconName = keyof typeof icons
