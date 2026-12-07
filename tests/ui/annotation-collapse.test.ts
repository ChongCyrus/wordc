/**
 * 注释面灰色标题行可折叠 + 状态持久化（2026-12-07 用户需求）
 * 以及 w-c 卡片上下空白收紧。
 */
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { AnnotationStage } from '../../src/ui/study/components/AnnotationStage'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const base = {
  headword: 'rational',
  showPhonetic: false,
  coreSenses: [{ label: '理性的' }, { label: '合理的' }],
  meanings: [
    { meaningId: 'm1', pos: 'adj.', cn: '合理的', examples: [] },
    { meaningId: 'm2', pos: 'n.', cn: '有理数', examples: [] },
  ],
  examples: [],
  mnemonics: [],
  onSpeak: () => {},
  onMarkMeaning: () => {},
}

const render = (extra: Record<string, unknown>) =>
  renderToStaticMarkup(
    createElement(AnnotationStage, { ...base, ...extra } as unknown as Parameters<typeof AnnotationStage>[0]),
  )

describe('可折叠标题行', () => {
  it('不传 onToggleSection 时退化为静态标题（保持旧行为）', () => {
    const html = render({})
    expect(html).toContain('section-band')
    expect(html).not.toContain('section-band--toggle')
  })

  it('传了 onToggleSection 后「本义」「含义」都变可点击', () => {
    const html = render({ onToggleSection: () => {} })
    expect(html).toContain('data-testid="section-band-coreSenses"')
    expect(html).toContain('data-testid="section-band-meanings"')
    expect(html).toContain('section-band--toggle')
  })

  it('默认展开（aria-expanded=true）', () => {
    const html = render({ onToggleSection: () => {} })
    expect(html).toContain('aria-expanded="true"')
  })

  it('collapsedSections 含 coreSenses 时该段 aria-expanded=false 且内容 hidden', () => {
    const html = render({ onToggleSection: () => {}, collapsedSections: ['coreSenses'] })
    expect(html).toContain('aria-expanded="false"')
    // 折叠状态下按钮动作是「展开」
    expect(html).toContain('aria-label="展开本义"')
    // core-senses 容器带 hidden
    expect(html).toContain('<div class="core-senses" hidden="">')
  })

  it('折叠「含义」不影响「本义」', () => {
    const html = render({ onToggleSection: () => {}, collapsedSections: ['meanings'] })
    const coreIdx = html.indexOf('data-testid="section-band-coreSenses"')
    const meaningsIdx = html.indexOf('data-testid="section-band-meanings"')
    // 本义段在含义段之前，且本义未折叠
    expect(coreIdx).toBeGreaterThan(-1)
    expect(meaningsIdx).toBeGreaterThan(coreIdx)
    // 从 testid 位置向后找该 button 的结束标签再判断
    // 从 testid 所在 <button ...> 起始标签里取 aria-expanded（往回找 '<button'）
    const tagStart = html.lastIndexOf('<button', coreIdx)
    const tagEnd = html.indexOf('>', coreIdx)
    const coreTag = html.slice(tagStart, tagEnd + 1)
    expect(coreTag).toContain('aria-expanded="true"')
  })
})

describe('持久化接线（源码级）', () => {
  const page = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')

  it('从设置读取 collapsedSections', () => {
    expect(page).toContain("appSettings?.['annotation.collapsedSections']")
  })

  it('切换后写回设置（跨单词/重启保持）', () => {
    expect(page).toContain("updateAppSettings({ 'annotation.collapsedSections'")
  })

  it('设置项有默认值与规则', () => {
    const repo = readFileSync('src/data/settings.repo.ts', 'utf8')
    expect(repo).toContain("'annotation.collapsedSections': ''")
    expect(repo).toContain("'annotation.collapsedSections': { kind: 'string'")
  })
})

describe('w-c 卡片上下空白收紧', () => {
  const css = readFileSync('src/ui/study/styles/study.css', 'utf8')
  const body = (() => {
    const i = css.indexOf('.wc-card {')
    const s = css.indexOf('{', i) + 1
    return css.slice(s, css.indexOf('}', s)).replace(/\/\*[\s\S]*?\*\//g, '')
  })()

  it('上下 padding 已从 24px 收到 14px', () => {
    expect(body).toContain('calc(14px * var(--wc-card-size))')
    expect(body).not.toContain('padding: calc(24px * var(--wc-card-size));')
  })

  it('左右仍保留 24px（长文本呼吸空间）', () => {
    expect(body).toContain('calc(24px * var(--wc-card-size))')
  })
})
