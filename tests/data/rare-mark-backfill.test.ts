/**
 * rareMarkCheckedAt 一次性补写（2026-12-09 历史数据修复）
 * 判据：有 rareMeaningIds/rareCoreSenses 且 checkedAt 为空 → 补写
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { backfillRareMarkCheckedAt, createDeck, getDb, rareMarkStatusOf, resetDatabase } from '../../src/data'

async function seed(words: Array<Partial<{ id: string; rareMeaningIds: string[]; rareCoreSenses: unknown[]; rareMarkCheckedAt: number }>>) {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const deckId = (deck as { id: string }).id
  for (const w of words) {
    await getDb().words.put({
      id: w.id,
      deckId,
      headword: w.id,
      headwordLower: w.id,
      meanings: [{ id: `${w.id}-m1`, cn: '义', pos: 'n' }],
      examples: [],
      phrases: [],
      mnemonics: [],
      ...(w.rareMeaningIds ? { rareMeaningIds: w.rareMeaningIds } : {}),
      ...(w.rareCoreSenses ? { rareCoreSenses: w.rareCoreSenses } : {}),
      ...(w.rareMarkCheckedAt != null ? { rareMarkCheckedAt: w.rareMarkCheckedAt } : {}),
    } as never)
  }
}

describe('rareMarkCheckedAt 补写', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('有含义标记但缺 checkedAt → 补写', async () => {
    await seed([{ id: 'w1', rareMeaningIds: ['w1-m1'] }])
    const r = await backfillRareMarkCheckedAt({ dryRun: false })
    expect(r.ok).toBe(true)
    expect(r.applied).toBe(1)
    const word = await getDb().words.get('w1')
    expect(word!.rareMarkCheckedAt).toBeTruthy()
    expect(rareMarkStatusOf(word!)).toBe('marked')
  })

  it('有本义标记但缺 checkedAt → 补写', async () => {
    await seed([{ id: 'w2', rareMeaningIds: [], rareCoreSenses: [{ coreSenseIndex: 1, label: '义' }] }])
    const r = await backfillRareMarkCheckedAt({ dryRun: false })
    expect(r.applied).toBe(1)
    expect((await getDb().words.get('w2'))!.rareMarkCheckedAt).toBeTruthy()
  })

  it('无任何标记的词不动（保持 unchecked，符合语义）', async () => {
    await seed([{ id: 'w3' }])
    const r = await backfillRareMarkCheckedAt({ dryRun: false })
    expect(r.applied).toBe(0)
    expect((await getDb().words.get('w3'))!.rareMarkCheckedAt).toBeUndefined()
  })

  it('已有 checkedAt 的词不动（幂等）', async () => {
    await seed([{ id: 'w4', rareMeaningIds: ['w4-m1'], rareMarkCheckedAt: 123 }])
    const r = await backfillRareMarkCheckedAt({ dryRun: false })
    expect(r.applied).toBe(0)
    expect((await getDb().words.get('w4'))!.rareMarkCheckedAt).toBe(123)
  })

  it('dryRun 只报告不写入', async () => {
    await seed([{ id: 'w5', rareMeaningIds: ['w5-m1'] }])
    const r = await backfillRareMarkCheckedAt({ dryRun: true })
    expect(r.changes.length).toBe(1)
    expect(r.applied).toBe(0)
    expect((await getDb().words.get('w5'))!.rareMarkCheckedAt).toBeUndefined()
  })

  it('重复执行第二次无改动（幂等性）', async () => {
    await seed([{ id: 'w6', rareMeaningIds: ['w6-m1'] }])
    await backfillRareMarkCheckedAt({ dryRun: false })
    const second = await backfillRareMarkCheckedAt({ dryRun: false })
    expect(second.applied).toBe(0)
    expect(second.changes.length).toBe(0)
  })
})
