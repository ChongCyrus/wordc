/**
 * 0.23.4：引申图里给 nc 含义做**视觉标记**（不改数据，只在展示层加标记）。
 *
 * 两层标记：
 * 1) 文字层（Markdown 渲染）：命中的行加 `[nc]` 前缀 + 高亮样式；
 * 2) Mermaid 层：渲染出 SVG 后，把命中的节点文字加 `[nc]` 前缀并给节点描边（虚线上色）。
 *
 * 匹配规则（宽松但可控，避免误标普通词）：
 * - 归一化：去词性括号、标点、空白、全角转半角；
 * - 命中条件：行/节点文字**包含**某个 nc 含义，或某个 nc 含义**包含**该行文字（短标签场景）；
 * - 太短的标签（归一化后 < 2 字）不参与，避免「的」「地」这类单字误伤。
 */

/**
 * 词性括号（`（n.）`/`(vt.)`/`［adj.］`）——只去掉这种，**不要**把含义本身包在括号里的情况误删。
 * 允许内部带一个点、可选空格，长度 ≤6。
 */
const POS_PAREN_RE = /[（(［\[][ \t]*[a-zA-Z]{1,5}\.?[ \t]*[）)］\]]/g
/** 方括号标签（`[nc]` 等） */
const BRACKET_TAG_RE = /\[[^\]]{0,12}\]/g

/** 归一化：去词性括号/方括号标签、标点、空白，小写（保留含义文字本身） */
export function normalizeNcLabel(raw: string): string {
  return String(raw ?? '')
    .replace(BRACKET_TAG_RE, '')
    .replace(POS_PAREN_RE, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。、；：！？,.;:!?·…"'"'""''《》<>【】\[\]（）()\-—–_/\\|]+/g, '')
    .toLowerCase()
}

/** 参与匹配的有效标签（去重、长度 >= 2） */
export function effectiveNcLabels(labels: readonly string[] | null | undefined): string[] {
  const out: string[] = []
  for (const label of labels ?? []) {
    const normalized = normalizeNcLabel(label)
    if (normalized.length < 2) continue
    if (!out.includes(normalized)) out.push(normalized)
  }
  return out
}

/** 一段文字（行/节点）是否命中某个 nc 含义 */
export function textMatchesNc(text: string, labels: readonly string[] | null | undefined): boolean {
  const normalized = normalizeNcLabel(text)
  if (!normalized) return false
  for (const label of effectiveNcLabels(labels)) {
    if (normalized.includes(label)) return true
    // 反向包含：标签比这一行更长时，用标签里是否含该行文字判断（仅当该行本身够长）
    if (normalized.length >= 4 && label.includes(normalized)) return true
  }
  return false
}

export interface NcAnnotatedLine {
  line: string
  /** 该行是否含 nc 含义 */
  isNc: boolean
}

/** 把引申图文字按行标注哪些行含 nc（供 Markdown 渲染用；空行原样保留） */
export function annotateNcLines(
  text: string,
  labels: readonly string[] | null | undefined,
): NcAnnotatedLine[] {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  return lines.map((line) => ({ line, isNc: line.trim() ? textMatchesNc(line, labels) : false }))
}

/** Mermaid 里给命中节点文字加的前缀（也便于纯文本导出/复制时识别） */
export const NC_TEXT_PREFIX = '[nc] '

/**
 * 给 SVG 里命中的节点文字加 `[nc]` 前缀（纯字符串版，便于单测/无 DOM 环境）。
 * 只处理 `<text ...>inner</text>` 与 `<span ...>inner</span>` 两类叶子文本。
 */
export function markMermaidSvgString(
  svg: string,
  labels: readonly string[] | null | undefined,
): { svg: string; marked: number } {
  if (!svg || effectiveNcLabels(labels).length === 0) return { svg, marked: 0 }
  let marked = 0
  // Mermaid（mindmap/flowchart）节点文字通常是 `<span class="nodeLabel"><p>文字</p></span>`，
  // 也可能直接是 `<text>文字</text>` / `<span>文字</span>`。这里都覆盖。
  let result = svg.replace(
    /<p([^>]*)>([^<]{1,200})<\/p>/g,
    (whole, attrs: string, inner: string) => {
      const text = inner.trim()
      if (!text || text.startsWith(NC_TEXT_PREFIX.trim())) return whole
      if (!textMatchesNc(text, labels)) return whole
      marked += 1
      return `<p${attrs}>${NC_TEXT_PREFIX}${inner}</p>`
    },
  )
  result = result.replace(
    /<(text|span)([^>]*)>([^<]{1,200})<\/\1>/g,
    (whole, tag: string, attrs: string, inner: string) => {
      const text = inner.trim()
      if (!text || text.startsWith(NC_TEXT_PREFIX.trim())) return whole
      if (!textMatchesNc(text, labels)) return whole
      marked += 1
      return `<${tag}${attrs}>${NC_TEXT_PREFIX}${inner}</${tag}>`
    },
  )
  return { svg: result, marked }
}

/**
 * 0.23.4：在**已挂载的** SVG 上给 nc 节点加高亮 class（描边 + 底色），
 * 并返回命中数量。Mermaid 的结构是 `g.node > ... > span.nodeLabel > p`，
 * 需要从叶子文字往上找到 `g.node` 才能给整个节点描边。
 *
 * 纯 DOM 操作，Node（SSR/单测）里传 null 直接返回 0。
 */
export function highlightNcNodesInSvg(
  root: Element | null | undefined,
  labels: readonly string[] | null | undefined,
): number {
  if (!root || effectiveNcLabels(labels).length === 0) return 0
  let marked = 0
  const leaves = root.querySelectorAll('p, text, span.nodeLabel')
  for (const leaf of Array.from(leaves)) {
    // 文字可能已被 markMermaidSvgString 加了 `[nc] ` 前缀：去掉前缀再匹配，否则会漏标
    const text = (leaf.textContent ?? '').trim().replace(/^\[nc\]\s*/i, '')
    if (!text) continue
    if (!textMatchesNc(text, labels)) continue
    const node = leaf.closest('g.node') ?? leaf.closest('g') ?? leaf
    if (node.classList.contains('mmd-nc-node')) continue
    node.classList.add('mmd-nc-node')
    marked += 1
  }
  return marked
}

/** 在纯文本行上插入 `[nc] `（列表符号之后，便于复制后仍可识别） */
export function markLineWithNc(line: string): string {
  const match = /^(\s*[-*]\s+|\s*\d+\.\s+)(.*)$/.exec(line)
  if (match) return `${match[1]}${NC_TEXT_PREFIX}${match[2]}`
  return `${NC_TEXT_PREFIX}${line}`
}
