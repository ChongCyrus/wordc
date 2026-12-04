/**
 * 需求2 复现：今日全部学完后，首页仍显示「还有 N 个到期复习」
 *
 * 用户截图：复习 311 · 新学 0 / 今日 391/391 100% / 「今日已完成 · 还有 7 个到期复习」
 *
 * 假设：这 7 个是「今天已学、但因当天非首次反馈导致 dueAt 仍是今天」的词被重复计入。
 * 本测试先用 deriveHomeState 的纯函数层面确认 overdueLeft 的语义。
 */
import './test-utils'
import { describe, expect, it } from 'vitest'
import { deriveHomeState } from '../../src/core/plan'

function plan(over: Partial<Parameters<typeof deriveHomeState>[0]['plan'] & object> = {}) {
  return {
    id: 'p1',
    deckId: 'd',
    date: '2026-12-04',
    wordIds: ['w1', 'w2', 'w3'],
    index: 3,
    ratings: [
      { wordId: 'w1', rating: 'know', reviewedAt: 1 },
      { wordId: 'w2', rating: 'know', reviewedAt: 2 },
      { wordId: 'w3', rating: 'know', reviewedAt: 3 },
    ],
    sources: {},
    goals: { newBudget: 0 },
    completedAt: 100,
    createdAt: 1,
    updatedAt: 100,
    ...over,
  } as never
}

const base = {
  hasDeck: true,
  hasLearnableWord: true,
  dueCount: 0,
  dailyGoal: 0,
  overdueLeft: 0,
} as never

describe('需求2：完成态 overdueLeft 语义', () => {
  it('overdueLeft=0 时显示 done（无「还有 N 个」）', () => {
    const state = deriveHomeState({ ...(base as object), plan: plan(), overdueLeft: 0 } as never)
    expect(state.kind).toBe('done')
  })

  it('overdueLeft>0 时进入 done-with-overdue（这就是用户看到的文案来源）', () => {
    const state = deriveHomeState({ ...(base as object), plan: plan(), overdueLeft: 7 } as never)
    expect(state.kind).toBe('done-with-overdue')
    if (state.kind === 'done-with-overdue') expect(state.overdue).toBe(7)
  })
})
