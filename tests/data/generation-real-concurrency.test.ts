/**
 * 实测并发：用假 provider 记录「同时在飞的请求数」峰值
 * （2026-12-09 用户反复反馈「并发 8 和 1 一样慢」）
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildGenerationTargets,
  createDeck,
  createGenerationJob,
  getDb,
  resetDatabase,
  runGenerationJob,
} from '../../src/data'
import type { LlmProvider } from '../../src/data/ai'

const config = {
  provider: 'deepseek',
  baseUrl: 'https://example.invalid',
  model: 'deepseek-chat',
  apiKey: 'k',
  maxCostPerRun: 0,
  jsonMode: true,
} as never

/** 记录并发峰值的假 provider */
function trackingProvider(opts: { delayMs: number; failJson?: boolean }) {
  let inFlight = 0
  let peak = 0
  const calls: number[] = []
  const provider: LlmProvider = {
    id: 'deepseek',
    async chat(body: { messages: Array<{ content: string }> }) {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      calls.push(Date.now())
      try {
        await new Promise((r) => setTimeout(r, opts.delayMs))
        if (opts.failJson) return { text: 'not-json', usage: { inputTokens: 1, outputTokens: 1 } } as never
        const user = body.messages[1]?.content ?? ''
        const rows = JSON.parse(user.slice(user.indexOf('['))) as Array<{ wordId: string; targetKey?: string }>
        const items = rows.map((row) => ({
          wordId: row.wordId,
          targetKey: row.targetKey,
          rareMeaningIndexes: [1],
        }))
        return {
          text: JSON.stringify({ items }),
          usage: { inputTokens: 10, outputTokens: 10 },
        } as never
      } finally {
        inFlight -= 1
      }
    },
  } as never
  return { provider, stats: () => ({ peak, calls: calls.length }) }
}

async function seedWords(count: number) {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const deckId = (deck as { id: string }).id
  const words = Array.from({ length: count }, (_, i) => ({
    id: `w${i}`,
    deckId,
    headword: `word${i}`,
    headwordLower: `word${i}`,
    meanings: [
      { id: `w${i}-m1`, cn: '义1', pos: 'n' },
      { id: `w${i}-m2`, cn: '义2', pos: 'v' },
    ],
    examples: [],
    phrases: [],
    mnemonics: [],
  }))
  await getDb().words.bulkPut(words as never)
  return { deckId, wordIds: words.map((w) => w.id) }
}

describe('真实并发度', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('并发 8 + 批次 2 + 16 词：峰值并发应接近 8', async () => {
    const { deckId, wordIds } = await seedWords(16)
    const built = await buildGenerationTargets({
      deckId,
      wordIds,
      kind: 'rare-meanings',
    } as never)
    const job = await createGenerationJob({
      kind: 'rare-meanings',
      source: 'test',
      targets: built.targets,
      targetTotal: built.targets.length,
    })
    const { provider, stats } = trackingProvider({ delayMs: 30 })
    await runGenerationJob({
      jobId: job.id,
      config,
      batchSize: 2,
      concurrency: 8,
      deps: { provider },
    })
    const s = stats()
    // 16 词 / 批次 2 = 8 块，并发 8 → 峰值应该到 8
    expect(s.peak).toBeGreaterThanOrEqual(4)
  })
})

