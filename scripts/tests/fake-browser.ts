/*
 * 测试用的假浏览器接口：一个够用的 IndexedDB。只实现本机存储（store/db.ts）用到的那部分，
 * 回调和真的一样是异步触发的。
 * 从博客的 scripts/writer-tests/fake-browser.ts 复制过来的（那个是写作台的测试用的）。
 */

const later = (fn: () => void) => setTimeout(fn, 0)

function domError(name: string, message = name) {
  const e = new Error(message)
  e.name = name
  return e
}

export interface FakeIdbOptions {
  /** 打开数据库时一直不回应（测超时） */
  hang?: boolean
  /** 打开数据库直接失败（测隐私模式） */
  fail?: boolean
  /** 前几次 db.transaction() 抛 InvalidStateError（测 iOS Safari 断开连接） */
  dropTransactions?: number
  /** 写入时报存储空间满了 */
  quota?: boolean
  /** 读取时报错（测读不出来时的兜底） */
  readError?: boolean
}

export function createFakeIndexedDB(opts: FakeIdbOptions = {}) {
  const databases = new Map<string, { version: number; stores: Map<string, { keyPath: string; rows: Map<string, unknown> }> }>()
  let drops = opts.dropTransactions ?? 0
  const stats = { opens: 0, transactions: 0 }

  function makeDb(name: string) {
    const data = databases.get(name)!
    return {
      name,
      onversionchange: null as null | (() => void),
      onclose: null as null | (() => void),
      objectStoreNames: { contains: (s: string) => data.stores.has(s) },
      createObjectStore(store: string, o: { keyPath: string }) {
        data.stores.set(store, { keyPath: o.keyPath, rows: new Map() })
      },
      close() {},
      transaction(storeName: string, mode: string) {
        stats.transactions++
        if (drops > 0) {
          drops--
          throw domError('InvalidStateError', 'The database connection is closing.')
        }
        const store = data.stores.get(storeName)
        if (!store) throw domError('NotFoundError')
        let pending = 0
        let failed = false
        const tx: any = { oncomplete: null, onerror: null, onabort: null, error: null }
        const finish = () => later(() => (failed ? tx.onabort?.() : tx.oncomplete?.()))
        const request = (work: () => unknown) => {
          const req: any = { onsuccess: null, onerror: null, result: undefined }
          pending++
          later(() => {
            try {
              req.result = work()
              req.onsuccess?.()
            } catch (e) {
              failed = true
              tx.error = e
              tx.onerror?.()
            }
            if (--pending === 0) finish()
          })
          return req
        }
        const writable = () => {
          if (mode !== 'readwrite') throw domError('ReadOnlyError')
          if (opts.quota) throw domError('QuotaExceededError')
        }
        const readable = () => {
          if (opts.readError) throw domError('UnknownError')
        }
        tx.objectStore = () => ({
          get: (key: string) =>
            request(() => {
              readable()
              return structuredClone(store.rows.get(key))
            }),
          getAll: () =>
            request(() => {
              readable()
              return [...store.rows.values()].map((v) => structuredClone(v))
            }),
          put: (value: Record<string, unknown>) =>
            request(() => {
              writable()
              store.rows.set(value[store.keyPath] as string, structuredClone(value))
            }),
          delete: (key: string) =>
            request(() => {
              writable()
              store.rows.delete(key)
            })
        })
        // 没有发任何请求的事务也要结束
        later(() => pending === 0 && finish())
        return tx
      }
    }
  }

  const factory = {
    stats,
    databases,
    open(name: string, version: number) {
      stats.opens++
      const req: any = { onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null, result: undefined }
      if (opts.hang) return req
      later(() => {
        if (opts.fail) {
          req.error = domError('UnknownError')
          return req.onerror?.()
        }
        const existing = databases.get(name)
        if (!existing) databases.set(name, { version: 0, stores: new Map() })
        const data = databases.get(name)!
        req.result = makeDb(name)
        if (data.version < version) {
          data.version = version
          req.onupgradeneeded?.()
        }
        req.onsuccess?.()
      })
      return req
    }
  }
  return factory
}
