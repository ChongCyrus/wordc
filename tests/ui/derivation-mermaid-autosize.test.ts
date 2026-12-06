/**
 * 未全屏引申图容器纵向自适应（2026-12-06 用户报障）
 *
 * 现象：生成式记忆阶段1 的引申图窗口只露出图的一小块，其它被裁掉。
 *
 * 根因（CSS 两条规则叠加）：
 *  ① .derivation-mermaid 是 flex 子项，默认 flex-shrink:1 → 父容器高度有限时被压缩；
 *  ② 原写法 overflow-x: auto 且 y 轴为 visible → 按 CSS 规范另一轴计算为 auto
 *     → 容器变成纵向滚动容器，图被截在压缩后的高度里。
 *
 * 修法：flex: 0 0 auto（不收缩）+ overflow: visible（不裁剪），
 * 由父级 .generative-scroll / .derivation-panel 的 overflow-y:auto 统一滚动。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const css = readFileSync('src/ui/study/styles/study.css', 'utf8')

/** 取出某个选择器的第一个规则块正文（剥掉注释，避免注释里的旧写法误伤断言） */
function ruleBody(selector: string): string {
  const idx = css.indexOf(selector + ' {')
  expect(idx, `未找到选择器 ${selector}`).toBeGreaterThan(-1)
  const start = css.indexOf('{', idx) + 1
  const end = css.indexOf('}', start)
  return css.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '')
}

describe('引申图容器纵向自适应', () => {
  const body = ruleBody('.derivation-mermaid')

  it('不参与 flex 收缩（否则被父容器压扁）', () => {
    expect(body).toContain('flex: 0 0 auto')
  })

  it('不再用 overflow-x:auto（会连带产生纵向裁剪）', () => {
    expect(body).not.toContain('overflow-x')
  })

  it('显式 overflow: visible，纵向不裁剪', () => {
    expect(body).toContain('overflow: visible')
  })

  it('保留居中（2026-12-05 需求不回退）', () => {
    expect(body).toContain('justify-content: center')
  })

  it('svg 仍等比缩放（宽度撑不下时缩小而非溢出）', () => {
    const svgBody = ruleBody('.derivation-mermaid svg')
    expect(svgBody).toContain('max-width: 100%')
    expect(svgBody).toContain('height: auto')
  })

  it('父级滚动容器仍是 overflow-y:auto（滚动交给父级）', () => {
    expect(ruleBody('.generative-scroll')).toContain('overflow-y: auto')
    expect(ruleBody('.derivation-panel')).toContain('overflow-y: auto')
  })
})
