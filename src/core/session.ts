/**
 * 学习流程状态机（SPEC §4，AC3 核心）—— 与 UI 解耦的纯函数。
 *
 * 三态页面（同一路由 /study 内切换，不换路由）：
 *
 *   [board 白板面] --tapBoard--> [annotation 注释面] --openMemory--> [memory w-c]
 *        ▲                            ▲  │                              │
 *        │                     exitMemory│                              │ advanceMemory
 *        │                             └── memory（全部 c 满次数）──────┘
 *        └── submitRating 后下一词（由 UI/队列控制）
 *
 * 关键规则（D12/D13/D15/D16）：
 * - 动作幂等：阶段不对时原样返回。
 * - w-c 总次数可配（memory.totalRepeats，1–10），mode=sequential/random。
 * - 随机模式（用户原文语义，2026-11-11 修正）：**每次点击后**把当前 c 计数 +1，然后立刻从
 *   「所有 计数 < total 的 c」中**均匀随机**选下一个 active（**允许选中刚才那个 c**）；
 *   不存在未满 c 时一轮结束、回注释面（wcCompletedOnce=true）。
 *   一轮总点击次数仍 = 含义数 × total（随机只会改变顺序，不会多/少）。
 * - 中断快照：wcCounts 可由 data 层持久化，再次 createSession({savedCounts}) 恢复。
 * - `tapMemory` 满次数后只置 `needsAdvance=true`，由 UI 等动画结束再调 `advanceMemory`（D16 观感）。
 */

import { clamp } from './params'
import type { SessionSnapshot } from './types'
import { WEIGHTED_MAX_MAX, WEIGHTED_MIN_MIN } from './weighted-memory'

/** 当前设置范围（SPEC §5）：越界值读时 clamp，不抛错 */
export const TOTAL_REPEATS_MIN = 1
export const TOTAL_REPEATS_MAX = 10
export const EXAMPLE_COUNT_MIN = 0
export const EXAMPLE_COUNT_MAX = 3

export interface SessionWordMeaning {
  meaningId: string
  pos?: string
  cn: string
  /** task-239：本义卡的 label/gloss（普通 c 不用） */
  label?: string
  gloss?: string
  /** true = 「只记本义」pseudo 单元，summary 显示 label+gloss */
  coreSense?: boolean
}

export interface SessionWord {
  wordId: string
  deckId: string
  headword: string
  phonetic?: string // 已按设置挑选好的展示文本
  meanings: SessionWordMeaning[]
  phrases: Array<{ en: string; cn: string }>
  /** 2026-12-12：考研频次判定（来自 Word；用于注释面展示与手动/AI 调整） */
  examLowFreq?: boolean
  examFrequencyScore?: number
  examFreqSource?: 'ai' | 'manual' | 'import'
}

/**
 * createSession 的输入形状：兼容 `Word.meanings`（字段 `id`）与已规范化（`meaningId`）。
 * 0.3.78 修复：此前直接展开 Word.meanings 导致 runtime meaningId=undefined，
 * weighted 重读时 stats/totals 全 miss（B 公式下所有 c=min）。
 */
export interface SessionWordInputMeaning {
  meaningId?: string
  id?: string
  pos?: string
  cn: string
  label?: string
  gloss?: string
  coreSense?: boolean
}

export interface SessionWordInput {
  wordId: string
  deckId: string
  headword: string
  phonetic?: string
  meanings: SessionWordInputMeaning[]
  phrases: Array<{ en: string; cn: string }>
}

/** 兼容 Word.meanings(id) 与 SessionWord.meanings(meaningId) 的读取 */
export function sessionMeaningIdOf(meaning: { meaningId?: string; id?: string }): string {
  return String(meaning.meaningId ?? meaning.id ?? '').trim()
}

