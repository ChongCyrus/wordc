/**
 * 0.20.0/task-350：词根缀树「AI 生成词源」数据侧编排单测。
 *
 * 用 stub provider + createDeck 造真词，验证：
 * 1) 生成 → 保存 → getRootEtymology 读回（source=ai、parts/etymology/composition、model、checkedAt/version）；
 * 2) 已有词源默认跳过（skippedExisting），overwriteUnchecked 才重生成；manual 永远跳过；
 * 3) 空 parts（AI 明确无法确认）只 stamp checkedAt，不写空词源结构；
 * 4) 无 API Key → ok:false 且**零请求**；
 * 5) 单条失败隔离（其它词照常保存）；
 * 6) usage/costYuan 汇总；maxCost 超限返回明确 error 但已保存的保留；
 * 7) maxWords 截断。
 */
import '../test-utils'
import { beforeEach, describe, expect, it } from 'vitest'

import { createDeck, getDb, getRootEtymology, resetDatabase } from '../../../src/data'
import { generateRootAffixTreeEtymology } from '../../../src/data/ai/root-affix-tree-generate-runner'
import type { RootAffixTreeGenerateWordInput } from '../../../src/data/ai/root-affix-tree-generate-runner'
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

const USAGE = { input: 100, output: 20, total: 120 }

function okDraft(headword: string): ChatResponse {
  return {
    text: JSON.stringify({
      parts: [
        { type: 'prefix', text: `${headword.slice(0, 2)}-`, meaning: '测试前缀' },
        { type: 'root', text: headword.slice(2) || headword, meaning: '测试词根' },
      ],
      etymology: `${headword} 的词源说明`,
      composition: `组合：${headword}`,
    }),
    usage: USAGE,
  }
}

const emptyDraft = (): ChatResponse => ({
  text: JSON.stringify({ parts: [], etymology: '无法可靠确认该词的词根词缀分解' }),
  usage: USAGE,
})

/** stub provider：按调用序号/词形返回，并记录收到的 user prompt（用于断言「不发请求」） */
function stubProvider(
  handler: (call: number, body: { messages: Array<{ role: string; content: string }> }) => ChatResponse | Promise<ChatResponse> = (call) => okDraft(`w${call}`),
): LlmProvider & { calls: number; prompts: string[] } {
  let calls = 0
  const prompts: string[] = []
  return {
    id: 'deepseek',
    get calls() {
      return calls
    },
    get prompts() {
      return prompts
    },
    async chat(body: { messages: Array<{ role: string; content: string }> }) {
      calls += 1
      const user = body.messages.find((message) => message.role === 'user')?.content ?? ''
      prompts.push(user)
      return handler(calls, body)
    },
  } as LlmProvider & { calls: number; prompts: string[] }
}

/** 造 N 个真词（经 createDeck），返回可直接喂 runner 的输入 */
async function makeWords(headwords: string[]): Promise<RootAffixTreeGenerateWordInput[]> {
  const deck = await createDeck({
    name: `task-350-${Date.now()}-${Math.random()}`,
    words: headwords.map((headword) => ({ headword, meanings: [{ cn: `${headword}的释义` }] })),
  })
  const db = getDb()
  const rows = await db.words.where('deckId').equals(deck.id).toArray()
  const byHeadword = new Map(rows.map((row) => [row.headword, row]))
  return headwords.map((headword) => {
    const row = byHeadword.get(headword)!
    return { id: row.id, headword: row.headword, meanings: row.meanings.map((meaning) => ({ cn: meaning.cn })) }
  })
}

