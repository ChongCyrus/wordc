/**
 * task-340：本义 encounters 在**所有**进入注释面的路径都要记一次。
 *
 * bug：原来只在 `boardTap`（白板整屏点击）里记，其他路径（startAt:'annotation'、
 * 详情页、回炉、恢复快照）直接 tapBoard → encounters 恒 0，而点击照常 +1 → `2/0`。
 *
 * 覆盖：
 *   A. core 语义：新增 coreSenseEncountersRecorded 与词级/词根缀标志互相独立；
 *      tapBoard 不抢记本义（这正是复用 encountersRecorded 会踩的坑）
 *   B. 真实 data 层：注释面记录 encounters 后点击不再产生 clicks>encounters；
 *      同一实例不重复、新实例正常 +1
 *   C. 源码契约：任何进入路径都由 StudyPage effect 统一补记（不只 boardTap）
 */
import 'fake-indexeddb/auto'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SESSION_SETTINGS,
  coreSenseStatKey,
  createSession,
  markCoreSenseEncountersRecorded,
  shouldRecordCoreSenseEncounters,
  shouldRecordEncounters,
  shouldRecordPartEncounters,
  tapBoard,
  type SessionState,
} from '../../src/core'
import {
  createDeck,
  getCoreSenseStats,
  resetDatabase,
  recordCoreSenseClick,
  recordCoreSenseEncounters,
} from '../../src/data'

const SETTINGS = { ...DEFAULT_SESSION_SETTINGS, totalRepeats: 1, threeTapRecall: false }

function sessionWord(wordId: string) {
  return {
    wordId,
    deckId: 'core-encounter-deck',
    headword: 'panorama',
    meanings: [{ meaningId: `${wordId}#M1`, pos: 'n.', cn: '全景' }],
    phrases: [],
  }
}

function makeSession(wordId: string, now = 1_000, weighted?: Record<string, number>): SessionState {
  return createSession({
    word: sessionWord(wordId),
    settings: SETTINGS,
    ...(weighted ? { weightedTotals: weighted } : {}),
    now,
  })
}

describe('task-340 · core 语义：本义标志独立于词级/词根缀', () => {
  it('tapBoard 只置词级 encountersRecorded，不抢记本义', () => {
    const annotated = tapBoard(makeSession('w1'))
    expect(shouldRecordEncounters(annotated)).toBe(false) // 词级已记
    // 关键：这就是复用 encountersRecorded 会漏记本义的根因
    expect(shouldRecordCoreSenseEncounters(annotated)).toBe(true)
    expect(annotated.coreSenseEncountersRecorded).toBe(false)
  })

  it('三个标志互不干扰', () => {
    const base = tapBoard(makeSession('w1'))
    const marked = markCoreSenseEncountersRecorded(base)
    expect(marked.coreSenseEncountersRecorded).toBe(true)
    expect(shouldRecordCoreSenseEncounters(marked)).toBe(false)
    // 词级 / 词根缀不受影响
    expect(marked.encountersRecorded).toBe(true)
    expect(marked.partEncountersRecorded).toBe(false)
    expect(shouldRecordPartEncounters(marked)).toBe(true)

    // 反过来标记 part 也不影响本义
    const partMarked = { ...base, partEncountersRecorded: true }
    expect(shouldRecordCoreSenseEncounters(partMarked)).toBe(true)
    // 幂等
    expect(markCoreSenseEncountersRecorded(marked)).toBe(marked)
  })

  it('同一实例重建（加权记忆往返）继承标志；新实例重置', () => {
    const marked = markCoreSenseEncountersRecorded(tapBoard(makeSession('w1')))
    const rebuilt = createSession({
      word: sessionWord('w1'),
      settings: SETTINGS,
      weightedTotals: { 'w1#M1': 5 },
      coreSenseEncountersRecorded: marked.coreSenseEncountersRecorded,
      now: 1_500,
    })
    expect(rebuilt.startedAt).not.toBe(marked.startedAt)
    expect(shouldRecordCoreSenseEncounters(rebuilt)).toBe(false)

    const nextRound = createSession({ word: sessionWord('w1'), settings: SETTINGS, now: 9_000 })
    expect(nextRound.coreSenseEncountersRecorded).toBe(false)
    expect(shouldRecordCoreSenseEncounters(nextRound)).toBe(true)
  })
})