/** 统一规范化为 SessionWord：meaningId = m.meaningId ?? m.id；过滤空 id、按 meaningId 去重 */
export function normalizeSessionWord(word: SessionWordInput): SessionWord {
  const seen = new Set<string>()
  const meanings: SessionWord['meanings'] = []
  for (const m of word.meanings ?? []) {
    const meaningId = sessionMeaningIdOf(m)
    if (!meaningId || seen.has(meaningId)) continue
    seen.add(meaningId)
    meanings.push({
      meaningId,
      ...(m.pos ? { pos: m.pos } : {}),
      cn: String(m.cn ?? ''),
      ...(m.label ? { label: m.label } : {}),
      ...(m.gloss ? { gloss: m.gloss } : {}),
      ...(m.coreSense ? { coreSense: true } : {}),
    })
  }
  return {
    wordId: word.wordId,
    deckId: word.deckId,
    headword: word.headword,
    ...(word.phonetic ? { phonetic: word.phonetic } : {}),
    meanings,
    phrases: (word.phrases ?? []).map((p) => ({ en: String(p.en ?? ''), cn: String(p.cn ?? '') })),
    /* 2026-12-12：把考研频次带到 session，供注释面展示与调整 */
    ...(typeof (word as { examLowFreq?: boolean }).examLowFreq === 'boolean'
      ? { examLowFreq: (word as { examLowFreq?: boolean }).examLowFreq }
      : {}),
    ...(typeof (word as { examFrequencyScore?: number }).examFrequencyScore === 'number'
      ? { examFrequencyScore: (word as { examFrequencyScore?: number }).examFrequencyScore }
      : {}),
    ...((word as { examFreqSource?: 'ai' | 'manual' | 'import' }).examFreqSource
      ? { examFreqSource: (word as { examFreqSource?: 'ai' | 'manual' | 'import' }).examFreqSource }
      : {}),
  }
}

export interface SessionSettings {
  totalRepeats: number // memory.totalRepeats，1–10，默认 3
  mode: 'sequential' | 'random'
  showPhrases: boolean
  exampleCount: number // board.exampleCount，0–3
  showPhonetic: boolean
  /** task-239：三拍回忆（默认 true）；false = 旧行为（每次点击 +1） */
  threeTapRecall?: boolean
}

/** 默认设置（与 SPEC §5 默认值一致） */
export const DEFAULT_SESSION_SETTINGS: SessionSettings = {
  totalRepeats: 3,
  mode: 'sequential',
  showPhrases: true,
  exampleCount: 2,
  showPhonetic: true,
  threeTapRecall: true,
}

export type MemorySubTap = 'full' | 'hidden' | 'verify'
export type FinalRecall = 'none' | 'hidden' | 'summary'

export interface SessionState {
  word: SessionWord
  settings: SessionSettings
  /**
   * 加权记忆：per-c 目标次数（meaningId → 1–20）。
   * 缺省 = 普通记忆（全部 c 用 settings.totalRepeats），普通行为完全不变。
   */
  weightedTotals?: Record<string, number>
  stage: 'board' | 'annotation' | 'memory'
  /** 当前 w-c 活动含义 id；非 memory 阶段为 null */
  activeMeaningId: string | null
  /** 每个含义的累计次数（含上次退出保留） */
  wcCounts: Record<string, number>
  /** w-c 页是否已完成过一轮（用于“记忆完成”提示） */
  wcCompletedOnce: boolean
  /** 是否已记录 encounters（一次会话只记一次，见 §4.6） */
  encountersRecorded: boolean
  /**
   * 是否已记录**词根/缀** encounters（同一学习实例只记一次）。
   *
   * 与 `encountersRecorded` 分开：`tapBoard` 会先把词级 encounters 置 true，而 part 统计是
   * 进入注释面后由异步 effect 记录的，两者时机不同；合成一个标志会让 part 永远记不上。
   * 重建会话（加权记忆切换/只记本义/回退浏览）时必须显式继承本标志，否则同一实例会重复 +1。
   */
  partEncountersRecorded: boolean
  /**
   * 是否已记录**本义**（coreSenseStats）encounters（同一学习实例只记一次）。
   *
   * 不能复用 `encountersRecorded`：进入注释面的多条路径（`startAt:'annotation'`、详情页、
   * 回炉、恢复快照）会直接 `tapBoard` 把词级标志置 true，但那条路径从不记录本义 encounters
   * ——复用会让本义 encounters 永远为 0，而点击照常 +1，产生 `2/0` 脏数据（task-340）。
   * 也不能复用 `partEncountersRecorded`（词根缀可能不存在，语义不同）。
   */
  coreSenseEncountersRecorded: boolean
  startedAt: number
  /** 用于 UI 判断“刚满、待切换”，由 tapMemory 返回 */
  needsAdvance: boolean
  /** task-239：三拍子状态（full→hidden→verify→count+1） */
  subTap: MemorySubTap
  /** task-239：词级收尾（hidden=只显示词+进度全满；summary=显示全部映射） */
  finalRecall: FinalRecall
}