describe('0.20.0 · generateRootAffixTreeEtymology', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('生成 → 保存 → getRootEtymology 读回（source=ai、parts/composition、model、checkedAt/version）', async () => {
    const words = await makeWords(['transport', 'unbelievable'])
    const provider = stubProvider((call) => okDraft(call === 1 ? 'transport' : 'unbelievable'))

    const result = await generateRootAffixTreeEtymology(words, { config: CFG, provider })
    expect(result.ok, result.error ?? '').toBe(true)
    expect(result.requested).toBe(2)
    expect(result.generated).toBe(2)
    expect(result.empty).toBe(0)
    expect(result.failed).toBe(0)
    expect(result.saved).toBe(2)
    expect(provider.calls).toBe(2)

    const saved = (await getRootEtymology(words[0]!.id))!
    expect(saved.source).toBe('ai')
    expect(saved.model).toBe('deepseek-chat')
    expect(saved.parts.map((part) => part.text)).toEqual(['tr-', 'ansport'])
    expect(saved.composition).toBe('组合：transport')
    expect(saved.etymology).toBe('transport 的词源说明')
    expect(saved.updatedAt).toBeGreaterThan(0)

    const word = (await getDb().words.get(words[0]!.id))!
    expect(word.rootEtymologyCheckedAt).toBeGreaterThan(0)
    expect(word.rootEtymologyVersion).toBeTruthy()
  })

  it('已有词源默认跳过（skippedExisting）；overwriteUnchecked=true 才重生成', async () => {
    const words = await makeWords(['alpha', 'beta'])
    const provider1 = stubProvider()
    const first = await generateRootAffixTreeEtymology(words, { config: CFG, provider: provider1 })
    expect(first.saved).toBe(2)

    // 第二次：两个词都已有词源 → 全部跳过，且零请求
    const provider2 = stubProvider()
    const second = await generateRootAffixTreeEtymology(words, { config: CFG, provider: provider2 })
    expect(second.ok).toBe(true)
    expect(second.requested).toBe(0)
    expect(second.saved).toBe(0)
    expect(second.skippedExisting).toBe(2)
    expect(provider2.calls).toBe(0)

    // overwriteUnchecked=true → 重新生成
    const provider3 = stubProvider()
    const third = await generateRootAffixTreeEtymology(words, { config: CFG, provider: provider3, overwriteUnchecked: true })
    expect(third.requested).toBe(2)
    expect(third.saved).toBe(2)
    expect(provider3.calls).toBe(2)
  })

  it('manual 词源永远跳过（即使 overwriteUnchecked=true），计入 skippedManual', async () => {
    const words = await makeWords(['manualword', 'aiword'])
    const { saveRootEtymology } = await import('../../../src/data')
    await saveRootEtymology(
      words[0]!.id,
      { parts: [{ type: 'root', text: 'manu', meaning: '手' }], composition: '手' },
      { source: 'manual' },
    )

    const provider = stubProvider()
    const result = await generateRootAffixTreeEtymology(words, {
      config: CFG,
      provider,
      overwriteUnchecked: true,
    })
    expect(result.skippedManual).toBe(1)
    expect(result.requested).toBe(1)
    expect(result.saved).toBe(1)
    expect(provider.calls).toBe(1)
    // manual 内容未被覆盖
    const manual = (await getRootEtymology(words[0]!.id))!
    expect(manual.source).toBe('manual')
    expect(manual.parts[0]!.text).toBe('manu')
  })

  it('空 parts（AI 无法确认）：只 stamp checkedAt，不写空词源结构', async () => {
    const words = await makeWords(['obscure'])
    const provider = stubProvider(() => emptyDraft())

    const result = await generateRootAffixTreeEtymology(words, { config: CFG, provider })
    expect(result.ok, result.error ?? '').toBe(true)
    expect(result.empty).toBe(1)
    expect(result.generated).toBe(0)
    expect(result.saved).toBe(0)
    expect(result.requested).toBe(1)

    // 不写空 rootEtymology 结构
    expect(await getRootEtymology(words[0]!.id)).toBeNull()
    const word = (await getDb().words.get(words[0]!.id))!
    expect(word.rootEtymologyCheckedAt).toBeGreaterThan(0)
    expect(word.rootEtymology).toBeUndefined()

    // 已 checkedAt 的词默认不再重复花钱
    const provider2 = stubProvider()
    const again = await generateRootAffixTreeEtymology(words, { config: CFG, provider: provider2 })
    expect(again.requested).toBe(0)
    expect(again.skippedExisting).toBe(1)
    expect(provider2.calls).toBe(0)
  })

  it('无 API Key：ok:false 明确错误且零请求', async () => {
    const words = await makeWords(['nokey'])
    const provider = stubProvider()
    const result = await generateRootAffixTreeEtymology(words, {
      config: { ...CFG, apiKey: '' },
      provider,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('API Key')
    expect(provider.calls).toBe(0)
    expect(result.requested).toBe(0)
    expect(await getRootEtymology(words[0]!.id)).toBeNull()
  })

  it('单条失败隔离：失败词不落盘，其余词照常保存', async () => {
    const words = await makeWords(['good1', 'bad', 'good2'])
    const provider = stubProvider((call) => {
      if (call === 2) throw new Error('mock provider 网络错误')
      return okDraft(`w${call}`)
    })

    const result = await generateRootAffixTreeEtymology(words, { config: CFG, provider })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('失败')
    expect(result.requested).toBe(3)
    expect(result.failed).toBe(1)
    expect(result.generated).toBe(2)
    expect(result.saved).toBe(2)

    // 失败的那条（调用序 2）不落盘，成功两条落盘
    const savedCount = (
      await Promise.all(words.map((word) => getRootEtymology(word.id)))
    ).filter(Boolean).length
    expect(savedCount).toBe(2)
  })

  it('usage/costYuan 汇总；maxCost 超限返回明确 error 但已保存的保留', async () => {
    const words = await makeWords(['c1', 'c2', 'c3'])
    const provider = stubProvider((call) => okDraft(`w${call}`))

    const okRun = await generateRootAffixTreeEtymology(words, { config: CFG, provider })
    // 3 次 × (input 100, output 20) = input 300 / output 60
    expect(okRun.usage).toEqual({ input: 300, output: 60, total: 360 })
    expect(okRun.costYuan).toBeGreaterThan(0)
    // deepseek-chat: 300*2/1e6 + 60*8/1e6 = 0.0006 + 0.00048 = 0.00108
    expect(okRun.costYuan).toBeCloseTo(0.00108, 6)

    // 超预算：maxCost 远小于实际成本
    await resetDatabase()
    const words2 = await makeWords(['d1', 'd2', 'd3'])
    const provider2 = stubProvider((call) => okDraft(`w${call}`))
    const overBudget = await generateRootAffixTreeEtymology(words2, {
      config: CFG,
      provider: provider2,
      maxCost: 0.000001,
    })
    expect(overBudget.ok).toBe(false)
    expect(overBudget.error).toContain('超过上限')
    // 已保存的保留（不回滚）
    expect(overBudget.saved).toBe(3)
    const saved = await Promise.all(words2.map((word) => getRootEtymology(word.id)))
    expect(saved.every((item) => item?.source === 'ai')).toBe(true)
  })

  it('maxWords 截断：默认 50，显式传值生效', async () => {
    const words = await makeWords(['m1', 'm2', 'm3'])
    const provider = stubProvider((call) => okDraft(`w${call}`))
    const result = await generateRootAffixTreeEtymology(words, { config: CFG, provider, maxWords: 2 })
    expect(result.requested).toBe(2)
    expect(result.saved).toBe(2)
    expect(provider.calls).toBe(2)

    // 默认 maxWords=50：词数少于 50 时不截断
    await resetDatabase()
    const words2 = await makeWords(['n1'])
    const provider2 = stubProvider((call) => okDraft(`w${call}`))
    const defaulted = await generateRootAffixTreeEtymology(words2, { config: CFG, provider: provider2 })
    expect(defaulted.requested).toBe(1)
  })

  it('全部被过滤时不发请求、ok:true（不是错误）', async () => {
    const provider = stubProvider()
    const result = await generateRootAffixTreeEtymology([], { config: CFG, provider })
    expect(result.ok).toBe(true)
    expect(result.requested).toBe(0)
    expect(provider.calls).toBe(0)
  })
})
