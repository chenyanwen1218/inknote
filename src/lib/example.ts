/*
 * 第一次打开时放进书架的示例笔记本：两页，一页康奈尔纸（一个文字框写着用法，一条胶带盖着「答案」），一页空白。
 * 只是给人看看样子的，可以删（删掉以后不会再自动放回来，见 store/state.ts 的 ensureExample）。
 * 只是算，不存、不连网，Node 里的测试也能用。
 */
import { PAGE_SIZES, type InkDoc, type TapeItem, type TextItem } from '../ink/types'
import { normalizeDoc } from '../ink/core/doc'
import type { PageRecord } from '../store/types'

/** 示例笔记本的两页（页 id 用 page1、page2 这样的固定名字，备份时也好认） */
export function examplePages(notebookId: string, now = Date.now()): PageRecord[] {
  const { width, height } = PAGE_SIZES['a4-portrait']
  const cueX = 60 + 250 + 40
  const body: TextItem = {
    type: 'text',
    id: 'hello',
    x: cueX,
    y: 230,
    width: width - cueX - 60,
    text: '这是一页康奈尔纸。用 Apple Pencil 直接写，或者点上面的文字工具打字。',
    color: '#402334',
    fontSize: 30,
    font: 'kai'
  }
  const answer: TextItem = {
    type: 'text',
    id: 'answer',
    x: cueX,
    y: 470,
    width: width - cueX - 60,
    text: '这一行是答案，点一下胶带就能看到。',
    color: '#8b1d4f',
    fontSize: 30,
    font: 'kai'
  }
  const tape: TapeItem = {
    type: 'tape',
    id: 'tape1',
    x1: cueX - 16,
    y1: 492,
    x2: width - 44,
    y2: 508,
    width: 64,
    color: '#f4b6c8',
    pattern: 'stripes'
  }
  const first: InkDoc = normalizeDoc({
    version: 1,
    width,
    height,
    paper: { kind: 'cornell', color: '#fffdfb' },
    items: [body, answer, tape]
  })
  const second: InkDoc = normalizeDoc({
    version: 1,
    width,
    height,
    paper: { kind: 'blank', color: '#ffffff' },
    items: []
  })
  return [
    { id: 'example-1', notebookId, doc: first, updated: now },
    { id: 'example-2', notebookId, doc: second, updated: now }
  ]
}
