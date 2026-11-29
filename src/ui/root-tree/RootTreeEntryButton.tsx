/**
 * 0.20.0/task-348：词库详情页「词根缀树」入口按钮（独立小组件，减少对 DeckDetailPage 的侵入）。
 *
 * 行为：按当前筛选条件（filter/search/sort/direction/dimension）分页收集 wordId
 * （与列表页同一口径）→ 写 sessionStorage（source='deck-filter'）→ 跳树页。
 *
 * 写入/跳转统一走 root-tree-entry.ts；取词走 root-tree-source.ts（只读）。
 */
import { useState } from 'react'
import { createRootTreeOpeners } from '../root-tree/root-tree-entry'
import type { RootTreeStorageLike } from '../root-tree/root-tree-entry'
import { loadDeckFilterWordIds } from '../root-tree/root-tree-source'
import type { DeckFilterQuery } from '../root-tree/root-tree-source'

export interface RootTreeEntryButtonProps {
  deckId: string
  deckName?: string
  /** 当前列表筛选条件（与列表页一致，保证「看到什么就聚合什么」） */
  query: Omit<DeckFilterQuery, 'deckId'>
  navigate: (path: string) => void
  storage?: RootTreeStorageLike | null
  onError?: (message: string) => void
  className?: string
}

export const ROOT_TREE_DECK_ENTRY_LABEL = '词根缀树'

export function RootTreeEntryButton({
  deckId,
  deckName,
  query,
  navigate,
  storage,
  onError,
  className = 'mm-btn mm-btn--sm',
}: RootTreeEntryButtonProps) {
  const [busy, setBusy] = useState(false)
  const fail = (message: string) => {
    if (onError) onError(message)
  }
  return (
    <button
      type="button"
      className={className}
      disabled={busy || !deckId}
      title="把当前筛选结果的单词按词根缀聚合"
      data-testid="deck-root-tree-entry"
      onClick={() => {
        if (!deckId || busy) return
        setBusy(true)
        void (async () => {
          try {
            const wordIds = await loadDeckFilterWordIds({ deckId, ...query })
            if (wordIds.length === 0) {
              fail('当前筛选结果为空，没有可聚合的单词')
              return
            }
            const openers = createRootTreeOpeners({ navigate, storage })
            if (!openers.openDeckFilter({ wordIds, deckId, ...(deckName ? { deckName } : {}) })) {
              fail('无法保存词集，请重试')
            }
          } catch (error) {
            fail(error instanceof Error ? error.message : '读取筛选结果失败')
          } finally {
            setBusy(false)
          }
        })()
      }}
    >
      {busy ? '读取中…' : ROOT_TREE_DECK_ENTRY_LABEL}
    </button>
  )
}
