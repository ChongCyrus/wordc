/**
 * 考研频次体系（2026-12-12 用户需求）
 * 覆盖：写入/自洽/手工保护/清除、筛选、加词过滤、排序、数据包导入。
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createDeck,
  getDb,
  importExamFreqPack,
  parseExamFreqPack,
  queryAdvancedFilter,
  getTodayPlan,
  resetDatabase,
  setExamFrequency,
  sortByExamFrequencyStable,
} from '../../src/data'
import type { AdvancedFilter, FilterField, FilterOperator } from '../../src/data'

async function seed(words: Array<{ id: string; headword: string; score?: number; low?: boolean }>) {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const deckId = (deck as { id: string }).id
  for (const w of words) {
    await getDb().words.put({
      id: w.id,
      deckId,
      headword: w.headword,
      headwordLower: w.headword.toLowerCase(),
      meanings: [{ id: `${w.id}-m1`, cn: '义', pos: 'n' }],
      examples: [],
      phrases: [],
      mnemonics: [],
      ...(w.score != null ? { examFrequencyScore: w.score } : {}),
      ...(w.low != null ? { examLowFreq: w.low } : {}),
    } as never)
  }
  return deckId
}

const filterWith = (field: FilterField, op: FilterOperator, value: unknown): AdvancedFilter => ({
  match: 'and',
  groups: [{ match: 'or', conditions: [{ field, op, value } as never] }],
})

describe('写入频次', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('设置 score 时 lowFreq 自动由 <=3 推导', async () => {
    const deckId = await seed([{ id: 'w1', headword: 'abandon' }])
    void deckId
    const r = await setExamFrequency('w1', { score: 2, source: 'ai' })
    expect(r.written).toBe(true)
    const word = await getDb().words.get('w1')
    expect(word!.examFrequencyScore).toBe(2)
    expect(word!.examLowFreq).toBe(true)
    expect(word!.examFreqCheckedAt).toBeTruthy()
    expect(word!.examFreqSource).toBe('ai')
  })

  it('score>3 → lowFreq=false', async () => {
    await seed([{ id: 'w2', headword: 'b' }])
    await setExamFrequency('w2', { score: 8, source: 'import' })
    expect((await getDb().words.get('w2'))!.examLowFreq).toBe(false)
  })

  it('手工值不被 AI 覆盖（skipIfManual）', async () => {
    await seed([{ id: 'w3', headword: 'c' }])
    await setExamFrequency('w3', { score: 5, source: 'manual' })
    const r = await setExamFrequency('w3', { score: 1, source: 'ai', skipIfManual: true })
    expect(r.written).toBe(false)
    expect(r.reason).toBe('manual-protected')
    expect((await getDb().words.get('w3'))!.examFrequencyScore).toBe(5)
  })

  it('清除判定 → 四个字段全部去掉', async () => {
    await seed([{ id: 'w4', headword: 'd' }])
    await setExamFrequency('w4', { score: 6, source: 'manual' })
    await setExamFrequency('w4', { score: null, lowFreq: null, source: 'manual' })
    const word = await getDb().words.get('w4')
    expect(word!.examFrequencyScore).toBeUndefined()
    expect(word!.examLowFreq).toBeUndefined()
    expect(word!.examFreqCheckedAt).toBeUndefined()
  })

  it('非法 score 被拒绝', async () => {
    await seed([{ id: 'w5', headword: 'e' }])
    const r = await setExamFrequency('w5', { score: 99, source: 'manual' })
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('invalid-score')
  })
})

describe('高级筛选', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('按低频筛选：low 只命中低频词', async () => {
    const deckId = await seed([
      { id: 'a', headword: 'aa', score: 2, low: true },
      { id: 'b', headword: 'bb', score: 9, low: false },
      { id: 'c', headword: 'cc' }, // 未判定
    ])
    const low = await queryAdvancedFilter({ deckId, filter: filterWith('examLowFreq', 'in', ['low']) })
    expect(low.total).toBe(1)
    expect(low.words[0]?.word.id).toBe('a')
  })

  it('未判定的词被单独归为 unknown，不混入 normal', async () => {
    const deckId = await seed([
      { id: 'a', headword: 'aa', score: 2, low: true },
      { id: 'c', headword: 'cc' },
    ])
    const normal = await queryAdvancedFilter({ deckId, filter: filterWith('examLowFreq', 'in', ['normal']) })
    expect(normal.total).toBe(0)
    const unknown = await queryAdvancedFilter({ deckId, filter: filterWith('examLowFreq', 'in', ['unknown']) })
    expect(unknown.total).toBe(1)
  })

  it('按高频程度区间筛选', async () => {
    const deckId = await seed([
      { id: 'a', headword: 'aa', score: 2, low: true },
      { id: 'b', headword: 'bb', score: 7, low: false },
      { id: 'c', headword: 'cc', score: 9, low: false },
    ])
    const hi = await queryAdvancedFilter({ deckId, filter: filterWith('examFrequencyScore', 'gte', 7) })
    expect(hi.total).toBe(2)
  })
})

describe('按考频排序（稳定）', () => {
  it('高分在前；未判定排最后；同分保持原序', () => {
    const words = [
      { id: 'a', examFrequencyScore: 5 },
      { id: 'b' },
      { id: 'c', examFrequencyScore: 9 },
      { id: 'd', examFrequencyScore: 5 },
    ] as never[]
    const sorted = sortByExamFrequencyStable(words).map((w) => (w as unknown as { id: string }).id)
    expect(sorted).toEqual(['c', 'a', 'd', 'b'])
  })
})

describe('数据包导入', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  const makePack = (items: Array<{ headword: string; examFrequencyScore: number; examLowFreq?: boolean }>) => ({
    format: 'momo-exam-freq',
    formatVersion: 1,
    items,
  })

  it('解析校验：score 必须 1–10', () => {
    const bad = parseExamFreqPack(JSON.stringify(makePack([{ headword: 'a', examFrequencyScore: 11 }])))
    expect(bad.ok).toBe(false)
    const good = parseExamFreqPack(JSON.stringify(makePack([{ headword: 'a', examFrequencyScore: 5 }])))
    expect(good.ok).toBe(true)
  })

  it('format 不符报错', () => {
    expect(parseExamFreqPack(JSON.stringify({ format: 'x', items: [] })).ok).toBe(false)
  })

  it('导入按词形匹配并写入', async () => {
    const deckId = await seed([{ id: 'w1', headword: 'abandon' }])
    const parsed = parseExamFreqPack(
      JSON.stringify(makePack([{ headword: 'abandon', examFrequencyScore: 2 }])),
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const report = await importExamFreqPack(parsed.pack, { deckId })
    expect(report.applied).toBe(1)
    const word = await getDb().words.get('w1')
    expect(word!.examFrequencyScore).toBe(2)
    expect(word!.examLowFreq).toBe(true)
  })

  it('不覆盖手工判定（计入 skippedInvalid）', async () => {
    const deckId = await seed([{ id: 'w2', headword: 'beta' }])
    await setExamFrequency('w2', { score: 7, source: 'manual' })
    const parsed = parseExamFreqPack(JSON.stringify(makePack([{ headword: 'beta', examFrequencyScore: 1 }])))
    if (!parsed.ok) throw new Error('parse failed')
    const report = await importExamFreqPack(parsed.pack, { deckId })
    expect(report.skippedInvalid).toBe(1)
    expect((await getDb().words.get('w2'))!.examFrequencyScore).toBe(7)
  })

  it('词库外词计入 skippedUnknown', async () => {
    const deckId = await seed([{ id: 'w3', headword: 'gamma' }])
    const parsed = parseExamFreqPack(
      JSON.stringify(makePack([
        { headword: 'gamma', examFrequencyScore: 4 },
        { headword: 'not-in-deck', examFrequencyScore: 4 },
      ])),
    )
    if (!parsed.ok) throw new Error('parse failed')
    const report = await importExamFreqPack(parsed.pack, { deckId })
    expect(report.applied).toBe(1)
    expect(report.skippedUnknown).toBe(1)
  })
})

describe('跨词库匹配（修「导入成功但看不到」根因）', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('未指定 deckId 时，跨所有词库按词形写入', async () => {
    // 两个词库都有 inhibit
    const d1 = await createDeck({ name: '商业词表', source: 'builtin' } as never)
    const d2 = await createDeck({ name: '大纲', source: 'builtin' } as never)
    await getDb().words.bulkPut([
      {
        id: 'a:inhibit', deckId: d1.id, headword: 'inhibit', headwordLower: 'inhibit',
        meanings: [{ id: 'a:inhibit-m1', cn: '抑制', pos: 'v' }], examples: [], phrases: [], mnemonics: [],
      },
      {
        id: 'b:inhibit', deckId: d2.id, headword: 'inhibit', headwordLower: 'inhibit',
        meanings: [{ id: 'b:inhibit-m1', cn: '抑制', pos: 'v' }], examples: [], phrases: [], mnemonics: [],
      },
    ] as never)
    const parsed = parseExamFreqPack(
      JSON.stringify({
        format: 'momo-exam-freq',
        formatVersion: 1,
        items: [{ headword: 'inhibit', examFrequencyScore: 5 }],
      }),
    )
    if (!parsed.ok) throw new Error('parse')
    // 不传 deckId → 跨库
    const report = await importExamFreqPack(parsed.pack)
    expect(report.applied).toBe(2)
    const w1 = await getDb().words.get('a:inhibit')
    const w2 = await getDb().words.get('b:inhibit')
    expect(w1!.examFrequencyScore).toBe(5)
    expect(w2!.examFrequencyScore).toBe(5)
  })

  it('显式传 deckId 时仍只写该库', async () => {
    const d1 = await createDeck({ name: 'A', source: 'builtin' } as never)
    const d2 = await createDeck({ name: 'B', source: 'builtin' } as never)
    await getDb().words.bulkPut([
      { id: 'x1', deckId: d1.id, headword: 'vanish', headwordLower: 'vanish', meanings: [{ id: 'x1-m', cn: '消失', pos: 'v' }], examples: [], phrases: [], mnemonics: [] },
      { id: 'x2', deckId: d2.id, headword: 'vanish', headwordLower: 'vanish', meanings: [{ id: 'x2-m', cn: '消失', pos: 'v' }], examples: [], phrases: [], mnemonics: [] },
    ] as never)
    const parsed = parseExamFreqPack(
      JSON.stringify({ format: 'momo-exam-freq', formatVersion: 1, items: [{ headword: 'vanish', examFrequencyScore: 7 }] }),
    )
    if (!parsed.ok) throw new Error('parse')
    const report = await importExamFreqPack(parsed.pack, { deckId: d1.id })
    expect(report.applied).toBe(1)
    expect((await getDb().words.get('x1'))!.examFrequencyScore).toBe(7)
    expect((await getDb().words.get('x2'))!.examFrequencyScore).toBeUndefined()
  })
})

/**
 * 2026-12-12 真机测试发现的加词 bug（两个）：
 *  1) 手动模式（未选词）不传考研频次过滤 → 加进来的是未判定词
 *  2) 勾了「按考频排序」但手动/wordIds 路径不排序 → 顺序仍是词库顺序
 */
