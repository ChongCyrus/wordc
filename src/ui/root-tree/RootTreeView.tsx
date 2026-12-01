/**
 * 0.20.0/task-348：词根缀树展示组件（纯展示，无数据读取）。
 *
 * 结构：范围说明 + 搜索 + 按「前缀/词根/后缀/其他」分组的可折叠树。
 * - 分组默认展开，节点默认收起（点节点看含义明细 + 代表词 ≤5）；
 * - 有 override 时默认展示覆盖含义，可全局切回「原始含义」。
 */
import { useMemo, useState } from 'react'
import type {
  RootAffixTreeGroup,
  RootAffixTreeNode,
  RootAffixTreeResult,
} from '../../data'
import {
  countNodesWithUnfamiliarity,
  countTreeNodes,
  hasOverride,
  nodeMeaningTexts,
  unfamiliarityPercent,
} from './root-tree-model'
import type { RootTreeSort } from './root-tree-model'
import './root-tree.css'

export type RootTreeMeaningMode = 'override' | 'raw'

export interface RootTreeViewProps {
  tree: RootAffixTreeResult
  /** 搜索词（已由页面过滤；这里只用于空态文案与计数展示） */
  query?: string
  meaningMode?: RootTreeMeaningMode
  onToggleMeaningMode?: () => void
  /** 是否存在 override（决定是否显示「原始含义/覆盖含义」切换） */
  overrideAvailable?: boolean
  /** 初始收起的分组 type 列表（测试/默认全部展开） */
  initialCollapsedGroups?: readonly string[]
  /** 初始展开的节点 key 列表（`${type}:${text}`） */
  initialExpandedNodes?: readonly string[]
  /** 0.21.0：节点排序方式（默认 / 按不熟悉排名） */
  sort?: RootTreeSort
  /** 切换排序（不传则不显示排序按钮） */
  onToggleSort?: () => void
}

