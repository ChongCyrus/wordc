/** 0.23.1：生成式记忆阶段 3 的「一键标 nc」按钮 + 新 nc 并入勾选（不重置阶段） */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import { GenerativeMemoryStage } from '../../src/ui/study/components/GenerativeMemoryStage'

const noop = () => undefined
const src = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

const MEANINGS = [
  { meaningId: 'm1', pos: 'n.', cn: '边缘', examples: [] },
  { meaningId: 'm2', pos: 'n.', cn: '利润', examples: [] },
]

function stage(props: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    createElement(GenerativeMemoryStage, {
      open: true,
      word: 'margin',
      rootLabel: '边缘',
      text: '本义/核心义：边缘',
      mermaid: '',
      showMermaid: false,
      rootFontScale: 1,
      clicksRequired: 3,
      perScreen: 2,
      meanings: MEANINGS,
      initialNc: [],
      onSaveNc: noop,
      onClose: noop,
      initialPhase: 3,
      ...props,
    } as never),
  )
}

describe('0.23.1 · 生成式记忆阶段 3 一键标 nc', () => {
  it('传 onAiMarkNc 时阶段 3 出现按钮 + 判定依据说明', () => {
    const html = stage({ onAiMarkNc: noop })
    expect(html).toContain('data-testid="generative-mark-nc"')
    expect(html).toContain('一键标 nc')
    expect(html).toContain('本义/核心义代入真实例句后推不出具体指代')
  })

  it('不传 onAiMarkNc 时不渲染（旧行为兼容）', () => {
    expect(stage({})).not.toContain('generative-mark-nc')
  })

  it('进行中显示「标 nc 中…」并禁用；无引申图时禁用 + title', () => {
    const busy = stage({ onAiMarkNc: noop, ncMarkBusy: true })
    expect(busy).toContain('标 nc 中…')
    const noMap = stage({ onAiMarkNc: noop, ncUnavailableReason: '该词还没有引申图' })
    expect(noMap).toContain('disabled')
    expect(noMap).toContain('该词还没有引申图')
  })

  it('新 nc 并入勾选：effect 只追加、不重置阶段/不清空已有勾选', () => {
    const component = src('ui/study/components/GenerativeMemoryStage.tsx')
    expect(component).toContain('for (const id of initialNc)')
    expect(component).toContain('return changed ? next : prev')
    // 不能在 initialNc 变化时重置 phase（旧 effect 的依赖里没有 initialNc）
    expect(component).not.toContain('[open, word, initialPhase, initialNc]')
  })

  it('StudyPage 把 runNcMark 接到生成式阶段（与注释面共用同一逻辑）', () => {
    const page = src('ui/study/StudyPage.tsx')
    expect(page).toContain('const runNcMark = async () =>')
    expect(page).toContain('onAiMarkNc={() => void runNcMark()}')
    // 两处入口都用同一个函数
    expect((page.match(/runNcMark\(\)/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })
})
