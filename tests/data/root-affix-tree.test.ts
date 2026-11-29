/** 0.20.0/task-345：词根缀树数据层（纯函数）单测 */
import { describe, expect, it } from 'vitest'
import {
  applyRootAffixTreeOverrides,
  buildRootAffixTree,
  collectRootAffixAiRequests,
  mergeAffixMeanings,
  normalizeAffixMeaning,
} from '../../src/data/root-affix-tree'
import type { RootAffixTreeWordInput } from '../../src/data/root-affix-tree'

function word(
  wordId: string,
  headword: string,
  parts: Array<{ type?: string; text?: string; meaning?: string }>,
): RootAffixTreeWordInput {
  return { wordId, headword, rootEtymology: { parts } }
}

describe('normalizeAffixMeaning / mergeAffixMeanings', () => {
  it('trim、全角标点转半角、去尾部标点', () => {
    expect(normalizeAffixMeaning('  进入，  ')).toBe('进入')
    expect(normalizeAffixMeaning('进入；')).toBe('进入')
    expect(normalizeAffixMeaning('（进入）')).toBe('(进入)')
    expect(normalizeAffixMeaning('a，b')).toBe('a,b')
    expect(normalizeAffixMeaning('   ')).toBe('')
    // 全角标点先转半角，故中间「、」→「,」，尾部「。」去掉
    expect(normalizeAffixMeaning('进入、使进入。')).toBe('进入,使进入')
  })

  it('拆词 → 归一化 → 去重 → 计数排序', () => {
    const merged = mergeAffixMeanings(['进入、使进入', '进入，', '进入'])
    expect(merged.map((item) => [item.text, item.count])).toEqual([
      ['进入', 3],
      ['使进入', 1],
    ])
  })

  it('空 / 非数组输入返回空数组', () => {
    expect(mergeAffixMeanings([])).toEqual([])
    expect(mergeAffixMeanings(['', '  ', '，，'])).toEqual([])
  })
})

