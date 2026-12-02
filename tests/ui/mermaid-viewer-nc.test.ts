/** 0.23.6：Mermaid 全屏查看器也要 nc 高亮 + 顶部显示单词/核心义 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import { MermaidZoomViewer, extractRootParagraphLocal } from '../../src/ui/study/components/DerivationPanel'

const SVG = '<svg><g class="node"><span class="nodeLabel"><p>包含（nc）</p></span></g></svg>'
const src = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')

describe('0.23.6 · MermaidZoomViewer', () => {
  it('顶部显示 单词 + 生成元 + 本义/核心义文字', () => {
    const html = renderToStaticMarkup(
      createElement(MermaidZoomViewer, {
        svg: SVG,
        onClose: () => undefined,
        ncLabels: ['包含'],
        headword: 'administration',
        rootLabel: '服务/管理',
        rootParagraph: '本义/核心义：ad-（朝向）+ ministrare（服务）→ 为某人提供服务',
      }),
    )
    expect(html).toContain('mermaid-viewer-headword')
    expect(html).toContain('administration')
    expect(html).toContain('data-testid="mermaid-viewer-root"')
    expect(html).toContain('生成元：服务/管理')
    expect(html).toContain('本义/核心义：ad-（朝向）')
  })

  it('没有生成元信息时不渲染那条（不占空间）', () => {
    const html = renderToStaticMarkup(
      createElement(MermaidZoomViewer, { svg: SVG, onClose: () => undefined }),
    )
    expect(html).not.toContain('mermaid-viewer-root')
    expect(html).not.toContain('mermaid-viewer-headword')
  })

  it('全屏 svg 容器带 ref 并在挂载后高亮 nc 节点（否则全屏里没有描边）', () => {
    const html = renderToStaticMarkup(
      createElement(MermaidZoomViewer, { svg: SVG, onClose: () => undefined, ncLabels: ['包含'] }),
    )
    expect(html).toContain('mermaid-viewer-canvas')
    const component = src('ui/study/components/DerivationPanel.tsx')
    expect(component).toContain('highlightNcNodesInSvg(canvasRef.current, ncLabels)')
    expect(component).toContain('ref={canvasRef}')
  })

  it('CSS：全屏查看器里也有 nc 节点样式（描边/文字颜色/发光）', () => {
    const css = src('ui/study/styles/study.css')
    expect(css).toContain('.mermaid-viewer .mmd-nc-node > rect')
    expect(css).toContain('.mermaid-viewer g.mmd-nc-node')
    expect(css).toContain('.mermaid-viewer-root')
  })

  it('面板与生成式记忆都把 root 信息透传给预览（全屏才有内容可显示）', () => {
    const panel = src('ui/study/components/DerivationPanel.tsx')
    expect(panel).toContain('rootParagraph')
    expect(panel).toContain('extractRootParagraphLocal(content.text)')
    const stage = src('ui/study/components/GenerativeMemoryStage.tsx')
    expect(stage).toContain('headword={word}')
    expect(stage).toContain('rootParagraph ? { rootParagraph }')
  })
})

describe('0.23.6 · extractRootParagraphLocal', () => {
  it('取「本义/核心义」那一行，去掉列表符号', () => {
    expect(extractRootParagraphLocal('- 本义/核心义：ad- → 导向')).toBe('本义/核心义：ad- → 导向')
    expect(extractRootParagraphLocal('随便一行\n本义/核心义：x')).toBe('本义/核心义：x')
    expect(extractRootParagraphLocal('')).toBe('')
    expect(extractRootParagraphLocal(undefined)).toBe('')
  })
})
