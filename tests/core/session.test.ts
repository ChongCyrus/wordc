import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SESSION_SETTINGS,
  advanceMemory,
  countsFromSnapshot,
  createSession,
  exitMemory,
  isMemoryComplete,
  markMeaning,
  buildCoreSenseWeightedUnits,
  memoryShowMeaning,
  memorySummaryEntries,
  memoryTotalForMeaning,
  memoryViewPhase,
  normalizeSessionSettings,
  normalizeSessionWord,
  subTapAfterTap,
  toCoreSenseSessionWord,
  openMemory,
  remainingMemoryTaps,
  sessionSnapshot,
  shouldRecordEncounters,
  shouldRecordPartEncounters,
  markPartEncountersRecorded,
  tapBoard,
  tapMemory,
} from '../../src/core'
import type { SessionSettings, SessionState, SessionWordInput } from '../../src/core'
import { mulberry32, NOW } from './helpers'

const WORD_ID = 'test-deck:embrace'

function makeWord(meanings: string[] = ['拥抱', '包含', '信奉']) {
  return {
    wordId: WORD_ID,
    deckId: 'test-deck',
    headword: 'embrace',
    phonetic: '[ɪmˈbreɪs]',
    meanings: meanings.map((cn, i) => ({
      meaningId: `${WORD_ID}#M${i + 1}`,
      pos: 'vt.',
      cn,
    })),
    phrases: [] as Array<{ en: string; cn: string }>,
  }
}

function makeSettings(overrides: Partial<SessionSettings> = {}): SessionSettings {
  // 旧行为基线：三拍回忆在专门 describe 中测试
  return { ...DEFAULT_SESSION_SETTINGS, totalRepeats: 3, mode: 'sequential', threeTapRecall: false, ...overrides }
}

function makeSession(
  settings: Partial<SessionSettings> = {},
  meanings?: string[],
  savedCounts?: Record<string, number>,
): SessionState {
  return createSession({
    word: makeWord(meanings),
    settings: makeSettings(settings),
    savedCounts,
    now: NOW,
  })
}

/** 从注释面开始跑完 w-c（sequential 满次数后调 advanceMemory；random 每次 tap 自己重选） */
function runMemory(state: SessionState, random: () => number = () => 0): SessionState {
  let s = state
  for (let guard = 0; guard < 200 && s.stage === 'memory'; guard += 1) {
    s = tapMemory(s, random)
    if (s.needsAdvance) s = advanceMemory(s, random)
  }
  return s
}

const M1 = `${WORD_ID}#M1`
const M2 = `${WORD_ID}#M2`
const M3 = `${WORD_ID}#M3`

function toAnnotation(state: SessionState): SessionState {
  const tapped = tapBoard(state)
  return tapped
}

