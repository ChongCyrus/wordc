import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'

const studyCss = readFileSync(
  fileURLToPath(new URL('../../src/ui/study/styles/study.css', import.meta.url)),
  'utf8',
)

describe('学习页布局/长文本 CSS 回归', () => {
  it('助记完整换行不夹断（B1）', () => {
    const block = studyCss.slice(studyCss.indexOf('.meaning-mnemonic'), studyCss.indexOf('.meaning-mnemonic') + 220)
    // 0.20.0：改为 pre-wrap —— 完整换行且保留用户在输入框里的换行/空行
    expect(block).toContain('white-space: pre-wrap')
    expect(block).toContain('-webkit-line-clamp: unset')
    expect(studyCss).toContain('.mm-review-line')
  })

  it('本义链完整换行不裁切（B4）', () => {
    const block = studyCss.slice(studyCss.indexOf('.derivation-chain'), studyCss.indexOf('.derivation-chain') + 220)
    expect(block).toContain('white-space: normal')
    expect(block).toContain('overflow: visible')
  })

  it('本义区左右 ≥16px 防裁字（B5）', () => {
    const block = studyCss.slice(studyCss.indexOf('.core-senses'), studyCss.indexOf('.core-senses') + 220)
    expect(block).toContain('padding-left: 16px')
    expect(block).toContain('padding-right: 16px')
  })

  it('白板面含义多时可滚动、从顶部排布（task-144 F4/F7）', () => {
    const stage = studyCss.slice(studyCss.indexOf('.board-stage'), studyCss.indexOf('.board-stage') + 260)
    expect(stage).toContain('overflow-y: auto')
    const main = studyCss.slice(studyCss.indexOf('.board-main'), studyCss.indexOf('.board-main') + 400)
    expect(main).toContain('justify-content: flex-start')
    expect(main).not.toContain('margin-top: -6vh')
  })

  it('task-181 横向手势交给 JS：annotation body/wrap touch-action pan-y + overscroll none', () => {
    expect(studyCss).toContain('.study-page--annotation .study-body')
    const block = studyCss.slice(studyCss.indexOf('.study-page--annotation .study-body'),
      studyCss.indexOf('.study-page--annotation .study-body') + 300)
    expect(block).toContain('touch-action: pan-y')
    expect(block).toContain('overscroll-behavior-x: none')
  })

  it('0.3.64：生成式记忆按钮不换行 + 含义行右侧安全区', () => {
    const memoryBtn = studyCss.slice(studyCss.indexOf('.memory-row .memory-btn'), studyCss.indexOf('.memory-row .memory-btn') + 400)
    expect(memoryBtn).toContain('white-space: nowrap')
    expect(memoryBtn).toContain('flex: 1 1 0')
    expect(memoryBtn).toContain('font-size: 14px')
    const safe = studyCss.slice(studyCss.indexOf('.annotation-stage .meaning-row-wrap'), studyCss.indexOf('.annotation-stage .meaning-row-wrap') + 160)
    expect(safe).toContain('padding-right: 28px')
  })

  it('F10 Markdown 列表有圆点/序号（A3）', () => {
    const ul = studyCss.slice(studyCss.indexOf('.derivation-markdown ul'),
      studyCss.indexOf('.derivation-markdown ul') + 200)
    expect(ul).toContain('list-style: disc')
    expect(studyCss).toContain('.derivation-markdown ol')
    expect(studyCss).toContain('list-style: decimal')
  })

  it('F9 分栏：宽度变量/拖拽把手/全屏/无溢出（task-154）', () => {
    const panel = studyCss.slice(studyCss.indexOf('.derivation-panel {'), studyCss.indexOf('.derivation-panel {') + 700)
    expect(panel).toContain('width: var(--derivation-panel-width')
    expect(panel).toContain('overflow-x: hidden')
    expect(panel).toContain('overflow-y: auto')
    expect(studyCss).toContain('.study-page--side-full .derivation-panel')
    const full = studyCss.slice(
      studyCss.indexOf('.study-page--side-full .derivation-panel'),
      studyCss.indexOf('.study-page--side-full .derivation-panel') + 140,
    )
    expect(full).toContain('width: 100%')
    const handle = studyCss.slice(studyCss.indexOf('.derivation-resize-handle {'), studyCss.indexOf('.derivation-resize-handle {') + 400)
    expect(handle).toContain('width: 12px')
    expect(handle).toContain('touch-action: none')
    const viewer = studyCss.slice(studyCss.indexOf('.mermaid-viewer {'), studyCss.indexOf('.mermaid-viewer {') + 500)
    expect(viewer).toContain('position: fixed')
    expect(viewer).toContain('inset: 0')
    expect(studyCss).toContain('.study-annotation-wrap.is-side')
    const left = studyCss.slice(studyCss.indexOf('.study-annotation-wrap.is-side {'), studyCss.indexOf('.study-annotation-wrap.is-side {') + 300)
    expect(left).toContain('width: calc(100% - var(--derivation-panel-width')
    expect(left).toContain('overflow-x: hidden')
    expect(studyCss).toContain('min-width: max-content')
    expect(studyCss).toContain('.mermaid-viewer-canvas')
    expect(studyCss).toContain('touch-action: none')
    expect(studyCss).toContain('white-space: pre-wrap')
  })
})
