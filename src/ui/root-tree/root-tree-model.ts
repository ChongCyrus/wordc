/**
 * 0.20.0/task-348：词根缀树页的纯逻辑（无 React、无 IO）。
 *
 * 职责：
 * - 把「词 → 树」的构建包一层（统一 maxWordsPerNode=5，override 应用）；
 * - 搜索过滤（按词根缀文本 / 含义文本）；
 * - 节点展示用的含义视图（override 优先，可切回原始含义）；
 * - 分页取词的批大小常量。
 */
import {
  buildRootAffixTree,
  applyRootAffixTreeOverrides,
} from '../../data'
import type {
  RootAffixTreeNode,
  RootAffixTreeOverrideMap,
  RootAffixTreeResult,
  RootAffixTreeWordInput,
} from '../../data'

/** 每个节点保留的代表词上限（任务书：≤5） */
export const ROOT_TREE_NODE_WORDS_LIMIT = 5
/** 「全部英语词根缀」分批拉词的批大小（任务书：≤500/批） */
export const ROOT_TREE_WORD_PAGE_SIZE = 500
/** 「全部英语词根缀」最多累计的词数（防 OOM） */
export const ROOT_TREE_ALL_MAX_WORDS = 20000

/** Word（data 层）→ 树输入；只取 wordId/headword/deckId/rootEtymology */
export function toRootAffixTreeWordInput(word: {
  id?: string
  wordId?: string
  headword?: string
  deckId?: string
  rootEtymology?: RootAffixTreeWordInput['rootEtymology']
}): RootAffixTreeWordInput {
  const wordId = String(word.wordId ?? word.id ?? '').trim()
  const headword = String(word.headword ?? '').trim()
  return {
    wordId,
    headword,
    ...(word.deckId ? { deckId: word.deckId } : {}),
    ...(word.rootEtymology ? { rootEtymology: word.rootEtymology } : {}),
  }
}

/** 构建树（并可选应用 override）；入口统一走这里，保证 UI 口径一致 */
export function buildRootTreeForWords(
  words: RootAffixTreeWordInput[],
  overrides?: RootAffixTreeOverrideMap | null,
): RootAffixTreeResult {
  const tree = buildRootAffixTree(words, { maxWordsPerNode: ROOT_TREE_NODE_WORDS_LIMIT })
  if (!overrides || Object.keys(overrides).length === 0) return tree
  return applyRootAffixTreeOverrides(tree, overrides)
}

/** 节点 key（与数据层 `${type}:${text}` 一致） */
export function rootTreeNodeKey(node: Pick<RootAffixTreeNode, 'type' | 'text'>): string {
  return `${node.type}:${node.text}`
}

/** 节点展示含义：有 override 且 mode='override' 时用覆盖含义，否则原始合并含义 */
export function nodeMeaningTexts(
  node: RootAffixTreeNode,
  mode: 'override' | 'raw',
): string[] {
  if (mode === 'override' && node.override && node.override.meanings.length > 0) {
    return [...node.override.meanings]
  }
  return node.meanings.map((meaning) => meaning.text)
}

/** 节点是否有可切换的覆盖含义 */
export function hasOverride(node: RootAffixTreeNode): boolean {
  return Boolean(node.override && node.override.meanings.length > 0)
}

/**
 * 搜索过滤：命中「词根缀文本」或「任一含义（含 override）」的节点保留；
 * 空 query 原样返回；全部被过滤掉的组不出现（保持组顺序）。
 */
export function filterRootTree(tree: RootAffixTreeResult, query: string): RootAffixTreeResult {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return tree
  const groups = tree.groups
    .map((group) => ({
      ...group,
      nodes: group.nodes.filter((node) => {
        if (node.text.toLowerCase().includes(q)) return true
        if (node.meanings.some((meaning) => meaning.text.toLowerCase().includes(q))) return true
        return Boolean(node.override?.meanings.some((meaning) => meaning.toLowerCase().includes(q)))
      }),
    }))
    .filter((group) => group.nodes.length > 0)
  return { ...tree, groups }
}

/** 过滤后节点/词根缀计数（搜索时给「命中 N 个词根缀」提示用） */
export function countTreeNodes(tree: RootAffixTreeResult): number {
  return tree.groups.reduce((sum, group) => sum + group.nodes.length, 0)
}

/** 树节点排序方式：默认（出现词数降序）｜按不熟悉排名（不熟悉度降序） */
export type RootTreeSort = 'default' | 'unfamiliarity'

/** 节点排序键：不熟悉度（无数据排最后）→ 单词数 → 文本；返回新数组 */
export function sortTreeNodes(
  nodes: readonly RootAffixTreeNode[],
  sort: RootTreeSort,
): RootAffixTreeNode[] {
  const list = [...nodes]
  if (sort !== 'unfamiliarity') return list
  const avgOf = (node: RootAffixTreeNode): number => {
    const avg = node.unfamiliarity?.avg
    return avg == null ? -1 : avg
  }
  const maxOf = (node: RootAffixTreeNode): number => {
    const max = node.unfamiliarity?.max
    return max == null ? -1 : max
  }
  return list.sort((a, b) => {
    const avgDiff = avgOf(b) - avgOf(a)
    if (Math.abs(avgDiff) > 1e-9) return avgDiff
    const maxDiff = maxOf(b) - maxOf(a)
    if (Math.abs(maxDiff) > 1e-9) return maxDiff
    if (a.wordCount !== b.wordCount) return b.wordCount - a.wordCount
    return a.text < b.text ? -1 : a.text > b.text ? 1 : 0
  })
}

/** 按排序方式重排树上每组的节点（组顺序不变）；默认排序时原样返回 */
export function sortRootTree(tree: RootAffixTreeResult, sort: RootTreeSort): RootAffixTreeResult {
  if (sort !== 'unfamiliarity') return tree
  return {
    ...tree,
    groups: tree.groups.map((group) => ({ ...group, nodes: sortTreeNodes(group.nodes, sort) })),
  }
}

/** 有学习数据（不熟悉度可算）的词根缀数量，用于 UI 提示 */
export function countNodesWithUnfamiliarity(tree: RootAffixTreeResult): number {
  return tree.groups.reduce(
    (sum, group) => sum + group.nodes.filter((node) => node.unfamiliarity?.avg != null).length,
    0,
  )
}

/** 不熟悉度百分比文本（无数据 → —） */
export function unfamiliarityPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`
}

/** 默认折叠状态：全部展开（返回空集合 = 都不折叠） */
export const ROOT_TREE_NO_COLLAPSED: readonly string[] = []