describe('core/session · 三态流程（AC3）', () => {
  it('初始状态：白板面、无 active、未记录 encounters', () => {
    const s = makeSession()
    expect(s.stage).toBe('board')
    expect(s.activeMeaningId).toBeNull()
    expect(s.wcCounts).toEqual({ [`${WORD_ID}#M1`]: 0, [`${WORD_ID}#M2`]: 0, [`${WORD_ID}#M3`]: 0 })
    expect(s.encountersRecorded).toBe(false)
    expect(s.needsAdvance).toBe(false)
    expect(s.startedAt).toBe(NOW)
  })

  it('board --tapBoard--> annotation（且 encountersRecorded 置 true）', () => {
    const s = makeSession()
    expect(shouldRecordEncounters(s)).toBe(true)
    const a = tapBoard(s)
    expect(a.stage).toBe('annotation')
    expect(a.encountersRecorded).toBe(true)
    expect(shouldRecordEncounters(a)).toBe(false)
  })

  it('part encounters：初始未记录；tapBoard 不抢记（词级与 part 分离）', () => {
    const s = makeSession()
    expect(s.partEncountersRecorded).toBe(false)
    expect(shouldRecordPartEncounters(s)).toBe(true)
    const a = tapBoard(s)
    // tapBoard 只置词级 encountersRecorded，part 仍待注释面 effect 记录
    expect(a.encountersRecorded).toBe(true)
    expect(a.partEncountersRecorded).toBe(false)
    expect(shouldRecordPartEncounters(a)).toBe(true)
  })

  it('part encounters：标记后幂等，且与词级标志互不影响', () => {
    const a = tapBoard(makeSession())
    const marked = markPartEncountersRecorded(a)
    expect(marked.partEncountersRecorded).toBe(true)
    expect(shouldRecordPartEncounters(marked)).toBe(false)
    // 词级标志不受影响，反之亦然
    expect(marked.encountersRecorded).toBe(true)
    expect(markPartEncountersRecorded(marked)).toBe(marked)
    const fresh = makeSession()
    expect(markPartEncountersRecorded(fresh).encountersRecorded).toBe(false)
  })

  it('part encounters：同一实例重建 session（加权记忆切换）继承标志，不再重复记', () => {
    const annotated = tapBoard(makeSession())
    const marked = markPartEncountersRecorded(annotated)
    // openWeightedNow 会 createSession 重建（startedAt 变化）→ 必须显式继承
    const rebuilt = createSession({
      word: makeWord(),
      settings: makeSettings(),
      weightedTotals: { [`${WORD_ID}#M1`]: 5 },
      partEncountersRecorded: marked.partEncountersRecorded,
      now: NOW + 1_000,
    })
    expect(rebuilt.startedAt).not.toBe(marked.startedAt)
    expect(rebuilt.partEncountersRecorded).toBe(true)
    expect(shouldRecordPartEncounters(rebuilt)).toBe(false)
    // 注释面 ↔ 加权记忆 来回切换：始终不重复
    const back = exitMemory(openMemory(tapBoard(rebuilt)))
    expect(back.stage).toBe('annotation')
    expect(shouldRecordPartEncounters(back)).toBe(false)
  })

  it('part encounters：新一次学习（下一词/回炉）不继承 → 正常记一次', () => {
    const marked = markPartEncountersRecorded(tapBoard(makeSession()))
    const next = createSession({ word: makeWord(), settings: makeSettings(), now: NOW + 2_000 })
    expect(next.startedAt).not.toBe(marked.startedAt)
    expect(next.partEncountersRecorded).toBe(false)
    expect(shouldRecordPartEncounters(next)).toBe(true)
  })

  it('sequential：3 个含义 × 总次数 3 → 计数 [3,3,3]，顺序 M1→M2→M3，结束后回注释面', () => {
    let s = toAnnotation(makeSession())
    s = openMemory(s)
    expect(s.stage).toBe('memory')
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)

    const order: string[] = [s.activeMeaningId!]
    for (let guard = 0; guard < 50 && s.stage === 'memory'; guard += 1) {
      s = tapMemory(s)
      if (s.needsAdvance) {
        s = advanceMemory(s, () => 0)
        if (s.stage === 'memory' && s.activeMeaningId) order.push(s.activeMeaningId)
      }
    }
    expect(s.wcCounts).toEqual({
      [`${WORD_ID}#M1`]: 3,
      [`${WORD_ID}#M2`]: 3,
      [`${WORD_ID}#M3`]: 3,
    })
    expect(order).toEqual([`${WORD_ID}#M1`, `${WORD_ID}#M2`, `${WORD_ID}#M3`])
    expect(s.stage).toBe('annotation')
    expect(s.activeMeaningId).toBeNull()
    expect(s.wcCompletedOnce).toBe(true)
    expect(isMemoryComplete(s)).toBe(true)
    expect(remainingMemoryTaps(s)).toBe(0)
  })

  it('tapMemory 满次数后只置 needsAdvance，不自动切换（UI 200ms 动画后调 advanceMemory）', () => {
    let s = openMemory(toAnnotation(makeSession()))
    s = tapMemory(s)
    expect(s.needsAdvance).toBe(false)
    s = tapMemory(s)
    expect(s.needsAdvance).toBe(false)
    s = tapMemory(s)
    expect(s.needsAdvance).toBe(true)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(3)
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    // 未满时 advanceMemory 幂等
    let notReady = tapMemory(openMemory(toAnnotation(makeSession())))
    const same = advanceMemory(notReady, () => 0)
    expect(same).toBe(notReady)
    // 满后 advance 才切换
    const advanced = advanceMemory(s, () => 0)
    expect(advanced.activeMeaningId).toBe(`${WORD_ID}#M2`)
    expect(advanced.needsAdvance).toBe(false)
  })

  it('tapMemory 次数封顶（连点不会超过 totalRepeats）', () => {
    let s = openMemory(toAnnotation(makeSession()))
    for (let i = 0; i < 6; i += 1) s = tapMemory(s)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(3)
  })

  it('exitMemory：memory → annotation，保留 wcCounts', () => {
    let s = openMemory(toAnnotation(makeSession()))
    s = tapMemory(s)
    s = tapMemory(s)
    const exited = exitMemory(s)
    expect(exited.stage).toBe('annotation')
    expect(exited.activeMeaningId).toBeNull()
    expect(exited.wcCounts[`${WORD_ID}#M1`]).toBe(2)
    // 非 memory 阶段幂等
    expect(exitMemory(exited)).toBe(exited)
  })
})

