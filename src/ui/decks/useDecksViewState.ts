import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

/**
 * 词库相关页面的「视图状态」持久化（task-347 / 0.20.0 T4）。
 *
 * 需求：从词库列表 / 词库单词列表点进子页面（单词详情、学习页、按单元、高级筛选…）
 * 再返回时，页面要回到原来的搜索词、单元/已学筛选、排序、分页与**滚动位置**。
 *
 * 约束（任务书 §T4）：
 * - 只持久化 UI 视图状态，**绝不**持久化业务数据（单词/学习状态/筛选结果）；
 * - 用 `sessionStorage`，key 前缀 `momo:decks:view:`；
 * - mount 时恢复、变化 debounce 写、路由离开 / `beforeunload` 前 flush；
 * - 不改路由结构（路由由 T5 独占）。
 *
 * 滚动容器：本项目的滚动发生在 AppShell 的 `<main class="app-main">`（`#main`，
 * `overflow-y: auto`），页面容器 `.mm-page` 本身不滚动。因此恢复时直接对
 * `document.getElementById('main')` 设置 `scrollTop`，不改 AppShell。
 */

/** sessionStorage key 前缀 */
export const DECKS_VIEW_STORAGE_PREFIX = 'momo:decks:view:'
/** AppShell 滚动容器 id（<main class="app-main" id="main">） */
export const DECKS_SCROLL_CONTAINER_ID = 'main'
/** 视图状态变化写入防抖 */
export const DECKS_VIEW_DEBOUNCE_MS = 250
/** 恢复滚动时最多重试帧数（列表数据异步渲染，内容高度不足时等下一帧；约 5 秒） */
const SCROLL_RESTORE_MAX_FRAMES = 300

/**
 * 持久化的视图状态。字段按页面各取所需；`defaults` 决定字段集合与类型，
 * 读取时只接受与默认值同类型的数据（防旧版本/脏数据）。
 */
export interface DecksViewState {
  /** 搜索词（原样保存用户输入，不 trim） */
  q?: string
  /** 已学/未学/全部 等筛选值 */
  filter?: string
  /** 排序字段 */
  sort?: string
  /** 排序方向 */
  direction?: 'asc' | 'desc'
  /** 不熟悉度维度（含义/本义） */
  dimension?: string
  /** 已加载条数（恢复滚动位置需要足够多的行） */
  limit?: number
  /** 单元详情页页码 */
  page?: number
  /** AppShell 滚动容器 scrollTop */
  scrollTop?: number
}

export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface DecksViewStoreOptions {
  routeKey: string
  defaults?: DecksViewState
  storage?: KeyValueStorage | null
  debounceMs?: number
  /** 读取后做一次校验/归一（如把非法枚举值回退到默认值） */
  sanitize?: (view: DecksViewState) => DecksViewState
}

/** sessionStorage key：`momo:decks:view:<routeKey>` */
export function decksViewKey(routeKey: string): string {
  return `${DECKS_VIEW_STORAGE_PREFIX}${routeKey}`
}

/**
 * 解析可用的 sessionStorage；隐私模式 / 配额满 / 非浏览器环境返回 null（降级为不持久化）。
 * 用一次写探针确认可写，避免每个页面在第一次 flush 时才失败。
 */
export function resolveDecksViewStorage(): KeyValueStorage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null
    const probe = `${DECKS_VIEW_STORAGE_PREFIX}__probe`
    window.sessionStorage.setItem(probe, '1')
    window.sessionStorage.removeItem(probe)
    return window.sessionStorage
  } catch {
    return null
  }
}

/** 读取：只接受 defaults 里声明过、且类型一致的字段；坏 JSON / 越界类型一律回退默认值 */
export function readDecksViewState(
  storage: KeyValueStorage | null | undefined,
  routeKey: string,
  defaults: DecksViewState = {},
): DecksViewState {
  const fallback: DecksViewState = { ...defaults }
  if (!storage) return fallback
  let raw: string | null = null
  try {
    raw = storage.getItem(decksViewKey(routeKey))
  } catch {
    return fallback
  }
  if (!raw) return fallback
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return fallback
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback
  const record = parsed as Record<string, unknown>
  const out: DecksViewState = { ...fallback }
  for (const key of Object.keys(fallback) as Array<keyof DecksViewState>) {
    const value = record[key]
    if (value === undefined || value === null) continue
    if (typeof value !== typeof fallback[key]) continue
    if (typeof value === 'number' && !Number.isFinite(value)) continue
    ;(out as Record<string, unknown>)[key] = value
  }
  return out
}

