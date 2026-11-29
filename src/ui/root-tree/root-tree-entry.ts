/**
 * 0.20.0/task-348：词根缀树「入口 → 树页」的词集交接（sessionStorage）。
 *
 * 设计：
 * - 入口（词库筛选 / 今日单词 / 全部英语词根缀）把「当前词集」写进 sessionStorage，再跳 `/root-affix-tree`；
 * - 树页只读 sessionStorage，不新增任何数据写路径；
 * - 纯逻辑（写/读/清理 + 打开器工厂）与 React 解耦，便于 node SSR 单测直接调用。
 *
 * 存储键（任务书 §T5 口径）：
 * - `momo:rootTree:wordIds`：JSON 字符串数组（≤ ROOT_TREE_MAX_WORD_IDS 条）；
 * - `momo:rootTree:source`：'deck-filter' | 'today' | 'all'；
 * - `momo:rootTree:title`：树页标题；
 * - `momo:rootTree:returnTo`：返回目标路径（附加信息，不属于任务书硬性键）。
 */

export type RootTreeSource = 'deck-filter' | 'today' | 'all'

export const ROOT_TREE_KEYS = {
  wordIds: 'momo:rootTree:wordIds',
  source: 'momo:rootTree:source',
  title: 'momo:rootTree:title',
  returnTo: 'momo:rootTree:returnTo',
} as const

/** 单次交接的 wordId 上限（任务书 ≤ 20000） */
export const ROOT_TREE_MAX_WORD_IDS = 20000

/** 树页路由 */
export const ROOT_TREE_PATH = '/root-affix-tree'

/** sessionStorage 最小接口（便于单测注入假实现） */
export interface RootTreeStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface RootTreeRequest {
  source: RootTreeSource
  wordIds: string[]
  title: string
  returnTo: string
}

const SOURCES: readonly RootTreeSource[] = ['deck-filter', 'today', 'all']

export function isRootTreeSource(value: unknown): value is RootTreeSource {
  return typeof value === 'string' && (SOURCES as readonly string[]).includes(value)
}

/** 默认来源 → 标题 / 返回路径 */
export function defaultRootTreeTitle(source: RootTreeSource): string {
  if (source === 'deck-filter') return '词库筛选词根缀树'
  if (source === 'today') return '当日单词词根缀树'
  return '全部英语词根缀'
}

export function defaultRootTreeReturnTo(source: RootTreeSource): string {
  return source === 'deck-filter' ? '/decks' : '/'
}

/**
 * 解析 storage：
 * - 传 `null` → 明确不要 storage（返回 null）；
 * - 不传 → 用 `window.sessionStorage`（不存在/被禁用时返回 null，不抛错）。
 */
export function resolveRootTreeStorage(
  explicit?: RootTreeStorageLike | null,
): RootTreeStorageLike | null {
  if (explicit !== undefined) return explicit
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) return window.sessionStorage
  } catch {
    /* sessionStorage 被禁用（隐私模式等）→ 退化为无存储 */
  }
  return null
}

/** 词集清洗：字符串、trim、去重（保序）、截断到上限 */
export function normalizeRootTreeWordIds(raw: readonly unknown[] | null | undefined): string[] {
  const list = Array.isArray(raw) ? raw : []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
    if (result.length >= ROOT_TREE_MAX_WORD_IDS) break
  }
  return result
}

export interface BuildRootTreeRequestInput {
  source: RootTreeSource
  wordIds?: readonly unknown[]
  title?: string
  returnTo?: string
}

/** 构造交接请求（统一清洗/默认值，入口与测试共用） */
export function buildRootTreeRequest(input: BuildRootTreeRequestInput): RootTreeRequest {
  const source = isRootTreeSource(input.source) ? input.source : 'all'
  const title = String(input.title ?? '').trim() || defaultRootTreeTitle(source)
  const returnTo = String(input.returnTo ?? '').trim() || defaultRootTreeReturnTo(source)
  return {
    source,
    wordIds: source === 'all' ? [] : normalizeRootTreeWordIds(input.wordIds),
    title,
    returnTo,
  }
}

/** 写入交接请求；storage 不可用/写失败返回 false（调用方给提示，不跳转） */
export function writeRootTreeRequest(
  request: RootTreeRequest,
  storage?: RootTreeStorageLike | null,
): boolean {
  const target = resolveRootTreeStorage(storage)
  if (!target) return false
  try {
    target.setItem(ROOT_TREE_KEYS.wordIds, JSON.stringify(request.wordIds))
    target.setItem(ROOT_TREE_KEYS.source, request.source)
    target.setItem(ROOT_TREE_KEYS.title, request.title)
    target.setItem(ROOT_TREE_KEYS.returnTo, request.returnTo)
    return true
  } catch {
    return false
  }
}

