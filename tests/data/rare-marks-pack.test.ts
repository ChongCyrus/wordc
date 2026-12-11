/**
 * 「不常考标记包」导入（2026-12-09 用户需求：离线生成→导入日用包）
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createDeck,
  getDb,
  importRareMarksPack,
  parseRareMarksPack,
  rareMarkStatusOf,
  resetDatabase,
} from '../../src/data'

function makePack(items: Array<{ headword: string; rareMeaningIndexes: number[] }>) {
  return {
    format: 'momo-rare-marks',
    formatVersion: 1,
    kind: 'rare-meanings',
    items,
  }
}

async function seed(words: Array<{ id: string; headword: string; meaningCount?: number }>) {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const deckId = (deck as { id: string }).id
  for (const w of words) {
    const n = w.meaningCount ?? 3
    await getDb().words.put({
      id: w.id,
      deckId,
      headword: w.headword,
      headwordLower: w.headword.toLowerCase(),
      meanings: Array.from({ length: n }, (_, i) => ({ id: `${w.id}-m${i + 1}`, cn: `义${i + 1}`, pos: 'n' })),
      examples: [],
      phrases: [],
      mnemonics: [],
    } as never)
  }
  return deckId
}

describe('解析标记包', () => {
  it('合法包可解析', () => {
    const r = parseRareMarksPack(JSON.stringify(makePack([{ headword: 'abandon', rareMeaningIndexes: [2] }])))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.pack.items[0]?.rareMeaningIndexes).toEqual([2])
  })

  it('format 不符时报错', () => {
    const r = parseRareMarksPack(JSON.stringify({ format: 'other', items: [] }))
    expect(r.ok).toBe(false)
  })

  it('非法 JSON 报错', () => {
    expect(parseRareMarksPack('not json').ok).toBe(false)
  })

  it('缺 headword 报错', () => {
    const r = parseRareMarksPack(JSON.stringify(makePack([{ headword: '', rareMeaningIndexes: [] }] as never)))
    expect(r.ok).toBe(false)
  })

  it('index 去重并排序', () => {
    const r = parseRareMarksPack(JSON.stringify(makePack([{ headword: 'a', rareMeaningIndexes: [3, 1, 3] }])))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.pack.items[0]?.rareMeaningIndexes).toEqual([1, 3])
  })
})

describe('导入标记包', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('按 headword 匹配并写入标记 + stamp 检查时间', async () => {
    const deckId = await seed([{ id: 'w1', headword: 'abandon' }])
    const report = await importRareMarksPack(makePack([{ headword: 'abandon', rareMeaningIndexes: [2, 3] }]), { deckId })
    expect(report.ok).toBe(true)
    expect(report.applied).toBe(1)
    const word = await getDb().words.get('w1')
    expect(word!.rareMeaningIds).toEqual(['w1-m2', 'w1-m3'])
    expect(word!.rareMarkCheckedAt).toBeTruthy()
    expect(rareMarkStatusOf(word!)).toBe('marked')
  })

  it('合并而非覆盖已有标记', async () => {
    const deckId = await seed([{ id: 'w2', headword: 'abandon' }])
    // 预先标记含义 1
    await getDb().words.put({ ...(await getDb().words.get('w2'))!, rareMeaningIds: ['w2-m1'] } as never)
    await importRareMarksPack(makePack([{ headword: 'abandon', rareMeaningIndexes: [3] }]), { deckId })
    const word = await getDb().words.get('w2')
    expect(new Set(word!.rareMeaningIds)).toEqual(new Set(['w2-m1', 'w2-m3']))
  })

  it('词库中不存在的词计入 skippedUnknown，不报错', async () => {
    const deckId = await seed([{ id: 'w3', headword: 'known' }])
    const report = await importRareMarksPack(
      makePack([
        { headword: 'known', rareMeaningIndexes: [1] },
        { headword: 'not-in-deck', rareMeaningIndexes: [1] },
      ]),
      { deckId },
    )
    expect(report.applied).toBe(1)
    expect(report.skippedUnknown).toBe(1)
    expect(report.ok).toBe(true)
  })

  it('index 全部越界 → skippedOutOfRange', async () => {
    const deckId = await seed([{ id: 'w4', headword: 'short', meaningCount: 2 }])
    const report = await importRareMarksPack(makePack([{ headword: 'short', rareMeaningIndexes: [9] }]), { deckId })
    expect(report.skippedOutOfRange).toBe(1)
    expect(report.applied).toBe(0)
  })

  it('部分越界时只应用合法部分', async () => {
    const deckId = await seed([{ id: 'w5', headword: 'mix', meaningCount: 2 }])
    await importRareMarksPack(makePack([{ headword: 'mix', rareMeaningIndexes: [1, 9] }]), { deckId })
    const word = await getDb().words.get('w5')
    expect(word!.rareMeaningIds).toEqual(['w5-m1'])
  })

  it('空数组也 stamp（表示「已检查，判定全常考」）', async () => {
    const deckId = await seed([{ id: 'w6', headword: 'common' }])
    await importRareMarksPack(makePack([{ headword: 'common', rareMeaningIndexes: [] }]), { deckId })
    const word = await getDb().words.get('w6')
    expect(word!.rareMarkCheckedAt).toBeTruthy()
    expect(rareMarkStatusOf(word!)).toBe('unmarked')
  })
})

describe('覆盖导入模式（v3 修「旧版误标不恢复」）', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('replace：包内出现的词先清空旧标记，再写入新标记', async () => {
    const deckId = await seed([{ id: 'w1', headword: 'abandon', meaningCount: 3 }])
    // 旧版把含义 1、2 都标了
    await getDb().words.put({
      ...(await getDb().words.get('w1'))!,
      rareMeaningIds: ['w1-m1', 'w1-m2'],
    } as never)
    // v3 认为只该标含义 3（1、2 应保留给用户记忆）
    const report = await importRareMarksPack(
      makePack([{ headword: 'abandon', rareMeaningIndexes: [3] }]),
      { deckId, mode: 'replace' },
    )
    expect(report.cleared).toBe(1) // 1 个词被清空
    const word = await getDb().words.get('w1')
    expect(word!.rareMeaningIds).toEqual(['w1-m3'])
  })

  it('merge（默认）：不删旧标记，取并集', async () => {
    const deckId = await seed([{ id: 'w2', headword: 'abandon', meaningCount: 3 }])
    await getDb().words.put({
      ...(await getDb().words.get('w2'))!,
      rareMeaningIds: ['w2-m1'],
    } as never)
    const report = await importRareMarksPack(
      makePack([{ headword: 'abandon', rareMeaningIndexes: [3] }]),
      { deckId },
    )
    expect(report.cleared).toBeUndefined()
    const word = await getDb().words.get('w2')
    expect(new Set(word!.rareMeaningIds)).toEqual(new Set(['w2-m1', 'w2-m3']))
  })

  it('replace 只清包内出现的词，不波及包外', async () => {
    const deckId = await seed([
      { id: 'a', headword: 'alpha', meaningCount: 3 },
      { id: 'b', headword: 'beta', meaningCount: 3 },
    ])
    await getDb().words.bulkPut([
      { ...(await getDb().words.get('a'))!, rareMeaningIds: ['a-m1'] },
      { ...(await getDb().words.get('b'))!, rareMeaningIds: ['b-m1'] },
    ] as never)
    await importRareMarksPack(makePack([{ headword: 'alpha', rareMeaningIndexes: [2] }]), {
      deckId,
      mode: 'replace',
    })
    expect((await getDb().words.get('a'))!.rareMeaningIds).toEqual(['a-m2'])
    // 包外词完全不动
    expect((await getDb().words.get('b'))!.rareMeaningIds).toEqual(['b-m1'])
  })
})
