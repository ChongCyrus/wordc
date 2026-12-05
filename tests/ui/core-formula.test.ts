/**
 * 核心公式组件（2026-12-05 用户需求）
 *
 * 内容一字不漏：核心公式： 词根缀拼接义（=生成元）→[词性+后缀所表内容+场景] 具体含义
 * 三处显示：①生成式记忆阶段1（引申图上方居中）②w-c 页（紧凑版）
 */

import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { CoreFormula } from '../../src/ui/study/components/CoreFormula'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

function render(variant?: 'block' | 'compact') {
  return renderToStaticMarkup(createElement(CoreFormula, variant ? { variant } : {}))
}

describe('CoreFormula：内容一字不漏', () => {
  it('文本内容一字不漏（箭头改为 CSS 绘制，故不在文本里）', () => {
    const html = render()
    const text = html.replace(/<[^>]+>/g, '')
    for (const part of ['核心公式：', '词根缀拼接义', '（=生成元）', '词性+后缀所表内容+场景', '具体含义']) {
      expect(text, `缺少「${part}」`).toContain(part)
    }
    // 文本拼起来必须与原句一致（箭头由 CSS 承担，不出现在文本里）
    expect(text).toBe('核心公式：词根缀拼接义（=生成元）词性+后缀所表内容+场景具体含义')
  })

  it('箭头由 CSS 绘制（伪元素），不用字符 → + scaleX', () => {
    const html = render()
    // 必须有箭头容器（伪元素挂在它上面）
    expect(html).toContain('core-formula__arrow-line')
    // 不再有字符箭头
    expect(html).not.toContain('>→<')
  })

  it('需求3：「核心公式：」在首列内（与三列同一行）', () => {
    const html = render()
    const lhsStart = html.indexOf('core-formula__lhs')
    const labelIdx = html.indexOf('core-formula__label')
    const gridStart = html.indexOf('core-formula__grid')
    expect(labelIdx, '标签应在 grid 内部').toBeGreaterThan(gridStart)
    expect(labelIdx, '标签应在首列').toBeGreaterThan(lhsStart)
  })

  it('三列结构：第一列内部两行（用户指定排版）', () => {
    const html = render()
    expect(html, '缺三列 grid').toContain('core-formula__grid')
    expect(html, '缺第一列主行').toContain('core-formula__lhs-main')
    expect(html, '缺第一列副行').toContain('core-formula__lhs-sub')
  })

  it('默认 block 变体', () => {
    expect(render()).toContain('core-formula--block')
  })

  it('compact 变体（w-c 页用）', () => {
    expect(render('compact')).toContain('core-formula--compact')
  })

  it('有 data-testid 便于真机断言', () => {
    expect(render()).toContain('data-testid="core-formula"')
  })

  it('箭头带条件标注（等价 \\xrightarrow{...}），且不暴露 LaTeX 源码', () => {
    const html = render()
    expect(html).not.toContain('\\xrightarrow')
    expect(html).toContain('core-formula__arrow-cond')
  })
})

describe('三处接入（源码级断言）', () => {
  it('生成式记忆阶段1：公式在 MermaidPreview 之前', () => {
    const src = readFileSync('src/ui/study/components/GenerativeMemoryStage.tsx', 'utf8')
    const formulaIdx = src.indexOf('<CoreFormula />')
    const mermaidIdx = src.indexOf('<MermaidPreview')
    expect(formulaIdx).toBeGreaterThan(0)
    expect(mermaidIdx).toBeGreaterThan(0)
    expect(formulaIdx, '公式必须在引申图之前').toBeLessThan(mermaidIdx)
  })

  it('w-c 页：用 compact 变体', () => {
    const src = readFileSync('src/ui/study/components/MemoryStage.tsx', 'utf8')
    expect(src).toContain('<CoreFormula variant="compact" />')
  })

  it('引申图居中（CSS 断言）', () => {
    const css = readFileSync('src/ui/study/styles/study.css', 'utf8')
    const block = css.slice(css.indexOf('.derivation-mermaid {'))
    const body = block.slice(0, block.indexOf('}'))
    expect(body).toContain('justify-content: center')
    expect(body).toContain('display: flex')
  })
})
