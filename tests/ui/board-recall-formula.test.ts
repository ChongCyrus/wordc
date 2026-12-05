/**
 * 白板面「回忆技巧」复选框 + 公式显示（2026-12-06 用户需求）
 *
 * 用户原话：白板面右上角有个复选框"回忆技巧"，勾选后会先白板面合适的地方
 * 显示像生成式记忆阶段1/w-c页那样的"记忆/回忆公式：..."
 * 确认后的设计：标题用「记忆/回忆公式：」，位置在卡片内顶部。
 */
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { BoardStage } from '../../src/ui/study/components/BoardStage'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const base = {
  headword: 'ventilate',
  showPhonetic: false,
  examples: [],
  exampleCount: 0,
  onSpeak: () => {},
  onNext: () => {},
}

const render = (extra: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(BoardStage, { ...base, ...extra } as never))

describe('白板面回忆技巧', () => {
  it('不传 onToggleRecallFormula 时不渲染复选框（保持旧行为）', () => {
    const html = render({})
    expect(html).not.toContain('board-recall-toggle')
  })

  it('传了回调就有复选框，文案「回忆技巧」', () => {
    const html = render({ onToggleRecallFormula: () => {} })
    expect(html).toContain('board-recall-toggle')
    expect(html).toContain('回忆技巧')
    expect(html).toContain('type="checkbox"')
  })

  it('未勾选时不显示公式（不占版面）', () => {
    const html = render({ onToggleRecallFormula: () => {}, showRecallFormula: false })
    expect(html).not.toContain('core-formula')
  })

  it('勾选后显示公式，标题为「记忆/回忆公式：」', () => {
    const html = render({ onToggleRecallFormula: () => {}, showRecallFormula: true })
    expect(html).toContain('core-formula')
    expect(html).toContain('记忆/回忆公式：')
  })

  it('公式内容与生成式记忆/w-c 页一致（同一组件，一字不差）', () => {
    const html = render({ onToggleRecallFormula: () => {}, showRecallFormula: true })
    const text = html.replace(/<[^>]+>/g, '')
    expect(text).toContain('记忆/回忆公式：词根缀拼接义（=生成元）词性+后缀所表内容+场景具体含义')
  })

  it('公式在 board-main 内顶部（用户确认的位置）', () => {
    const html = render({ onToggleRecallFormula: () => {}, showRecallFormula: true })
    const mainIdx = html.indexOf('board-main')
    const formulaIdx = html.indexOf('core-formula')
    expect(formulaIdx).toBeGreaterThan(mainIdx)
  })

  it('复选框点击已 stopPropagation（不触发整屏进入注释面）', () => {
    const src = readFileSync('src/ui/study/components/BoardStage.tsx', 'utf8')
    const labelBlock = src.slice(src.indexOf('board-recall-toggle'), src.indexOf('board-main'))
    expect(labelBlock).toContain('stopPropagation')
  })
})