type Random = () => number

function clampIndex(random: Random, length: number): number {
  if (length <= 0) return 0
  const raw = random()
  const idx = Math.floor((Number.isFinite(raw) ? raw : 0) * length)
  return clamp(idx, 0, length - 1)
}

function meaningsOf(state: SessionState): SessionWord['meanings'] {
  return state.word.meanings
}

function countOf(state: SessionState, meaningId: string): number {
  return state.wcCounts[meaningId] ?? 0
}

function totalOf(state: SessionState): number {
  return state.settings.totalRepeats
}

/**
 * 某 c 的目标总次数：
 * - 普通记忆：全部 c = settings.totalRepeats；
 * - 加权记忆：`weightedTotals[meaningId]`（1–20，由 `weightedMemoryTotals` 计算后传入）。
 * 缺失/非法 → 回退普通 total（不破坏普通记忆）。
 */
export function memoryTotalForMeaning(state: SessionState, meaningId: string): number {
  const raw = state.weightedTotals?.[meaningId]
  if (raw == null || !Number.isFinite(raw)) return totalOf(state)
  return Math.min(WEIGHTED_MAX_MAX, Math.max(WEIGHTED_MIN_MIN, Math.round(raw)))
}

function unfilledOf(state: SessionState): SessionWord['meanings'] {
  return meaningsOf(state).filter((m) => countOf(state, m.meaningId) < memoryTotalForMeaning(state, m.meaningId))
}

/** 规范化会话设置（越界 clamp；不抛错） */
export function normalizeSessionSettings(
  settings: Partial<SessionSettings> | undefined,
): SessionSettings {
  const s = { ...DEFAULT_SESSION_SETTINGS, ...(settings ?? {}) }
  return {
    totalRepeats: Math.round(
      clamp(
        Number.isFinite(s.totalRepeats) ? s.totalRepeats : DEFAULT_SESSION_SETTINGS.totalRepeats,
        TOTAL_REPEATS_MIN,
        TOTAL_REPEATS_MAX,
      ),
    ),
    mode: s.mode === 'random' ? 'random' : 'sequential',
    showPhrases: s.showPhrases !== false,
    exampleCount: Math.round(
      clamp(
        Number.isFinite(s.exampleCount) ? s.exampleCount : DEFAULT_SESSION_SETTINGS.exampleCount,
        EXAMPLE_COUNT_MIN,
        EXAMPLE_COUNT_MAX,
      ),
    ),
    showPhonetic: s.showPhonetic !== false,
    threeTapRecall: s.threeTapRecall !== false,
  }
}

