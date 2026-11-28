/**
 * task-331：词根/缀 encounters「每个学习实例只记一次」。
 *
 * 回归用户报的 bug：从「加权记忆」返回注释面后，part encounters 又 +1（不熟悉度分母虚增）。
 *
 * 覆盖两层：
 *   A. core 语义：SessionState.partEncountersRecorded 与词级 encountersRecorded 分离、
 *      同实例重建继承、新实例重置；
 *   B. UI 判定：shouldRecordPartEncountersNow 的完整真值表 + 真实 data 层计数
 *      （annotation → 加权记忆 → annotation 只 1 次；tapBoard 后仍 1 次不回归）。
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SESSION_SETTINGS,
  createSession,
  exitMemory,
  markPartEncountersRecorded,
  openMemory,
  shouldRecordEncounters,
  shouldRecordPartEncounters,
  tapBoard,
  type SessionState,
} from '../../src/core'
import {
  createDeck,
  getDb,
  getPartStats,
  recordPartEncounters,
  resetDatabase,
  saveRootEtymology,
  updateSettings,
} from '../../src/data'
import {
  partEncounterInstanceKey,
  shouldRecordPartEncountersNow,
} from '../../src/ui/study/lib/part-encounters'

const PARTS = [
  { type: 'prefix' as const, text: 'pan-', meaning: '全部' },
  { type: 'root' as const, text: 'orama', meaning: '景象' },
]
const SETTINGS = { ...DEFAULT_SESSION_SETTINGS, totalRepeats: 1, threeTapRecall: false }

function sessionWord(wordId: string) {
  return {
    wordId,
    deckId: 'part-encounters-deck',
    headword: 'panorama',
    meanings: [
      { meaningId: `${wordId}#M1`, pos: 'n.', cn: '全景' },
      { meaningId: `${wordId}#M2`, pos: 'n.', cn: '全貌' },
    ],
    phrases: [],
  }
}

/** 模拟 StudyPage effect 的一次执行：返回 "是否应该写库" */
function gate(state: SessionState, recordedKeys: Set<string>): boolean {
  const key = partEncounterInstanceKey(state.word.wordId, state.startedAt)
  return shouldRecordPartEncountersNow({
    stage: state.stage,
    partEncountersRecorded: state.partEncountersRecorded,
    instanceKeyRecorded: recordedKeys.has(key),
  })
}

describe('task-331 · part encounters 判定真值表（纯函数）', () => {
  it('只有注释面 + 未记录 + ref 未记录 → 才记录', () => {
    const base = { instanceKeyRecorded: false, partEncountersRecorded: false }
    expect(shouldRecordPartEncountersNow({ ...base, stage: 'annotation' })).toBe(true)
    expect(shouldRecordPartEncountersNow({ ...base, stage: 'board' })).toBe(false)
    expect(shouldRecordPartEncountersNow({ ...base, stage: 'memory' })).toBe(false)
    expect(
      shouldRecordPartEncountersNow({ stage: 'annotation', partEncountersRecorded: true, instanceKeyRecorded: false }),
    ).toBe(false)
    expect(
      shouldRecordPartEncountersNow({ stage: 'annotation', partEncountersRecorded: false, instanceKeyRecorded: true }),
    ).toBe(false)
  })

  it('实例 key：同 startedAt 稳定；换实例不同；无 session 回退 wordId', () => {
    expect(partEncounterInstanceKey('w1', 100)).toBe(partEncounterInstanceKey('w1', 100))
    expect(partEncounterInstanceKey('w1', 100)).not.toBe(partEncounterInstanceKey('w1', 200))
    expect(partEncounterInstanceKey('w1', null)).toBe('w1')
    expect(partEncounterInstanceKey('w1', undefined)).toBe('w1')
  })
})

describe('task-331 · core 语义：part 标志与词级标志分离', () => {
  it('tapBoard 只置词级 encountersRecorded，part 仍待注释面记录', () => {
    const board = createSession({ word: sessionWord('w1'), settings: SETTINGS, now: 1_000 })
    expect(shouldRecordPartEncounters(board)).toBe(true)
    const annotated = tapBoard(board)
    expect(shouldRecordEncounters(annotated)).toBe(false) // 词级已记
    expect(shouldRecordPartEncounters(annotated)).toBe(true) // part 还没记
    expect(annotated.partEncountersRecorded).toBe(false)
  })

  it('标记 part encounters 幂等，且不回头改词级标志', () => {
    const annotated = tapBoard(createSession({ word: sessionWord('w1'), settings: SETTINGS, now: 1_000 }))
    const marked = markPartEncountersRecorded(annotated)
    expect(marked.partEncountersRecorded).toBe(true)
    expect(shouldRecordPartEncounters(marked)).toBe(false)
    expect(markPartEncountersRecorded(marked)).toBe(marked)

    const fresh = createSession({ word: sessionWord('w1'), settings: SETTINGS, now: 2_000 })
    const markedFresh = markPartEncountersRecorded(fresh)
    expect(markedFresh.partEncountersRecorded).toBe(true)
    expect(markedFresh.encountersRecorded).toBe(false)
  })

  it('同一实例重建（加权记忆 tapBoard→openMemory→exitMemory）后不再记录', () => {
    const annotated = tapBoard(createSession({ word: sessionWord('w1'), settings: SETTINGS, now: 1_000 }))
    const marked = markPartEncountersRecorded(annotated)
    // openWeightedNow 路径：createSession 重建并显式继承标志
    const rebuilt = createSession({
      word: sessionWord('w1'),
      settings: SETTINGS,
      weightedTotals: { 'w1#M1': 5, 'w1#M2': 2 },
      partEncountersRecorded: marked.partEncountersRecorded,
      now: 1_500,
    })
    expect(rebuilt.startedAt).not.toBe(marked.startedAt)
    expect(shouldRecordPartEncounters(rebuilt)).toBe(false)

    const back = exitMemory(openMemory(tapBoard(rebuilt)))
    expect(back.stage).toBe('annotation')
    expect(shouldRecordPartEncounters(back)).toBe(false)
  })

  it('新一次学习（回炉/下一词）不继承标志 → 正常记一次', () => {
    const marked = markPartEncountersRecorded(
      tapBoard(createSession({ word: sessionWord('w1'), settings: SETTINGS, now: 1_000 })),
    )
    const nextRound = createSession({ word: sessionWord('w1'), settings: SETTINGS, now: 9_000 })
    expect(nextRound.partEncountersRecorded).toBe(false)
    expect(shouldRecordPartEncounters(nextRound)).toBe(true)
    expect(nextRound.startedAt).not.toBe(marked.startedAt)
  })
})

