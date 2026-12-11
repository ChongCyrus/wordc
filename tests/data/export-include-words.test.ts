/**
 * 2026-12-11 用户需求：导出体积太大（42MB），支持更小/更直接的格式。
 * 本测试覆盖「轻量导出不含词库」这一项（另外两项：gzip、.db 直出，见 ui 测试）。
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createDeck,
  exportMigrationText,
  getDb,
  resetDatabase,
} from '../../src/data'

async function seed() {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const deckId = (deck as { id: string }).id
  await getDb().words.put({
    id: 'w1', deckId, headword: 'abandon', headwordLower: 'abandon',
    meanings: [{ id: 'w1-m1', cn: '放弃', pos: 'v' }],
    examples: [], phrases: [], mnemonics: [],
  } as never)
  await getDb().states.put({
    wordId: 'w1', deckId, phase: 'learning', stability: 1, difficulty: 1,
    reps: 1, lapses: 0, dueAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
    meaningStats: {}, coreSenseStats: {},
  } as never)
}

describe('导出是否包含词库', () => {
  beforeEach(async () => {
    await resetDatabase()
    await seed()
  })

  it('默认包含词库（旧行为不变，完整备份自包含）', async () => {
    const text = await exportMigrationText({})
    const pkg = JSON.parse(text) as { data: { words?: unknown[] } }
    expect(pkg.data.words?.length).toBeGreaterThan(0)
  })

  it('includeWords:false 时不导出词库，但学习状态仍在', async () => {
    const text = await exportMigrationText({ includeWords: false })
    const pkg = JSON.parse(text) as { data: { words?: unknown[]; states?: unknown[] }; meta?: { excluded?: string[] } }
    expect(pkg.data.words ?? []).toHaveLength(0)
    expect(pkg.data.states?.length).toBeGreaterThan(0)
  })

  it('不含词库时体积显著更小', async () => {
    const withWords = await exportMigrationText({})
    const without = await exportMigrationText({ includeWords: false })
    expect(without.length).toBeLessThan(withWords.length)
  })
})
