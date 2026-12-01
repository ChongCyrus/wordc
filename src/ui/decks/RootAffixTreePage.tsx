/**
 * 0.20.0/task-348：词根缀树页（路由 `/root-affix-tree`）。
 *
 * 三个入口把「当前词集」写进 sessionStorage 后跳到这里（见 root-tree-entry.ts）：
 * - `deck-filter`：词库详情页「当前筛选结果」的 wordIds；
 * - `today`：首页「当日单词」的今日计划 wordIds；
 * - `all`：首页「全部英语词根缀」——这里按内置 deck 分批（≤500/批）只读拉词，不一次性全拉。
 *
 * 只读：取词 + `rootEtymology` → `buildRootAffixTree`，不新增任何数据写路径。
 */
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { loadRootAffixTreeOverrides } from '../../data'
import type { RootAffixTreeOverrideMap, RootAffixTreeResult, RootAffixTreeWordInput } from '../../data'
import { PageShell } from '../components/PageShell'
import { EmptyState } from '../components/EmptyState'
import { Button } from '../components/Buttons'
import { RootTreeAiActions } from '../root-tree/RootTreeAiActions'
import { RootTreeView } from '../root-tree/RootTreeView'
import type { RootTreeMeaningMode } from '../root-tree/RootTreeView'
import { buildRootTreeForWords, filterRootTree, sortRootTree } from '../root-tree/root-tree-model'
import type { RootTreeSort } from '../root-tree/root-tree-model'
import { loadWordsForRequest } from '../root-tree/root-tree-source'
import {
  readRootTreeRequest,
  rootTreeScopeLabel,
  ROOT_TREE_KEYS,
  type RootTreeRequest,
  type RootTreeSource,
} from '../root-tree/root-tree-entry'

export interface RootAffixTreePageProps {
  /** 测试/嵌入用：直接给定词集请求（跳过 sessionStorage 读取） */
  requestOverride?: RootTreeRequest | null
  /** 测试/嵌入用：直接给定构建好的树（跳过取词） */
  treeOverride?: RootAffixTreeResult | null
}

type LoadState =
  | { status: 'idle' }
  | { status: 'loading'; loadedWords: number }
  | { status: 'ready'; tree: RootAffixTreeResult; overrides: RootAffixTreeOverrideMap; words: RootAffixTreeWordInput[] }
  | { status: 'error'; message: string }