describe('core/session · mode=random（AC3，用户原文语义 2026-11-11）', () => {
  it('每次 tap 后从未满全集随机选下一个 c（非完成时；完成时等待用户点击）', () => {
    // open: random=0.99 → unfilled[2] = M3
    let s = openMemory(toAnnotation(makeSession({ mode: 'random' })), () => 0.99)
    expect(s.stage).toBe('memory')
    expect(s.activeMeaningId).toBe(M3)
    // 前 6 拍均未完成：按原随机序列切换（含连续抽中同一个 c）
    const seqTaps = [0.0, 0.5, 0.34, 0.99, 0.0, 0.0]
    const expectedActive: Array<string | null> = [M1, M2, M2, M3, M1, M1]
    const seen: Array<string | null> = []
    for (let i = 0; i < seqTaps.length; i += 1) {
      s = tapMemory(s, () => seqTaps[i]!)
      seen.push(s.stage === 'annotation' ? null : s.activeMeaningId)
      expect(s.needsAdvance).toBe(false)
    }
    expect(seen).toEqual(expectedActive)
  })

  it('选择集合包含当前 c（不排除当前）：active=M2 时随机 idx=1 仍选 M2', () => {
    // open: 3 个未满，random=0.5 → M2
    let s = openMemory(toAnnotation(makeSession({ mode: 'random' })), () => 0.5)
    expect(s.activeMeaningId).toBe(M2)
    // tap：未满仍为 [M1,M2,M3]，random=0.34 → idx1 = M2（当前 c 未被排除）
    s = tapMemory(s, () => 0.34)
    expect(s.activeMeaningId).toBe(M2)
    expect(s.wcCounts[M2]).toBe(1)
  })

  it('一轮总点击次数 = totalRepeats × meanings.length，最终全部填满（随机收敛）', () => {
    for (const seed of [1, 7, 42, 2026]) {
      let s = openMemory(toAnnotation(makeSession({ mode: 'random' })), mulberry32(seed))
      let taps = 0
      for (let guard = 0; guard < 200 && s.stage === 'memory'; guard += 1) {
        s = tapMemory(s, mulberry32(seed + taps))
        taps += 1
      }
      expect(taps).toBe(13) // 9 次计数 + 2 次完成等待点击 + final 2 拍
      expect(s.stage).toBe('annotation')
      expect(s.wcCompletedOnce).toBe(true)
      expect(Object.values(s.wcCounts)).toEqual([3, 3, 3])
    }
  })

  it('与 sequential 对比：相同点击次数、结束状态一致', () => {
    // sequential：等待点击时由 tapMemory 内 advance
    let seqState = openMemory(toAnnotation(makeSession({ mode: 'sequential' })))
    let seqTaps = 0
    for (let guard = 0; guard < 200 && seqState.stage === 'memory'; guard += 1) {
      seqState = tapMemory(seqState, () => 0)
      seqTaps += 1
    }
    // random：等待点击时 UI 会调用 tapMemory，由 core 内部 advance；这里逐步模拟
    let rndState = openMemory(toAnnotation(makeSession({ mode: 'random' })), mulberry32(99))
    let rndTaps = 0
    for (let guard = 0; guard < 200 && rndState.stage === 'memory'; guard += 1) {
      rndState = tapMemory(rndState, mulberry32(99 + rndTaps))
      rndTaps += 1
    }
    expect(seqTaps).toBe(13) // 9 计数 + 2 次完成等待 + final 2 拍
    expect(rndTaps).toBe(13)
    expect(rndState.stage).toBe(seqState.stage)
    expect(rndState.wcCounts).toEqual(seqState.wcCounts)
    expect(rndState.wcCompletedOnce).toBe(seqState.wcCompletedOnce)
  })

  it('边界 totalRepeats=1：每个 c 点一次就填满，随机每步换 c，共 3 次点击', () => {
    let s = openMemory(toAnnotation(makeSession({ mode: 'random', totalRepeats: 1 })), () => 0.99)
    expect(s.activeMeaningId).toBe(M3)
    let taps = 0
    const actives: Array<string | null> = []
    for (let guard = 0; guard < 20 && s.stage === 'memory'; guard += 1) {
      s = tapMemory(s, () => 0)
      taps += 1
      actives.push(s.stage === 'annotation' ? null : s.activeMeaningId)
    }
    expect(taps).toBe(7) // 3 计数 + 2 次完成等待点击 + final 2 拍
    expect(actives).toEqual([M3, M1, M1, M2, M2, M2, null])
    expect(Object.values(s.wcCounts)).toEqual([1, 1, 1])
  })

  it('单含义随机模式等价 sequential：始终同一个 c，满后回注释面', () => {
    let s = openMemory(toAnnotation(makeSession({ mode: 'random' }, ['唯一释义'])), () => 0)
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    let taps = 0
    for (let guard = 0; guard < 20 && s.stage === 'memory'; guard += 1) {
      s = tapMemory(s, () => 0)
      taps += 1
      if (s.stage === 'memory') expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    }
    expect(taps).toBe(5) // 3 计数 + final 2 拍
    expect(s.stage).toBe('annotation')
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(3)
  })

  it('完成后可重开一轮（task-17 行为不回归）：随机模式同样重置计数', () => {
    let s = openMemory(toAnnotation(makeSession({ mode: 'random' })), mulberry32(5))
    s = runMemory(s, mulberry32(5))
    expect(s.stage).toBe('annotation')
    expect(Object.values(s.wcCounts)).toEqual([3, 3, 3])

    const again = openMemory(s, mulberry32(6))
    expect(again.stage).toBe('memory')
    expect(Object.values(again.wcCounts)).toEqual([0, 0, 0])
    const done = runMemory(again, mulberry32(6))
    expect(done.stage).toBe('annotation')
    expect(Object.values(done.wcCounts)).toEqual([3, 3, 3])
  })
})

