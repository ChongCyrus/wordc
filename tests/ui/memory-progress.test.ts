/**
 * 0.23.8：修 w-c 页顶部「X / N 个含义」一直不变。
 *
 * 根因：完成判定用了全局 settings.totalRepeats，而加权记忆/只记本义的目标次数是
 * **逐含义**的 weightedTotals（1–20），两者不一致 → 永远判不到「已完成」。
 * node 环境（无 DOM）用源码契约 + 纯函数双重守护。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_SESSION_SETTINGS,
  advanceMemory,
  createSession,
  memoryTotalForMeaning,
  openMemory,
  tapBoard,
  tapMemory,
} from '../../src/core'

const src = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime()

function sessionOf(totals: Record<string, number>, totalRepeats = 3) {
  return createSession({
    word: {
      wordId: 'deck:fall',
      deckId: 'deck',
      headword: 'fall',
      meanings: [
        { meaningId: 'fall#M1', cn: '秋天' },
        { meaningId: 'fall#M2', cn: '落下' },
      ],
      phrases: [],
    },
    settings: { ...DEFAULT_SESSION_SETTINGS, totalRepeats, threeTapRecall: false },
    weightedTotals: totals,
    now: NOW,
  })
}

describe('0.23.8 · memoryProgress 必须按逐含义目标次数判定', () => {
  it('weightedTotals=1 时：练满 1 次即算完成（旧逻辑要求 totalRepeats=3 次，永远 0/N）', () => {
    let state = sessionOf({ 'fall#M1': 1, 'fall#M2': 1 })
    expect(memoryTotalForMeaning(state, 'fall#M1')).toBe(1)
    // board → annotation → memory
    state = tapBoard(state)
    state = openMemory(state)
    // 各练 1 次（threeTapRecall=false：一次 tap 即 +1；满后被置 needsAdvance，需 advance 才切下一个 c）
    state = tapMemory(state)
    if (state.needsAdvance) state = advanceMemory(state)
    state = tapMemory(state)
    const done = state.word.meanings.filter(
      (meaning) => (state.wcCounts[meaning.meaningId] ?? 0) >= memoryTotalForMeaning(state, meaning.meaningId),
    ).length
    expect(done).toBe(2)
    // 用全局 totalRepeats 判定则仍是 0 —— 正是原 bug
    const wrong = state.word.meanings.filter(
      (meaning) => (state.wcCounts[meaning.meaningId] ?? 0) >= state.settings.totalRepeats,
    ).length
    expect(wrong).toBe(0)
  })

  it('weightedTotals 缺省时回退 totalRepeats（普通记忆不受影响）', () => {
    const state = sessionOf({}, 3)
    expect(memoryTotalForMeaning(state, 'fall#M1')).toBe(3)
  })

  it('hook 源码用 memoryTotalForMeaning（不得再用 settings.totalRepeats）', () => {
    const hook = src('ui/study/hooks/useStudySession.ts')
    const start = hook.indexOf('const memoryProgress = useMemo')
    expect(start).toBeGreaterThan(0)
    const block = hook.slice(start, start + 900)
    expect(block).toContain('memoryTotalForMeaning(session, meaning.meaningId)')
    expect(block).not.toContain('>= repeatTotal')
    expect(block).not.toContain('session.settings.totalRepeats')
  })
})

describe('0.23.8 · 「只记词根缀」顶部进度必须用卡片单元', () => {
  it('RootAffixStage 上报 {completed,total} 给父级', () => {
    const stage = src('ui/study/components/RootAffixStage.tsx')
    expect(stage).toContain('onProgress')
    expect(stage).toContain('onProgress({ completed: completedCards, total: totalCards })')
    // 每张卡按自己的 total 判满（不是全局 baseTotal 一把尺）
    expect(stage).toContain('(cardCounts[cardIndex] ?? 0) >= total')
  })

  it('StudyPage 顶部优先用 rootAffixProgress，而不是 memoryProgress', () => {
    const page = src('ui/study/StudyPage.tsx')
    expect(page).toContain('const memoryDoneCount = rootAffixProgress')
    expect(page).toContain('rootAffixProgress.completed')
    expect(page).toContain('`${memoryDoneCount} / ${memoryDoneTotal} 个含义`')
    expect(page).toContain('onProgress={setRootAffixProgress}')
    // 换词要清掉，避免旧词的进度挂在新词上
    expect(page).toContain('setRootAffixProgress(null)')
  })

  it('topProgress 用单元比例（不再直接取 memoryProgress.fraction）', () => {
    const page = src('ui/study/StudyPage.tsx')
    expect(page).toContain('memoryDoneTotal === 0')
    expect(page).toContain('Math.min(1, memoryDoneCount / memoryDoneTotal)')
  })
})