describe('task-331 · 真实 data 层：实例内只 +1，新实例正常 +1', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  async function setupWord() {
    const deck = await createDeck({
      name: 'part-encounters',
      words: [{ headword: 'panorama', meanings: [{ cn: '全景' }, { cn: '全貌' }] }],
    })
    await updateSettings({ 'data.selectedDeckId': deck.id })
    const word = (await getDb().words.where('deckId').equals(deck.id).toArray())[0]!
    await saveRootEtymology(word.id, { parts: PARTS, composition: 'pan + orama' }, { source: 'manual' })
    return word
  }

  it('annotation → 加权记忆 → annotation：encounters 只 +1（不虚增分母）', async () => {
    const word = await setupWord()
    const recordedKeys = new Set<string>()
    let session = createSession({ word: sessionWord(word.id), settings: SETTINGS, now: 1_000 })
    session = tapBoard(session)
    expect(session.stage).toBe('annotation')

    // 第一次进注释面：记录
    expect(gate(session, recordedKeys)).toBe(true)
    recordedKeys.add(partEncounterInstanceKey(word.id, session.startedAt))
    await recordPartEncounters(word.id, PARTS)
    session = markPartEncountersRecorded(session)

    // 进「加权记忆」：openWeightedNow 重建 session（startedAt 变化、继承标志）
    const weighted = createSession({
      word: sessionWord(word.id),
      settings: SETTINGS,
      weightedTotals: { [`${word.id}#M1`]: 6, [`${word.id}#M2`]: 2 },
      partEncountersRecorded: session.partEncountersRecorded,
      now: 2_000,
    })
    expect(weighted.startedAt).not.toBe(session.startedAt)
    const inMemory = openMemory(tapBoard(weighted))
    expect(inMemory.stage).toBe('memory')

    // 返回注释面：不应再记
    const back = exitMemory(inMemory)
    expect(back.stage).toBe('annotation')
    expect(gate(back, recordedKeys)).toBe(false)
    // 即使 ref 被清空（模拟 StrictMode/重挂载），语义标志仍然挡住
    expect(gate(back, new Set())).toBe(false)

    const stats = await getPartStats(word.id)
    for (const key of ['prefix:pan', 'root:orama']) {
      expect(stats[key]).toEqual({ clicks: 0, encounters: 1 })
    }

    // 再来回切换两次，仍然 1 次
    const again = exitMemory(openMemory(tapBoard(back)))
    expect(gate(again, recordedKeys)).toBe(false)
    expect((await getPartStats(word.id))['prefix:pan']).toEqual({ clicks: 0, encounters: 1 })
  })

  it('tapBoard 后进入 annotation 仍记 1 次（不回归）', async () => {
    const word = await setupWord()
    const recordedKeys = new Set<string>()
    const board = createSession({ word: sessionWord(word.id), settings: SETTINGS, now: 1_000 })
    expect(gate(board, recordedKeys)).toBe(false) // 白板面不记

    const annotated = tapBoard(board)
    expect(gate(annotated, recordedKeys)).toBe(true)
    recordedKeys.add(partEncounterInstanceKey(word.id, annotated.startedAt))
    await recordPartEncounters(word.id, PARTS)
    const marked = markPartEncountersRecorded(annotated)

    expect(gate(marked, recordedKeys)).toBe(false)
    // 词级 encounters 与 part 各自独立：tapBoard 已记词级，part 仍恰好记了 1 次
    expect(marked.encountersRecorded).toBe(true)
    const stats = await getPartStats(word.id)
    expect(stats['prefix:pan']).toEqual({ clicks: 0, encounters: 1 })
    expect(stats['root:orama']).toEqual({ clicks: 0, encounters: 1 })
  })

  it('新一次学习（回炉）会再 +1 一次', async () => {
    const word = await setupWord()
    await recordPartEncounters(word.id, PARTS) // 第一次遇到
    const nextRound = createSession({ word: sessionWord(word.id), settings: SETTINGS, now: 9_000 })
    expect(nextRound.partEncountersRecorded).toBe(false)
    const recordedKeys = new Set<string>()
    const annotated = tapBoard(nextRound)
    expect(gate(annotated, recordedKeys)).toBe(true)
    await recordPartEncounters(word.id, PARTS)
    expect((await getPartStats(word.id))['prefix:pan']).toEqual({ clicks: 0, encounters: 2 })
  })
})