describe('core/session · 总次数边界（AC3）', () => {
  it('totalRepeats=1：每次 tap 即切换，3 个含义 3 次 tap 完成', () => {
    let s = openMemory(toAnnotation(makeSession({ totalRepeats: 1 })))
    let taps = 0
    for (let guard = 0; guard < 20 && s.stage === 'memory'; guard += 1) {
      s = tapMemory(s)
      taps += 1
      if (s.needsAdvance) s = advanceMemory(s, () => 0)
    }
    expect(taps).toBe(5) // 3 计数 + final 2 拍
    expect(s.stage).toBe('annotation')
    expect(Object.values(s.wcCounts)).toEqual([1, 1, 1])
  })

  it('totalRepeats=10：3 个含义 30 次 tap 完成', () => {
    let s = openMemory(toAnnotation(makeSession({ totalRepeats: 10 })))
    let taps = 0
    for (let guard = 0; guard < 100 && s.stage === 'memory'; guard += 1) {
      s = tapMemory(s)
      taps += 1
      if (s.needsAdvance) s = advanceMemory(s, () => 0)
    }
    expect(taps).toBe(32) // 30 计数 + final 2 拍
    expect(Object.values(s.wcCounts)).toEqual([10, 10, 10])
  })

  it('totalRepeats 越界被 clamp 到 1–10', () => {
    expect(normalizeSessionSettings({ totalRepeats: 0 }).totalRepeats).toBe(1)
    expect(normalizeSessionSettings({ totalRepeats: 99 }).totalRepeats).toBe(10)
    expect(normalizeSessionSettings({ totalRepeats: 3.6 }).totalRepeats).toBe(4)
    expect(normalizeSessionSettings({ exampleCount: -3 }).exampleCount).toBe(0)
    expect(normalizeSessionSettings({ exampleCount: 9 }).exampleCount).toBe(3)
    expect(normalizeSessionSettings({ mode: 'bogus' as 'random' }).mode).toBe('sequential')
    const s = createSession({ word: makeWord(), settings: makeSettings({ totalRepeats: 50 }), now: NOW })
    expect(s.settings.totalRepeats).toBe(10)
  })

  it('只有 1 个含义：不切换，满后 finalHidden→summary→注释面', () => {
    let s = openMemory(toAnnotation(makeSession({}, ['唯一释义'])))
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    for (let i = 0; i < 3; i += 1) s = tapMemory(s)
    expect(s.needsAdvance).toBe(false)
    expect(s.finalRecall).toBe('hidden')
    s = tapMemory(s)
    expect(s.finalRecall).toBe('summary')
    s = tapMemory(s)
    expect(s.stage).toBe('annotation')
    expect(s.wcCompletedOnce).toBe(true)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(3)
  })
})

