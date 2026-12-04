/**
 * 需求2 集成验证（真实 data 层）：今日全部学完后 overdueLeft 必须为 0
 *
 * 复现用户场景：把今日计划里的词全部评分（reviewLogs 有记录），
 * 但这些词 dueAt 仍 <= now（当天非首次反馈不改 dueAt）。
 * 修复前：overdueLeft = dueCount = N > 0 → 首页显示「还有 N 个到期复习」
 * 修复后：overdueLeft 扣除今日已学 → 0 → done 态
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../../src/data/db'
import { getHomeStudyData, saveTodayPlan } from '../../src/data/plans.repo'
import { planIdOf } from '../../src/data/plan-core'
import { createWordState } from '../../src/core'
import { localDateKey } from '../../src/core/time'
import type { Word } from '../../src/core/types'

const DECK = 'test-deck-overdue'
const NOW = Date.now()

function makeWord(id: string): Word {
  return {
    id,
    deckId: DECK,
    headword: id,
    headwordLower: id,
    phonetic: null,
    meanings: [{ pos: 'n.' as const, cn: '测试' }],
    examples: [],
    phrases: [],
    order: 0,
    frequency: null,
    cefr: null,
    examCount: null,
    tags: [],
    difficulty: 3,
    extraTags: [],
    builtinKey: null,
    createdAt: NOW,
    updatedAt: NOW,
  } as never
}

async function reset() {
  const db = getDb()
  await db.states.clear()
  await db.reviewLogs.clear()
  await db.plans.clear()
  await db.words.where('deckId').equals(DECK).delete()
  await db.decks.delete(DECK)
}

beforeEach(async () => {
  await reset()
  const db = getDb()
  await db.decks.put({
    id: DECK,
    name: '测试词库',
    description: '',
    source: 'builtin',
    builtinKey: null,
    version: 1,
    license: null,
    isDefault: false,
    createdAt: NOW,
    updatedAt: NOW,
    wordCount: 3,
  } as never)
  for (const id of ['w1', 'w2', 'w3']) {
    await db.words.put(makeWord(id))
  }
  const settings = await db.settings.toArray()
  const deckRow = settings.find((r) => r.key === 'data.selectedDeckId')
  await db.settings.put({ key: 'data.selectedDeckId', value: DECK, updatedAt: NOW } as never)
  void deckRow
})

describe('需求2：今日全学完后 overdueLeft 应为 0', () => {
  it('3 个词今日全部复习，dueAt 仍在今天 → overdueLeft = 0', async () => {
    const db = getDb()
    const wordIds = ['w1', 'w2', 'w3']
    // 造 3 个 state：已过新词期，dueAt = 今天学习日起点（<= now，故算 due）
    for (const id of wordIds) {
      const state = createWordState({ wordId: id, deckId: DECK, now: NOW, difficulty: 3 } as never)
      await db.states.put({
        ...state,
        phase: 'review',
        dueAt: NOW - 1000, // 已到期
        firstSeenAt: NOW - 86400000,
      } as never)
    }
    // 今日计划：3 词全部评分完成
    await saveTodayPlan({
      id: planIdOf(localDateKey(NOW), DECK),
      deckId: DECK,
      date: localDateKey(NOW),
      wordIds,
      index: 3,
      ratings: wordIds.map((w, i) => ({ wordId: w, rating: 'know', reviewedAt: NOW - 100 + i })),
      sources: {},
      goals: { newBudget: 0, reviewBudget: 3 },
      completedAt: NOW - 50,
      createdAt: NOW - 1000,
      updatedAt: NOW - 50,
    } as never)
    // 今日复习日志（今日已学的判定依据）
    for (const id of wordIds) {
      await db.reviewLogs.put({
        id: `log-${id}`,
        deckId: DECK,
        wordId: id,
        rating: 'know',
        reviewedAt: NOW - 100,
        longTermUpdate: true,
        corrected: false,
      } as never)
    }

    const data = await getHomeStudyData(NOW)
    expect(data.dueCount).toBe(3) // 三个词确实都到期
    // 关键断言：全部是今日已学 → overdueLeft 必须为 0
    expect(data.overdueLeft).toBe(0)
  })
})