/** 创建一次词的学习会话（默认从白板面开始；savedCounts 来自中断快照） */
export function createSession(input: {
  word: SessionWordInput
  settings: SessionSettings
  savedCounts?: Record<string, number>
  /** 加权记忆：per-c 目标次数（由 weightedMemoryTotals 计算）；缺省 = 普通记忆 */
  weightedTotals?: Record<string, number>
  /** 恢复快照中的三拍/收尾状态（旧快照缺省 full/none） */
  savedSubTap?: MemorySubTap
  savedFinalRecall?: FinalRecall
  /**
   * 同一学习实例内的会话重建（加权记忆切换 / 只记本义 / 重新读词）要继承
   * 「part encounters 已记」标志；新一次遇到（回炉/下一词）不要传。
   */
  partEncountersRecorded?: boolean
  /** 同上：本义 encounters 已记标志，同一实例重建时继承 */
  coreSenseEncountersRecorded?: boolean
  now?: number
}): SessionState {
  const settings = normalizeSessionSettings(input.settings)
  const weightedTotals =
    input.weightedTotals == null
      ? undefined
      : Object.fromEntries(
          Object.entries(input.weightedTotals).map(([id, value]) => [
            id,
            Math.min(WEIGHTED_MAX_MAX, Math.max(WEIGHTED_MIN_MIN, Math.round(Number.isFinite(value) ? value : 1))),
          ]),
        )
  const word: SessionWord = normalizeSessionWord(input.word)
  const totalFor = (meaningId: string): number => {
    const weighted = weightedTotals?.[meaningId]
    if (weighted != null && Number.isFinite(weighted)) return Math.max(WEIGHTED_MIN_MIN, weighted)
    return settings.totalRepeats
  }
  const wcCounts: Record<string, number> = {}
  for (const m of word.meanings) {
    const total = totalFor(m.meaningId)
    const saved = input.savedCounts?.[m.meaningId] ?? 0
    const safe = Number.isFinite(saved) ? Math.max(0, Math.floor(saved)) : 0
    wcCounts[m.meaningId] = Math.min(safe, total)
  }
  const wcCompletedOnce =
    word.meanings.length > 0 &&
    word.meanings.every((m) => (wcCounts[m.meaningId] ?? 0) >= totalFor(m.meaningId))
  return {
    word,
    settings,
    ...(weightedTotals ? { weightedTotals } : {}),
    stage: 'board',
    activeMeaningId: null,
    wcCounts,
    wcCompletedOnce,
    encountersRecorded: false,
    partEncountersRecorded: input.partEncountersRecorded === true,
    coreSenseEncountersRecorded: input.coreSenseEncountersRecorded === true,
    startedAt: input.now ?? Date.now(),
    needsAdvance: false,
    subTap: input.savedSubTap ?? 'full',
    finalRecall: input.savedFinalRecall ?? 'none',
  }
}

/** 是否应先记录 encounters：UI 在 `tapBoard` 前判断（true → 调 data.recordMeaningEncounters） */
export function shouldRecordEncounters(state: SessionState): boolean {
  return !state.encountersRecorded
}

/**
 * 是否应记录**词根/缀** encounters（进入注释面时由 StudyPage 判断）。
 * 与词级 `shouldRecordEncounters` 分开：`tapBoard` 已把词级标志置 true，
 * 这里只认 part 自己的标志，保证同一学习实例只 +1 一次。
 */
export function shouldRecordPartEncounters(state: SessionState): boolean {
  return !state.partEncountersRecorded
}

/** 标记词根/缀 encounters 已记录（幂等；非注释面也可调用，语义是“本实例已记”） */
export function markPartEncountersRecorded(state: SessionState): SessionState {
  if (state.partEncountersRecorded) return state
  return { ...state, partEncountersRecorded: true }
}

/**
 * 是否应记录**本义** encounters（进入注释面时由 UI 判断）。
 * 只认本义自己的标志，覆盖所有进入注释面的路径（不只 boardTap）。
 */
export function shouldRecordCoreSenseEncounters(state: SessionState): boolean {
  return !state.coreSenseEncountersRecorded
}

/** 标记本义 encounters 已记录（幂等） */
export function markCoreSenseEncountersRecorded(state: SessionState): SessionState {
  if (state.coreSenseEncountersRecorded) return state
  return { ...state, coreSenseEncountersRecorded: true }
}

/** board → annotation（整屏点击，300ms 防误触由 UI 做）；非 board 原样返回 */
export function tapBoard(state: SessionState): SessionState {
  if (state.stage !== 'board') return state
  return {
    ...state,
    stage: 'annotation',
    encountersRecorded: true,
    needsAdvance: false,
    subTap: 'full',
    finalRecall: 'none',
  }
}

/**
 * annotation → memory（选首个未满含义；random 模式随机选一个未满）。
 *
 * 记忆流程**可反复进行**（Lead 2026-11-11 用户需求，对齐“反复磨炼”）：
 * 若全部含义次数已满，则把 `wcCounts` 重置为 0 并重开一轮（而不是直接返回注释面）；
 * `wcCompletedOnce` 保留为 true，仅用于提示文案（「记忆完成（可再次点击继续）」），不再阻断操作。
 */
