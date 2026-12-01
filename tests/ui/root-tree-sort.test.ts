/**
 * 0.21.0：词根缀树「按不熟悉排名」+ 词级不熟悉度聚合（纯函数，node 环境）。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  buildRootAffixTree,
  normalizeUnfamiliarity,
  wordUnfamiliarityFromStats,
} from '../../src/data/root-affix-tree'
import type { RootAffixTreeNode, RootAffixTreeResult, RootAffixTreeWordInput } from '../../src/data/root-affix-tree'
import {
  countNodesWithUnfamiliarity,
  sortRootTree,
  sortTreeNodes,
  unfamiliarityPercent,
} from '../../src/ui/root-tree/root-tree-model'
import { RootTreeView } from '../../src/ui/root-tree/RootTreeView'

function word(
  wordId: string,
  headword: string,
  parts: Array<{ type: string; text: string; meaning: string }>,
  unfamiliarity?: number | null,
): RootAffixTreeWordInput {
  return {
    wordId,
    headword,
    rootEtymology: { parts },
    ...(unfamiliarity === undefined ? {} : { unfamiliarity }),
  }
}

function node(text: string, avg: number | null, wordCount = 1): RootAffixTreeNode {
  return {
    type: 'prefix',
    text,
    wordCount,
    words: [],
    meanings: [],
    unfamiliarity: { avg, max: avg, words: avg == null ? 0 : 1, source: avg == null ? null : 'word' },
  }
}

describe('0.21.0 · 词级不熟悉度聚合', () => {
  it('normalizeUnfamiliarity：钳制到 0–1，非法值 null', () => {
    expect(normalizeUnfamiliarity(0.42)).toBeCloseTo(0.42)
    expect(normalizeUnfamiliarity(-1)).toBe(0)
    expect(normalizeUnfamiliarity(5)).toBe(1)
    expect(normalizeUnfamiliarity(null)).toBeNull()
    expect(normalizeUnfamiliarity('abc')).toBeNull()
    expect(normalizeUnfamiliarity(Number.NaN)).toBeNull()
  })

  it('wordUnfamiliarityFromStats：各含义 clicks/encounters 均值；无 encounters → null', () => {
    expect(wordUnfamiliarityFromStats({ a: { clicks: 1, encounters: 2 }, b: { clicks: 0, encounters: 2 } })).toBeCloseTo(0.25)
    expect(wordUnfamiliarityFromStats({ a: { clicks: 0, encounters: 0 } })).toBeNull()
    expect(wordUnfamiliarityFromStats({})).toBeNull()
    expect(wordUnfamiliarityFromStats(null)).toBeNull()
    // 缺字段按 0 处理
    expect(wordUnfamiliarityFromStats({ a: {} })).toBeNull()
  })

  it('树上节点聚合：均值/最高/有数据词数；无数据节点为 null 且 words=0', () => {
    const tree = buildRootAffixTree([
      word('w1', 'embrace', [{ type: 'prefix', text: 'em-', meaning: '进入' }], 0.2),
      word('w2', 'enable', [{ type: 'prefix', text: 'em-', meaning: '进入' }], 0.8),
      word('w3', 'undo', [{ type: 'prefix', text: 'un-', meaning: '不' }]),
    ])
    const em = tree.groups[0]?.nodes.find((item) => item.text === 'em')
    expect(em?.unfamiliarity.avg).toBeCloseTo(0.5)
    expect(em?.unfamiliarity.max).toBeCloseTo(0.8)
    expect(em?.unfamiliarity.words).toBe(2)
    const un = tree.groups[0]?.nodes.find((item) => item.text === 'un')
    expect(un?.unfamiliarity).toEqual({ avg: null, max: null, words: 0, source: null })
  })

  it('partStats 优先：同一词根缀自身被标记不熟悉时用它（source=part）', () => {
    const tree = buildRootAffixTree([
      {
        wordId: 'w1',
        headword: 'embrace',
        rootEtymology: { parts: [{ type: 'prefix', text: 'em-', meaning: '进入' }] },
        unfamiliarity: 0.1,
        partUnfamiliarity: { 'prefix:em': 0.9 },
      },
      word('w2', 'enable', [{ type: 'prefix', text: 'em-', meaning: '进入' }], 0.3),
    ])
    const em = tree.groups[0]?.nodes[0]
    // 只有 w1 有 part 级数据 → 用 part 级（0.9），不退化成单词级的 (0.1+0.3)/2
    expect(em?.unfamiliarity.source).toBe('part')
    expect(em?.unfamiliarity.avg).toBeCloseTo(0.9)
    expect(em?.unfamiliarity.words).toBe(1)
  })

  it('无 partStats 时退化为单词含义级（source=word）', () => {
    const tree = buildRootAffixTree([word('w1', 'undo', [{ type: 'prefix', text: 'un-', meaning: '不' }], 0.4)])
    expect(tree.groups[0]?.nodes[0]?.unfamiliarity.source).toBe('word')
    expect(tree.groups[0]?.nodes[0]?.unfamiliarity.avg).toBeCloseTo(0.4)
  })

  it('同一词重复出现时只记一次不熟悉度（后值不累加词数）', () => {
    const tree = buildRootAffixTree([
      word('w1', 'undo', [{ type: 'prefix', text: 'un-', meaning: '不' }], 0.4),
      word('w1', 'undo', [{ type: 'prefix', text: 'un-', meaning: '不' }], 0.4),
    ])
    expect(tree.groups[0]?.nodes[0]?.unfamiliarity.words).toBe(1)
    expect(tree.groups[0]?.nodes[0]?.unfamiliarity.avg).toBeCloseTo(0.4)
  })
})

describe('0.21.0 · 按不熟悉排名排序', () => {
  it('sortTreeNodes：不熟悉度降序，无数据排最后，再按词数/文本', () => {
    const nodes = [node('a', null), node('b', 0.1), node('c', 0.9), node('d', 0.5, 3)]
    expect(sortTreeNodes(nodes, 'unfamiliarity').map((item) => item.text)).toEqual(['c', 'd', 'b', 'a'])
    // default 不改顺序
    expect(sortTreeNodes(nodes, 'default').map((item) => item.text)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('sortTreeNodes：同均值按最高值，再按词数降序，最后按文本升序', () => {
    const a: RootAffixTreeNode = { ...node('zz', 0.5, 1), unfamiliarity: { avg: 0.5, max: 0.5, words: 1, source: 'part' } }
    const b: RootAffixTreeNode = { ...node('aa', 0.5, 1), unfamiliarity: { avg: 0.5, max: 0.9, words: 1, source: 'part' } }
    const c: RootAffixTreeNode = { ...node('mm', 0.5, 5), unfamiliarity: { avg: 0.5, max: 0.5, words: 1, source: 'part' } }
    // b 的 max 更高（aa），c 词数更多但 avg/max 相同 → 先按 max 排，再按文本
    expect(sortTreeNodes([a, b, c], 'unfamiliarity').map((item) => item.text)).toEqual(['aa', 'mm', 'zz'])
  })

  it('sortRootTree：只重排各组节点，组顺序与 stats 不变', () => {
    const tree: RootAffixTreeResult = {
      ok: true,
      groups: [
        { type: 'prefix', label: '前缀', nodes: [node('x', 0.1), node('y', 0.7)] },
        { type: 'root', label: '词根', nodes: [node('p', null), node('q', 0.3)] },
      ],
      stats: { words: 4, wordsWithEtymology: 4, affixes: 4, meanings: 0 },
    }
    const sorted = sortRootTree(tree, 'unfamiliarity')
    expect(sorted.groups.map((group) => group.type)).toEqual(['prefix', 'root'])
    expect(sorted.groups[0]?.nodes.map((item) => item.text)).toEqual(['y', 'x'])
    expect(sorted.groups[1]?.nodes.map((item) => item.text)).toEqual(['q', 'p'])
    expect(sorted.stats).toEqual(tree.stats)
    // default 原样返回（同一个引用）
    expect(sortRootTree(tree, 'default')).toBe(tree)
  })

  it('countNodesWithUnfamiliarity / unfamiliarityPercent', () => {
    const tree: RootAffixTreeResult = {
      ok: true,
      groups: [{ type: 'prefix', label: '前缀', nodes: [node('x', 0.2), node('y', null)] }],
      stats: { words: 2, wordsWithEtymology: 2, affixes: 2, meanings: 0 },
    }
    expect(countNodesWithUnfamiliarity(tree)).toBe(1)
    expect(unfamiliarityPercent(0.42)).toBe('42%')
    expect(unfamiliarityPercent(null)).toBe('—')
    expect(unfamiliarityPercent(undefined)).toBe('—')
  })
})

describe('0.21.0 · 树视图渲染', () => {
  const tree: RootAffixTreeResult = {
    ok: true,
    groups: [
      {
        type: 'prefix',
        label: '前缀',
        nodes: [
          { ...node('em', 0.62, 7), meanings: [{ text: '进入', count: 3, words: ['embrace'] }] },
          node('un', null, 2),
        ],
      },
    ],
    stats: { words: 9, wordsWithEtymology: 9, affixes: 2, meanings: 1 },
  }

  it('排序按钮 + 不熟悉度标签（无数据不显示标签）', () => {
    const html = renderToStaticMarkup(
      createElement(RootTreeView, { tree, sort: 'unfamiliarity', onToggleSort: () => undefined }),
    )
    expect(html).toContain('data-testid="rt-sort-toggle"')
    expect(html).toContain('按不熟悉排名 ✓')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('data-testid="rt-node-unfamiliar"')
    expect(html).toContain('不熟悉 62%')
    expect(html).toContain('已按不熟悉排名（1 个有学习数据）')
  })

  it('默认排序时不显示 ✓，也不显示排序提示', () => {
    const html = renderToStaticMarkup(createElement(RootTreeView, { tree, sort: 'default', onToggleSort: () => undefined }))
    expect(html).toContain('按不熟悉排名')
    expect(html).not.toContain('按不熟悉排名 ✓')
    expect(html).not.toContain('已按不熟悉排名')
  })

  it('不传 onToggleSort 时不渲染排序按钮（保持旧用法）', () => {
    const html = renderToStaticMarkup(createElement(RootTreeView, { tree }))
    expect(html).not.toContain('rt-sort-toggle')
  })
})