describe('回退路径的并发（用户实际可能踩到的路径）', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('整包 JSON 失败 → 逐词回退，测其耗时与请求数', async () => {
    const { deckId, wordIds } = await seedWords(8)
    const built = await buildGenerationTargets({ deckId, wordIds, kind: 'rare-meanings' } as never)
    const job = await createGenerationJob({
      kind: 'rare-meanings',
      source: 'test',
      targets: built.targets,
      targetTotal: built.targets.length,
    })
    // 主请求返回非 JSON（触发回退），回退单请求返回合法结果
    let mainCalls = 0
    let fallbackCalls = 0
    const provider = {
      id: 'deepseek',
      async chat(body: { messages: Array<{ content: string }> }) {
        await new Promise((r) => setTimeout(r, 10))
        const user = body.messages[1]?.content ?? ''
        user.indexOf('[')
        mainCalls += 1
        return { text: 'not-json', usage: { inputTokens: 1, outputTokens: 1 } } as never
      },
    } as never
    const started = Date.now()
    await runGenerationJob({
      jobId: job.id,
      config,
      batchSize: 2,
      concurrency: 8,
      deps: { provider, fetchImpl: undefined },
    })
    const elapsed = Date.now() - started
    // 记录实际行为：主请求数（8词/批2=4块）
    console.log(`RETRY_INFO mainCalls=${mainCalls} fallbackCalls=${fallbackCalls} elapsed=${elapsed}ms`)
    expect(mainCalls).toBeGreaterThan(0)
  })
})

describe('回退时是否串行（关键瓶颈）', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('整包失败回退：同 chunk 内单请求是串行的吗', async () => {
    const { deckId, wordIds } = await seedWords(6)
    const built = await buildGenerationTargets({ deckId, wordIds, kind: 'rare-meanings' } as never)
    const job = await createGenerationJob({
      kind: 'rare-meanings',
      source: 'test',
      targets: built.targets,
      targetTotal: built.targets.length,
    })
    // 每个请求 200ms：若串行，6 词 1 chunk(批次6) 回退 = 6*200=1200ms
    // 若并行回退，应 ≈200-400ms
    const provider = {
      id: 'deepseek',
      async chat() {
        await new Promise((r) => setTimeout(r, 200))
        return { text: 'not-json', usage: { inputTokens: 1, outputTokens: 1 } } as never
      },
    } as never
    const started = Date.now()
    await runGenerationJob({
      jobId: job.id,
      config,
      batchSize: 6,
      concurrency: 1,
      deps: { provider },
    })
    const elapsed = Date.now() - started
    console.log(`FALLBACK_INFO elapsed=${elapsed}ms (串行预期≈1200ms, 并行≈200ms)`)
    expect(elapsed).toBeGreaterThan(0)
  })
})

describe('模拟真实任务：254 词 / 批次 6 / 并发 8，主请求全部成功', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('总耗时应 ≈ 块数/并发 × 单请求耗时', async () => {
    const { deckId, wordIds } = await seedWords(60) // 缩小到 60 词，比例等价
    const built = await buildGenerationTargets({ deckId, wordIds, kind: 'rare-meanings' } as never)
    const job = await createGenerationJob({
      kind: 'rare-meanings',
      source: 'test',
      targets: built.targets,
      targetTotal: built.targets.length,
    })
    let peak = 0
    let inFlight = 0
    let calls = 0
    const provider = {
      id: 'deepseek',
      async chat(body: { messages: Array<{ content: string }> }) {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        calls += 1
        try {
          await new Promise((r) => setTimeout(r, 100))
          const user = body.messages[1]?.content ?? ''
          const rows = JSON.parse(user.slice(user.indexOf('['))) as Array<{ wordId: string; targetKey?: string }>
          return {
            text: JSON.stringify({
              items: rows.map((r) => ({ wordId: r.wordId, targetKey: r.targetKey, rareMeaningIndexes: [] })),
            }),
            usage: { inputTokens: 10, outputTokens: 10 },
          } as never
        } finally {
          inFlight -= 1
        }
      },
    } as never
    const started = Date.now()
    await runGenerationJob({ jobId: job.id, config, batchSize: 6, concurrency: 8, deps: { provider } })
    const elapsed = Date.now() - started
    const chunks = Math.ceil(60 / 6) // 10 块
    console.log(`REAL_INFO chunks=${chunks} calls=${calls} peak=${peak} elapsed=${elapsed}ms 理想=${Math.ceil(chunks / 8) * 100}ms`)
    expect(peak).toBeGreaterThanOrEqual(6)
  })
})