/** 写入：undefined 字段不落盘；写失败（隐私模式/配额）返回 false 且不抛错 */
export function writeDecksViewState(
  storage: KeyValueStorage | null | undefined,
  routeKey: string,
  view: DecksViewState,
): boolean {
  if (!storage) return false
  const payload: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(view)) {
    if (value === undefined) continue
    payload[key] = value
  }
  try {
    storage.setItem(decksViewKey(routeKey), JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

export interface ScrollContainerLike {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

/**
 * 把滚动容器滚到目标位置；内容高度还不足以滚到目标时返回 false（调用方下一帧重试）。
 * 纯函数，便于单测。
 */
export function restoreScrollTop(container: ScrollContainerLike, target: number): boolean {
  const safeTarget = Math.max(0, Math.round(target))
  container.scrollTop = safeTarget
  return Math.abs(container.scrollTop - safeTarget) <= 1
}

function scheduleFrame(callback: () => void): void {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => callback())
    return
  }
  setTimeout(callback, 16)
}

function defaultScrollContainer(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  return document.getElementById(DECKS_SCROLL_CONTAINER_ID)
}

/**
 * 视图状态存储控制器（不依赖 React，可直接单测 mount/卸载语义）。
 * - 构造 = 页面 mount：读取上次视图；
 * - patch/setScrollTop = 用户操作：debounce 写；
 * - flush = 立即写（路由离开 / beforeunload）；
 * - dispose = 卸载：清定时器并 flush。
 */
export class DecksViewStore {
  private readonly routeKey: string
  private readonly storage: KeyValueStorage | null
  private readonly debounceMs: number
  private state: DecksViewState
  private latestScrollTop: number
  /** 滚动位置是否已恢复（恢复前不接受滚动事件写入，防 StrictMode 清理把存档覆盖成 0） */
  private restored = false
  /**
   * 用户是否已经主动滚动过。恢复滚动位置后浏览器会异步抛 scroll 事件（含内容高度
   * 不足时的 clamp 值），这些不是用户意图；只有 pointer/touch/wheel/key 之后产生的
   * scroll 才落盘，避免把存档覆盖成恢复过程中的中间位置。
   */
  private userScrolled = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(options: DecksViewStoreOptions) {
    this.routeKey = options.routeKey
    this.storage = options.storage ?? null
    this.debounceMs = options.debounceMs ?? DECKS_VIEW_DEBOUNCE_MS
    const read = readDecksViewState(this.storage, this.routeKey, options.defaults ?? {})
    this.state = options.sanitize ? options.sanitize(read) : read
    this.latestScrollTop = Math.max(0, Math.round(this.state.scrollTop ?? 0))
  }

  getView(): DecksViewState {
    return this.state
  }

  /** 更新视图状态（搜索词/筛选/排序/分页…），debounce 落盘 */
  patch(patch: Partial<DecksViewState>): DecksViewState {
    this.state = { ...this.state, ...patch }
    this.schedule()
    return this.state
  }

  /** 用户主动交互（点击/触摸/滚轮/按键）后，scroll 事件才代表用户意图 */
  noteUserIntent(): void {
    this.userScrolled = true
  }

  /** 用户是否已主动交互（恢复滚动位置时要让位给用户操作，不能和用户抢滚动条） */
  hasUserIntent(): boolean {
    return this.userScrolled
  }

  /** 滚动事件回调：恢复完成且用户已交互后才记录 */
  setScrollTop(value: number): void {
    if (!this.restored || !this.userScrolled) return
    if (!Number.isFinite(value)) return
    const next = Math.max(0, Math.round(value))
    if (next === this.latestScrollTop) return
    this.latestScrollTop = next
    this.schedule()
  }

  /**
   * 标记滚动位置已恢复（此后滚动事件才被记录）。
   * `preserveTarget` 用于「内容高度不足、没能滚到目标」的情况：保留更大的目标值，
   * 不让这次 clamp 后的位置把存档降级。
   */
  markScrollRestored(value: number, preserveTarget?: number): void {
    this.restored = true
    const actual = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
    const target = preserveTarget != null && Number.isFinite(preserveTarget) ? Math.max(0, Math.round(preserveTarget)) : actual
    this.latestScrollTop = Math.max(actual, target)
  }

  /** 立即写盘（路由离开 / beforeunload / 卸载前） */
  flush(): void {
    this.clearTimer()
    writeDecksViewState(this.storage, this.routeKey, {
      ...this.state,
      scrollTop: this.latestScrollTop,
    })
  }

  /**
   * 卸载：清定时器 + flush。
   * 注意：不做「永久失活」标记——React StrictMode 在开发环境会 mount→unmount→mount
   * 复用同一个 store 实例，永久失活会让第二次挂载后不再持久化。
   */
  dispose(): void {
    this.flush()
  }

  private schedule(): void {
    if (this.debounceMs <= 0) {
      this.flush()
      return
    }
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      this.flush()
    }, this.debounceMs)
  }

  private clearTimer(): void {
    if (this.timer != null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}

export interface UseDecksViewStateOptions {
  /**
   * 列表数据是否已就绪：true 时 hook 自动恢复滚动位置。
   * 数据异步到达的页面（如词库单词列表）传 `false`，在数据就绪后自己调用 `restoreScroll()`。
   */
  ready?: boolean
  /** 滚动容器，默认 AppShell 的 #main */
  getScrollContainer?: () => ScrollContainerLike | null
  debounceMs?: number
  /** 测试注入；undefined = 使用 window.sessionStorage */
  storage?: KeyValueStorage | null
  sanitize?: (view: DecksViewState) => DecksViewState
}

export interface DecksViewStateHandle {
  view: DecksViewState
  /** 更新视图状态（自动 debounce 落盘） */
  patchView: (patch: Partial<DecksViewState>) => void
  /** 立即落盘 */
  flush: () => void
  /**
   * 手动恢复滚动位置（幂等：每次挂载只真正恢复一次）。
   * 列表数据是异步渲染的，页面在数据就绪（或空态）后调用它，避免内容高度不足时滚不到位。
   */
  restoreScroll: () => void
}

/**
 * 页面级 hook：mount 恢复视图状态、变化 debounce 写、卸载/离开前 flush，并恢复 #main 滚动位置。
 * 用法：`const { view, patchView } = useDecksViewState('deck:xxx', { q: '', filter: 'all', ... }, { ready: page != null })`
 */
export function useDecksViewState(
  routeKey: string,
  defaults: DecksViewState = {},
  options: UseDecksViewStateOptions = {},
): DecksViewStateHandle {
  const { debounceMs, storage, sanitize } = options
  // routeKey 变化（如 /decks/a → /decks/b 若复用同一组件）时重建 store，避免串状态
  const store = useMemo(
    () =>
      new DecksViewStore({
        routeKey,
        defaults,
        storage: storage === undefined ? resolveDecksViewStorage() : storage,
        debounceMs,
        sanitize,
      }),
    // defaults/sanitize 每次渲染都是新对象，不作为依赖；routeKey 才是状态归属
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routeKey, storage, debounceMs],
  )
  const [viewState, setView] = useState<DecksViewState>(() => store.getView())
  // routeKey 变化时 store 在渲染期就换新：本帧直接用新 store 的状态，避免拿上一个页面的筛选去查询
  const activeStoreRef = useRef(store)
  let view = viewState
  if (activeStoreRef.current !== store) {
    activeStoreRef.current = store
    view = store.getView()
  }
  const ready = options.ready ?? true
  const restoreDoneRef = useRef(false)
  const restoreLoopRef = useRef(false)

  // store 被重建时同步视图状态并允许重新恢复滚动位置
  useEffect(() => {
    setView(store.getView())
    restoreDoneRef.current = false
    restoreLoopRef.current = false
  }, [store])
  const getScrollContainer = options.getScrollContainer ?? defaultScrollContainer
  // 回调放进 ref，避免 effect 依赖不稳定导致卸载时重复 flush
  const getContainerRef = useRef(getScrollContainer)
  getContainerRef.current = getScrollContainer

  const patchView = useCallback(
    (patch: Partial<DecksViewState>) => {
      setView({ ...store.patch(patch) })
    },
    [store],
  )

  /**
   * 恢复滚动位置：内容异步渲染，逐帧重试直到滚到目标（或预算耗尽）。
   * 幂等：循环进行中重复调用会被忽略；完成后不再执行。
   * 数据晚到的页面（`ready: false`）可在数据就绪后再调用一次。
   */
  const restoreScroll = useCallback(() => {
    if (restoreDoneRef.current || restoreLoopRef.current) return
    restoreLoopRef.current = true
    let frames = 0
    const step = () => {
      if (restoreDoneRef.current) {
        restoreLoopRef.current = false
        return
      }
      const container = getContainerRef.current()
      if (!container) {
        store.markScrollRestored(0)
        restoreDoneRef.current = true
        restoreLoopRef.current = false
        return
      }
      // 用户已经开始自己滚动/操作：停止恢复，让位给用户（不把目标强推回去）
      if (store.hasUserIntent()) {
        store.markScrollRestored(container.scrollTop)
        restoreDoneRef.current = true
        restoreLoopRef.current = false
        return
      }
      const target = Math.max(0, Math.round(store.getView().scrollTop ?? 0))
      if (restoreScrollTop(container, target)) {
        store.markScrollRestored(target)
        restoreDoneRef.current = true
        restoreLoopRef.current = false
        return
      }
      frames += 1
      if (frames >= SCROLL_RESTORE_MAX_FRAMES) {
        // 预算耗尽：保留目标值，避免 clamp 后的位置把存档降级
        store.markScrollRestored(container.scrollTop, target)
        restoreDoneRef.current = true
        restoreLoopRef.current = false
        return
      }
      scheduleFrame(step)
    }
    scheduleFrame(step)
  }, [store])

  // 静态内容页面：挂载后自动恢复；数据异步的页面传 ready:false 并自行调用 restoreScroll()
  useEffect(() => {
    if (!ready) return
    restoreScroll()
  }, [ready, restoreScroll])

  // 滚动监听 + 卸载/离开前 flush
  useEffect(() => {
    const container = getContainerRef.current()
    const onScroll = () => {
      if (!container) return
      store.setScrollTop(container.scrollTop)
    }
    // ScrollContainerLike 可能只是测试替身（无 addEventListener），收窄后再挂监听
    const listener = container != null && typeof (container as HTMLElement).addEventListener === 'function'
      ? (container as HTMLElement)
      : null
    listener?.addEventListener('scroll', onScroll, { passive: true })
    // 用户主动交互后才认为 scroll 是用户意图（区分恢复过程中的程序滚动回声）
    const onUserIntent = () => store.noteUserIntent()
    const intentTarget: EventTarget | null = typeof window !== 'undefined' ? window : null
    intentTarget?.addEventListener('pointerdown', onUserIntent, { passive: true, capture: true })
    intentTarget?.addEventListener('touchstart', onUserIntent, { passive: true, capture: true })
    intentTarget?.addEventListener('wheel', onUserIntent, { passive: true, capture: true })
    intentTarget?.addEventListener('keydown', onUserIntent, true)
    const flush = () => store.flush()
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', flush)
      window.addEventListener('beforeunload', flush)
    }
    return () => {
      listener?.removeEventListener('scroll', onScroll)
      intentTarget?.removeEventListener('pointerdown', onUserIntent, true)
      intentTarget?.removeEventListener('touchstart', onUserIntent, true)
      intentTarget?.removeEventListener('wheel', onUserIntent, true)
      intentTarget?.removeEventListener('keydown', onUserIntent, true)
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', flush)
        window.removeEventListener('beforeunload', flush)
      }
      store.dispose()
    }
  }, [store])

  const flush = useCallback(() => store.flush(), [store])

  return { view, patchView, flush, restoreScroll }
}
