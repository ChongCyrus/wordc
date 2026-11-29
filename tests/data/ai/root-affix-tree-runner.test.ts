/** 0.20.0：词根缀树 AI 整理编排（树 → 批量 AI → 写 override） */
import '../test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { buildRootAffixTree } from '../../../src/data/root-affix-tree'
import { loadRootAffixTreeOverrides } from '../../../src/data/root-affix-tree-overrides'
import { simplifyRootAffixTree } from '../../../src/data/ai/root-affix-tree-runner'
import type { AiConfig, ChatResponse, LlmProvider } from '../../../src/data/ai'
import { resetDatabase } from '../../../src/data'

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

/** 两个词共用前缀 un-，一个词有词根 port */
function makeTree() {
  return buildRootAffixTree([
    {
      wordId: 'deck:undo',
      headword: 'undo',
      rootEtymology: { parts: [{ type: 'prefix', text: 'un-', meaning: '不、否定' }] },
    },
    {
      wordId: 'deck:unhappy',
      headword: 'unhappy',
      rootEtymology: { parts: [{ type: 'prefix', text: 'un-', meaning: '不' }, { type: 'root', text: 'hap', meaning: '运气' }] },
    },
  ])
}

const okResponse = (meanings: string[]): ChatResponse => ({
  text: JSON.stringify({ meanings }),
  usage: { input: 10, output: 5, total: 15 },
})

function provider(handler: (call: number) => ChatResponse | Promise<ChatResponse> = () => okResponse(['不（否定）'])): LlmProvider & { calls: number } {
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

describe('0.20.0 · simplifyRootAffixTree', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('整树整理：逐词根缀请求、成功项写 override（source=ai/model）、返回 usage/cost', async () => {
    const p = provider()
    const result = await simplifyRootAffixTree(makeTree(), { config: CFG, provider: p })
    expect(result.ok, result.error ?? '').toBe(true)
    expect(result.okCount).toBe(2) // prefix:un + root:hap
    expect(result.saved).toBe(2)
    expect(result.failCount).toBe(0)
    expect(result.usage).toEqual({ input: 20, output: 10, total: 30 })
    expect(result.cost).toBeGreaterThanOrEqual(0)
    const loaded = await loadRootAffixTreeOverrides()
    expect(Object.keys(loaded.overrides).sort()).toEqual(['prefix:un', 'root:hap'])
    expect(loaded.overrides['prefix:un']).toMatchObject({ meanings: ['不（否定）'], source: 'ai', model: 'deepseek-chat' })
  })

  it('已有 override 默认跳过；keys 过滤；skipExisting=false 才覆盖', async () => {
    const p1 = provider(() => okResponse(['不']))
    await simplifyRootAffixTree(makeTree(), { config: CFG, provider: p1 })
    expect(p1.calls).toBe(2)

    const p2 = provider(() => okResponse(['重新整理后']))
    const skipped = await simplifyRootAffixTree(makeTree(), { config: CFG, provider: p2 })
    expect(skipped.skipped).toBe(2)
    expect(p2.calls).toBe(0)

    const p3 = provider(() => okResponse(['重新整理后']))
    const only = await simplifyRootAffixTree(makeTree(), { config: CFG, provider: p3, keys: ['prefix:un'], skipExisting: false })
    expect(p3.calls).toBe(1)
    expect(only.saved).toBe(1)
    expect((await loadRootAffixTreeOverrides()).overrides['prefix:un']!.meanings).toEqual(['重新整理后'])
  })

  it('未配置 API Key 不发请求并返回可读错误', async () => {
    const p = provider()
    const result = await simplifyRootAffixTree(makeTree(), { config: { ...CFG, apiKey: '' }, provider: p })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('API Key')
    expect(p.calls).toBe(0)
  })

  it('空树直接返回错误；单条失败不阻塞其它条（失败项不写 override）', async () => {
    const empty = await simplifyRootAffixTree(buildRootAffixTree([]), { config: CFG, provider: provider() })
    expect(empty.ok).toBe(false)

    const p = provider((call) => (call === 1 ? { text: 'bad json', usage: { input: 1, output: 1, total: 2 } } : okResponse(['好运'])))
    const result = await simplifyRootAffixTree(makeTree(), { config: CFG, provider: p })
    expect(result.ok).toBe(false) // 有失败项
    expect(result.okCount).toBe(1)
    expect(result.failCount).toBe(1)
    expect(result.saved).toBe(1)
    const loaded = await loadRootAffixTreeOverrides()
    expect(Object.keys(loaded.overrides)).toHaveLength(1)
  })

  it('mode=generate：只看词根缀生成含义集，覆盖写入（source=ai）', async () => {
    const p = provider(() => okResponse(['（不）否定']))
    const result = await simplifyRootAffixTree(makeTree(), { config: CFG, provider: p, mode: 'generate' })
    expect(result.ok, result.error ?? '').toBe(true)
    expect(result.saved).toBe(2)
    expect((await loadRootAffixTreeOverrides()).overrides['prefix:un']!.meanings).toEqual(['（不）否定'])
  })

  it('mode=simplify 时无聚合含义的节点跳过（不浪费 AI 调用）', async () => {
    const tree = buildRootAffixTree([
      { wordId: 'deck:x', headword: 'xyzzy', rootEtymology: { parts: [{ type: 'root', text: 'xyz', meaning: '' }] } },
    ])
    // 该实现可能把空含义节点过滤掉；无论节点是否存在，都不应发请求
    const p = provider()
    const result = await simplifyRootAffixTree(tree, { config: CFG, provider: p })
    expect(p.calls).toBe(0)
    expect(result.saved).toBe(0)
  })
})
