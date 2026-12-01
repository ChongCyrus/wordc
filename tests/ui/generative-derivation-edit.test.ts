/**
 * 0.22.0：生成式记忆模块内直接编辑引申图（文字 / Mermaid / 生成元）。
 * node 环境（无 DOM）→ 渲染契约 + 源码契约 + 保存回调接线。
 */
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
  { meaningId: 'm1', pos: 'n.', cn: '场合', examples: [] },
  { meaningId: 'm2', pos: 'n.', cn: '事故', examples: [] },
]

function stage(props: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    createElement(GenerativeMemoryStage, {
      open: true,
      word: 'incidence',
      rootLabel: '落到身上',
      text: '本义/核心义：前缀 in-（在上）+ 词根 cid（落）+ 后缀 -ence（名词后缀，表状态）→ 落到身上\n- 落到某处 → 场合',
      mermaid: 'mindmap\n  root((落到身上))',
      showMermaid: true,
      rootFontScale: 1,
      clicksRequired: 3,
      perScreen: 2,
      meanings: MEANINGS,
      initialNc: [],
      onSaveNc: noop,
      onClose: noop,
      ...props,
    } as never),
  )
}

describe('0.22.0 · 生成式记忆内编辑引申图', () => {
  it('不传 onSaveDerivation 时不显示编辑入口（保持旧行为）', () => {
    const html = stage()
    expect(html).not.toContain('generative-derivation-edit')
    expect(html).not.toContain('generative-derivation-editor')
  })

  it('阶段 1 传 onSaveDerivation 后出现「编辑引申图」按钮', () => {
    const html = stage({ onSaveDerivation: noop })
    expect(html).toContain('data-testid="generative-derivation-edit"')
    expect(html).toContain('编辑引申图')
    // 未点编辑时不渲染编辑区
    expect(html).not.toContain('data-testid="generative-derivation-editor"')
  })

  it('阶段 4 也有编辑入口', () => {
    const html = stage({ onSaveDerivation: noop, initialPhase: 4 })
    expect(html).toContain('data-testid="generative-derivation-edit"')
  })

  it('组件含文字/Mermaid/生成元三个编辑控件 + 保存按钮 + 状态位', () => {
    const component = src('ui/study/components/GenerativeMemoryStage.tsx')
    expect(component).toContain('aria-label="引申文字"')
    expect(component).toContain('aria-label="Mermaid 代码"')
    expect(component).toContain('aria-label="生成元"')
    expect(component).toContain('data-testid="generative-derivation-save"')
    expect(component).toContain('data-testid="generative-derivation-save-status"')
    // 编辑态用草稿渲染，取消时回滚到 props
    expect(component).toContain('setEditingDerivation')
    expect(component).toContain('shownRootLabel')
    // 编辑中禁止直接「下一步/完成」，避免丢未保存草稿
    expect(component).toContain('disabled={editingDerivation && Boolean(onSaveDerivation)}')
  })

  it('StudyPage 接线：写入 Word.derivationMap（与右页编辑同一数据源）并回填 UI', () => {
    const page = src('ui/study/StudyPage.tsx')
    expect(page).toContain('onSaveDerivation=')
    expect(page).toContain('saveDerivationMap(session.word.wordId')
    expect(page).toContain('derivationSaving={generativeDerivationSaving}')
    expect(page).toContain('derivationSaveStatus={generativeDerivationStatus}')
    expect(page).toContain("setGenerativeDerivationStatus('已保存引申图')")
    // 打开时清空旧提示
    expect(page).toContain('setGenerativeDerivationStatus(null)\n                  setGenerativeOpen(true)')
  })

  it('CSS：编辑区可选中文字、等宽字体、换行保留', () => {
    const css = src('ui/study/styles/study.css')
    expect(css).toContain('.generative-derivation-editor')
    expect(css).toContain('.generative-derivation-textarea')
    expect(css).toContain('white-space: pre-wrap')
    expect(css).toContain('user-select: text')
  })
})
