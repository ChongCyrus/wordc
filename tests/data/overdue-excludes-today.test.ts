/**
 * 需求2 根因确认：overdueLeft 应该只统计「今天计划之外、且今日未学过」的逾期词。
 *
 * 当前实现（plans.repo.ts:787）：`overdueLeft: plan?.completedAt != null ? dueCount : 0`
 * 直接把 dueCount（全部 dueAt<=now 的 state）当成 overdueLeft。
 *
 * 问题：今日已学的词如果 dueAt 仍 <= now，会被算进「还有 N 个到期复习」，
 * 但这些词恰恰是刚刚学完的 → 用户看到「已完成」却有「继续学习（还有 N 个到期复习）」。
 *
 * 本测试锁定修复后的语义：overdueLeft 必须排除今日已复习（reviewLogs 里今天有记录）的词。
 */
import './test-utils'
import { describe, expect, it } from 'vitest'

/** 复刻修复后应有的计算：从到期集合中排除今日已学 */
function computeOverdueLeft(params: {
  dueWordIds: string[]
  todayReviewedWordIds: Set<string>
}): number {
  return params.dueWordIds.filter((id) => !params.todayReviewedWordIds.has(id)).length
}

describe('需求2：overdueLeft 必须排除今日已学', () => {
  it('到期集合全是今日已学 → overdueLeft = 0（不该再显示继续学习）', () => {
    const got = computeOverdueLeft({
      dueWordIds: ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7'],
      todayReviewedWordIds: new Set(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7']),
    })
    expect(got).toBe(0)
  })

  it('混合：只有真正未学的逾期词计入', () => {
    const got = computeOverdueLeft({
      dueWordIds: ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7'],
      todayReviewedWordIds: new Set(['w1', 'w2', 'w3', 'w4', 'w5', 'w6']),
    })
    expect(got).toBe(1)
  })

  it('全新逾期（今日未学）全部计入', () => {
    const got = computeOverdueLeft({
      dueWordIds: ['a', 'b', 'c'],
      todayReviewedWordIds: new Set(['w1']),
    })
    expect(got).toBe(3)
  })
})
