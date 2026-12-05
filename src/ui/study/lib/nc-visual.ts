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
/** 全角括号标记（`（nc）`）与星号标记 */
const NC_MARKER_RE = /[（(]\s*nc\s*[）)]|\*+$/gi

/** 归一化：去词性括号/方括号标签、标点、空白，小写（保留含义文字本身） */
export function normalizeNcLabel(raw: string): string {
  return String(raw ?? '')
    .replace(BRACKET_TAG_RE, '')
    .replace(NC_MARKER_RE, '')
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
    // 文字可能带 `[nc] ` 前缀或 `（nc）` 后缀：先剥掉再匹配，否则会漏标
    const text = (leaf.textContent ?? '')
      .trim()
      .replace(/^\[nc\]\s*/i, '')
      .replace(/（nc）$/i, '')
      .trim()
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

/**
 * 0.23.5：**渲染前**在 Mermaid 源码里给 nc 标签加标记（`（nc）` 后缀）。
 *
 * 为什么必须在源码层加：Mermaid 的节点尺寸（foreignObject/rect 宽高）是渲染时按文字算好的。
 * 如果等渲染完再往 SVG 里插文字，节点不会变宽 → 文字被 `overflow:hidden` 裁掉，
 * 真机表现为「节点只剩 [nc]、含义文字消失」（0.23.4 的实际 bug）。
 *
 * 用全角括号 `（nc）` 而不是 `[nc]`：`[ ]`/`( )`/`{ }` 是 Mermaid 的形状语法，塞进去会改语义。
 *
 * 支持：mindmap 的纯文本行与 `id((…))`、flowchart/graph 的 `[ ]`、`( )`、`{ }` 形状。
 */
export const NC_MERMAID_MARKER = '（nc）'

/** 从一行 mermaid 里取出「标签文字」（去形状包裹）；取不到返回 null */
export function mermaidLineLabel(line: string): string | null {
  const body = line.replace(/^\s+/, '').replace(/\s+$/, '')
  if (!body) return null
  // 跳过语法行/注释
  if (/^(mindmap|graph|flowchart|classDef|class\s|style\s|linkStyle|%%|subgraph|end$)/i.test(body)) return null
  const patterns = [
    /^(.*?)\(\((.*)\)\)$/,
    /^(.*?)\[\[(.*)\]\]$/,
    /^(.*?)\[(.*)\]$/,
    /^(.*?)\((.*)\)$/,
    /^(.*?)\{(.*)\}$/,
    /^(.*?)>(.*)\]$/,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(body)
    if (match) return (match[2] ?? '').trim() || null
  }
  // 纯文本行（mindmap 的普通节点）
  return body
}

/** 给一行 mermaid 的标签加标记；未命中返回 null（表示不改这一行） */
export function markMermaidLine(line: string, labels: readonly string[] | null | undefined): string | null {
  const label = mermaidLineLabel(line)
  if (!label) return null
  if (label.includes(NC_MERMAID_MARKER.trim())) return null
  if (!textMatchesNc(label, labels)) return null
  const trimmedEnd = line.replace(/\s+$/, '')
  // 有形状：插在闭合符号之前；纯文本行：直接追加
  const shape = /^(.*?)(\(\(.*\)\)|\[\[.*\]\]|\[.*\]|\(.*\)|\{.*\}|>.*\])$/.exec(trimmedEnd)
  if (shape) {
    const head = shape[1] ?? ''
    const wrapped = shape[2] ?? ''
    const openLen = wrapped.startsWith('((') ? 2 : 1
    const closeLen = wrapped.endsWith('))') ? 2 : 1
    const inner = wrapped.slice(openLen, wrapped.length - closeLen)
    return `${head}${wrapped.slice(0, openLen)}${inner}${NC_MERMAID_MARKER}${wrapped.slice(wrapped.length - closeLen)}`
  }
  return `${trimmedEnd}${NC_MERMAID_MARKER}`
}

/** 整段 mermaid 源码加 nc 标记；返回新源码与标记个数 */
export function markMermaidSource(
  source: string,
  labels: readonly string[] | null | undefined,
): { source: string; marked: number } {
  const text = String(source ?? '')
  if (!text || effectiveNcLabels(labels).length === 0) return { source: text, marked: 0 }
  let marked = 0
  const lines = text.split('\n').map((line) => {
    const next = markMermaidLine(line, labels)
    if (next == null) return line
    marked += 1
    return next
  })
  return { source: lines.join('\n'), marked }
}

/**
 * Mermaid 源码安全性清洗（2026-12-06，P0 防御）
 *
 * 背景：mindmap 里半角 `[` `]` 是**节点形状语法**。若 AI 按 text 层习惯在节点里写
 * 「[n.] 口渴」，Mermaid 会解析成「矩形节点 + 内容 `n.] 口渴`」→ 括号不配对 →
 * `SPACELIST` 语法错误 → **整张图渲染失败**（用户看到红字报错）。
 *
 * prompt 已要求 mermaid 层用全角【】，但模型不一定听话；这里做夹层兜底：
 * 把 mindmap 缩进行里「词性样式的半角方括号」替换成全角，保证渲染不因格式挂掉。
 *
 * 只处理符合 `[v.]`/`[n.]`/`[adj.]` 等**词性标记**形态的方括号，避免误伤其它内容
 * （如 Mermaid 合法的 `A[文本]` 节点语法在 flowchart 里是正常写法，故仅作用于 mindmap）。
 */
export function sanitizeMermaidSource(source: string): { source: string; fixed: number } {
  const text = String(source ?? '')
  if (!text.trim()) return { source: text, fixed: 0 }
  // 仅对 mindmap 生效（flowchart 的 [] 是合法节点语法，不能动）
  if (!/^\s*mindmap\b/i.test(text)) return { source: text, fixed: 0 }
  let fixed = 0
  const out = text.split('\n').map((line) => {
    // 词性标记：形如 [n.] [v.] [adj.] [adv.] [prep.] [conj.] [pron.] [num.] [art.] [int.]
    const next = line.replace(
      /\[\s*((?:adj|adv|prep|conj|pron|num|art|int|vt|vi|v|n|a|ad)\.?)\s*\]/gi,
      (_m, pos: string) => {
        fixed += 1
        return `【${pos}】`
      },
    )
    return next
  })
  return { source: out.join('\n'), fixed }
}
