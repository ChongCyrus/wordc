import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { usePlanUpdatedRevision } from './usePlanUpdated'
import { deriveHomeState } from '../../core'
import { getHomeStudyData, type HomeStudyData } from '../../data'

/**
 * 首页今日任务 6 态（SPEC-v2 §6.2）：
 * data.getHomeStudyData() 给事实 → core.deriveHomeState() 派生态 → UI 文案（home-state-view）。
 * plan 变化（学习页评分/退出）会被 useLiveQuery 追踪，回首页自动刷新。
 */
export function useHomeStudy() {
  const planRevision = usePlanUpdatedRevision()
  /*
   * 2026-12-09 修复「每次进首页先闪一下旧数字（如 49 0）再刷新」：
   *
   * `useLiveQuery` 在重新订阅时会先回放**上一次的计算结果**（Dexie 的缓存），
   * 于是首帧显示的是上次会话/稍早的待复习/待新学数，随后才被新结果覆盖。
   *
   * 做法：记录本次挂载时刻 mountTick 并放进依赖，强制重新查询；
   * 只有 `data.now >= mountTick`（确实是这次挂载之后算出来的）才认为数据新鲜，
   * 否则按 loading 处理 → UI 显示占位而不是旧数字。
   */
  const [mountTick] = useState(() => Date.now())
  const rawData = useLiveQuery(() => getHomeStudyData(), [planRevision, mountTick])
  const isFresh = rawData != null && rawData.now >= mountTick
  const data = isFresh ? rawData : undefined

  const homeState = data
    ? deriveHomeState({
        plan: data.plan as unknown as Parameters<typeof deriveHomeState>[0]['plan'],
        dueCount: data.dueCount,
        dailyGoal: data.dailyGoal,
        hasDeck: data.hasDeck,
        hasLearnableWord: data.hasLearnableWord,
        overdueLeft: data.overdueLeft,
      })
    : null

  return {
    data: (data ?? null) as HomeStudyData | null,
    homeState,
    loading: data === undefined,
  }
}
