/**
 * 重试失败项后，成功数增量应等于成功重试的数量
 * （2026-12-09 用户报障：点重试后成功数只 +1，远小于重试数量）
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildGenerationTargets,
  createDeck,
  createGenerationJob,
  getDb,
  getGenerationJob,
  getGenerationJobProgress,
  prepareRetryFailedGenerationJob,
  resetDatabase,
  runGenerationJob,
  updateGenerationJob,
} from '../../src/data'
import type { LlmProvider } from '../../src/data/ai'

const config = {
  provider: 'deepseek', baseUrl: 'https://example.invalid', model: 'deepseek-chat',
  apiKey: 'k', maxCostPerRun: 0, jsonMode: true,
} as never

function okProvider() {
  return {
    id: 'deepseek',
    async chat(body: { messages: Array<{ content: string }> }) {
      const user = body.messages[1]?.content ?? ''
      const rows = JSON.parse(user.slice(user.indexOf('['))) as Array<{ wordId: string; targetKey?: string }>
      return {
        text: JSON.stringify({
          items: rows.map((r) => ({ wordId: r.wordId, targetKey: r.targetKey, rareMeaningIndexes: [] })),
        }),
        usage: { inputTokens: 1, outputTokens: 1 },
      } as never
    },
  } as never as LlmProvider
}

async function seedN(n: number) {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const deckId = (deck as { id: string }).id
  await getDb().words.bulkPut(
    Array.from({ length: n }, (_, i) => ({
      id: `w${i}`, deckId, headword: `word${i}`, headwordLower: `word${i}`,
      meanings: [{ id: `w${i}-m1`, cn: '义', pos: 'n' }],
      examples: [], phrases: [], mnemonics: [],
    })) as never,
  )
  return { deckId, wordIds: Array.from({ length: n }, (_, i) => `w${i}`) }
}

describe('重试后的成功数增量', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('5 个失败项重试成功 → 成功数应 +5', async () => {
    const { deckId, wordIds } = await seedN(10)
    const built = await buildGenerationTargets({ deckId, wordIds, kind: 'rare-meanings' } as never)
    const job = await createGenerationJob({
      kind: 'rare-meanings', source: 'test', targets: built.targets, targetTotal: built.targets.length,
    })
    // 模拟：5 个词成功（results），5 个词失败（failed）
    await updateGenerationJob(job.id, {
      results: wordIds.slice(0, 5).map((w) => ({
        wordId: w, targetKey: `rare-meanings:${w}`, kind: 'rare-meanings', at: Date.now(),
      })),
      failed: wordIds.slice(5).map((w) => ({ wordId: w, message: '欠费' })),
      cursor: 10,
      status: 'failed' as never,
    })
    const before = await getGenerationJobProgress(job.id)
    expect(before.success).toBe(5)

    // 重试
    const { targetKeys, cleared } = await prepareRetryFailedGenerationJob(job.id)
    // 2026-12-09：不再在重跑前清空失败记录（避免崩溃即丢历史）
    expect(cleared).toBe(0)
    expect(targetKeys.length).toBe(5)
    const mid = await getGenerationJobProgress(job.id)
    expect(mid.failed).toBe(5) // 重跑前失败记录仍在

    await runGenerationJob({
      jobId: job.id, config, batchSize: 5, concurrency: 2,
      retryTargetKeys: targetKeys, deps: { provider: okProvider() },
    })

    const after = await getGenerationJobProgress(job.id)
    const jobAfter = await getGenerationJob(job.id)
    console.log(`RETRY_INFO before=${before.success} after=${after.success} updated=${after.success - before.success} cursor=${jobAfter?.cursor}/10 `)
    // 关键断言：成功数应增加 5（不是 1），且失败数随之减少 5
    expect(after.success - before.success).toBe(5)
    expect(after.failed).toBe(0)
  })
})

describe('重试失败也不得丢失失败历史（数据安全）', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('重试全部失败 → 失败记录仍在（旧实现会清零）', async () => {
    const { deckId, wordIds } = await seedN(6)
    const built = await buildGenerationTargets({ deckId, wordIds, kind: 'rare-meanings' } as never)
    const job = await createGenerationJob({
      kind: 'rare-meanings', source: 'test', targets: built.targets, targetTotal: built.targets.length,
    })
    await updateGenerationJob(job.id, {
      failed: wordIds.map((w) => ({ wordId: w, message: '欠费' })),
      cursor: 6,
      status: 'failed' as never,
    })
    const { targetKeys } = await prepareRetryFailedGenerationJob(job.id)
    expect((await getGenerationJobProgress(job.id)).failed).toBe(6)

    // 模拟重试时依然全部失败（例如仍然欠费）
    const failProvider = {
      id: 'deepseek',
      async chat() {
        throw new Error('账户欠费')
      },
    } as never as LlmProvider
    await runGenerationJob({
      jobId: job.id, config, batchSize: 3, concurrency: 2,
      retryTargetKeys: targetKeys, deps: { provider: failProvider },
    })

    const after = await getGenerationJobProgress(job.id)
    console.log(`RETRY_FAIL_INFO failed=${after.failed} success=${after.success}`)
    // 失败记录必须仍在（不能因为「先清空」而丢）
    expect(after.failed).toBeGreaterThan(0)
  })
})
