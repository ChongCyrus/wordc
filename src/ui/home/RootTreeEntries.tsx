/**
 * 0.20.0/task-348：首页的两个词根缀树入口。
 *
 * - 「当日单词词根缀树」：把今日计划 wordIds 写进 sessionStorage（source='today'）后跳树页；
 *   今日计划为空时禁用，并用 title 说明原因。
 * - 「全部英语词根缀」：只写 source='all'，树页自己按内置 deck 分批拉词。
 *
 * 纯展示 + 注入 navigate/storage，便于单测（node 环境无 DOM）。
 */
import { Button } from '../components/Buttons'
import type { RootTreeStorageLike } from '../root-tree/root-tree-entry'
import { createRootTreeOpeners } from '../root-tree/root-tree-entry'
import '../root-tree/root-tree.css'

export interface RootTreeEntriesProps {
  /** 今日计划的 wordIds（空 = 禁用「当日单词」入口） */
  todayWordIds: readonly string[]
  navigate: (path: string) => void
  /** 测试注入；默认 window.sessionStorage */
  storage?: RootTreeStorageLike | null
  /** 写入失败提示（默认静默返回 false） */
  onOpenFail?: (message: string) => void
}

export const ROOT_TREE_TODAY_EMPTY_HINT = '今日计划为空：先开始学习或在首页添加今日单词，再来看词根缀树'

export function RootTreeEntries({
  todayWordIds,
  navigate,
  storage,
  onOpenFail,
}: RootTreeEntriesProps) {
  const openers = createRootTreeOpeners({ navigate, storage })
  const hasToday = todayWordIds.length > 0
  const fail = (message: string) => {
    if (onOpenFail) onOpenFail(message)
  }
  return (
    <div className="rt-entries" data-testid="home-root-tree-entries">
      <Button
        variant="soft"
        block
        disabled={!hasToday}
        title={hasToday ? '把今日计划的单词按词根缀聚合' : ROOT_TREE_TODAY_EMPTY_HINT}
        data-testid="home-root-tree-today"
        onClick={() => {
          if (!hasToday) return
          if (!openers.openToday(todayWordIds)) fail('无法保存词集，请重试')
        }}
      >
        当日单词词根缀树
      </Button>
      <Button
        variant="soft"
        block
        title="从内置词库聚合全部英语词根词缀（分批读取）"
        data-testid="home-root-tree-all"
        onClick={() => {
          if (!openers.openAll()) fail('无法保存词集，请重试')
        }}
      >
        全部英语词根缀
      </Button>
    </div>
  )
}
