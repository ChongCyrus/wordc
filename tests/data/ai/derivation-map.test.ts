import { describe, expect, it } from 'vitest'
import { generateDerivationMap, validateDerivationMapDraft } from '../../../src/data/ai/derivation-map'
import { PROMPT_VERSION_DERIVATION_MAP } from '../../../src/data/ai/prompts'
import type { AiConfig } from '../../../src/data/ai/types'
import type { LlmProvider } from '../../../src/data/ai/provider'

const CFG = {
  enabled: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat',
  apiKey: 'test-key', keyStorage: 'session', maxCostPerRun: 3, pregenBudget: 40, jsonMode: true,
  timeoutMs: 60_000,
  transport: 'auto',
  batchSize: 1,
} as unknown as AiConfig

const SOURCE = {
  word: 'charge',
  meanings: [
    { index: 1, cn: '收费', pos: 'v.' },
    { index: 2, cn: '充电', pos: 'v.' },
    { index: 3, cn: '指控', pos: 'n.' },
  ],
}

function providerReturning(text: string): LlmProvider & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    id: 'deepseek', calls,
    async chat(body: Parameters<LlmProvider['chat']>[0]) { calls.push(body); return { text, usage: { inputTokens: 10, outputTokens: 20 } } },
  } as unknown as LlmProvider & { calls: unknown[] }
}

describe('task-148/F8：AI 生成元→含义引申图', () => {
  it('prompt 版本 + 成功解析 rootLabel/mermaid/text；输入 c 全部进入 user prompt', async () => {
    // 2026-12-05：v1.5 新增「[词性] 含义」格式 + 场景词高亮要求（用户需求）
    expect(PROMPT_VERSION_DERIVATION_MAP).toBe('v1.5-derivation-map')
    const provider = providerReturning(JSON.stringify({
      rootLabel: '装载',
      mermaid: 'mindmap\n  root((装载))\n    收费\n    充电\n    指控',
      text: '本义/核心义：装载\n- 把费用装到人身上 → 收费\n- 把电装进电池 → 充电\n- 把罪责装到人身上 → 指控\n逻辑：同一个装载，对象不同。',
      lines: [
        { text: '把费用装到人身上 → 收费', meaningIndexes: [1] },
        { text: '把电装进电池 → 充电', meaningIndexes: [2] },
        { text: '把罪责装到人身上 → 指控', meaningIndexes: [3] },
      ],
    }))
    const result = await generateDerivationMap(SOURCE, CFG, { provider })
    expect(result.rootLabel).toBe('装载')
    expect(result.mermaid).toContain('mindmap')
    expect(result.text).toContain('收费')
    expect(result.lines).toHaveLength(3)
    expect(result.lines![1]!.meaningIndexes).toEqual([2])
    expect(result.promptVersion).toBe(PROMPT_VERSION_DERIVATION_MAP)
    const body = provider.calls[0] as { messages: Array<{ content: string }> }
    const user = body.messages[1]!.content
    expect(user).toContain('charge')
    expect(user).not.toContain('coreSenses')
    expect(user).not.toContain('本义集合')
    expect(user).toContain('收费')
    expect(user).toContain('充电')
    expect(user).toContain('指控')
    const system = body.messages[0]!.content
    expect(system).toContain('生成元')
    for (const word of ['compose','cunning','club','civil','dear','congress','decoration','decree','discourse','dismay','regard']) {
      expect(system).toContain(`## 示例`) // 示例区块
      expect(system).toContain(word)
    }
    expect(system).toContain('格式仿照')
    expect(system).toContain('本义/核心义')
    expect(system).toContain('逻辑：')
    expect(system).toContain('不要为它硬凑引申')
    expect(system).toContain('lines')
    // 0.22.0：生成元优先词根词缀拼接 + 后缀必须说明是什么后缀/表什么
    expect(system).toContain('优先用「词根词缀拼接法」')
    expect(system).toContain('本义/核心义：前缀 in-（在上）+ 词根 cid（落）+ 后缀 -ence（名词后缀，表状态）→ 落到身上')
    expect(system).toContain('后缀必须说明是什么后缀、表什么')
    expect(system).toContain('非词根词缀，按词源/意象')
    expect(system).toContain('根节点措辞与 text 首行')
    expect(system).toContain('meaningIndexes')
    expect(system).toContain('根据这些信息归纳')
    expect(system).toContain('归纳性解释')
    expect(system).toContain('不要求唯一标准答案')
    expect(system).toContain('不确定不要编造')
    expect(system).not.toContain('用户已标注')
    expect(system).not.toContain('更一般/更共性')
    for (const forbidden of ['预置', '本义清单', '本义链', 'coreSenses']) {
      expect(system).not.toContain(forbidden)
    }
    expect(system).not.toContain('coreSenses')
    expect(system).not.toContain('本义集合')
  })

  it('非法 JSON/缺 rootLabel/非法 mermaid 抛 AI_FORMAT', async () => {
    await expect(
      generateDerivationMap(SOURCE, CFG, { provider: providerReturning('not json') }),
    ).rejects.toMatchObject({ code: 'AI_FORMAT' })
    await expect(
      generateDerivationMap(SOURCE, CFG, { provider: providerReturning(JSON.stringify({ mermaid: 'mindmap' })) }),
    ).rejects.toMatchObject({ code: 'AI_FORMAT' })
    expect(() => validateDerivationMapDraft({ rootLabel: '装载', mermaid: 'graph TD' })).toThrow(/mindmap/)
    expect(validateDerivationMapDraft({ rootLabel: '装载', text: '装载→收费' }).rootLabel).toBe('装载')
  })

  it('task-165：lines 必须与 text 的「- 」行一一对应；错误 c 可从 lines/text 省略；旧数据无 lines 兼容', async () => {
    // 旧数据无 lines 仍可校验
    expect(validateDerivationMapDraft({ rootLabel: '装载', text: '本义/核心义：装载' }).lines).toBeUndefined()
    // lines 与 text 行数不一致 → 拒绝
    expect(() => validateDerivationMapDraft({
      rootLabel: '装载',
      text: '本义/核心义：装载\n- 收费\n- 充电',
      lines: [{ text: '收费', meaningIndexes: [1] }],
    })).toThrow(/一一对应/)
    // meaningIndexes 非正整数 → 拒绝
    expect(() => validateDerivationMapDraft({
      rootLabel: '装载',
      text: '本义/核心义：装载\n- 收费',
      lines: [{ text: '收费', meaningIndexes: [0] }],
    })).toThrow(/正整数/)
    // 错误 c 省略后只保留正确行
    const ok = validateDerivationMapDraft({
      rootLabel: '装载',
      text: '本义/核心义：装载\n- 收费',
      lines: [{ text: '收费', meaningIndexes: [1] }],
    })
    expect(ok.lines).toEqual([{ text: '收费', meaningIndexes: [1] }])
  })

})
