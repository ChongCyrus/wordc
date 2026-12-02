/**
 * 0.23.0：高级筛选统一生成里选 `nc` 类型，生成成功后必须**自动写回** ncMeaningIds。
 * 用注入 provider 跑真实 runner（不联网）。
 */
import './test-utils'
import { describe, expect, it } from 'vitest'
import {
  buildGenerationTargets,
  createDeck,
  createGenerationJob,
  getDb,
  getGenerationJob,
  getNcMeaningIds,
  resetDatabase,
  runGenerationJob,
  saveDerivationMap,
} from '../../src/data'
import type { LlmProvider } from '../../src/data/ai'

const config = {
  provider: 'deepseek', baseUrl: 'https://example.invalid', model: 'deepseek-chat',
  apiKey: 'k', maxCostPerRun: 0, jsonMode: true,
} as never

function providerReturning(payload: unknown): LlmProvider & { calls: Array<{ messages: Array<{ content: string }> }> } {
  const calls: Array<{ messages: Array<{ content: string }> }> = []
  return {
    id: 'deepseek',
    calls,
    async chat(body: { messages: Array<{ content: string }> }) {
      calls.push(body)
      const user = body.messages[1]?.content ?? ''
      const rows = JSON.parse(user.slice(user.indexOf('['))) as Array<{ wordId: string; targetKey?: string }>
      const items = rows.map((row) => ({ ...(payload as object), wordId: row.wordId, targetKey: row.targetKey }))
      return {
        text: JSON.stringify({ items }),
        usage: { inputTokens: 10, outputTokens: 10 },
      }
    },
  } as never
}

async function seedOne() {
  const deck = await createDeck({
    name: 'nc-runner',
    words: [{ headword: 'detach', meanings: [{ cn: '撕下' }, { cn: '超然' }, { cn: '派遣' }] }],
  })
  const word = (await getDb().words.where('deckId').equals(deck.id).toArray())[0]!
  await saveDerivationMap(word.id, {
    rootLabel: '分开',
    text: '本义/核心义：de-（去掉）+ tach（钉）→ 去掉钉子\n- 物理 → 撕下',
  })
  return { deck, word }
}

describe('0.23.0 · 统一生成 nc 自动写回', () => {
  it('生成 nc 后 ncMeaningIds 落库（原始序号映射）', async () => {
    await resetDatabase()
    const { deck, word } = await seedOne()
    const built = await buildGenerationTargets({ kind: 'nc', wordIds: [word.id], deckId: deck.id })
    const job = await createGenerationJob({
      kind: 'nc' as never,
      source: 'advanced-filter',
      targets: built.targets as never,
      kinds: ['nc'] as never,
      config: { kinds: ['nc'] },
    })
    const provider = providerReturning({ ncMeaningIndexes: [2] })
    await runGenerationJob({
      jobId: job.id,
      config,
      batchSize: 5,
      concurrency: 1,
      deps: { provider: provider as never },
    })
    const saved = (await getGenerationJob(job.id))!
    expect(saved.status).toBe('completed')
    // 原始序号 2 → 第二个含义 id
    expect(await getNcMeaningIds(word.id)).toEqual([word.meanings[1]!.id])
    // prompt 里带上了生成元（来自引申图）
    const user = provider.calls[0]!.messages[1]!.content
    expect(user).toContain('分开')
    expect(user).toContain('去掉钉子')
  })

  it('没有引申图的词：该条失败，不写 nc', async () => {
    await resetDatabase()
    const deck = await createDeck({
      name: 'nc-no-map',
      words: [{ headword: 'zzz', meanings: [{ cn: '甲' }] }],
    })
    const word = (await getDb().words.where('deckId').equals(deck.id).toArray())[0]!
    const built = await buildGenerationTargets({ kind: 'nc', wordIds: [word.id], deckId: deck.id })
    const job = await createGenerationJob({
      kind: 'nc' as never,
      source: 'advanced-filter',
      targets: built.targets as never,
      kinds: ['nc'] as never,
      config: { kinds: ['nc'] },
    })
    await runGenerationJob({
      jobId: job.id,
      config,
      batchSize: 5,
      concurrency: 1,
      deps: { provider: providerReturning({ ncMeaningIndexes: [1] }) as never },
    })
    expect(await getNcMeaningIds(word.id)).toEqual([])
  })
})