describe('task-340 · 真实 data 层：不再产生 clicks>encounters', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  async function setupWord() {
    const deck = await createDeck({
      name: 'core-encounters',
      words: [{ headword: 'panorama', meanings: [{ cn: '全景' }] }],
    })
    return { deck, wordId: `${deck.id}:panorama` }
  }

  const SENSES = [
    { index: 1, label: '本义一' },
    { index: 2, label: '本义二' },
  ]

  it('注释面补记 encounters 后，点两次显示 2/2（而不是 2/0）', async () => {
    const { wordId } = await setupWord()
    // 模拟「详情页 / startAt:'annotation'」路径：没走 boardTap，直接进注释面
    const session = tapBoard(makeSession(wordId))
    expect(shouldRecordCoreSenseEncounters(session)).toBe(true)
    await recordCoreSenseEncounters(wordId, SENSES)
    const marked = markCoreSenseEncountersRecorded(session)

    await recordCoreSenseClick(wordId, SENSES[0]!)
    await recordCoreSenseClick(wordId, SENSES[0]!)

    const stats = await getCoreSenseStats(wordId)
    const key = coreSenseStatKey(1, '本义一')
    // 用户在一次「看到」里点了两次不熟：clicks=2/encounters=1 是正常语义（比例 clamp 到 1）。
    // 修复前这里是 2/0 —— 分母为 0 才是 bug（不熟悉度分母虚增/除零）。
    expect(stats[key]).toEqual({ clicks: 2, encounters: 1 })
    expect(stats[key]!.encounters).toBeGreaterThan(0)
    expect(shouldRecordCoreSenseEncounters(marked)).toBe(false)
  })

  it('同一实例内加权记忆往返不重复 +1；新实例正常 +1', async () => {
    const { wordId } = await setupWord()
    await recordCoreSenseEncounters(wordId, SENSES)
    const marked = markCoreSenseEncountersRecorded(tapBoard(makeSession(wordId)))

    // 加权记忆重建（继承标志）→ 回注释面不再记
    const rebuilt = createSession({
      word: sessionWord(wordId),
      settings: SETTINGS,
      weightedTotals: { [`${wordId}#M1`]: 5 },
      coreSenseEncountersRecorded: marked.coreSenseEncountersRecorded,
      now: 2_000,
    })
    expect(shouldRecordCoreSenseEncounters(rebuilt)).toBe(false)
    expect((await getCoreSenseStats(wordId))[coreSenseStatKey(1, '本义一')]).toEqual({
      clicks: 0,
      encounters: 1,
    })

    // 新一次学习（回炉/下一词）：new session → 再记一次
    const nextRound = tapBoard(createSession({ word: sessionWord(wordId), settings: SETTINGS, now: 3_000 }))
    expect(shouldRecordCoreSenseEncounters(nextRound)).toBe(true)
    await recordCoreSenseEncounters(wordId, SENSES)
    expect((await getCoreSenseStats(wordId))[coreSenseStatKey(1, '本义一')]).toEqual({
      clicks: 0,
      encounters: 2,
    })
  })
})

const src = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

describe('task-340 · 源码契约：补记不局限在 boardTap', () => {
  it('StudyPage 在注释面统一补记；hook 提供实例级幂等入口', () => {
    const page = src('ui/study/StudyPage.tsx')
    const hook = src('ui/study/hooks/useStudySession.ts')
    const core = src('core/session.ts')

    // 字段与 helper
    expect(core).toContain('coreSenseEncountersRecorded: boolean')
    expect(core).toContain('export function shouldRecordCoreSenseEncounters')
    expect(core).toContain('export function markCoreSenseEncountersRecorded')
    // 注释面 effect 调统一入口（不是只在 boardTap）
    expect(page).toContain('recordCoreSenseEncounters(study.word.id)')
    expect(page).toContain('shouldRecordCoreSenseEncounters')
    // hook 内 boardTap 与 effect 共用同一实现（避免两条路径各记一次）
    expect(hook).toContain('recordCoreSenseEncountersForInstance')
    expect(hook).toContain('coreSenseEncountersInFlightRef')
    // 成功后才置标志（冷启动内容未就绪不能空手置 true）
    expect(hook).toContain('markCoreSenseEncountersRecorded(now)')
  })
})