describe('加词：过滤与排序必须真正生效', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('sortByExamFrequency 对显式 wordIds 也生效（按分数降序）', async () => {
    const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
    const deckId = (deck as { id: string }).id
    // 三个词：分数 2 / 9 / 5，词库顺序是 low, high, mid
    await getDb().words.bulkPut([
      { id: 'a', deckId, headword: 'aaa', headwordLower: 'aaa', order: 1, meanings: [{ id: 'a-m', cn: '义', pos: 'n' }], examples: [], phrases: [], mnemonics: [], examFrequencyScore: 2, examLowFreq: true },
      { id: 'b', deckId, headword: 'bbb', headwordLower: 'bbb', order: 2, meanings: [{ id: 'b-m', cn: '义', pos: 'n' }], examples: [], phrases: [], mnemonics: [], examFrequencyScore: 9, examLowFreq: false },
      { id: 'c', deckId, headword: 'ccc', headwordLower: 'ccc', order: 3, meanings: [{ id: 'c-m', cn: '义', pos: 'n' }], examples: [], phrases: [], mnemonics: [], examFrequencyScore: 5, examLowFreq: false },
    ] as never)
    const { appendNewWordsToTodayPlan } = await import('../../src/data/plans.repo')
    const result = await appendNewWordsToTodayPlan(
      { wordIds: ['a', 'b', 'c'], mode: 'manual', sortByExamFrequency: true },
      Date.now(),
    )
    void result
    const plan = await getTodayPlan()
    // 计划里这三个词的相对顺序应为 b(9) → c(5) → a(2)
    const idx = (id: string) => plan.wordIds.indexOf(id)
    expect(idx('b')).toBeGreaterThanOrEqual(0)
    expect(idx('b')).toBeLessThan(idx('c'))
    expect(idx('c')).toBeLessThan(idx('a'))
  })
})

