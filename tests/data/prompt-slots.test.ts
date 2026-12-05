/**
 * AI 提示词可编辑槽位（2026-12-04）
 *
 * 锁三件事：
 *  1. 默认值必须真的进入实际发送的 prompt（防「默认值与实际拼接分叉」）
 *  2. 覆盖生效、空覆盖回退默认
 *  3. 导出/导入 round-trip + 未知键拒绝
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  PROMPT_SCENES,
  findPromptScene,
  parsePromptOverrides,
  resolvePromptSlot,
  countOverriddenSlots,
  exportPromptOverrides,
  importPromptOverrides,
  setPromptOverridesCache,
  slotStorageKey,
} from '../../src/data/ai/prompt-slots'
import { buildSystemPrompt, buildSystemPromptMnemonic, buildNcSystemPrompt, buildRareMeaningsSystemPrompt, buildDerivationMapSystemPrompt } from '../../src/data/ai/prompts'

beforeEach(() => setPromptOverridesCache('{}'))

describe('槽位默认值必须真的进入 prompt', () => {
  const cases: Array<[string, () => string]> = [
    ['basic', buildSystemPrompt],
    ['mnemonic', buildSystemPromptMnemonic],
    ['nc', buildNcSystemPrompt],
    ['rareMeanings', () => buildRareMeaningsSystemPrompt(false)],
    ['rareMeaningsCore', () => buildRareMeaningsSystemPrompt(true)],
    ['derivationMap', buildDerivationMapSystemPrompt],
  ]

  for (const [sceneKey, build] of cases) {
    it(`${sceneKey}：每个槽位默认值都能在实际 prompt 中找到`, () => {
      const text = build()
      const scene = findPromptScene(sceneKey)
      expect(scene).toBeDefined()
      if (!scene) throw new Error(`场景不存在: ${sceneKey}`)
      for (const slot of scene.slots) {
        const probe = (slot.defaultValue.split('\n')[0] ?? '').slice(0, 30)
        expect(text, `槽位 ${slot.key} 的默认值未进入 prompt`).toContain(probe)
      }
    })
  }
})

describe('覆盖生效与回退', () => {
  it('设置覆盖后，实际 prompt 使用覆盖文本', () => {
    const scene = findPromptScene('basic')!
    const slot = scene.slots[0]!
    setPromptOverridesCache(JSON.stringify({ [slotStorageKey('basic', slot.key)]: '你是我的专属编辑。' }))
    expect(buildSystemPrompt()).toContain('你是我的专属编辑。')
    expect(buildSystemPrompt()).not.toContain(slot.defaultValue.slice(0, 20))
  })

  it('空字符串 / 纯空白视为未覆盖，回退默认', () => {
    const scene = findPromptScene('basic')!
    const slot = scene.slots[0]!
    for (const blank of ['', '   ', '\n\t']) {
      setPromptOverridesCache(JSON.stringify({ [slotStorageKey('basic', slot.key)]: blank }))
      expect(buildSystemPrompt()).toContain(slot.defaultValue.slice(0, 20))
    }
  })

  it('超长覆盖会被截断到 maxLength', () => {
    const scene = findPromptScene('basic')!
    const slot = scene.slots.find((s) => s.maxLength)!
    const long = 'x'.repeat((slot.maxLength ?? 1000) + 500)
    const out = resolvePromptSlot({ [slotStorageKey('basic', slot.key)]: long }, 'basic', slot)
    expect(out.length).toBe(slot.maxLength)
  })
})

describe('parsePromptOverrides 容错', () => {
  it('非法 JSON → 空对象', () => {
    expect(parsePromptOverrides('not json')).toEqual({})
    expect(parsePromptOverrides('[]')).toEqual({})
    expect(parsePromptOverrides(null)).toEqual({})
  })
  it('只保留字符串值', () => {
    expect(parsePromptOverrides(JSON.stringify({ a: 'x', b: 1, c: null, d: { e: 1 } }))).toEqual({ a: 'x' })
  })
})

describe('导出 / 导入', () => {
  it('round-trip：导出后导入得到相同 overrides', () => {
    const scene = findPromptScene('basic')!
    const slot = scene.slots[0]!
    const original = { [slotStorageKey('basic', slot.key)]: '自定义角色。' }
    setPromptOverridesCache(JSON.stringify(original))
    const exported = exportPromptOverrides(original)
    const imported = importPromptOverrides(exported)
    expect(imported.ok).toBe(true)
    if (imported.ok) {
      expect(imported.overrides).toEqual(original)
      expect(imported.accepted).toBe(1)
    }
  })

  it('导入拒绝未知 scene/slot，但保留已知项', () => {
    const json = JSON.stringify({
      format: 'momo-ai-prompt-overrides',
      formatVersion: 1,
      scenes: {
        basic: { role: '已知', 不存在的槽位: '应忽略' },
        不存在的场景: { role: '应忽略' },
      },
    })
    const r = importPromptOverrides(json)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.accepted).toBe(1)
      expect(r.ignored).toBe(2)
      expect(Object.keys(r.overrides)).toEqual([slotStorageKey('basic', 'role')])
    }
  })

  it('导入非法格式报错', () => {
    expect(importPromptOverrides('{}').ok).toBe(false)
    expect(importPromptOverrides('bad').ok).toBe(false)
    expect(importPromptOverrides(JSON.stringify({ format: 'x', scenes: {} })).ok).toBe(false)
  })
})

describe('countOverriddenSlots', () => {
  it('只统计与默认值不同的覆盖', () => {
    const scene = findPromptScene('basic')!
    const slot = scene.slots[0]!
    expect(countOverriddenSlots({}, scene)).toBe(0)
    // 与默认值相同 → 不算改
    expect(countOverriddenSlots({ [slotStorageKey('basic', slot.key)]: slot.defaultValue }, scene)).toBe(0)
    expect(countOverriddenSlots({ [slotStorageKey('basic', slot.key)]: '改了' }, scene)).toBe(1)
  })
})

describe('场景注册表完整性', () => {
  it('每个场景 key 唯一、槽位 key 在场景内唯一', () => {
    const sceneKeys = new Set<string>()
    for (const scene of PROMPT_SCENES) {
      expect(sceneKeys.has(scene.key), `重复场景 key: ${scene.key}`).toBe(false)
      sceneKeys.add(scene.key)
      const slotKeys = new Set<string>()
      for (const slot of scene.slots) {
        expect(slotKeys.has(slot.key), `${scene.key} 内重复槽位: ${slot.key}`).toBe(false)
        slotKeys.add(slot.key)
        expect(slot.label.length).toBeGreaterThan(0)
        expect(slot.hint.length).toBeGreaterThan(0)
      }
    }
  })
})

describe('AI 标记不常考：两个变体必须走各自的槽位', () => {
  it('includeCoreSenses=false 与 true 产出不同 prompt，且各自含自己的版本号', () => {
    setPromptOverridesCache('{}')
    const plain = buildRareMeaningsSystemPrompt(false)
    const core = buildRareMeaningsSystemPrompt(true)
    expect(plain).not.toBe(core)
    expect(plain).toContain('v1.0-rare-meanings')
    expect(core).toContain('v1.1-rare-meanings-core')
    // 只有 core 分支才要求输出 rareCoreSenseIndexes
    expect(plain).not.toContain('rareCoreSenseIndexes')
    expect(core).toContain('rareCoreSenseIndexes')
  })

  it('只改「只标含义」场景不影响「含义+本义」场景', () => {
    const key = slotStorageKey('rareMeanings', 'principle')
    setPromptOverridesCache(JSON.stringify({ [key]: '改后的判定原则A' }))
    expect(buildRareMeaningsSystemPrompt(false)).toContain('改后的判定原则A')
    expect(buildRareMeaningsSystemPrompt(true)).not.toContain('改后的判定原则A')
    // core 分支仍用默认
    expect(buildRareMeaningsSystemPrompt(true)).toContain('没有就不标，不要为标而标')
  })

  it('两个场景都能从设置页读到（注册表完整）', () => {
    const plain = findPromptScene('rareMeanings')
    const core = findPromptScene('rareMeaningsCore')
    expect(plain?.label).toContain('只标含义')
    expect(core?.label).toContain('含义 + 本义')
    expect(plain?.slots.length).toBe(2)
    expect(core?.slots.length).toBe(2)
  })
})

describe('引申图 prompt：含义格式 + 场景词高亮（2026-12-05 用户需求）', () => {
  it('含义格式：text 用半角[]、mermaid 用全角【】（2026-12-06 修 SPACELIST）', () => {
    setPromptOverridesCache('{}')
    const text = buildDerivationMapSystemPrompt()
    // text 层：半角方括号（Markdown 渲染无冲突）
    expect(text).toContain('[v.]')
    // mermaid 层：必须全角，且明确禁止半角（半角在 mindmap 里是节点形状语法）
    expect(text).toContain('【v.】')
    expect(text).toContain('SPACELIST')
    expect(text).toContain('严禁')
  })

  it('场景词高亮：text 用加粗、mermaid 用纯文本（按真实渲染能力）', () => {
    setPromptOverridesCache('{}')
    const text = buildDerivationMapSystemPrompt()
    // text 层支持 markdown 加粗
    expect(text).toContain('**资源与任务**')
    expect(text).toContain('前后各加一个空格')
    // mermaid 层明确禁止写星号（否则图上会显示字面 **）
    expect(text).toContain('不支持 Markdown/HTML')
    expect(text).toContain('不要**在节点文字里写')
  })

  it('版本号已升到 v1.5', () => {
    setPromptOverridesCache('{}')
    expect(buildDerivationMapSystemPrompt()).toContain('v1.5-derivation-map')
  })

  it('两条格式要求可被用户覆盖', () => {
    const k1 = slotStorageKey('derivationMap', 'meaningFormat')
    const k2 = slotStorageKey('derivationMap', 'sceneHighlight')
    setPromptOverridesCache(JSON.stringify({ [k1]: '我的格式A', [k2]: '我的高亮B' }))
    const text = buildDerivationMapSystemPrompt()
    expect(text).toContain('我的格式A')
    expect(text).toContain('我的高亮B')
  })
})