describe('buildRootAffixTree', () => {
  it('① 同词根不同含义合并去重计数（em- 进入 / 进入、使进入）', () => {
    const result = buildRootAffixTree([
      word('w1', 'embrace', [{ type: 'prefix', text: 'em-', meaning: '进入' }]),
      word('w2', 'enable', [{ type: 'prefix', text: 'em-', meaning: '进入、使进入' }]),
    ])
    expect(result.ok).toBe(true)
    const node = result.groups[0]?.nodes[0]
    expect(node).toMatchObject({ type: 'prefix', text: 'em', wordCount: 2 })
    // 「进入」出现 2 次排前；「使进入」1 次；同 count 按首次出现顺序
    expect(node?.meanings.map((m) => [m.text, m.count])).toEqual([
      ['进入', 2],
      ['使进入', 1],
    ])
    expect(node?.meanings[0]?.words).toEqual(['embrace', 'enable'])
    expect(result.stats).toEqual({ words: 2, wordsWithEtymology: 2, affixes: 1, meanings: 2 })
  })

  it('② 多词同 affix 合并 wordCount/words（去重 + 截断上限）', () => {
    const words = Array.from({ length: 7 }, (_, index) =>
      word(`w${index}`, `unword${index}`, [{ type: 'prefix', text: 'un-', meaning: '不' }]),
    )
    const result = buildRootAffixTree(words, { maxWordsPerNode: 3 })
    const node = result.groups[0]?.nodes[0]
    expect(node?.wordCount).toBe(7)
    expect(node?.words).toEqual(['unword0', 'unword1', 'unword2'])
    expect(node?.meanings).toEqual([{ text: '不', count: 7, words: ['unword0', 'unword1', 'unword2', 'unword3', 'unword4'] }])

    // 同一 wordId 重复出现不重复计 wordCount
    const dup = buildRootAffixTree([
      word('w1', 'undo', [{ type: 'prefix', text: 'un-', meaning: '不' }]),
      word('w1', 'undo', [{ type: 'prefix', text: 'un-', meaning: '不' }]),
    ])
    expect(dup.groups[0]?.nodes[0]?.wordCount).toBe(1)
  })

  it('③ 组顺序 前缀→词根→后缀→其他；节点 wordCount 降序、同数按 text 字母序；含义 count 降序同数按首次出现序', () => {
    const result = buildRootAffixTree([
      word('w1', 'panorama', [
        { type: 'suffix', text: '-orama', meaning: '景象' },
        { type: 'other', text: 'x', meaning: '其它' },
        { type: 'root', text: 'pan', meaning: '全部' },
        { type: 'prefix', text: 'pan-', meaning: '全部' },
      ]),
      word('w2', 'panacea', [
        { type: 'prefix', text: 'pan-', meaning: '全部' },
        { type: 'root', text: 'pan', meaning: '全部、所有' },
      ]),
      word('w3', 'pandemic', [
        { type: 'prefix', text: 'pan-', meaning: '全部' },
        { type: 'root', text: 'dem', meaning: '人民' },
      ]),
      word('w4', 'company', [{ type: 'root', text: 'pan', meaning: '面包' }]),
    ])
    expect(result.groups.map((group) => group.type)).toEqual(['prefix', 'root', 'suffix', 'other'])
    expect(result.groups.map((group) => group.label)).toEqual(['前缀', '词根', '后缀', '其他'])

    const prefixNodes = result.groups[0]?.nodes ?? []
    expect(prefixNodes.map((node) => node.text)).toEqual(['pan'])
    expect(prefixNodes[0]?.wordCount).toBe(3)

    const rootNodes = result.groups[1]?.nodes ?? []
    // pan:3 词 > dem:1 > 其余同数 1 按 text 字母序
    expect(rootNodes.map((node) => [node.text, node.wordCount])).toEqual([
      ['pan', 3],
      ['dem', 1],
    ])
    // pan 的含义：「全部」2 次 → 「所有」1 次 → 「面包」1 次（同数按首次出现顺序，所有在前）
    expect(rootNodes[0]?.meanings.map((m) => [m.text, m.count])).toEqual([
      ['全部', 2],
      ['所有', 1],
      ['面包', 1],
    ])
    // 同 wordCount 时按 text 字母序
    const sorted = buildRootAffixTree([
      word('a', 'a1', [{ type: 'root', text: 'zzz', meaning: 'x' }]),
      word('b', 'b1', [{ type: 'root', text: 'aaa', meaning: 'y' }]),
    ])
    expect(sorted.groups[0]?.nodes.map((node) => node.text)).toEqual(['aaa', 'zzz'])
  })

  it('③b splitMeanings:false 时整段含义作为一个 token', () => {
    const result = buildRootAffixTree(
      [word('w1', 'abc', [{ type: 'root', text: 'a', meaning: '进入、使进入' }])],
      { splitMeanings: false },
    )
    // splitMeanings:false 只影响拆分，不影响全角标点归一化（展示保留归一化后写法）
    expect(result.groups[0]?.nodes[0]?.meanings.map((m) => m.text)).toEqual(['进入,使进入'])
  })

  it('⑥ 空输入 ok:false reason=no-words；无词源 ok:false reason=no-root-etymology；脏数据跳过并计入 stats', () => {
    expect(buildRootAffixTree([])).toMatchObject({
      ok: false,
      reason: 'no-words',
      groups: [],
      stats: { words: 0, wordsWithEtymology: 0, affixes: 0, meanings: 0 },
    })
    expect(buildRootAffixTree([{ wordId: 'w1', headword: 'abc' }])).toMatchObject({
      ok: false,
      reason: 'no-root-etymology',
      groups: [],
    })
    // 脏数据：text 空 / meaning 空 / 无 parts / 同词重复 part / 无 wordId 且无 headword
    const dirty = buildRootAffixTree([
      { wordId: 'w1', headword: 'bad1', rootEtymology: { parts: [{ type: 'prefix', text: '  ', meaning: 'x' }] } },
      { wordId: 'w2', headword: 'bad2', rootEtymology: { parts: [{ type: 'prefix', text: 'un-', meaning: '  ' }] } },
      { wordId: 'w3', headword: 'bad3', rootEtymology: { parts: [] } },
      { wordId: '', headword: '', rootEtymology: { parts: [{ type: 'prefix', text: 'un-', meaning: '不' }] } },
      word('w4', 'undo', [
        { type: 'prefix', text: 'un-', meaning: '不' },
        { type: 'prefix', text: 'un-', meaning: '不' },
      ]),
    ])
    expect(dirty.ok).toBe(true)
    expect(dirty.stats.words).toBe(5)
    expect(dirty.stats.wordsWithEtymology).toBe(1)
    expect(dirty.stats.affixes).toBe(1)
    expect(dirty.groups[0]?.nodes[0]).toMatchObject({ text: 'un', wordCount: 1, words: ['undo'] })
  })

  it('不抛错：null / 非数组输入容错', () => {
    expect(() => buildRootAffixTree(null as unknown as RootAffixTreeWordInput[])).not.toThrow()
    expect(buildRootAffixTree(null as unknown as RootAffixTreeWordInput[]).ok).toBe(false)
  })
})

