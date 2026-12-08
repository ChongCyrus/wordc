/**
 * AI 设置字段必须落库（2026-12-08 用户报障）
 *
 * 现象：设置里改模型名/思考强度，返回再进来又恢复原样。
 * 根因：表单 onChange 只更新内存 state，从不调用 savePatch。
 *       只有 jsonMode / enabled / Key 这几个走了保存路径。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const src = readFileSync('src/ui/me/AiSettingsSection.tsx', 'utf8')

describe('AI 设置落库', () => {
  it('存在统一的字段保存函数 handleFieldChange', () => {
    expect(src).toContain('const handleFieldChange =')
  })

  it('需要落库的字段都在 PERSIST_KEYS 里（通用映射，不再逐字段赋值）', () => {
    // 2026-12-08：改为 PERSIST_KEYS 通用映射，防「加字段忘加保存」
    expect(src).toContain('const PERSIST_KEYS =')
    for (const field of ['provider', 'thinking', 'timeoutMs']) {
      expect(src).toContain(`'${field}'`)
    }
  })

  it('表单 onChange 指向 handleFieldChange（不再只 setForm）', () => {
    expect(src).toContain('onChange={handleFieldChange}')
    // 旧的纯内存写法必须消失
    expect(src).not.toContain('onChange={(patch) => setForm((prev) => (prev ? { ...prev, ...patch } : prev))}')
  })

  it("thinking 选 'default' 时不写库字段（回退不传参数语义）", () => {
    // 通用映射里保留该语义
    expect(src).toContain("key === 'thinking' && value === 'default' ? undefined : value")
  })

  it('savePatch 内部确实调用 saveAiSettings', () => {
    expect(src).toContain('await saveAiSettings(')
  })
})

describe('持久化链路完整性（数据层）', () => {
  const settings = readFileSync('src/data/ai/settings.ts', 'utf8')

  it('saveAiSettings 会把 model/thinking 写入设置', () => {
    expect(settings).toContain("next['ai.model'] = cfg.model")
    expect(settings).toContain("next['ai.thinking'] = cfg.thinking")
  })

  it('loadAiSettings 会读回 model 与 thinking', () => {
    expect(settings).toContain("s['ai.model']")
    expect(settings).toContain("resolveThinking(s['ai.thinking'])")
  })
})

describe('P0：文本输入不能逐字符保存（会打断输入法）', () => {
  it('handleFieldChange 不再保存文本字段（只处理 provider/thinking）', () => {
    // 提取 handleFieldChange 函数体做断言
    const i = src.indexOf('const handleFieldChange =')
    const body = src.slice(i, src.indexOf('const commitTextFields', i))
    expect(body).toContain('PERSIST_KEYS')
    // 关键：文本字段不能出现在立即保存的键列表里
    expect(body).not.toContain("'model'")
    expect(body).not.toContain("'baseUrl'")
  })

  it('文本字段改由 commitTextFields 在失焦时保存', () => {
    const i = src.indexOf('const commitTextFields =')
    const body = src.slice(i, i + 600)
    expect(body).toContain('configPatch.baseUrl =')
    expect(body).toContain('configPatch.model =')
  })

  it('baseUrl / model 输入框绑定了 onBlur', () => {
    const blurCount = (src.match(/onBlur=\{\(\) => onCommitTextFields\?\.\(\)\}/g) ?? []).length
    expect(blurCount).toBe(2)
  })

  it('onChange 仍指向 handleFieldChange（选择类字段即时保存）', () => {
    expect(src).toContain('onChange={handleFieldChange}')
  })
})

describe('设置项落库完整性（2026-12-08 二次报障：超时不保存）', () => {
  /*
   * 事故：上一版 handleFieldChange 逐字段手写 if，加 timeoutMs 时漏加，
   * 导致「请求超时」设置不保存。
   * 现改为 PERSIST_KEYS 通用映射，新增字段自动落库。
   */
  it('PERSIST_KEYS 覆盖全部需要保存的字段', () => {
    for (const key of ['provider', 'thinking', 'timeoutMs', 'maxCostPerRun', 'pregenBudget', 'keyStorage']) {
      expect(src).toContain(`'${key}'`)
    }
  })

  it('不再逐字段手写 if（避免同类遗漏）', () => {
    expect(src).toContain('const PERSIST_KEYS =')
    expect(src).toContain('for (const key of PERSIST_KEYS)')
    // 旧写法必须消失
    expect(src).not.toContain("if (patch.provider !== undefined) configPatch.provider = patch.provider")
  })

  it('pregenBudget / keyStorage 走 extra 参数而非 config', () => {
    expect(src).toContain('const { pregenBudget, keyStorage, ...rest } = configPatch')
  })

  it('数据层确实持久化 timeoutMs', () => {
    const settings = readFileSync('src/data/ai/settings.ts', 'utf8')
    expect(settings).toContain("next['ai.timeoutMs'] = cfg.timeoutMs")
  })
})