function Caret({ open }: { open: boolean }) {
  return (
    <svg
      className={`rt-caret${open ? ' is-open' : ''}`}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
    >
      <path
        d="M6 3.5 10.5 8 6 12.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function MeaningChips({
  node,
  mode,
}: {
  node: RootAffixTreeNode
  mode: RootTreeMeaningMode
}) {
  const texts = nodeMeaningTexts(node, mode)
  const useOverride = mode === 'override' && hasOverride(node)
  return (
    <ul className="rt-meanings-list" data-testid="rt-meanings">
      {texts.map((text, index) => (
        <li
          key={`${text}-${index}`}
          className={`rt-meaning${useOverride ? ' rt-meaning--override' : ''}`}
        >
          <span>{text}</span>
          {!useOverride && node.meanings[index] ? (
            <span className="rt-meaning-count">×{node.meanings[index]!.count}</span>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function NodeRow({
  node,
  mode,
  expanded,
  onToggle,
}: {
  node: RootAffixTreeNode
  mode: RootTreeMeaningMode
  expanded: boolean
  onToggle: () => void
}) {
  const headMeanings = nodeMeaningTexts(node, mode)
  return (
    <div className="rt-node" data-testid="rt-node">
      <button
        type="button"
        className="rt-node-head"
        aria-expanded={expanded}
        onClick={onToggle}
        data-testid="rt-node-head"
      >
        <Caret open={expanded} />
        <span className="rt-node-affix">{node.text}</span>
        <span className="rt-node-meanings">{headMeanings.join('；')}</span>
        {node.unfamiliarity?.avg != null ? (
          <span
            className="rt-node-unfamiliar"
            data-testid="rt-node-unfamiliar"
            data-source={node.unfamiliarity.source ?? 'none'}
            title={
              node.unfamiliarity.source === 'part'
                ? '按该词根缀被标记的不熟悉度（注释面点词根缀）'
                : '按相关单词含义级不熟悉度'
            }
          >
            不熟悉 {unfamiliarityPercent(node.unfamiliarity.avg)}
          </span>
        ) : null}
        <span className="rt-node-count">{node.wordCount} 词</span>
      </button>
      {expanded ? (
        <div className="rt-node-body">
          <div className="rt-caption" data-testid="rt-node-unfamiliar-detail">
            {node.unfamiliarity?.avg != null
              ? `不熟悉度：平均 ${unfamiliarityPercent(node.unfamiliarity.avg)} · 最高 ${unfamiliarityPercent(node.unfamiliarity.max)}（${node.unfamiliarity.words} / ${node.wordCount} 词有学习数据${
                  node.unfamiliarity.source === 'part' ? '，按词根缀标记' : '，按单词含义级'
                }）`
              : '不熟悉度：暂无学习数据'}
          </div>
          <MeaningChips node={node} mode={mode} />
          {node.override ? (
            <div className="rt-caption">
              {mode === 'override'
                ? `已按 ${node.override.source === 'ai' ? 'AI' : '用户'} 整理的含义展示（点上方按钮可切回原始含义）`
                : '当前展示：各词原始含义合并结果'}
            </div>
          ) : null}
          {node.words.length > 0 ? (
            <div className="rt-words" data-testid="rt-node-words">
              {node.words.slice(0, 5).map((word) => (
                <span className="rt-word" key={word}>
                  {word}
                </span>
              ))}
              {node.wordCount > node.words.length ? (
                <span className="rt-caption">等 {node.wordCount} 词</span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function GroupSection({
  group,
  mode,
  collapsed,
  onToggleGroup,
  expandedNodes,
  onToggleNode,
}: {
  group: RootAffixTreeGroup
  mode: RootTreeMeaningMode
  collapsed: boolean
  onToggleGroup: () => void
  expandedNodes: ReadonlySet<string>
  onToggleNode: (key: string) => void
}) {
  return (
    <section className="rt-group" data-testid="rt-group" data-group={group.type}>
      <button
        type="button"
        className="rt-group-head"
        aria-expanded={!collapsed}
        onClick={onToggleGroup}
        data-testid="rt-group-head"
      >
        <Caret open={!collapsed} />
        <span className="rt-group-title">{group.label}</span>
        <span className="rt-group-count">{group.nodes.length} 个</span>
      </button>
      {!collapsed ? (
        <div className="rt-group-body">
          {group.nodes.map((node) => {
            const key = `${node.type}:${node.text}`
            return (
              <NodeRow
                key={key}
                node={node}
                mode={mode}
                expanded={expandedNodes.has(key)}
                onToggle={() => onToggleNode(key)}
              />
            )
          })}
        </div>
      ) : null}
    </section>
  )
}

/** 分组树视图（可折叠；纯展示，数据由页面传入） */
export function RootTreeView({
  tree,
  query = '',
  meaningMode = 'override',
  onToggleMeaningMode,
  overrideAvailable = false,
  initialCollapsedGroups = [],
  initialExpandedNodes = [],
  sort = 'default',
  onToggleSort,
}: RootTreeViewProps) {
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set(initialCollapsedGroups),
  )
  const [expandedNodes, setExpandedNodes] = useState<ReadonlySet<string>>(
    () => new Set(initialExpandedNodes),
  )
  const nodeCount = useMemo(() => countTreeNodes(tree), [tree])
  const unfamiliarNodeCount = useMemo(() => countNodesWithUnfamiliarity(tree), [tree])

  const toggleGroup = (type: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })
  }
  const toggleNode = (key: string) => {
    setExpandedNodes((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <div className="rt-tree" data-testid="rt-tree">
      <div className="rt-scope">
        <div className="rt-scope-main">
          <span className="rt-caption">
            {query.trim()
              ? `搜索「${query.trim()}」命中 ${nodeCount} 个词根缀`
              : `${nodeCount} 个词根缀 · 共 ${tree.stats.words} 词（有词源 ${tree.stats.wordsWithEtymology} 词）`}
            {sort === 'unfamiliarity'
              ? ` · 已按不熟悉排名（${unfamiliarNodeCount} 个有学习数据）`
              : ''}
          </span>
        </div>
        <div className="rt-scope-actions">
          {onToggleSort ? (
            <button
              type="button"
              className={`rt-toggle${sort === 'unfamiliarity' ? ' is-active' : ''}`}
              data-testid="rt-sort-toggle"
              aria-pressed={sort === 'unfamiliarity'}
              title={
                sort === 'unfamiliarity'
                  ? '当前按不熟悉排名（不熟悉的在前）'
                  : '切换为按不熟悉排名（不熟悉的词根缀在前）'
              }
              onClick={onToggleSort}
            >
              {sort === 'unfamiliarity' ? '按不熟悉排名 ✓' : '按不熟悉排名'}
            </button>
          ) : null}
          {overrideAvailable && onToggleMeaningMode ? (
            <button
              type="button"
              className="rt-toggle"
              data-testid="rt-meaning-mode-toggle"
              onClick={onToggleMeaningMode}
            >
              {meaningMode === 'override' ? '查看原始含义' : '查看整理后含义'}
            </button>
          ) : null}
        </div>
      </div>
      {tree.groups.map((group) => (
        <GroupSection
          key={group.type}
          group={group}
          mode={meaningMode}
          collapsed={collapsedGroups.has(group.type)}
          onToggleGroup={() => toggleGroup(group.type)}
          expandedNodes={expandedNodes}
          onToggleNode={toggleNode}
        />
      ))}
    </div>
  )
}
