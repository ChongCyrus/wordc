/** 0.20.0：词根缀树 AI 简化（含义集重新整理）控制面单测 */
import { describe, expect, it } from 'vitest'
import {
  ROOT_AFFIX_MAX_MEANINGS,
  ROOT_AFFIX_TREE_PROMPT_VERSION,
  buildRootAffixTreeSystemPrompt,
  buildRootAffixTreeUserPrompt,
  generateRootAffixMeanings,
  simplifyRootAffixTreeBatch,
  validateRootAffixMeaningsDraft,
  type RootAffixMeaningSimplifyInput,
} from '../../../src/data/ai/root-affix-tree'
import type { AiConfig, ChatResponse, LlmProvider } from '../../../src/data/ai'

const CFG: AiConfig = {
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: 'sk-fake',
  transport: 'auto',
  batchSize: 20,
  maxCostPerRun: 3,
  jsonMode: true,
}

const INPUT: RootAffixMeaningSimplifyInput = {
  key: 'prefix:em-',
  type: 'prefix',
  text: 'em-',
  meanings: ['进入', '使进入', '在内'],
  words: ['embrace', 'embed'],
}

const ok = (meanings: string[] = ['进入（使进入、在内）']): ChatResponse => ({
  text: JSON.stringify({ meanings }),
  usage: { input: 10, output: 5, total: 15 },
})

function provider(handler: (call: number) => Promise<ChatResponse> | ChatResponse): LlmProvider & { calls: number } {
  let calls = 0
  return {
    id: 'deepseek',
    get calls() {
      return calls
    },
    async chat() {
      calls += 1
      return handler(calls)
    },
  } as LlmProvider & { calls: number }
}

describe('0.20.0 · AI 词根缀含义整理', () => {
  it('prompt：禁止新增语义/严格 JSON/条数上限；user prompt 含词根缀与聚合含义', () => {
    const system = buildRootAffixTreeSystemPrompt()
    expect(system).toContain('JSON')
    expect(system).toContain('禁止新增')
    expect(system).toContain(String(ROOT_AFFIX_MAX_MEANINGS))
    const user = buildRootAffixTreeUserPrompt(INPUT)
    expect(user).toContain('em-')
    expect(user).toContain('前缀')
    expect(user).toContain('进入')
    expect(user).toContain('embrace')
  })

  it('单条生成：合法 JSON 归一化去重、保留首次写法、usage/promptVersion 正确', async () => {
    const p = provider(() =>
      ok(['进入', ' 进入 ', '使进入（在内）', '']),
    )
    const result = await generateRootAffixMeanings(INPUT, CFG, { provider: p })
    expect(p.calls).toBe(1)
    expect(result.meanings).toEqual(['进入', '使进入（在内）'])
    expect(result.usage).toEqual({ input: 10, output: 5, total: 15 })
    expect(result.promptVersion).toBe(ROOT_AFFIX_TREE_PROMPT_VERSION)
  })

  it('校验：空数组/非字符串/不是对象/超长/超条数都拒绝（AI_FORMAT）', async () => {
    expect(() => validateRootAffixMeaningsDraft({ meanings: [] })).toThrow(/为空/)
    expect(() => validateRootAffixMeaningsDraft({ meanings: [1] })).toThrow(/字符串/)
    expect(() => validateRootAffixMeaningsDraft(null)).toThrow(/对象/)
    expect(() => validateRootAffixMeaningsDraft({ meanings: ['x'.repeat(200)] })).toThrow(/过长/)
    expect(() =>
      validateRootAffixMeaningsDraft({ meanings: Array.from({ length: ROOT_AFFIX_MAX_MEANINGS + 1 }, (_, i) => `义${i}`) }),
    ).toThrow(/过多/)

    const badJson = provider(() => ({ text: '不是 JSON', usage: { input: 1, output: 1, total: 2 } }))
    await expect(generateRootAffixMeanings(INPUT, CFG, { provider: badJson })).rejects.toMatchObject({ code: 'AI_FORMAT' })
    const badShape = provider(() => ({ text: '{"meanings":"oops"}', usage: { input: 1, output: 1, total: 2 } }))
    await expect(generateRootAffixMeanings(INPUT, CFG, { provider: badShape })).rejects.toMatchObject({ code: 'AI_FORMAT' })
  })

  it('含义集为空时不发请求，直接 AI_FORMAT', async () => {
    const p = provider(() => ok())
    await expect(
      generateRootAffixMeanings({ ...INPUT, meanings: [] }, CFG, { provider: p }),
    ).rejects.toMatchObject({ code: 'AI_FORMAT' })
    expect(p.calls).toBe(0)
  })

  it('批量：逐项成败、usage 只累计成功项、onProgress 全量回调、并发不超上限', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const inputs = ['em-', 'ab-', 'con-', 'dis-'].map((text, index) => ({
      ...INPUT,
      key: `prefix:${text}`,
      text,
      meanings: [`义${index}`],
    }))
    const p = provider(async (call) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      if (call === 2) return { text: '{"bad":true}', usage: { input: 1, output: 1, total: 2 } }
      return ok([`含义${call}`])
    })
    const progress: number[] = []
    const result = await simplifyRootAffixTreeBatch(inputs, CFG, {
      provider: p,
      concurrency: 2,
      onProgress: (done) => progress.push(done),
    })
    expect(result.results).toHaveLength(4)
    expect(result.okCount).toBe(3)
    expect(result.failCount).toBe(1)
    expect(result.usage).toEqual({ input: 30, output: 15, total: 45 })
    expect(progress.sort((a, b) => a - b)).toEqual([1, 2, 3, 4])
    expect(maxInFlight).toBeLessThanOrEqual(2)
    const failed = result.results.find((item) => !item.ok)!
    expect(failed.error).toBeTruthy()
  })
})