export default function RootAffixTreePage({
  requestOverride,
  treeOverride,
}: RootAffixTreePageProps = {}) {
  const navigate = useNavigate()
  const [request, setRequest] = useState<RootTreeRequest | null>(
    requestOverride !== undefined ? requestOverride : null,
  )
  const [requestResolved, setRequestResolved] = useState(requestOverride !== undefined)
  const [state, setState] = useState<LoadState>(
    treeOverride != null
      ? { status: 'ready', tree: treeOverride, overrides: {}, words: [] }
      : // 首帧先显示「正在读取词集」，避免冷启动时闪一下「还没有可展示的词集」
        { status: 'loading', loadedWords: 0 },
  )
  // 内容 cache 可能仍在后台自愈（覆盖安装/冷启动）：树建出来为空但有词时，短暂后重试一次
  const [emptyRetry, setEmptyRetry] = useState(0)
  const [reloadKey, setReloadKey] = useState(0)
  // 冷启动兜底诊断：读不到交接请求时记录 sessionStorage 键的存在情况（只看长度，不看内容）
  const [requestDiag, setRequestDiag] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [meaningMode, setMeaningMode] = useState<RootTreeMeaningMode>('override')
  // 0.21.0：默认排序 vs 按不熟悉排名（只影响展示顺序，不改树数据）
  const [sortMode, setSortMode] = useState<RootTreeSort>('default')

  // 读 sessionStorage 交接请求（冷启动首次可能短暂读不到：短重试，避免误显示空态）
  useEffect(() => {
    if (requestOverride !== undefined) return
    let alive = true
    let attempts = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const tryRead = () => {
      if (!alive) return
      const next = readRootTreeRequest()
      if (next) {
        setRequestDiag(null)
        setRequest(next)
        setRequestResolved(true)
        return
      }
      if (attempts >= 5) {
        try {
          const parts = Object.values(ROOT_TREE_KEYS).map((key) => {
            const raw = window.sessionStorage.getItem(key)
            return `${key.replace('momo:rootTree:', '')}=${raw == null ? '空' : raw.length}`
          })
          let lastWrite = '无'
          try {
            lastWrite = window.localStorage.getItem('momo:rootTree:lastWrite') ?? '无'
          } catch {
            lastWrite = '读取失败'
          }
          setRequestDiag(`交接数据未读到（${parts.join(' / ')}；最近写入：${lastWrite}）`)
        } catch (error) {
          setRequestDiag(`sessionStorage 不可用：${error instanceof Error ? error.message : String(error)}`)
        }
        setRequest(next)
        setRequestResolved(true)
        if (!next) setState({ status: 'idle' })
        return
      }
      attempts += 1
      timer = setTimeout(tryRead, 120)
    }
    tryRead()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [requestOverride])

  // 取词 → 建树（treeOverride 时跳过）
  useEffect(() => {
    if (treeOverride != null) return
    if (!requestResolved) return
    if (!request) {
      setState({ status: 'idle' })
      return
    }
    if (request.source !== 'all' && request.wordIds.length === 0) {
      setState({ status: 'idle' })
      return
    }
    let alive = true
    setState({ status: 'loading', loadedWords: 0 })
    void (async () => {
      try {
        const words = await loadWordsForRequest(
          request,
          (loadedWords) => {
            if (alive) setState((prev) => (prev.status === 'loading' ? { ...prev, loadedWords } : prev))
          },
          () => alive,
        )
        const { overrides } = await loadRootAffixTreeOverrides().catch(() => ({
          overrides: {} as RootAffixTreeOverrideMap,
          invalid: 0,
        }))
        if (!alive) return
        const tree = buildRootTreeForWords(words, overrides)
        setState({ status: 'ready', tree, overrides, words })
      } catch (error) {
        if (!alive) return
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : '读取词集失败',
        })
      }
    })()
    return () => {
      alive = false
    }
  }, [request, requestResolved, treeOverride, reloadKey, emptyRetry])

  // 冷启动/内容 cache 自愈期间可能读到「有词但都还没 overlay」：空树时短暂重试（最多 2 次）
  useEffect(() => {
    if (state.status !== 'ready') return
    if (state.tree.groups.length > 0) return
    if (state.words.length === 0) return
    if (emptyRetry >= 2) return
    const timer = setTimeout(() => setEmptyRetry((count) => count + 1), 1_500)
    return () => clearTimeout(timer)
  }, [state, emptyRetry])

  const filtered = useMemo(() => {
    if (state.status !== 'ready') return null
    // 先按搜索过滤，再按所选排序（不熟悉排名时每组内重排，组顺序不变）
    return sortRootTree(filterRootTree(state.tree, query), sortMode)
  }, [state, query, sortMode])

  const overrideAvailable = useMemo(() => {
    if (state.status !== 'ready') return false
    return state.tree.groups.some((group) => group.nodes.some((node) => Boolean(node.override)))
  }, [state])

  // AI 操作后刷新：override 变化只需重建树（不重新取词）；补词源则需要重新取词
  const handleAiReload = (reason: 'override' | 'etymology') => {
    if (reason === 'etymology') {
      setReloadKey((key) => key + 1)
      return
    }
    setState((prev) => {
      if (prev.status !== 'ready') return prev
      void loadRootAffixTreeOverrides()
        .catch(() => ({ overrides: {} as RootAffixTreeOverrideMap, invalid: 0 }))
        .then(({ overrides }) => {
          setState({ status: 'ready', tree: buildRootTreeForWords(prev.words, overrides), overrides, words: prev.words })
        })
      return prev
    })
  }

  const backTo = request?.returnTo || '/'
  const title = request?.title || '词根缀树'
  const source: RootTreeSource = request?.source ?? 'all'
  const scopeLabel = rootTreeScopeLabel(source, state.status === 'ready' ? state.tree.stats.words : request?.wordIds.length ?? 0)

  const goEntries = () => {
    navigate(source === 'deck-filter' ? '/decks' : '/')
  }

  return (
    <PageShell title={title} backTo={backTo}>
      <div className="rt-page">
        <div className="rt-scope">
          <div className="rt-scope-main">
            <span className="rt-scope-label" data-testid="rt-scope-label">
              {scopeLabel}
            </span>
            <span className="rt-scope-sub">
              {state.status === 'ready'
                ? `${state.tree.stats.affixes} 个词根缀 · ${state.tree.stats.meanings} 条含义 · 有词源 ${state.tree.stats.wordsWithEtymology} 词`
                : state.status === 'loading'
                  ? `正在读取词集…已读取 ${state.loadedWords} 词`
                  : '按词根缀聚合展示这批词的词源分解'}
            </span>
          </div>
          {state.status === 'ready' ? (
            <RootTreeAiActions tree={state.tree} words={state.words} onReload={handleAiReload} />
          ) : null}
        </div>

        <label className="rt-search">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input
            value={query}
            placeholder="搜索词根缀 / 含义"
            aria-label="搜索词根缀"
            data-testid="rt-search-input"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button
              type="button"
              className="rt-search-clear"
              aria-label="清空搜索"
              onClick={() => setQuery('')}
            >
              清空
            </button>
          ) : null}
        </label>

        {state.status === 'loading' ? (
          <div className="mm-loading" data-testid="rt-loading">
            正在读取词集…已读取 {state.loadedWords} 词
          </div>
        ) : null}

        {state.status === 'error' ? (
          <EmptyState
            title="读取失败"
            description={state.message}
            action={
              <Button variant="primary" onClick={() => setRequest({ ...(request as RootTreeRequest) })}>
                重试
              </Button>
            }
          />
        ) : null}

        {state.status === 'idle' ? (
          <div data-testid="rt-empty">
            <EmptyState
              title="还没有可展示的词集"
              description={
                request == null
                  ? requestDiag ?? '请从首页或词库页的「词根缀树」入口进入。'
                  : '这批词里没有可用的词根词缀分解数据；换一个词集或先补充词源。'
              }
              action={
                <Button
                  variant="primary"
                  onClick={() => {
                    const next = readRootTreeRequest()
                    if (next) {
                      setRequestDiag(null)
                      setRequest(next)
                      setRequestResolved(true)
                      return
                    }
                    goEntries()
                  }}
                >
                  {request == null ? '重新读取' : source === 'deck-filter' ? '回词库' : '回首页'}
                </Button>
              }
            />
          </div>
        ) : null}

        {state.status === 'ready' && filtered && filtered.groups.length === 0 ? (
          <div data-testid="rt-empty">
            <EmptyState
              title={query.trim() ? '没有匹配的词根缀' : '这批词没有词根词缀数据'}
              description={
                query.trim()
                  ? '换个关键词试试，或清空搜索。'
                  : '词根词缀分解可能还没生成；可以在「我的 → 词根词缀」里批量生成后再来。'
              }
              action={
                query.trim() ? (
                  <Button variant="primary" onClick={() => setQuery('')}>
                    清空搜索
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : null}

        {state.status === 'ready' && filtered && filtered.groups.length > 0 ? (
          <>
            <RootTreeView
              tree={filtered}
              query={query}
              meaningMode={meaningMode}
              onToggleMeaningMode={() =>
                setMeaningMode((prev) => (prev === 'override' ? 'raw' : 'override'))
              }
              overrideAvailable={overrideAvailable}
              sort={sortMode}
              onToggleSort={() =>
                setSortMode((prev) => (prev === 'unfamiliarity' ? 'default' : 'unfamiliarity'))
              }
            />
            <div className="rt-note">
              含义按各词词源合并去重计数（×N = 出现在 N 个词里）；点分组标题折叠，点词根缀看代表词。
            </div>
          </>
        ) : null}
      </div>
    </PageShell>
  )
}