describe('core/session · 中断恢复（D15）', () => {
  it('savedCounts 恢复：已满含义不再出现，从未满的下一个继续', () => {
    const saved = { [`${WORD_ID}#M1`]: 3, [`${WORD_ID}#M2`]: 1 }
    const s = toAnnotation(makeSession({}, undefined, saved))
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(3)
    expect(s.wcCounts[`${WORD_ID}#M2`]).toBe(1)
    const m = openMemory(s)
    expect(m.activeMeaningId).toBe(`${WORD_ID}#M2`)
    expect(remainingMemoryTaps(m)).toBe(2 + 3)
    const done = runMemory(m)
    expect(done.stage).toBe('annotation')
    expect(done.wcCounts).toEqual({
      [`${WORD_ID}#M1`]: 3,
      [`${WORD_ID}#M2`]: 3,
      [`${WORD_ID}#M3`]: 3,
    })
  })

  it('savedCounts 全部已满：openMemory 重置计数、重开一轮（记忆可反复磨炼）', () => {
    const saved = { [`${WORD_ID}#M1`]: 3, [`${WORD_ID}#M2`]: 3, [`${WORD_ID}#M3`]: 3 }
    const s = toAnnotation(makeSession({}, undefined, saved))
    expect(s.wcCompletedOnce).toBe(true)
    const m = openMemory(s)
    expect(m.stage).toBe('memory')
    expect(m.activeMeaningId).toBe(`${WORD_ID}#M1`)
    expect(m.wcCounts).toEqual({ [`${WORD_ID}#M1`]: 0, [`${WORD_ID}#M2`]: 0, [`${WORD_ID}#M3`]: 0 })
    expect(m.wcCompletedOnce).toBe(true) // 只用于提示文案，不阻断操作
  })

  it('savedCounts 越界/脏值被收敛（负数→0、超过总次数→总次数）', () => {
    const saved = { [`${WORD_ID}#M1`]: -5, [`${WORD_ID}#M2`]: 99 }
    const s = makeSession({}, undefined, saved)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(0)
    expect(s.wcCounts[`${WORD_ID}#M2`]).toBe(3)
  })

  it('snapshot → countsFromSnapshot 往返', () => {
    let s = openMemory(toAnnotation(makeSession()))
    s = tapMemory(s)
    s = tapMemory(s)
    const snap = sessionSnapshot(s, NOW + 1000)
    expect(snap.wordId).toBe(WORD_ID)
    expect(snap.deckId).toBe('test-deck')
    expect(snap.stage).toBe('memory')
    expect(snap.wcCounts).toEqual(s.wcCounts)
    expect(snap.wcActiveMeaningId).toBe(s.activeMeaningId)
    expect(snap.startedAt).toBe(NOW)
    expect(snap.updatedAt).toBe(NOW + 1000)
    // 快照是拷贝：改快照不影响会话
    snap.wcCounts[`${WORD_ID}#M1`] = 99
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(2)
    expect(countsFromSnapshot(snap)[`${WORD_ID}#M2`]).toBe(0)
    expect(countsFromSnapshot(null)).toEqual({})
  })
})

describe('core/session · 动作幂等 / 边界', () => {
  it('阶段不匹配时动作原样返回', () => {
    const s = makeSession()
    expect(openMemory(s)).toBe(s) // board 不能直接进 memory
    expect(tapMemory(s)).toBe(s)
    expect(advanceMemory(s, () => 0)).toBe(s)
    expect(exitMemory(s)).toBe(s)

    const a = tapBoard(s)
    expect(tapBoard(a)).toBe(a) // 重复 tapBoard 幂等
    expect(markMeaning(a, 'nope')).toBe(a) // 不存在的含义原样返回
  })

  it('markMeaning 是纯 no-op（clicks 由 data 层持久化）', () => {
    const a = toAnnotation(makeSession())
    const same = markMeaning(a, `${WORD_ID}#M2`)
    expect(same).toBe(a)
  })

  it('空含义词：isMemoryComplete 视为 true，openMemory 不进入 memory', () => {
    const s = openMemory(toAnnotation(makeSession({}, [])))
    expect(s.stage).toBe('annotation')
    expect(isMemoryComplete(s)).toBe(true)
  })

  it('随机模式全部记满后自动回注释面并置 wcCompletedOnce（无需 advanceMemory）', () => {
    let s = openMemory(toAnnotation(makeSession({ mode: 'random', totalRepeats: 1 })), mulberry32(3))
    s = runMemory(s, mulberry32(3))
    expect(s.stage).toBe('annotation')
    expect(s.wcCompletedOnce).toBe(true)
  })
})

describe('core/session · 完整链路', () => {
  it('白板面→注释面→记忆→回到注释面：状态保留、不重复记 encounters', () => {
    let s = makeSession({ mode: 'sequential' })
    s = tapBoard(s) // UI 此时调 data.recordMeaningEncounters
    expect(s.stage).toBe('annotation')
    s = openMemory(s)
    s = runMemory(s)
    expect(s.stage).toBe('annotation')
    expect(s.wcCompletedOnce).toBe(true)
    expect(s.encountersRecorded).toBe(true)
    // 从注释面再点「记忆」：重置计数、重开一轮（可反复磨炼，不再锁死）
    const again = openMemory(s)
    expect(again.stage).toBe('memory')
    expect(again.activeMeaningId).toBe(`${WORD_ID}#M1`)
    expect(Object.values(again.wcCounts)).toEqual([0, 0, 0])
    expect(again.wcCompletedOnce).toBe(true)
  })

  it('未满时中途退出再进：次数保留（同一次会话内）', () => {
    let s = openMemory(toAnnotation(makeSession()))
    s = tapMemory(s)
    s = exitMemory(s)
    s = openMemory(s, () => 0)
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
  })
})


