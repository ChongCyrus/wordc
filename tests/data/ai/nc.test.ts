/** 0.23.0：一键标 nc —— source 提取 / 候选过滤 / 索引映射 / AI 生成与校验 */
import { describe, expect, it } from 'vitest'
import {
  applyNcMeaningIds,
  ncCandidateMeanings,
  ncMeaningIdsFromIndexes,
  ncRootSourceOf,
} from '../../../src/data/nc'
import { generateNcMark, validateNcDraft } from '../../../src/data/ai/nc'
import { PROMPT_VERSION_NC, NC_DEFINITION_TEXT, buildNcSystemPrompt, buildNcUserPrompt } from '../../../src/data/ai/prompts'
import type { AiConfig } from '../../../src/data/ai/types'
import type { LlmProvider } from '../../../src/data/ai/provider'

const CFG = {
  enabled: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat',
  apiKey: 'test-key', keyStorage: 'session', maxCostPerRun: 3, pregenBudget: 40, jsonMode: true,
  timeoutMs: 60_000, transport: 'auto', batchSize: 1,
} as unknown as AiConfig

const WORD = {
  meanings: [
    { id: 'm1', cn: '分开（物理）', pos: 'v.' },
    { id: 'm2', cn: '超然（抽象）', pos: 'adj.' },
    { id: 'm3', cn: '派遣', pos: 'v.' },
  ],
  rareMeaningIds: ['m3'],
}

function providerReturning(text: string): LlmProvider & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    id: 'deepseek', calls,
    async chat(body: Parameters<LlmProvider['chat']>[0]) {
      calls.push(body)
      return { text, usage: { inputTokens: 10, outputTokens: 20 } }
    },
  } as unknown as LlmProvider & { calls: unknown[] }
}

describe('0.23.0 · ncRootSourceOf（前提：已有引申图）', () => {
  it('优先用 rootLabel；无 rootLabel 时退回文字里的「本义/核心义」行', () => {
    expect(ncRootSourceOf({ rootLabel: '分开' })).toMatchObject({ rootLabel: '分开' })
    const fromText = ncRootSourceOf({ text: '本义/核心义：分开 → 断开\n- 物理 → 撕下' })
    expect(fromText?.rootLabel).toBe('本义/核心义：分开 → 断开')
    expect(fromText?.firstParagraph).toContain('本义/核心义')
  })

  it('0.23.2 默认**不**外发推导段落：text 为空、logicLine 单独留存', () => {
    const map = {
      rootLabel: '导向',
      text: '本义/核心义：ad-（向）+ dress（导向）→ 导向某处\n- 把话导向听众 → 演讲、致辞\n逻辑：核心导向，落到位置/言语/称呼。',
    }
    const root = ncRootSourceOf(map)
    expect(root?.rootLabel).toBe('导向')
    expect(root?.firstParagraph).toContain('本义/核心义')
    // 关键：默认不带整篇推导
    expect(root?.text).toBeUndefined()
    expect(root?.logicLine).toContain('逻辑：')
  })

  it('0.23.2 设置开启后才带整篇文字（includeDerivationDetail）', () => {
    const map = { rootLabel: '导向', text: '本义/核心义：ad- → 导向\n- 把话导向听众 → 演讲\n逻辑：核心导向。' }
    const root = ncRootSourceOf(map, { includeDerivationDetail: true })
    expect(root?.text).toContain('把话导向听众')
  })

  it('引申图缺失/无任何生成元 → null（不具备一键标 nc 前提）', () => {
    expect(ncRootSourceOf(null)).toBeNull()
    expect(ncRootSourceOf(undefined)).toBeNull()
    expect(ncRootSourceOf({})).toBeNull()
    expect(ncRootSourceOf({ text: '   ' })).toBeNull()
    // 只有 mermaid 不算（拿不到文字表述）
    expect(ncRootSourceOf({ mermaid: 'mindmap\n root((x))' })).toBeNull()
  })

  it('带 `- ` 前缀的本义行也能取到（去掉列表符号）', () => {
    const result = ncRootSourceOf({ text: '- 本义/核心义：分开\n- 物理 → 撕下' })
    expect(result?.firstParagraph).toBe('本义/核心义：分开')
  })
})

describe('0.23.0 · ncCandidateMeanings（默认排除不常考，index 不重排）', () => {
  it('excludeRare 默认关 → 全量', () => {
    expect(ncCandidateMeanings(WORD).map((m) => m.index)).toEqual([1, 2, 3])
  })

  it('excludeRare=true → 排除 rare，但 index 保留原始序号', () => {
    const list = ncCandidateMeanings(WORD, { excludeRare: true })
    expect(list.map((m) => [m.index, m.cn])).toEqual([
      [1, '分开（物理）'],
      [2, '超然（抽象）'],
    ])
  })

  it('全部 rare → 回退全量（否则无可标对象）', () => {
    const list = ncCandidateMeanings(
      { meanings: WORD.meanings, rareMeaningIds: ['m1', 'm2', 'm3'] },
      { excludeRare: true },
    )
    expect(list).toHaveLength(3)
  })

  it('兼容 SessionWordMeaning（meaningId）与空输入', () => {
    expect(
      ncCandidateMeanings({ meanings: [{ meaningId: 'a', cn: '甲' }, { meaningId: 'b', cn: '乙' }], rareMeaningIds: ['a'] }, { excludeRare: true }),
    ).toEqual([{ index: 2, cn: '乙' }])
    expect(ncCandidateMeanings(null)).toEqual([])
  })
})