export function openMemory(state: SessionState, random: Random = Math.random): SessionState {
  if (state.stage !== 'annotation') return state
  let working = state
  let unfilled = unfilledOf(working)
  if (unfilled.length === 0 && working.word.meanings.length > 0) {
    // 已全部记满：重置计数、重开一轮（可反复点「记忆」）
    const wcCounts: Record<string, number> = {}
    for (const m of working.word.meanings) wcCounts[m.meaningId] = 0
    working = { ...working, wcCounts, wcCompletedOnce: true, needsAdvance: false, subTap: 'full', finalRecall: 'none' }
    unfilled = unfilledOf(working)
  }
  if (unfilled.length === 0) {
    // 没有任何含义（脏数据兜底）：留在注释面
    return { ...working, stage: 'annotation', activeMeaningId: null, needsAdvance: false, wcCompletedOnce: true }
  }
  const active =
    working.settings.mode === 'sequential'
      ? unfilled[0]!
      : unfilled[clampIndex(random, unfilled.length)]!
  return {
    ...working,
    stage: 'memory',
    activeMeaningId: active.meaningId,
    needsAdvance: false,
    subTap: 'full',
    finalRecall: 'none',
  }
}

/**
 * 点击屏幕（顶栏/词组区以外）。
 *
 * task-239 三拍回忆（默认 `threeTapRecall=true`）：
 *   full（完整）→tap→ hidden（只显示 w+次数小圈）→tap→ verify（完整核对）→tap→ count+1；
 *   第 3 拍计次后若该词全部完成 → finalHidden；再 tap → finalSummary；再 tap → 回注释面。
 *   `threeTapRecall=false` 时完全旧行为：每次 tap count+1，完成后走原 sequential/random 路径。
 */
export function tapMemory(state: SessionState, random: Random = Math.random): SessionState {
  if (state.stage !== 'memory') return state

  // 词级收尾：finalHidden → finalSummary → annotation
  if (state.finalRecall === 'hidden') {
    return { ...state, finalRecall: 'summary', needsAdvance: false, subTap: 'full' }
  }
  if (state.finalRecall === 'summary') {
    return annotationAfterMemory(state)
  }
  // task-253：当前 c 次数完成、等待用户点击再切下一个 c；这一拍只切页、不计数
  if (state.needsAdvance) {
    return advanceMemory(state, random)
  }
  if (state.activeMeaningId == null) return state

  const threeTap = state.settings.threeTapRecall !== false
  if (threeTap) {
    if (state.subTap === 'full') {
      // 第 1 拍：只显示 w + 次数小圈
      return { ...state, subTap: 'hidden', needsAdvance: false }
    }
    if (state.subTap === 'hidden') {
      // 第 2 拍：完整核对
      return { ...state, subTap: 'verify', needsAdvance: false }
    }
    // 第 3 拍：count+1，回到 full（或 finalHidden）
  }

  const id = state.activeMeaningId
  const total = memoryTotalForMeaning(state, id)
  const current = countOf(state, id)
  if (current >= total) return state
  const next = Math.min(current + 1, total)
  const wcCounts = { ...state.wcCounts, [id]: next }
  const finished = meaningsOf(state).every(
    (m) => (wcCounts[m.meaningId] ?? 0) >= memoryTotalForMeaning(state, m.meaningId),
  )

  // 全部完成（无论 threeTapRecall true/false）→ finalHidden（只显示 w + 进度全满）
  if (finished) {
    return {
      ...state,
      wcCounts,
      activeMeaningId: id,
      needsAdvance: false,
      wcCompletedOnce: true,
      subTap: 'full',
      finalRecall: 'hidden',
    }
  }

  // task-239 修正：第 3 拍 count+1 后立即回到 hidden（下一次数从隐藏态开始），不切 c
  if (threeTap) {
    return {
      ...state,
      wcCounts,
      activeMeaningId: id,
      needsAdvance: next >= total, // 当前 c 完成且还有其他 c 时由 UI 220ms 后 advance 切页
      subTap: 'hidden',
      finalRecall: 'none',
    }
  }

  if (state.settings.mode === 'random') {
    const unfilled = meaningsOf(state).filter(
      (m) => (wcCounts[m.meaningId] ?? 0) < memoryTotalForMeaning(state, m.meaningId),
    )
    if (unfilled.length === 0) {
      // legacy random：全部完成直接回注释面（理论由 finished 分支处理，兜底）
      return annotationAfterMemory({ ...state, wcCounts, subTap: 'full', finalRecall: 'none' })
    }
    // task-253：当前 c 刚好练完 → 留在当前页，等用户点击再 advance（不自动切）
    if (next >= total) {
      return {
        ...state,
        wcCounts,
        activeMeaningId: id,
        needsAdvance: true,
        subTap: 'full',
        finalRecall: 'none',
      }
    }
    const pick = unfilled[clampIndex(random, unfilled.length)]!
    return {
      ...state,
      wcCounts,
      activeMeaningId: pick.meaningId,
      needsAdvance: false,
      subTap: 'full',
      finalRecall: 'none',
    }
  }

  return {
    ...state,
    wcCounts,
    needsAdvance: next >= total,
    subTap: 'full',
    finalRecall: 'none',
  }
}