describe('0.3.78 · createSession 兼容 Word.meanings.id（meaningId 规范化）', () => {
  it('Word 风格 meanings（id）→ session.meanings[].meaningId === id，weightedTotals 命中', () => {
    const wordLike: SessionWordInput = {
      wordId: WORD_ID,
      deckId: 'test-deck',
      headword: 'embrace',
      meanings: [
        { id: `${WORD_ID}#M1`, pos: 'n.', cn: '拥抱' },
        { id: `${WORD_ID}#M2`, pos: 'vt.', cn: '包含' },
        { id: '', cn: '空 id 应丢弃' },
      ],
      phrases: [],
    }
    const session = createSession({
      word: wordLike,
      settings: makeSettings(),
      weightedTotals: { [`${WORD_ID}#M1`]: 5, [`${WORD_ID}#M2`]: 2 },
    })
    expect(session.word.meanings.map((m) => m.meaningId)).toEqual([`${WORD_ID}#M1`, `${WORD_ID}#M2`])
    expect(session.wcCounts).toEqual({ [`${WORD_ID}#M1`]: 0, [`${WORD_ID}#M2`]: 0 })
    expect(memoryTotalForMeaning(session, `${WORD_ID}#M1`)).toBe(5)
    expect(memoryTotalForMeaning(session, `${WORD_ID}#M2`)).toBe(2)
    const next = tapBoard(session)
    const opened = openMemory(next)
    expect(opened.activeMeaningId).toBe(`${WORD_ID}#M1`)
  })

  it('normalizeSessionWord：meaningId 优先、id 兜底、去重、phrases 裁剪', () => {
    const normalized = normalizeSessionWord({
      wordId: 'w',
      deckId: 'd',
      headword: 'h',
      meanings: [
        { meaningId: 'm1', cn: '甲' },
        { id: 'm2', pos: 'n.', cn: '乙' },
        { id: 'm1', cn: '重复' },
        { id: '', cn: '空' },
      ],
      phrases: [{ en: 'p', cn: '短语', ...( { meaningId: 'm1' } as object ) }],
    } as never)
    expect(normalized.meanings).toEqual([
      { meaningId: 'm1', cn: '甲' },
      { meaningId: 'm2', pos: 'n.', cn: '乙' },
    ])
    expect(normalized.phrases).toEqual([{ en: 'p', cn: '短语' }])
  })
})


