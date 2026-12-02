/** 0.23.4：引申图里 nc 含义的视觉标记（文字层 [nc] 徽标 + Mermaid 节点 [nc] 前缀） */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'
import {
  NC_TEXT_PREFIX,
  annotateNcLines,
  effectiveNcLabels,
  highlightNcNodesInSvg,
  markMermaidSvgString,
  normalizeNcLabel,
  textMatchesNc,
} from '../../src/ui/study/lib/nc-visual'
import { DerivationTextView } from '../../src/ui/study/components/DerivationPanel'
import { MarkdownText } from '../../src/ui/study/components/DerivationMarkdown'
import { GenerativeMemoryStage } from '../../src/ui/study/components/GenerativeMemoryStage'

const TEXT = [
  '本义/核心义：ad-（向）+ dress（导向）→ 把某物或某人导向、对准某处或某人',
  '- 把位置导向某处 → 地址（n.）',
  '- 把话导向听众 → 演讲、致辞、演说',
  '- 把话导向得体 → 说话的技巧',
  '逻辑：核心「导向/对准」，分别落到空间位置、言语对象、称呼。',
].join('\n')

describe('0.23.4 · nc 视觉标记（纯函数）', () => {
  it('normalizeNcLabel：去词性/括号/标点/空白', () => {
    expect(normalizeNcLabel('（n.）说话的技巧')).toBe('说话的技巧')
    expect(normalizeNcLabel('[vt.] 与…说话')).toBe('与…说话'.replace('…', ''))
    expect(normalizeNcLabel('  地址 ')).toBe('地址')
    expect(normalizeNcLabel('')).toBe('')
  })

  it('effectiveNcLabels：去重 + 过滤 <2 字', () => {
    expect(effectiveNcLabels(['地址', '地', '地址', ''])).toEqual(['地址'])
    expect(effectiveNcLabels(null)).toEqual([])
  })

  it('textMatchesNc：行内含 nc 含义即命中；半角/全角差异不影响', () => {
    expect(textMatchesNc('- 把话导向得体 → 说话的技巧', ['说话的技巧'])).toBe(true)
    expect(textMatchesNc('- 把话导向得体 → 说话的技巧', ['（说话的技巧）'])).toBe(true)
    expect(textMatchesNc('- 把位置导向某处 → 地址（n.）', ['说话的技巧'])).toBe(false)
  })

  it('annotateNcLines：只标命中行，空行保留', () => {
    const annotated = annotateNcLines(TEXT, ['说话的技巧'])
    expect(annotated).toHaveLength(5)
    expect(annotated.filter((item) => item.isNc)).toHaveLength(1)
    expect(annotated[3]).toMatchObject({ isNc: true })
    expect(annotated[1]).toMatchObject({ isNc: false })
  })

  it('markMermaidSvgString：命中节点加 [nc] 前缀，重复调用不叠加', () => {
    const svg = '<svg><text x="1" y="2">说话的技巧</text><text>地址</text></svg>'
    const once = markMermaidSvgString(svg, ['说话的技巧'])
    expect(once.marked).toBe(1)
    expect(once.svg).toContain(`${NC_TEXT_PREFIX}说话的技巧`)
    expect(once.svg).not.toContain(`${NC_TEXT_PREFIX}地址`)
    const twice = markMermaidSvgString(once.svg, ['说话的技巧'])
    expect(twice.svg).toBe(once.svg)
    // 无标签时原样返回
    expect(markMermaidSvgString(svg, []).svg).toBe(svg)
  })
})

describe('0.23.4 · 渲染层', () => {
  it('MarkdownText 命中行：加 nc 徽标 + class', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownText, { text: TEXT, ncLabels: ['说话的技巧'] }),
    )
    expect(html).toContain('derivation-md-nc')
    expect(html).toContain('derivation-md-nc-badge')
    expect(html).toContain('data-nc="1"')
    // 只标一条
    expect(html.split('derivation-md-nc-badge').length - 1).toBe(1)
  })

  it('MarkdownText 不传 ncLabels 时与旧行为一致', () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, { text: TEXT }))
    expect(html).not.toContain('derivation-md-nc')
  })

  it('DerivationTextView 纯文本模式：命中行加 [nc] 前缀', () => {
    const html = renderToStaticMarkup(
      createElement(DerivationTextView, { text: TEXT, markdown: false, ncLabels: ['说话的技巧'] }),
    )
    expect(html).toContain(`${NC_TEXT_PREFIX}把话导向得体`)
  })

  it('DerivationTextView 无命中时原样输出（不带任何标记）', () => {
    const html = renderToStaticMarkup(
      createElement(DerivationTextView, { text: TEXT, markdown: false, ncLabels: ['不存在的词'] }),
    )
    expect(html).not.toContain(NC_TEXT_PREFIX)
  })

  it('生成式记忆：阶段1 的引申图文字也标注 nc', () => {
    const html = renderToStaticMarkup(
      createElement(GenerativeMemoryStage, {
        open: true,
        word: 'address',
        rootLabel: '导向',
        text: TEXT,
        mermaid: '',
        showMermaid: false,
        rootFontScale: 1,
        clicksRequired: 3,
        perScreen: 2,
        meanings: [
          { meaningId: 'm1', cn: '地址' },
          { meaningId: 'm2', cn: '说话的技巧' },
        ],
        initialNc: ['m2'],
        onSaveNc: () => undefined,
        onClose: () => undefined,
        initialPhase: 1,
      } as never),
    )
    expect(html).toContain('derivation-md-nc')
    expect(html).toContain('generative-nc-list')
  })
})

describe('0.23.4 · Mermaid 节点覆盖（p / text / span）', () => {
  it('markMermaidSvgString 支持 <span><p>文字</p></span> 结构', () => {
    const svg =
      '<svg><g class="node"><span class="nodeLabel markdown-node-label"><p>包含</p></span></g>' +
      '<g class="node"><span class="nodeLabel markdown-node-label"><p>拥抱</p></span></g></svg>'
    const result = markMermaidSvgString(svg, ['包含'])
    expect(result.marked).toBe(1)
    expect(result.svg).toContain('<p>[nc] 包含</p>')
    expect(result.svg).toContain('<p>拥抱</p>')
  })

  it('highlightNcNodesInSvg 不跳过已带 [nc] 前缀的节点（否则描边永远不生效）', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../src/ui/study/lib/nc-visual.ts', import.meta.url)),
      'utf8',
    )
    expect(source).toContain("replace(/^\\[nc\\]\\s*/i, '')")
    expect(source).not.toContain("if (!text || text.startsWith(NC_TEXT_PREFIX.trim())) continue")
  })

  it('highlightNcNodesInSvg：无 DOM 时返回 0，不抛错', () => {
    expect(() => highlightNcNodesInSvg(null, ['包含'])).not.toThrow()
    expect(highlightNcNodesInSvg(null, ['包含'])).toBe(0)
    expect(() => highlightNcNodesInSvg(undefined, [])).not.toThrow()
  })
})