function annotationAfterMemory(state: SessionState): SessionState {
  return {
    ...state,
    stage: 'annotation',
    activeMeaningId: null,
    needsAdvance: false,
    wcCompletedOnce: true,
    subTap: 'full',
    finalRecall: 'none',
  }
}

/** needsAdvance 时切换到下一个未满 c；全部满 → 回注释面。未满时不动作（幂等） */
export function advanceMemory(state: SessionState, random: Random = Math.random): SessionState {
  if (state.stage !== 'memory' || !state.needsAdvance) return state
  const meanings = meaningsOf(state)
  const unfilled = meanings.filter((m) => countOf(state, m.meaningId) < memoryTotalForMeaning(state, m.meaningId))
  if (unfilled.length === 0) {
    // task-248：全部完成时统一进入 finalHidden（true/false 都给 final；不再是 annotation）
    return {
      ...state,
      needsAdvance: false,
      wcCompletedOnce: true,
      subTap: 'full',
      finalRecall: 'hidden',
    }
  }
  let pick: SessionWord['meanings'][number]
  if (state.settings.mode === 'sequential') {
    const len = meanings.length
    const activeIdx = state.activeMeaningId == null ? -1 : meanings.findIndex((m) => m.meaningId === state.activeMeaningId)
    const start = activeIdx < 0 ? 0 : activeIdx
    // 从当前 active 之后找第一个未满（回绕到开头）
    let found: SessionWord['meanings'][number] | undefined
    for (let k = 1; k <= len; k += 1) {
      const cand = meanings[(start + k) % len]
      if (cand && countOf(state, cand.meaningId) < memoryTotalForMeaning(state, cand.meaningId)) {
        found = cand
        break
      }
    }
    pick = found ?? unfilled[0]!
  } else {
    // random 兜底：从未满全集均匀随机（允许与当前 c 相同）
    pick = unfilled[clampIndex(random, unfilled.length)]!
  }
  return {
    ...state,
    activeMeaningId: pick.meaningId,
    needsAdvance: false,
    subTap: 'full',
    finalRecall: 'none',
  }
}

/** memory → annotation（保留 wcCounts，不回白板面）；非 memory 原样返回 */
export function exitMemory(state: SessionState): SessionState {
  if (state.stage !== 'memory') return state
  return {
    ...state,
    stage: 'annotation',
    activeMeaningId: null,
    needsAdvance: false,
    subTap: 'full',
    finalRecall: 'none',
  }
}

/**
 * 注释面点击某含义（标记不熟悉）。
 * 计数持久化由 UI 调 `data.recordMeaningClick(wordId, meaningId)` 完成；
 * core 保持纯函数，这里只做合法性校验并把状态原样返回（幂等，方便 UI 无脑调用）。
 */
export function markMeaning(state: SessionState, meaningId: string): SessionState {
  if (!meaningsOf(state).some((m) => m.meaningId === meaningId)) return state
  return state
}