describe('task-239 · 三拍回忆（threeTapRecall=true）', () => {
  const threeTapSettings = (overrides: Partial<SessionSettings> = {}) => makeSettings({ threeTapRecall: true, totalRepeats: 2, ...overrides })

  function opened(settings = threeTapSettings(), meanings?: string[]) {
    return openMemory(tapBoard(createSession({ word: makeWord(meanings), settings })))
  }

  it('full→hidden→verify→count+1；前两拍不计数', () => {
    let s = opened()
    expect(s.subTap).toBe('full')
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(0)
    s = tapMemory(s)
    expect(s.subTap).toBe('hidden')
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(0)
    expect(memoryShowMeaning(s)).toBe(false)
    s = tapMemory(s)
    expect(s.subTap).toBe('verify')
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(0)
    expect(memoryShowMeaning(s)).toBe(true)
    s = tapMemory(s)
    // 第 3 拍后 count+1 并立刻回到 hidden（下一次数从隐藏态开始）
    expect(s.subTap).toBe('hidden')
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    expect(memoryShowMeaning(s)).toBe(false)
    // 下一个次数只需 2 拍：hidden→verify→count+2 & hidden
    s = tapMemory(s)
    expect(s.subTap).toBe('verify')
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    s = tapMemory(s)
    expect(s.subTap).toBe('hidden')
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(2)
  })

  it('每 c 次数按三拍完成；词级完成后 finalHidden→summary→注释面', () => {
    // 1 个含义、total=1，最简洁走完 final
    let s = opened(makeSettings({ threeTapRecall: true, totalRepeats: 1 }), ['拥抱'])
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(0)
    s = tapMemory(s); s = tapMemory(s); s = tapMemory(s)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    expect(s.finalRecall).toBe('hidden')
    expect(s.stage).toBe('memory')
    expect(memoryViewPhase(s)).toBe('final-hidden')
    expect(memoryShowMeaning(s)).toBe(false)
    s = tapMemory(s)
    expect(s.finalRecall).toBe('summary')
    expect(memoryViewPhase(s)).toBe('final-summary')
    const summary = memorySummaryEntries(s)
    expect(summary).toEqual([{ meaningId: `${WORD_ID}#M1`, kind: 'meaning', pos: 'vt.', cn: '拥抱' }])
    s = tapMemory(s)
    expect(s.stage).toBe('annotation')
    expect(s.finalRecall).toBe('none')
    expect(s.wcCompletedOnce).toBe(true)
  })

  it('多 c：第3拍 count+1 后不切 c、subTap=hidden；c 完成后 needsAdvance 由 UI 切页', () => {
    let s = opened(threeTapSettings({ totalRepeats: 2 }), ['甲', '乙'])
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    s = tapMemory(s); s = tapMemory(s)
    s = tapMemory(s) // count+1 → hidden，仍在 M1
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    expect(s.needsAdvance).toBe(false)
    expect(s.subTap).toBe('hidden')
    // 第 2 次数：hidden→verify→count+2 & hidden；此时 M1 完成、还有 M2
    s = tapMemory(s)
    s = tapMemory(s)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(2)
    expect(s.subTap).toBe('hidden')
    expect(s.needsAdvance).toBe(true)
    const advanced = advanceMemory(s)
    expect(advanced.activeMeaningId).toBe(`${WORD_ID}#M2`)
    expect(advanced.subTap).toBe('full')
    expect(advanced.needsAdvance).toBe(false)
  })

  it('单 c：第3拍 count+1 后留在当前页（没有其它未完成 c）', () => {
    let s = opened(threeTapSettings({ totalRepeats: 3 }), ['唯一'])
    for (let i = 0; i < 3; i += 1) s = tapMemory(s)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    expect(s.subTap).toBe('hidden')
    expect(s.needsAdvance).toBe(false)
    expect(s.finalRecall).toBe('none')
  })

  it('random 多 c：第3拍后同样留在当前 c、subTap=hidden；c 完成后 needsAdvance', () => {
    const random = () => 0.2
    let s = openMemory(
      tapBoard(createSession({ word: makeWord(['甲', '乙']), settings: threeTapSettings({ totalRepeats: 2, mode: 'random' }) })),
      random,
    )
    const first = s.activeMeaningId
    s = tapMemory(s, random); s = tapMemory(s, random); s = tapMemory(s, random)
    expect(s.wcCounts[first!]).toBe(1)
    expect(s.activeMeaningId).toBe(first)
    expect(s.subTap).toBe('hidden')
    expect(s.needsAdvance).toBe(false)
  })

  it('多 c：第3拍计次→needsAdvance→advance 重置 subTap；最后 finalHidden', () => {
    let s = opened(threeTapSettings({ totalRepeats: 1 }), ['甲', '乙'])
    // 完成 m1（三拍）
    s = tapMemory(s); s = tapMemory(s); s = tapMemory(s)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    expect(s.subTap).toBe('hidden')
    expect(s.needsAdvance).toBe(true)
    s = advanceMemory(s)
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M2`)
    expect(s.subTap).toBe('full')
    // 完成 m2（三拍）→ finalHidden
    s = tapMemory(s); s = tapMemory(s); s = tapMemory(s)
    expect(s.wcCounts[`${WORD_ID}#M2`]).toBe(1)
    expect(s.finalRecall).toBe('hidden')
    expect(s.stage).toBe('memory')
  })

  it('random 模式三拍同样计次；完成后 finalHidden', () => {
    const random = () => 0.42
    let s = openMemory(
      tapBoard(createSession({ word: makeWord(['甲']), settings: threeTapSettings({ totalRepeats: 1, mode: 'random' }), })),
      random,
    )
    s = tapMemory(s, random); s = tapMemory(s, random); s = tapMemory(s, random)
    expect(s.finalRecall).toBe('hidden')
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
  })

  it('threeTapRecall=false：每拍 +1不变；全部完成后同样 finalHidden→summary→注释面', () => {
    let s = openMemory(
      tapBoard(createSession({ word: makeWord(['甲']), settings: makeSettings({ threeTapRecall: false, totalRepeats: 1 }) })),
    )
    s = tapMemory(s)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    expect(s.finalRecall).toBe('hidden')
    expect(s.stage).toBe('memory')
    expect(s.needsAdvance).toBe(false)
    expect(memoryViewPhase(s)).toBe('final-hidden')
    s = tapMemory(s)
    expect(s.finalRecall).toBe('summary')
    s = tapMemory(s)
    expect(s.stage).toBe('annotation')
  })

  it('open/exit 重置 subTap/finalRecall；subTapAfterTap 顺序', () => {
    let s = opened()
    s = tapMemory(s) // hidden
    expect(s.subTap).toBe('hidden')
    s = exitMemory(s)
    expect(s.subTap).toBe('full')
    expect(s.finalRecall).toBe('none')
    expect(subTapAfterTap('full')).toEqual({ subTap: 'hidden', countIncrement: false })
    expect(subTapAfterTap('hidden')).toEqual({ subTap: 'verify', countIncrement: false })
    expect(subTapAfterTap('verify')).toEqual({ subTap: 'full', countIncrement: true })
  })

  it('快照保存/恢复 subTap/finalRecall；旧快照缺省 full/none', () => {
    let s = opened()
    s = tapMemory(s) // hidden
    const snap = sessionSnapshot(s)
    expect(snap.subTap).toBe('hidden')
    const restored = createSession({
      word: makeWord(),
      settings: threeTapSettings(),
      savedSubTap: snap.subTap,
      savedFinalRecall: snap.finalRecall,
    })
    expect(restored.subTap).toBe('hidden')
    expect(restored.finalRecall).toBe('none')
    const legacy = { ...snap } as Partial<typeof snap>
    delete legacy.subTap
    delete legacy.finalRecall
    const old = createSession({ word: makeWord(), settings: threeTapSettings() })
    expect(old.subTap).toBe('full')
    expect(old.finalRecall).toBe('none')
  })

  it('summary 本义单元：kind=core-sense、label+gloss、按 units 顺序', () => {
    const built = buildCoreSenseWeightedUnits({
      base: 3,
      coreSenses: [
        { index: 1, label: '甲', gloss: '甲说明' },
        { index: 2, label: '乙' },
      ],
    })
    const pseudo = toCoreSenseSessionWord(makeWord(), built.units)
    const s = createSession({
      word: pseudo,
      settings: makeSettings({ threeTapRecall: false }),
      weightedTotals: built.totals,
    })
    const summary = memorySummaryEntries(s)
    expect(summary).toEqual([
      { meaningId: pseudo.meanings[0]!.meaningId, kind: 'core-sense', cn: '甲', label: '甲', gloss: '甲说明' },
      { meaningId: pseudo.meanings[1]!.meaningId, kind: 'core-sense', cn: '乙', label: '乙' },
    ])
  })
})

