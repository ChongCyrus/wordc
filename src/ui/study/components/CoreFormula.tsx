/**
 * 核心公式展示（2026-12-05）
 *
 * 内容一字不漏：
 *   核心公式： 词根缀拼接义（=生成元）→[词性+后缀所表内容+场景] 具体含义
 *
 * 排版（按用户 2026-12-05 要求）：
 *   三列布局，第一列内部两行：
 *     ┌──────────────┬──────────────────────┬────────┐
 *     │ 词根缀拼接义   │    词性+后缀所表内容+场景   │        │
 *     │ （=生成元）    │          →           │ 具体含义 │
 *     └──────────────┴──────────────────────┴────────┘
 *   「核心公式：」作为区块标题单独一行，不占列宽。
 *   中间列用「上标注条件 + 下箭头」表达 LaTeX \xrightarrow{...} 语义，不暴露源码。
 *
 * 三处复用：
 *  ① 生成式记忆 阶段1（引申图上方居中）
 *  ③ w-c 页（compact 变体）
 */
export function CoreFormula({
  variant = 'block',
  label = '核心公式：',
}: {
  variant?: 'block' | 'compact'
  /** 2026-12-06：标题可配（白板面「回忆技巧」用「记忆/回忆公式：」，其余保持「核心公式：」） */
  label?: string
}) {
  return (
    <div className={`core-formula core-formula--${variant}`} data-testid="core-formula">
      <span className="core-formula__grid">
        {/* 2026-12-06 需求3：标签并入网格首列，与三列同一行 */}
        <span className="core-formula__lhs">
          <span className="core-formula__label">{label}</span>
          <span className="core-formula__lhs-main">词根缀拼接义</span>
          <span className="core-formula__lhs-sub">（=生成元）</span>
        </span>
        <span className="core-formula__arrow" aria-label="推出">
          <span className="core-formula__arrow-cond">词性+后缀所表内容+场景</span>
          {/* 2026-12-06 需求2：用 CSS 画真横线+箭头尖，替代 scaleX 拉伸的单字符 → */}
          <span className="core-formula__arrow-line" aria-hidden="true" />
        </span>
        <span className="core-formula__rhs">具体含义</span>
      </span>
    </div>
  )
}