describe('applyRootAffixTreeOverrides', () => {
  const base = buildRootAffixTree([
    word('w1', 'embrace', [{ type: 'prefix', text: 'em-', meaning: '进入' }]),
    word('w2', 'enable', [{ type: 'prefix', text: 'em-', meaning: '使进入' }]),
  ])

  it('④ override 生效、原 meanings 保留、返回新树（不可变）', () => {
    const override = { meanings: ['使…进入'], at: 1700000000000, source: 'ai' as const, model: 'm1' }
    const next = applyRootAffixTreeOverrides(base, { 'prefix:EM-': override })
    const node = next.groups[0]?.nodes[0]
    expect(node?.override).toEqual(override)
    // UI 优先展示 override.meanings，原始 meanings 原样保留
    expect(node?.override?.meanings).toEqual(['使…进入'])
    expect(node?.meanings.map((m) => m.text)).toEqual(['进入', '使进入'])
    // 不可变：原树不受影响
    expect(base.groups[0]?.nodes[0]?.override).toBeUndefined()
    expect(next).not.toBe(base)
    expect(next.groups).not.toBe(base.groups)
    expect(next.groups[0]).not.toBe(base.groups[0])
  })

  it('override 无效 / key 不命中时原样返回（内容不变）', () => {
    const untouched = applyRootAffixTreeOverrides(base, {})
    expect(untouched.groups).toEqual(base.groups)
    const invalid = applyRootAffixTreeOverrides(base, {
      'prefix:em': { meanings: ['  ', '，，'], at: 1, source: 'user' },
      badkey: { meanings: ['x'], at: 1, source: 'user' },
      'prefix:unknown': { meanings: ['x'], at: 1, source: 'user' },
    })
    expect(invalid.groups[0]?.nodes[0]?.override).toBeUndefined()
  })
})

describe('collectRootAffixAiRequests', () => {
  it('⑤ 输出每个词根缀的合并后含义集，顺序与树一致', () => {
    const tree = buildRootAffixTree([
      word('w1', 'panorama', [
        { type: 'suffix', text: '-orama', meaning: '景象' },
        { type: 'prefix', text: 'pan-', meaning: '全部、所有' },
      ]),
      word('w2', 'pandemic', [{ type: 'prefix', text: 'pan-', meaning: '全部' }]),
    ])
    const requests = collectRootAffixAiRequests(tree)
    expect(requests).toEqual([
      { key: 'prefix:pan', type: 'prefix', text: 'pan', meanings: ['全部', '所有'], words: ['panorama', 'pandemic'] },
      { key: 'suffix:orama', type: 'suffix', text: 'orama', meanings: ['景象'], words: ['panorama'] },
    ])
    // 有 override 时输入仍用原始 meanings（override 不回流）
    const withOverride = applyRootAffixTreeOverrides(tree, {
      'prefix:pan': { meanings: ['全'], at: 1, source: 'ai' },
    })
    expect(collectRootAffixAiRequests(withOverride)[0]?.meanings).toEqual(['全部', '所有'])
  })

  it('空树返回空数组', () => {
    expect(collectRootAffixAiRequests(buildRootAffixTree([]))).toEqual([])
  })
})