describe('task-251 · 一个 c 练完等待点击再切下一个 c', () => {
  const multi = ['甲', '乙']
  const t3 = (overrides: Partial<SessionSettings> = {}) =>
    makeSettings({ threeTapRecall: true, totalRepeats: 1, ...overrides })
  const t1 = (overrides: Partial<SessionSettings> = {}) =>
    makeSettings({ threeTapRecall: false, totalRepeats: 1, ...overrides })
  const open = (settings: SessionSettings, mode?: 'random') =>
    openMemory(
      tapBoard(createSession({ word: makeWord(multi), settings: { ...settings, ...(mode ? { mode } : {}) } })),
      () => 0,
    )

  it('true：最后第3拍 count+1 后不切 c，subTap=hidden；下一次 tap 只切页不计次', () => {
    let s = open(t3())
    s = tapMemory(s); s = tapMemory(s); s = tapMemory(s) // M1 完成
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    expect(s.needsAdvance).toBe(true)
    expect(s.subTap).toBe('hidden')
    const before = s.wcCounts[`${WORD_ID}#M1`]
    s = tapMemory(s) // 点击隐藏页 → 切到 M2，不计数
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M2`)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(before)
    expect(s.needsAdvance).toBe(false)
    expect(s.subTap).toBe('full')
  })

  it('false sequential：完成 tap 后等待；下一次 tap 切页不计次', () => {
    let s = open(t1())
    s = tapMemory(s) // M1 完成（每次+1），留在当前页
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M1`)
    expect(s.needsAdvance).toBe(true)
    s = tapMemory(s) // 点击等待页 → 切 M2
    expect(s.activeMeaningId).toBe(`${WORD_ID}#M2`)
    expect(s.wcCounts[`${WORD_ID}#M1`]).toBe(1)
    expect(s.needsAdvance).toBe(false)
  })

  it('false random：完成 tap 后等待；下一次 tap 切页不计次', () => {
    let s = open(t1(), 'random')
    const first = s.activeMeaningId!
    s = tapMemory(s, () => 0) // 当前 c 完成
    expect(s.wcCounts[first]).toBe(1)
    expect(s.activeMeaningId).toBe(first)
    expect(s.needsAdvance).toBe(true)
    s = tapMemory(s, () => 0) // 点击等待页 → 随机切另一个未完成 c
    expect(s.needsAdvance).toBe(false)
    expect(s.wcCounts[first]).toBe(1)
    expect(s.activeMeaningId).not.toBe(first)
  })

  it('true：最后一个 c 完成后 finalHidden，不是 needsAdvance', () => {
    let s = open(t3())
    s = tapMemory(s); s = tapMemory(s); s = tapMemory(s) // M1 完成 → wait
    s = tapMemory(s) // 切 M2
    s = tapMemory(s); s = tapMemory(s); s = tapMemory(s) // M2 完成 → final
    expect(s.finalRecall).toBe('hidden')
    expect(s.needsAdvance).toBe(false)
    expect(s.wcCounts).toEqual({ [`${WORD_ID}#M1`]: 1, [`${WORD_ID}#M2`]: 1 })
  })
})