/** 读取交接请求；缺失/损坏/来源非法返回 null */
export function readRootTreeRequest(storage?: RootTreeStorageLike | null): RootTreeRequest | null {
  const target = resolveRootTreeStorage(storage)
  if (!target) return null
  let source: string | null = null
  let rawIds: string | null = null
  let title: string | null = null
  let returnTo: string | null = null
  try {
    source = target.getItem(ROOT_TREE_KEYS.source)
    rawIds = target.getItem(ROOT_TREE_KEYS.wordIds)
    title = target.getItem(ROOT_TREE_KEYS.title)
    returnTo = target.getItem(ROOT_TREE_KEYS.returnTo)
  } catch {
    return null
  }
  if (!isRootTreeSource(source)) return null
  let parsedIds: unknown = []
  if (rawIds) {
    try {
      parsedIds = JSON.parse(rawIds)
    } catch {
      parsedIds = []
    }
  }
  return buildRootTreeRequest({
    source,
    wordIds: Array.isArray(parsedIds) ? parsedIds : [],
    ...(title ? { title } : {}),
    ...(returnTo ? { returnTo } : {}),
  })
}

/** 清理交接请求（树页「换一个词集」时用） */
export function clearRootTreeRequest(storage?: RootTreeStorageLike | null): void {
  const target = resolveRootTreeStorage(storage)
  if (!target) return
  try {
    target.removeItem(ROOT_TREE_KEYS.wordIds)
    target.removeItem(ROOT_TREE_KEYS.source)
    target.removeItem(ROOT_TREE_KEYS.title)
    target.removeItem(ROOT_TREE_KEYS.returnTo)
  } catch {
    /* ignore */
  }
}

export interface OpenRootTreeInput extends BuildRootTreeRequestInput {
  navigate: (path: string) => void
  storage?: RootTreeStorageLike | null
}

/** 写词集 → 跳树页；写入失败不跳转（返回 false） */
export function openRootTree(input: OpenRootTreeInput): boolean {
  const request = buildRootTreeRequest(input)
  let written = writeRootTreeRequest(request, input.storage)
  // 诊断标记（0.20.0 冷启动偶发读不到交接数据时定位用；成功/失败都记）
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        'momo:rootTree:lastWrite',
        JSON.stringify({ at: Date.now(), ok: written, source: request.source, ids: request.wordIds.length }),
      )
    }
  } catch {
    /* ignore */
  }
  if (!written) return false
  // 冷启动兜底：写完立即回读校验（WebView 首次导航前后 sessionStorage 偶发读空），
  // 读不到就再写一次；仍读不到才报失败（避免用户看到空树页）。
  const verify = readRootTreeRequest(input.storage)
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        'momo:rootTree:lastWrite',
        JSON.stringify({ at: Date.now(), ok: written, source: request.source, ids: request.wordIds.length, verify: verify ? verify.source : null }),
      )
    }
  } catch {
    /* ignore */
  }
  if (!verify || verify.source !== request.source) {
    written = writeRootTreeRequest(request, input.storage)
    if (!written) return false
  }
  input.navigate(ROOT_TREE_PATH)
  return true
}

/** 三个入口共用的打开器工厂（入口组件只负责取词，写入/跳转统一走这里） */
export interface RootTreeOpeners {
  openToday: (wordIds: readonly string[]) => boolean
  openAll: () => boolean
  openDeckFilter: (input: { wordIds: readonly string[]; deckName?: string; deckId?: string }) => boolean
}

export function createRootTreeOpeners(options: {
  navigate: (path: string) => void
  storage?: RootTreeStorageLike | null
}): RootTreeOpeners {
  const open = (input: BuildRootTreeRequestInput) =>
    openRootTree({ ...input, navigate: options.navigate, storage: options.storage })
  return {
    openToday: (wordIds) =>
      open({ source: 'today', wordIds, title: '当日单词词根缀树', returnTo: '/' }),
    openAll: () =>
      open({ source: 'all', title: '全部英语词根缀', returnTo: '/' }),
    openDeckFilter: ({ wordIds, deckName, deckId }) =>
      open({
        source: 'deck-filter',
        wordIds,
        title: deckName ? `${deckName} · 词根缀树` : defaultRootTreeTitle('deck-filter'),
        // 返回原词库单词列表（带 deckId 才能回到同一页面；列表视图状态由 useDecksViewState 恢复）
        returnTo: deckId ? `/decks/${encodeURIComponent(deckId)}` : '/decks',
      }),
  }
}

/** 树页顶部范围说明（任务书 §T5 文案口径） */
export function rootTreeScopeLabel(source: RootTreeSource, count: number): string {
  const n = Math.max(0, Math.floor(Number(count) || 0))
  if (source === 'deck-filter') return `词库筛选结果 ${n} 词`
  if (source === 'today') return `今日单词 ${n} 词`
  return `全部英语词根缀（${n} 词）`
}
