/**
 * task-347 / 0.20.0 T4：词库页面视图状态持久化。
 *
 * 运行环境是 vitest node（项目没有 jsdom），所以这里：
 * - 用内存版 KeyValueStorage 测存储层与 DecksViewStore 的 mount/写盘/卸载语义；
 * - 用纯函数 restoreScrollTop 测滚动恢复（含内容高度不足时「未到位」需重试）；
 * - 用源码断言测页面接线（hook 被调用、滚动容器是 #main、不缓存业务数据）。
 */
import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import {
  DECKS_SCROLL_CONTAINER_ID,
  DECKS_VIEW_DEBOUNCE_MS,
  DECKS_VIEW_STORAGE_PREFIX,
  DecksViewStore,
  decksViewKey,
  readDecksViewState,
  resolveDecksViewStorage,
  restoreScrollTop,
  writeDecksViewState,
} from '../../src/ui/decks/useDecksViewState'
import type { KeyValueStorage } from '../../src/ui/decks/useDecksViewState'

const src = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

class MemoryStorage implements KeyValueStorage {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  keys(): string[] {
    return [...this.map.keys()]
  }
}

const DEFAULTS = {
  q: '',
  filter: 'all',
  sort: 'order',
  direction: 'asc' as const,
  limit: 100,
  scrollTop: 0,
}

describe('task-347 词库视图状态：存储层', () => {
  it('key 前缀与 routeKey 隔离', () => {
    expect(DECKS_VIEW_STORAGE_PREFIX).toBe('momo:decks:view:')
    expect(decksViewKey('decks')).toBe('momo:decks:view:decks')
    expect(decksViewKey('deck:d1')).not.toBe(decksViewKey('deck:d2'))
  })

  it('写入 → 读取往返一致（搜索/筛选/排序/分页/滚动）', () => {
    const storage = new MemoryStorage()
    const view = { q: 'abandon', filter: 'studied', sort: 'alpha', direction: 'desc' as const, limit: 300, scrollTop: 812 }
    expect(writeDecksViewState(storage, 'deck:d1', view)).toBe(true)
    expect(readDecksViewState(storage, 'deck:d1', DEFAULTS)).toEqual(view)
  })

  it('不同 routeKey 互不影响', () => {
    const storage = new MemoryStorage()
    writeDecksViewState(storage, 'deck:d1', { ...DEFAULTS, q: 'a', scrollTop: 10 })
    writeDecksViewState(storage, 'deck:d2', { ...DEFAULTS, q: 'b', scrollTop: 20 })
    expect(readDecksViewState(storage, 'deck:d1', DEFAULTS).q).toBe('a')
    expect(readDecksViewState(storage, 'deck:d2', DEFAULTS).q).toBe('b')
  })

  it('坏 JSON / 非对象 / 缺字段 → 回退默认值', () => {
    const storage = new MemoryStorage()
    storage.setItem(decksViewKey('decks'), '{not json')
    expect(readDecksViewState(storage, 'decks', DEFAULTS)).toEqual(DEFAULTS)
    storage.setItem(decksViewKey('decks'), '[]')
    expect(readDecksViewState(storage, 'decks', DEFAULTS)).toEqual(DEFAULTS)
    storage.setItem(decksViewKey('decks'), JSON.stringify({ q: 'x' }))
    expect(readDecksViewState(storage, 'decks', DEFAULTS)).toEqual({ ...DEFAULTS, q: 'x' })
  })

  it('类型不符的脏字段被忽略（只认 defaults 声明的类型）', () => {
    const storage = new MemoryStorage()
    storage.setItem(
      decksViewKey('deck:d1'),
      JSON.stringify({ q: 123, filter: null, limit: 'big', scrollTop: Number.NaN, sort: 'due', direction: 'sideways' }),
    )
    const view = readDecksViewState(storage, 'deck:d1', DEFAULTS)
    expect(view.q).toBe('')
    expect(view.filter).toBe('all')
    expect(view.limit).toBe(100)
    expect(view.scrollTop).toBe(0)
    expect(view.sort).toBe('due')
    // direction 类型是 string（'asc'|'desc' 的运行时检查交给页面 sanitize）
    expect(view.direction).toBe('sideways')
  })

  it('存储不可用（隐私模式/配额满）时静默降级，不抛错', () => {
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('quota')
      },
      removeItem: () => undefined,
    }
    expect(readDecksViewState(broken, 'decks', DEFAULTS)).toEqual(DEFAULTS)
    expect(writeDecksViewState(broken, 'decks', DEFAULTS)).toBe(false)
    expect(writeDecksViewState(null, 'decks', DEFAULTS)).toBe(false)
    expect(readDecksViewState(null, 'decks', DEFAULTS)).toEqual(DEFAULTS)
  })

  it('非浏览器环境 resolveDecksViewStorage 返回 null', () => {
    expect(typeof window).toBe('undefined')
    expect(resolveDecksViewStorage()).toBeNull()
  })
})

