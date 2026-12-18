/*
 * 本机存储的数据格式和接口。两边共用这个文件：
 * - store/db.ts 实现它（IndexedDB）
 * - sync/backup.ts 拿它导出、导入（备份到 GitHub 的私有仓库、在新设备上恢复）
 * - lib/backup-file.ts 拿它打包、拆包（导出成一个 .inknote 文件，存在自己的设备上，断网也能用）
 *
 * 只在浏览器里用。不要在这里碰 IndexedDB 或 window。
 */
import type { InkDoc, PageSizeKind, Paper, PaperKind } from '@/ink/types'

/** 一本笔记本 */
export interface Notebook {
  /** 本机用的编号，随机生成 */
  id: string
  /** 备份时文件用的名字，[a-z0-9-]，例如 20261217-js-notes；同一本备份以后不改 */
  slug: string
  title: string
  description?: string
  cover: {
    color: string
    style: 'plain' | 'dots' | 'stripes' | 'gingham' | 'sakura'
  }
  /** 新加的页用这种纸 */
  paper: { kind: PaperKind; color: string }
  /** 新加的页的大小 */
  size: PageSizeKind
  /** 建的时间、最后改的时间（毫秒） */
  created: number
  updated: number
  /** 页的顺序：页的 id，新的页加在最后 */
  pageOrder: string[]
  /** 示例：用来看看样子的，可以删 */
  example?: boolean
}

/** 一页手写 */
export interface PageRecord {
  id: string
  notebookId: string
  doc: InkDoc
  updated: number
}

/** 一页里插的图片（不是背景图，背景图在 ink/pdf/backgrounds.ts 里，单独存） */
export interface StoredImage {
  /** /ink/images/<名字>.<扩展名> */
  src: string
  blob: Blob
  width: number
  height: number
  ext: string
  updated: number
}

/** 备份用的整份数据 */
export interface StoreSnapshot {
  notebooks: Notebook[]
  pages: PageRecord[]
  images: StoredImage[]
  /** 背景图（导入的 PDF 页面）：备份到私有仓库里，换设备才能恢复 */
  backgrounds: { src: string; blob: Blob; width: number; height: number; ext: string }[]
}

export interface StoreApi {
  /* 笔记本 */
  listNotebooks(): Promise<Notebook[]>
  getNotebook(id: string): Promise<Notebook | null>
  /** 新建一本。created 不写就是现在（从博客搬笔记本过来时照搬博客里的创建日期） */
  createNotebook(input: Partial<Omit<Notebook, 'id' | 'updated'>> & { title: string }): Promise<Notebook>
  updateNotebook(id: string, patch: Partial<Omit<Notebook, 'id'>>): Promise<Notebook>
  deleteNotebook(id: string): Promise<void>

  /* 页 */
  listPages(notebookId: string): Promise<PageRecord[]>
  getPage(id: string): Promise<PageRecord | null>
  /** 存一页（新建或覆盖）；笔记本的 updated 跟着变 */
  savePage(page: PageRecord): Promise<void>
  deletePage(id: string): Promise<void>
  reorderPages(notebookId: string, ids: string[]): Promise<void>
  /** 复制一页到某本（可以是同一本）：新的一页（id 新生成）加在目标的最后；doc 原样，图片、背景图引用同一份，不复制文件。目标笔记本的 updated 跟着变 */
  copyPage(pageId: string, toNotebookId: string): Promise<PageRecord>
  /** 移动一页到另一本（同一本里挪位置用 reorderPages）：从原来的顺序里拿掉、加到目标的最后；两本的 updated 都变 */
  movePage(pageId: string, toNotebookId: string): Promise<PageRecord>

  /* 一次处理多页（笔记本里「选多页」用）：都是按传进来的顺序做，一个事务里写完，只通知界面一次 */
  /**
   * 复制多页到某本（可以是同一本）：按传进来的顺序复制，新页依次加在目标的最后。
   * 和 copyPage 一样，图片、背景图引用同一份，不复制文件。目标笔记本的 updated 跟着变。
   * 先整批检查再动手：有一页不在了、目标笔记本不在了，就整批不做（抛中文错误），不会只做一半。
   * 返回新的页（顺序和传进来的一样）。传空数组时什么都不做，返回 []
   */
  copyPages(pageIds: string[], toNotebookId: string): Promise<PageRecord[]>
  /**
   * 移动多页到另一本（同一本里挪位置用 reorderPages）：按传进来的顺序加在目标的最后，
   * 从原来那本的顺序里拿掉；两本的 updated 都变。
   * 先整批检查再动手：有一页不在了、目标笔记本不在了、有页就在目标这本里，就整批不做（抛中文错误）。
   * 返回的页顺序和传进来的一样。传空数组时什么都不做，返回 []
   */
  movePages(pageIds: string[], toNotebookId: string): Promise<PageRecord[]>
  /**
   * 删掉多页：从所在笔记本的顺序里拿掉，顺手清理一次没人用的图片和背景图（不是每页清一次），笔记本的 updated 跟着变。
   * 已经不在的页跳过（删除不怕重复），其余照删。传空数组时什么都不做
   */
  deletePages(pageIds: string[]): Promise<void>

  /* 图片 */
  putImage(src: string, blob: Blob, meta: { width: number; height: number; ext: string }): Promise<void>
  getImage(src: string): Promise<Blob | null>
  /** 删掉没有别的页在用的图片（保守：不确定就不删）。返回删掉了几张 */
  cleanupImages(): Promise<number>

  /* 备份、恢复 */
  snapshot(): Promise<StoreSnapshot>
  /** 用备份里的内容换掉本机现在的内容（先清空再写） */
  restore(data: StoreSnapshot): Promise<void>
  /**
   * 把备份里的内容加进本机，本机原来的东西一样不动（不清空、不覆盖同名的图片）。
   * 笔记本、页按备份里原来的编号存（所以同一份备份合并两次不会变成两本），图片、背景图同一个地址只存一份。
   * 「从备份文件导入 → 合并」用：加什么由 lib/backup-file.ts 的 planMerge 算好了再交过来。
   * onProgress 报写到第几样；signal 取消了就停下来（已经加进来的还在）
   */
  addData(data: StoreSnapshot, opts?: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal }): Promise<void>
}
