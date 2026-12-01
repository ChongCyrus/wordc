/**
 * 0.21.0：弹窗（笔记/助记等）支持拖动标题栏移动位置。
 * 环境是 node（无 DOM），因此测纯函数钳制 + 源码/渲染契约。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import { Dialog } from '../../src/ui/components/Dialog'
import { DRAG_MIN_VISIBLE, clampDragOffset } from '../../src/ui/components/useDraggableDialog'

const src = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

describe('0.21.0 · 弹窗拖拽位置钳制', () => {
  const rect = { left: 100, top: 200, width: 300, height: 400 }
  const viewport = { width: 500, height: 900 }

  it('范围内位移原样返回', () => {
    expect(clampDragOffset({ x: 10, y: -20 }, rect, viewport)).toEqual({ x: 10, y: -20 })
  })

  it('左/上越界：至少保留 DRAG_MIN_VISIBLE 可见', () => {
    const clamped = clampDragOffset({ x: -9999, y: -9999 }, rect, viewport)
    expect(clamped.x).toBe(-(rect.left + rect.width - DRAG_MIN_VISIBLE))
    expect(clamped.y).toBe(-(rect.top + rect.height - DRAG_MIN_VISIBLE))
  })

  it('右/下越界：不整块拖出视口', () => {
    const clamped = clampDragOffset({ x: 9999, y: 9999 }, rect, viewport)
    expect(clamped.x).toBe(viewport.width - DRAG_MIN_VISIBLE - rect.left)
    expect(clamped.y).toBe(viewport.height - DRAG_MIN_VISIBLE - rect.top)
  })

  it('自定义 margin', () => {
    expect(clampDragOffset({ x: 9999, y: 0 }, rect, viewport, 10).x).toBe(viewport.width - 10 - rect.left)
  })
})

describe('0.21.0 · Dialog 拖拽接线', () => {
  it('渲染标题栏拖动锚点 + 可拖动 class', () => {
    const html = renderToStaticMarkup(
      createElement(Dialog, { open: true, title: '我的笔记 · embrace', onClose: () => undefined }),
    )
    expect(html).toContain('mm-dialog is-draggable')
    expect(html).toContain('data-testid="mm-dialog-title"')
    expect(html).toContain('可按住拖动此标题移动窗口')
  })

  it('draggable:false 时不加拖拽锚点（保持给整块手势用的弹层可用）', () => {
    const html = renderToStaticMarkup(
      createElement(Dialog, { open: true, title: 'x', onClose: () => undefined, draggable: false }),
    )
    expect(html).not.toContain('is-draggable')
    expect(html).not.toContain('data-testid="mm-dialog-title"')
  })

  it('关闭时不渲染', () => {
    expect(
      renderToStaticMarkup(createElement(Dialog, { open: false, title: 'x', onClose: () => undefined })),
    ).toBe('')
  })

  it('hook：Pointer Events + capture + 边界钳制 + 双击复位 + 打开复位', () => {
    const hook = src('ui/components/useDraggableDialog.ts')
    expect(hook).toContain("addEventListener('pointermove'")
    expect(hook).toContain('setPointerCapture')
    expect(hook).toContain('clampDragOffset')
    expect(hook).toContain('resetKey')
    expect(hook).toContain('DRAG_MIN_VISIBLE')
    // 标题栏上的按钮不触发拖动（避免点关闭时拖动窗口）
    expect(hook).toContain("closest('button, a, input, select, textarea')")
    const dialog = src('ui/components/Dialog.tsx')
    expect(dialog).toContain('useDraggableDialog')
    expect(dialog).toContain('onDoubleClick')
    expect(dialog).toContain('translate(')
  })

  it('CSS：拖动时禁用动画/文本选择，光标为 move', () => {
    const css = readFileSync(fileURLToPath(new URL('../../src/app/styles/global.css', import.meta.url)), 'utf8')
    expect(css).toContain('.mm-dialog.is-draggable .mm-dialog-title')
    expect(css).toContain('cursor: move')
    expect(css).toContain('touch-action: none')
    expect(css).toContain('.mm-dialog.is-dragging')
    // 入场动画的 transform 会盖住内联 translate：移动后必须关掉动画
    expect(css).toContain('.mm-dialog.is-moved')
    const dialog = src('ui/components/Dialog.tsx')
    expect(dialog).toContain('is-moved')
  })
})