describe('0.23.0 · ncMeaningIdsFromIndexes / validateNcDraft', () => {
  it('索引 → id：过滤越界/非整数/重复，保持顺序', () => {
    const meanings = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }]
    expect(ncMeaningIdsFromIndexes(meanings, [1, 3, 3, 9, 0, -1, 1.5])).toEqual(['m1', 'm3'])
    expect(ncMeaningIdsFromIndexes(meanings, [])).toEqual([])
    expect(ncMeaningIdsFromIndexes([], [1])).toEqual([])
  })

  it('validateNcDraft：可空数组、去重升序、越界报 AI_FORMAT', () => {
    expect(validateNcDraft({ ncMeaningIndexes: [] }, 3)).toEqual([])
    expect(validateNcDraft({ ncMeaningIndexes: [3, 1, 3] }, 3)).toEqual([1, 3])
    expect(() => validateNcDraft({ ncMeaningIndexes: [4] }, 3)).toThrow(/1\.\.3/)
    expect(() => validateNcDraft({ ncMeaningIndexes: [0] }, 3)).toThrow(/1\.\.3/)
    expect(() => validateNcDraft({}, 3)).toThrow(/缺少 ncMeaningIndexes/)
    expect(() => validateNcDraft({ ncMeaningIndexes: 'x' }, 3)).toThrow(/缺少 ncMeaningIndexes/)
  })
})

describe('0.23.0 · generateNcMark', () => {
  const SOURCE = {
    word: 'detach',
    rootLabel: '分开',
    meanings: [
      { index: 1, cn: '物理分开（撕下）', pos: 'v.' },
      { index: 3, cn: '派遣', pos: 'v.' },
    ],
  }

  it('成功（v1.1 items）：解析逐条明细并给出理由', async () => {
    const provider = providerReturning(JSON.stringify({
      items: [
        { index: 1, nc: false, reason: '由 coupon/from 可收窄', exampleSentence: 'detach a coupon from the magazine' },
        { index: 3, nc: true, reason: '只凭分开推不出派遣', exampleSentence: 'detach a unit to the front' },
      ],
    }))
    const result1 = await generateNcMark(SOURCE, CFG, { provider })
    expect(result1.ncMeaningIndexes).toEqual([3])
    expect(result1.judgements).toHaveLength(2)
    expect(result1.judgements[1]).toMatchObject({ index: 3, nc: true })
    expect(result1.judgements[1]!.reason).toContain('派遣')
  })

  it('兼容旧格式 ncMeaningIndexes（v1.0 回退）', async () => {
    const provider = providerReturning(JSON.stringify({ ncMeaningIndexes: [3] }))
    const result = await generateNcMark(SOURCE, CFG, { provider })
    expect(result.ncMeaningIndexes).toEqual([3])
    expect(result.promptVersion).toBe(PROMPT_VERSION_NC)
    const body = provider.calls[0] as { messages: Array<{ content: string }> }
    expect(body.messages[1]!.content).toContain('detach')
    expect(body.messages[1]!.content).toContain('分开')
    expect(body.messages[1]!.content).toContain('派遣')
    // 候选里没有 index=2（调用方已过滤）
    expect(body.messages[1]!.content).not.toContain('超然')
  })

  it('没有候选含义 → 不发请求，直接返回空', async () => {
    const provider = providerReturning('{}')
    const result = await generateNcMark({ word: 'x', rootLabel: 'y', meanings: [] }, CFG, { provider })
    expect(result.ncMeaningIndexes).toEqual([])
    expect((provider as unknown as { calls: unknown[] }).calls).toHaveLength(0)
  })

  it('格式错误 → 抛 AI_FORMAT', async () => {
    const provider = providerReturning('not json')
    await expect(generateNcMark(SOURCE, CFG, { provider })).rejects.toThrow(/AI_FORMAT|JSON/)
  })
})

describe('0.23.0 · prompt 文案', () => {
  it('system prompt 含 nc 定义三要素：生成元 + 例句语境 + 推断不出', () => {
    const system = buildNcSystemPrompt()
    expect(system).toContain(PROMPT_VERSION_NC)
    expect(system).toContain('本义/核心义')
    expect(system).toContain('不能')
    expect(system).toContain('detach a coupon from the magazine')
    expect(system).toContain('物理分开（撕下）')
    expect(system).toContain('be detached from the world')
    expect(system).toContain('detach a unit to the front')
    expect(system).toContain('默认倾向标 nc')
    expect(system).toContain('不能**当作「读者看例句就能推出来」的证据')
    expect(system).toContain('逐条执行')
    expect(system).toContain('反例')
    expect(system).toContain(NC_DEFINITION_TEXT)
    expect(system).toContain('"items"')
    expect(system).toContain('exampleSentence')
  })

  it('user prompt 含 word/生成元/候选含义', () => {
    const user = buildNcUserPrompt({
      word: 'detach',
      rootLabel: '分开',
      rootFirstParagraph: '本义/核心义：de-（去掉）+ tach（钉）→ 去掉钉子',
      meanings: [{ index: 1, cn: '撕下' }],
    })
    expect(user).toContain('word = detach')
    expect(user).toContain('生成元（本义/核心义）= 分开')
    expect(user).toContain('去掉钉子')
    expect(user).toContain('撕下')
  })
})

describe('0.23.0 · applyNcMeaningIds（并集，不覆盖手工标记）', () => {
  it('已有 nc 保留，新标记追加', async () => {
    const calls: string[][] = []
    const saved = await applyNcMeaningIds('w1', ['m2'], {
      getExisting: async () => ['m1'],
      set: async (_id: string, ids: string[]) => { calls.push(ids); return ids },
    })
    expect(saved).toEqual(['m1', 'm2'])
    expect(calls).toHaveLength(1)
  })
})