describe('task-347 词库视图状态：DecksViewStore 生命周期', () => {
  it('mount 时恢复上次状态；flush 写入 scrollTop', () => {
    const storage = new MemoryStorage()
    writeDecksViewState(storage, 'deck:d1', { ...DEFAULTS, q: 'abandon', filter: 'new', scrollTop: 640 })
    const store = new DecksViewStore({ routeKey: 'deck:d1', defaults: DEFAULTS, storage, debounceMs: 0 })
    expect(store.getView().q).toBe('abandon')
    expect(store.getView().filter).toBe('new')
    store.flush()
    expect(readDecksViewState(storage, 'deck:d1', DEFAULTS).scrollTop).toBe(640)
    store.dispose()
  })

  it('patch 在 debounce 到期后落盘', async () => {
    vi.useFakeTimers()
    try {
      const storage = new MemoryStorage()
      const store = new DecksViewStore({ routeKey: 'deck:d1', defaults: DEFAULTS, storage, debounceMs: DECKS_VIEW_DEBOUNCE_MS })
      store.patch({ q: 'abandon' })
      // 防抖期内不落盘
      expect(storage.getItem(decksViewKey('deck:d1'))).toBeNull()
      vi.advanceTimersByTime(DECKS_VIEW_DEBOUNCE_MS + 10)
      expect(readDecksViewState(storage, 'deck:d1', DEFAULTS).q).toBe('abandon')
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('scrollTop 只在滚动位置恢复后才记录（防恢复过程中 clamp 事件覆盖存档）', () => {
    const storage = new MemoryStorage()
    writeDecksViewState(storage, 'deck:d1', { ...DEFAULTS, scrollTop: 900 })
    const store = new DecksViewStore({ routeKey: 'deck:d1', defaults: DEFAULTS, storage, debounceMs: 0 })
    // 恢复前浏览器可能先抛一个 scrollTop=0 的 scroll 事件，不能写盘
    store.setScrollTop(0)
    store.flush()
    expect(readDecksViewState(storage, 'deck:d1', DEFAULTS).scrollTop).toBe(900)
    // 恢复完成后、用户真正滚动才记录新的滚动位置
    store.markScrollRestored(900)
    store.noteUserIntent()
    store.setScrollTop(1200)
    store.flush()
    expect(readDecksViewState(storage, 'deck:d1', DEFAULTS).scrollTop).toBe(1200)
    store.dispose()
  })

  it('内容高度不足恢复不到位时保留原目标（下次返回不会降级）', () => {
    const storage = new MemoryStorage()
    writeDecksViewState(storage, 'deck:d1', { ...DEFAULTS, scrollTop: 2000 })
    const store = new DecksViewStore({ routeKey: 'deck:d1', defaults: DEFAULTS, storage, debounceMs: 0 })
    // 模拟：只加载了 100 条，最多滚到 400
    store.markScrollRestored(400, 2000)
    store.flush()
    expect(readDecksViewState(storage, 'deck:d1', DEFAULTS).scrollTop).toBe(2000)
    store.dispose()
  })

  it('恢复过程中的程序滚动回声不覆盖存档（用户交互后才记录）', () => {
    const storage = new MemoryStorage()
    writeDecksViewState(storage, 'deck:d1', { ...DEFAULTS, scrollTop: 1200 })
    const store = new DecksViewStore({ routeKey: 'deck:d1', defaults: DEFAULTS, storage, debounceMs: 0 })
    store.markScrollRestored(1200)
    // 恢复后浏览器异步抛回的 scroll 事件（内容不足时可能是 clamp 值）→ 不是用户意图
    store.setScrollTop(400)
    store.flush()
    expect(readDecksViewState(storage, 'deck:d1', DEFAULTS).scrollTop).toBe(1200)
    // 用户真正滚动后才记录
    store.noteUserIntent()
    store.setScrollTop(1600)
    store.flush()
    expect(readDecksViewState(storage, 'deck:d1', DEFAULTS).scrollTop).toBe(1600)
    store.dispose()
  })

  it('dispose 会 flush（路由离开/卸载不丢状态）', () => {
    const storage = new MemoryStorage()
    const store = new DecksViewStore({ routeKey: 'deck:d1', defaults: DEFAULTS, storage, debounceMs: 5_000 })
    store.patch({ q: 'persist-on-unmount' })
    store.markScrollRestored(0)
    store.noteUserIntent()
    store.setScrollTop(333)
    store.dispose()
    const saved = readDecksViewState(storage, 'deck:d1', DEFAULTS)
    expect(saved.q).toBe('persist-on-unmount')
    expect(saved.scrollTop).toBe(333)
  })

  it('sanitize 可把非法枚举值归一（页面用来兜底 filter/sort）', () => {
    const storage = new MemoryStorage()
    writeDecksViewState(storage, 'deck:d1', { ...DEFAULTS, filter: 'bogus' })
    const store = new DecksViewStore({
      routeKey: 'deck:d1',
      defaults: DEFAULTS,
      storage,
      sanitize: (view) => (view.filter === 'all' || view.filter === 'new' || view.filter === 'studied' ? view : { ...view, filter: 'all' }),
    })
    expect(store.getView().filter).toBe('all')
    store.dispose()
  })
})

describe('task-347 词库视图状态：滚动恢复', () => {
  it('内容够高时恢复到目标位置', () => {
    const container = { scrollTop: 0, scrollHeight: 3000, clientHeight: 800 }
    expect(restoreScrollTop(container, 1500)).toBe(true)
    expect(container.scrollTop).toBe(1500)
  })

  it('内容高度不足时返回 false（调用方逐帧重试），不会把目标写成更小的值', () => {
    // 模拟真实滚动元素：scrollTop 会被 clamp 到 scrollHeight - clientHeight
    const container = {
      _top: 0,
      scrollHeight: 900,
      clientHeight: 800,
      get scrollTop() {
        return this._top
      },
      set scrollTop(value: number) {
        const max = Math.max(0, this.scrollHeight - this.clientHeight)
        this._top = Math.min(Math.max(0, value), max)
      },
    }
    expect(restoreScrollTop(container, 1500)).toBe(false)
    expect(container.scrollTop).toBe(100) // clamp 到最大值
    // 列表加载更多后（高度变大）再试一次
    container.scrollHeight = 4000
    expect(restoreScrollTop(container, 1500)).toBe(true)
    expect(container.scrollTop).toBe(1500)
  })

  it('负数/小数目标被归一为 >=0 的整数', () => {
    const container = { scrollTop: 0, scrollHeight: 3000, clientHeight: 800 }
    expect(restoreScrollTop(container, -20)).toBe(true)
    expect(container.scrollTop).toBe(0)
    restoreScrollTop(container, 120.6)
    expect(container.scrollTop).toBe(121)
  })
})

describe('task-347 词库视图状态：页面接线（源码断言）', () => {
  it('滚动容器就是 AppShell 的 <main id="main" class="app-main">（不是猜的 deck-words-list）', () => {
    expect(DECKS_SCROLL_CONTAINER_ID).toBe('main')
    const shell = src('app/layout/AppShell.tsx')
    expect(shell).toContain('id="main"')
    expect(shell).toContain('app-main')
    const css = src('app/styles/global.css')
    expect(css).toContain('.app-main')
    expect(css).toContain('overflow-y: auto;')
  })

  it('DecksPage（词库列表）接持久化：恢复滚动位置、离开前 flush', () => {
    const decks = src('ui/decks/DecksPage.tsx')
    expect(decks).toContain('useDecksViewState')
    expect(decks).toContain("'decks'")
  })

  it('DeckDetailPage（词库单词列表）接持久化：搜索/筛选/排序/分页/滚动', () => {
    const deck = src('ui/decks/DeckDetailPage.tsx')
    expect(deck).toContain('useDecksViewState')
    expect(deck).toContain('patchView')
    expect(deck).toContain('scrollTop')
    expect(deck).toContain('searchInput')
    expect(deck).toContain('setFilter')
  })

  it('UnitDetailPage（单元单词列表）接持久化：搜索/筛选/排序/分页/滚动', () => {
    const unit = src('ui/decks/UnitDetailPage.tsx')
    expect(unit).toContain('useDecksViewState')
    expect(unit).toContain('patchView')
    expect(unit).toContain('scrollTop')
  })

  it('UnitListPage（单元列表）只恢复滚动位置', () => {
    const units = src('ui/decks/UnitListPage.tsx')
    expect(units).toContain('useDecksViewState')
    expect(units).toContain('scrollTop')
  })

  it('不持久化业务数据：hook 里不出现单词/学习状态读写', () => {
    const hook = src('ui/decks/useDecksViewState.ts')
    expect(hook).not.toContain('from \'../../data\'')
    expect(hook).not.toContain('getWord')
    expect(hook).not.toContain('getState')
    expect(hook).not.toContain('localStorage')
    expect(hook).toContain('sessionStorage')
  })
})