/** 全部含义次数都 ≥ totalRepeats（vacuous truth：没有含义也算完成） */
export function isMemoryComplete(state: SessionState): boolean {
  return meaningsOf(state).every(
    (m) => countOf(state, m.meaningId) >= memoryTotalForMeaning(state, m.meaningId),
  )
}

/** 剩余还需点击的总次数（UI 可显示进度） */
export function remainingMemoryTaps(state: SessionState): number {
  return meaningsOf(state).reduce(
    (sum, m) =>
      sum + Math.max(0, memoryTotalForMeaning(state, m.meaningId) - countOf(state, m.meaningId)),
    0,
  )
}

/** task-239：三拍子状态 → 下一拍（生成式阶段2 可复用） */
export function subTapAfterTap(current: MemorySubTap): { subTap: MemorySubTap; countIncrement: boolean } {
  if (current === 'full') return { subTap: 'hidden', countIncrement: false }
  if (current === 'hidden') return { subTap: 'verify', countIncrement: false }
  return { subTap: 'full', countIncrement: true }
}

export type MemoryViewPhase = 'normal' | 'hidden' | 'verify' | 'final-hidden' | 'final-summary'

/** UI 渲染阶段：hidden/final-hidden 不显示释义；verify/normal 显示完整卡 */
export function memoryViewPhase(state: SessionState): MemoryViewPhase {
  // final 优先于旧模式：threeTapRecall=false 时全部完成后也要渲染 finalHidden/summary
  if (state.finalRecall === 'hidden') return 'final-hidden'
  if (state.finalRecall === 'summary') return 'final-summary'
  if (state.settings.threeTapRecall === false) return 'normal'
  if (state.subTap === 'hidden') return 'hidden'
  if (state.subTap === 'verify') return 'verify'
  return 'normal'
}

/** 当前是否应显示释义（hidden/final-hidden 时 false） */
export function memoryShowMeaning(state: SessionState): boolean {
  return memoryViewPhase(state) !== 'hidden' && memoryViewPhase(state) !== 'final-hidden'
}

export interface MemorySummaryEntry {
  meaningId: string
  kind: 'meaning' | 'core-sense'
  pos?: string
  cn: string
  label?: string
  gloss?: string
}

/** 词级 finalSummary 数据：普通/加权 c=pos+cn；只记本义=label+gloss（保持 session 顺序） */
export function memorySummaryEntries(state: SessionState): MemorySummaryEntry[] {
  return meaningsOf(state).map((meaning) => {
    if (meaning.coreSense) {
      return {
        meaningId: meaning.meaningId,
        kind: 'core-sense',
        cn: meaning.cn,
        label: meaning.label ?? meaning.cn,
        ...(meaning.gloss ? { gloss: meaning.gloss } : {}),
      }
    }
    return {
      meaningId: meaning.meaningId,
      kind: 'meaning',
      cn: meaning.cn,
      ...(meaning.pos ? { pos: meaning.pos } : {}),
    }
  })
}

/**
 * 加权记忆推进（语义别名）：与 `advanceMemory` 相同，供 UI 明确区分入口。
 * 是否加权由创建会话时传入的 `weightedTotals` 决定；普通会话调用等价于普通记忆。
 */
export function advanceWeighted(state: SessionState, random: Random = Math.random): SessionState {
  return advanceMemory(state, random)
}

/** 生成中断快照（供 data 层写 meta: session:<wordId>；D15） */
export function sessionSnapshot(state: SessionState, now: number = Date.now()): SessionSnapshot {
  return {
    wordId: state.word.wordId,
    deckId: state.word.deckId,
    wcCounts: { ...state.wcCounts },
    wcActiveMeaningId: state.activeMeaningId,
    stage: state.stage,
    subTap: state.subTap,
    finalRecall: state.finalRecall,
    startedAt: state.startedAt,
    updatedAt: now,
  }
}

/** 从快照里取出可恢复的 wcCounts（stage 不恢复：重新进入总是从白板面开始，§4.1） */
export function countsFromSnapshot(snapshot: SessionSnapshot | null | undefined): Record<string, number> {
  return snapshot?.wcCounts ? { ...snapshot.wcCounts } : {}
}
