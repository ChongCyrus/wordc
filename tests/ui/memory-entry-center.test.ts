/**
 * 进入 w-c 页时卡片应垂直居中（2026-12-10 用户需求）
 *
 * 背景：为修「翻页跳回顶部」，.memory-stage 改成了顶部对齐（flex-start），
 * 结果进入时卡片偏下甚至被截断。现在进入记忆页时按卡片实际位置滚动使其居中，
 * 记忆页内部翻页不重新居中（保持位置稳定）。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node
import { readFileSync } from 'node:fs'

const page = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')
const css = readFileSync('src/ui/study/styles/study.css', 'utf8')

describe('进入记忆页居中', () => {
  it('进入时查找 .wc-card 并计算居中位置', () => {
    expect(page).toContain("body.querySelector('.wc-card')")
    expect(page).toContain('cardTopInContent')
    // 居中公式：(视口高 - 卡片高)/2
    expect(page).toContain('(body.clientHeight - cardRect.height) / 2')
  })

  it('只在「刚进入记忆页」时居中，不在翻页时触发', () => {
    const i = page.indexOf("if (previous !== 'memory')")
    expect(i).toBeGreaterThan(-1)
    const block = page.slice(i, i + 1400)
    expect(block).toContain('centerCard')
    expect(block).toContain('requestAnimationFrame')
  })

  it('scrollTop 不为负（顶部内容不被越界滚动）', () => {
    expect(page).toContain('body.scrollTop = Math.max(0, target)')
  })

  it('布局稳定后再算（双 RAF）', () => {
    expect(page).toContain('window.requestAnimationFrame(() => window.requestAnimationFrame(centerCard))')
  })

  it('基础布局仍保持顶部对齐（翻页位置稳定，不回退旧问题）', () => {
    const baseRule = (() => {
      const i = css.indexOf('.memory-stage {')
      return css.slice(i, css.indexOf('}', i) + 1).replace(/\/\*[\s\S]*?\*\//g, '')
    })()
    expect(baseRule).toContain('justify-content: flex-start')
    expect(baseRule).not.toContain('justify-content: center')
  })
})