describe('加词过滤：排除低频 / 频次区间', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  async function seedForPick() {
    const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
    const deckId = (deck as { id: string }).id
    const mk = (id: string, hw: string, order: number, score?: number, low?: boolean) => ({
      id, deckId, headword: hw, headwordLower: hw, order,
      meanings: [{ id: `${id}-m`, cn: '义', pos: 'n' }],
      examples: [], phrases: [], mnemonics: [],
      ...(score != null ? { examFrequencyScore: score } : {}),
      ...(low != null ? { examLowFreq: low } : {}),
    })
    await getDb().words.bulkPut([
      mk('l1', 'lowone', 1, 1, true),
      mk('l2', 'lowtwo', 2, 2, true),
      mk('n1', 'normone', 3, 8, false),
      mk('n2', 'normtwo', 4, 9, false),
      mk('u1', 'unknownone', 5),
    ] as never)
    return deckId
  }

  it('excludeLowFreq 排除低频词，但保留未判定词', async () => {
    const deckId = await seedForPick()
    const { pickUnlearnedNewWords } = await import('../../src/data/plans.repo')
    const picked = await pickUnlearnedNewWords({ deckId, count: 10, mode: 'order', excludeLowFreq: true })
    const ids = picked.map((w) => w.id)
    expect(ids).not.toContain('l1')
    expect(ids).not.toContain('l2')
    expect(ids).toContain('n1')
    expect(ids).toContain('u1') // 未判定不排除
  })

  it('minScore/maxScore 只取区间内，未判定不纳入', async () => {
    const deckId = await seedForPick()
    const { pickUnlearnedNewWords } = await import('../../src/data/plans.repo')
    const picked = await pickUnlearnedNewWords({ deckId, count: 10, mode: 'order', minScore: 8, maxScore: 10 })
    const ids = picked.map((w) => w.id)
    expect(new Set(ids)).toEqual(new Set(['n1', 'n2']))
    expect(ids).not.toContain('u1')
  })
})
