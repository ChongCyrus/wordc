/**
 * 0.21.0：注释面文字可选中（便于复制词根缀源/笔记/助记等）。
 * node 环境无 DOM，这里断言 CSS 契约（节点环境无法验证真实选区）。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RootAffixStage } from '../../src/ui/study/components/RootAffixStage'

const STAGE_MAPPING = {
  ok: true as const,
  items: [
    { kind: 'part' as const, type: 'prefix' as const, key: 'em-', value: '进入、使进入', examples: [] },
    { kind: 'word' as const, key: 'embrace', value: '组合：前缀 em-（进入）+ 词根 brace（臂）→ 拥抱', examples: [] },
  ],
}
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'

const studyCss = readFileSync(
  fileURLToPath(new URL('../../src/ui/study/styles/study.css', import.meta.url)),
  'utf8',
)

/** 取某个选择器块（到下一个 '}'） */
function block(selector: string): string {
  const start = studyCss.indexOf(selector)
  expect(start).toBeGreaterThanOrEqual(0)
  const end = studyCss.indexOf('}', start)
  return studyCss.slice(start, end)
}

describe('0.21.0 · 注释面文字可选中', () => {
  it('学习页根仍是 none（不影响翻页手势），但注释面正文类放开 text', () => {
    expect(block('.study-page {')).toContain('user-select: none')
    const selectable = studyCss.slice(studyCss.indexOf('0.21.0：注释面文字可选中'))
    expect(selectable).toContain('.study-annotation-wrap')
    expect(selectable).toContain('-webkit-user-select: text')
    expect(selectable).toContain('user-select: text')
  })

  it('覆盖词根缀源/词源/笔记/助记/例句/说明块等关键类', () => {
    const selectable = studyCss.slice(studyCss.indexOf('0.21.0：注释面文字可选中'))
    for (const selector of [
      '.root-etymology-card',
      '.wc-root-process',
      '.wc-root-process-tips',
      '.user-content-text',
      '.annotation-root-text',
      '.wc-root-etymology-part',
      '.wc-info-mnemonic',
      '.root-affix-composition',
    ]) {
      expect(selectable).toContain(selector)
    }
  })

  it('记忆页选择器用真实存在的 .study-page--memory（不要写不存在的 .study-memory）', () => {
    expect(studyCss).not.toContain('.study-memory')
    expect(studyCss).toContain('.study-page--memory .wc-info')
    expect(studyCss).toContain('.study-page--memory .root-affix-composition')
  })

  it('按钮仍不可选中（避免拖选按钮文字）', () => {
    const selectable = studyCss.slice(studyCss.indexOf('0.21.0：注释面文字可选中'))
    expect(selectable).toContain('.study-annotation-wrap button')
    expect(selectable).toContain('-webkit-touch-callout: default')
  })
})

describe('0.21.0 · 可选中文字不误触计数', () => {
  it('RootAffixStage：可选中区块（组合/wc-info/说明块）阻止冒泡，避免复用时误计数', () => {
    const stage = readFileSync(
      fileURLToPath(new URL('../../src/ui/study/components/RootAffixStage.tsx', import.meta.url)),
      'utf8',
    )
    expect(stage).toContain('SELECTABLE_SELECTOR')
    expect(stage).toContain('.wc-info, .root-affix-composition, .wc-root-etymology')
    expect(stage).toContain('className="wc-info" onClick={(event) => event.stopPropagation()}')
    expect(stage).toContain('className="root-affix-composition" onClick={(event) => event.stopPropagation()}')
    // tap 处理器接收事件并忽略控件/文本块
    expect(stage).toContain('onClick={(event) => tap(event)}')
    expect(stage).toContain("closest('button, a, input, label, select, textarea, summary, details')")

    const html = renderToStaticMarkup(
      createElement(RootAffixStage, { mapping: STAGE_MAPPING as never, threeTapRecall: false }),
    )
    expect(html).toContain('root-affix-composition')
    expect(html).toContain('class="wc-info"')
  })

  it('MemoryStage：handleTap 忽略可选中文本块', () => {
    const memory = readFileSync(
      fileURLToPath(new URL('../../src/ui/study/components/MemoryStage.tsx', import.meta.url)),
      'utf8',
    )
    expect(memory).toContain("closest('.wc-info, .wc-root-etymology, .wc-root-process, .user-content-line')")
  })
})
