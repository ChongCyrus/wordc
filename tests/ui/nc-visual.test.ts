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
  markMermaidLine,
  markMermaidSource,
  markMermaidSvgString,
  mermaidLineLabel,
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

describe('0.23.5 · Mermaid 源码层标记（修「节点只剩 [nc]、含义被裁掉」）', () => {
  it('mindmap 纯文本行：命中加（nc）后缀', () => {
    expect(markMermaidLine('    行政', ['行政'])).toBe('    行政（nc）')
    expect(markMermaidLine('    管理', ['行政'])).toBeNull()
  })

  it('带形状的节点：标记插在闭合符号之前（不破坏形状语法）', () => {
    expect(markMermaidLine('  root((服务/管理))', ['服务/管理'])).toBe('  root((服务/管理（nc）))')
    expect(markMermaidLine('  a[行政]', ['行政'])).toBe('  a[行政（nc）]')
    expect(markMermaidLine('  b{实施}', ['实施'])).toBe('  b{实施（nc）}')
  })

  it('语法行 / 注释行不动', () => {
    for (const line of ['mindmap', '  root((x))'.replace('x', '管理'), 'graph LR', '%% 注释', 'classDef foo fill:#fff', 'end']) {
      if (line.includes('管理')) continue
      expect(markMermaidLine(line, ['管理'])).toBeNull()
    }
    expect(mermaidLineLabel('mindmap')).toBeNull()
  })

  it('markMermaidSource：整段只标命中行，个数正确，幂等', () => {
    const src = ['mindmap', '  root((服务/管理))', '    行政', '    管理', '    机构实体'].join('\n')
    const once = markMermaidSource(src, ['行政', '机构实体'])
    expect(once.marked).toBe(2)
    expect(once.source).toContain('行政（nc）')
    expect(once.source).toContain('机构实体（nc）')
    expect(once.source).not.toContain('管理（nc）')
    // 幂等：再次调用不叠加
    const twice = markMermaidSource(once.source, ['行政', '机构实体'])
    expect(twice.source).toBe(once.source)
  })

  it('normalizeNcLabel 会剥掉（nc）/ [nc] 标记，避免重复匹配', () => {
    expect(normalizeNcLabel('行政（nc）')).toBe('行政')
    expect(normalizeNcLabel('[nc] 行政')).toBe('行政')
  })

  it('源码层标记（而不是渲染后插字）：组件先 markMermaidSource 再 render', () => {
    const panel = readFileSync(
      fileURLToPath(new URL('../../src/ui/study/components/DerivationPanel.tsx', import.meta.url)),
      'utf8',
    )
    // 2026-12-06：链路变为 sanitize（修 mindmap 半角[]语法冲突）→ mark → render。
    // 语义不变：仍是「渲染前在源码层标记」，故断言两条都要在，且 mark 在 render 之前。
    expect(panel).toContain('sanitizeMermaidSource(raw).source')
    expect(panel).toContain('markMermaidSource(sanitized, ncLabels).source')
    const sanitizeIdx = panel.indexOf('sanitizeMermaidSource(raw).source')
    const markIdx = panel.indexOf('markMermaidSource(sanitized, ncLabels).source')
    expect(sanitizeIdx).toBeGreaterThan(0)
    expect(markIdx, 'mark 必须在 sanitize 之后').toBeGreaterThan(sanitizeIdx)
    // 渲染后插文字的老做法必须移除（否则节点被裁）
    expect(panel).not.toContain('markMermaidSvgString(rendered.svg')
  })
})
