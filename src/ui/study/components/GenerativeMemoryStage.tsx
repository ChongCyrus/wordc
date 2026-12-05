import { useEffect, useMemo, useState } from 'react'
import type { CSSProperties, MouseEvent as ReactMouseEvent } from 'react'
import { subTapAfterTap } from '../../../core'
import { MermaidPreview } from './DerivationPanel'
import { CoreFormula } from './CoreFormula'
import { normalizePartKey } from './RootEtymologyCard'
import { MarkdownText } from './DerivationMarkdown'

export interface GenerativeMeaningView {
  meaningId: string
  pos?: string
  cn: string
  examples?: Array<{ en: string; cn: string }>
}

export type GenerativePhase = 1 | 2 | 3 | 4

export interface GenerativeMemoryStageProps {
  open: boolean
  word: string
  rootLabel?: string
  text?: string
  mermaid?: string
  showMermaid: boolean
  rootFontScale: number
  clicksRequired: number
  /** task-242：三拍回忆（默认 true） */
  threeTapRecall?: boolean
  /** task-252：卡片刷新闪动（默认关闭） */
  cardFlashAnimation?: boolean
  perScreen: number
  meanings: GenerativeMeaningView[]
  initialNc: string[]
  /**
   * 0.23.4：nc 含义的文字标签（与 initialNc 对应）。传了就在引申图文字/Mermaid 里高亮。
   * 不传时自动从 meanings + initialNc 推导。
   */
  ncLabels?: readonly string[]
  aiBusy?: boolean
  aiError?: string | null
  onAiGenerate?: () => void
  onSaveMap?: () => void
  /**
   * 0.22.0：生成式记忆内直接编辑引申图（文字 / Mermaid / 生成元）。
   * 不传则不显示「编辑引申图」（保持旧行为，测试可省略）。
   */
  onSaveDerivation?: (content: {
    text: string
    mermaid: string
    rootLabel?: string
  }) => void | Promise<void>
  /** 保存中状态（父组件写入本机时置 true） */
  derivationSaving?: boolean
  /** 保存后的提示（父组件回填「已保存」/错误） */
  derivationSaveStatus?: string | null
  /** 浮层内可见的保存反馈（task-182） */
  saveStatus?: string | null
  /** task-197：打开「AI助记·生成元映射」编辑/生成 */
  onEditRootMnemonic?: () => void
  /** task-197：已保存的 w→生成元 映射助记（阶段2 只读展示，与注释面共享） */
  rootMnemonicText?: string
  onSaveNc: (ids: string[]) => void
  /**
   * 0.23.1：阶段 3「一键标 nc」——由父组件发起 AI 判定并弹预览，结果回写到 initialNc。
   * 不传则不显示按钮（保持旧行为）。
   */
  onAiMarkNc?: () => void
  /** 一键标 nc 进行中 */
  ncMarkBusy?: boolean
  /** 一键标 nc 不可用原因（无引申图时按钮置灰 + title） */
  ncUnavailableReason?: string | null
  onClose: () => void
  /**
   * 2026-12-06 需求5：阶段1 也可点击词根缀计入不熟悉度（与注释面同一份数据、同步）。
   * 不传则不渲染可点击列表（保持旧行为）。
   */
  partStats?: Record<string, { clicks: number; encounters: number }>
  onPartClick?: (key: string) => void
  /** 词根缀明细（来自 Word.rootEtymology.parts）；有才渲染列表 */
  rootParts?: Array<{ type: string; text: string; meaning: string }>
  /** 测试/调试：直接进入某阶段（默认 1） */
  initialPhase?: GenerativePhase
}

/** task-197：取引申图文字第一段（优先「本义/核心义：」开头的段/行） */
export function extractRootParagraph(text: string | undefined): string {
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const cleaned = lines.map((line) => line.trim()).filter(Boolean)
  const core =
    cleaned.find((line) => /^(?:[-*]\s*)?(本义|核心义)/.test(line)) ||
    cleaned.find((line) => /(本义|核心义)[：:]/.test(line))
  if (core) return core.replace(/^[-*]\s*/, '').replace(/^>\s*/, '')
  return cleaned[0]?.replace(/^[-*]\s*/, '') ?? ''
}

/** B：生成式记忆四阶段（1 映射 → 2 w↓生成元点击计数 → 3 代入例句找 nc → 4 关系网络） */
export function GenerativeMemoryStage({
  open,
  word,
  rootLabel,
  text,
  mermaid,
  showMermaid,
  rootFontScale,
  clicksRequired,
  threeTapRecall = true,
  cardFlashAnimation = false,
  perScreen,
  meanings,
  initialNc,
  ncLabels,
  aiBusy = false,
  aiError = null,
  onAiGenerate,
  onSaveMap,
  onSaveDerivation,
  derivationSaving = false,
  derivationSaveStatus = null,
  saveStatus,
  onEditRootMnemonic,
  rootMnemonicText,
  onSaveNc,
  onAiMarkNc,
  ncMarkBusy = false,
  ncUnavailableReason = null,
  onClose,
  partStats,
  onPartClick,
  rootParts,
  initialPhase = 1,
}: GenerativeMemoryStageProps) {
  const [phase, setPhase] = useState<GenerativePhase>(initialPhase)
  const [count, setCount] = useState(0)
  const [selected, setSelected] = useState<string[]>(initialNc)
  const [page, setPage] = useState(0)
  const [subTap, setSubTap] = useState<'full' | 'hidden' | 'verify'>('full')
  // 0.22.0：引申图内联编辑（文字 / Mermaid / 生成元）
  const [editingDerivation, setEditingDerivation] = useState(false)
  const [draftText, setDraftText] = useState(text ?? '')
  const [draftMermaid, setDraftMermaid] = useState(mermaid ?? '')
  const [draftRootLabel, setDraftRootLabel] = useState(rootLabel ?? '')
  const rootParagraph = extractRootParagraph(editingDerivation ? draftText : text)

  // 打开/换词/外部内容变化时同步草稿（编辑中不覆盖用户输入）
  useEffect(() => {
    if (!open || editingDerivation) return
    setDraftText(text ?? '')
    setDraftMermaid(mermaid ?? '')
    setDraftRootLabel(rootLabel ?? '')
  }, [open, word, text, mermaid, rootLabel, editingDerivation])

  useEffect(() => {
    if (!open) return
    setPhase(initialPhase)
    setCount(0)
    setSelected(initialNc)
    setPage(0)
    setSubTap('full')
    setEditingDerivation(false)
    // 只在打开/换词时重置；nc 保存回调会让 initialNc 变化，绝不能重置阶段
  }, [open, word, initialPhase])

  const shownText = editingDerivation ? draftText : text
  const shownMermaid = editingDerivation ? draftMermaid : mermaid
  const shownRootLabel = editingDerivation ? draftRootLabel.trim() || undefined : rootLabel

  /** 0.22.0：编辑区（阶段 1/4 共用） */
  const derivationEditor = (
    <div className="generative-derivation-editor" data-testid="generative-derivation-editor">
      <label className="mm-field">
        <span className="mm-field-label">生成元（本义，可留空）</span>
        <input
          className="mm-input"
          aria-label="生成元"
          value={draftRootLabel}
          onChange={(event) => setDraftRootLabel(event.target.value)}
          placeholder="如：落到身上"
        />
      </label>
      <label className="mm-field">
        <span className="mm-field-label">引申文字</span>
        <textarea
          className="mm-input generative-derivation-textarea"
          aria-label="引申文字"
          value={draftText}
          rows={10}
          onChange={(event) => setDraftText(event.target.value)}
          placeholder="本义/核心义：前缀 in-（在上）+ 词根 cid（落）+ 后缀 -ence（名词后缀，表状态）→ 落到身上&#10;- 落到某处 → 事故发生的场所"
        />
      </label>
      <label className="mm-field">
        <span className="mm-field-label">Mermaid 代码</span>
        <textarea
          className="mm-input generative-derivation-textarea"
          aria-label="Mermaid 代码"
          value={draftMermaid}
          rows={8}
          onChange={(event) => setDraftMermaid(event.target.value)}
          placeholder={'mindmap\n  root((落到身上))\n    场所'}
        />
      </label>
      <div className="mm-btn-row">
        <button
          type="button"
          className="mm-btn"
          disabled={derivationSaving}
          onClick={() => {
            setEditingDerivation(false)
            setDraftText(text ?? '')
            setDraftMermaid(mermaid ?? '')
            setDraftRootLabel(rootLabel ?? '')
          }}
        >
          取消
        </button>
        <button
          type="button"
          className="mm-btn mm-btn--primary"
          data-testid="generative-derivation-save"
          disabled={derivationSaving}
          onClick={() => {
            const label = draftRootLabel.trim()
            void Promise.resolve(
              onSaveDerivation?.({
                text: draftText,
                mermaid: draftMermaid,
                ...(label ? { rootLabel: label } : {}),
              }),
            ).then(() => setEditingDerivation(false))
          }}
        >
          {derivationSaving ? '保存中…' : '保存'}
        </button>
      </div>
      {derivationSaveStatus ? (
        <div className="mm-caption" role="status" data-testid="generative-derivation-save-status">
          {derivationSaveStatus}
        </div>
      ) : null}
    </div>
  )

  /** 编辑开关按钮（阶段 1/4 共用） */
  const derivationEditToggle = onSaveDerivation ? (
    <button
      type="button"
      className="mm-btn mm-btn--sm"
      data-testid="generative-derivation-edit"
      onClick={() => setEditingDerivation((value) => !value)}
    >
      {editingDerivation ? '收起编辑' : '编辑引申图'}
    </button>
  ) : null

  /**
   * 0.23.1：父组件在阶段 3 里点「一键标 nc」→ 预览应用后 `initialNc` 会变化。
   * 这里只**并入新增的 nc**，不重置阶段/不丢弃用户当前勾选（避免刚标完就跳回阶段 1）。
   */
  useEffect(() => {
    if (!open) return
    setSelected((prev) => {
      const next = [...prev]
      let changed = false
      for (const id of initialNc) {
        if (!next.includes(id)) {
          next.push(id)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [open, initialNc])

  /** 0.23.4：nc 标签（优先入参，否则从 meanings+initialNc 推） */
  const effectiveNcLabels = useMemo(
    () =>
      ncLabels && ncLabels.length > 0
        ? ncLabels
        : meanings.filter((meaning) => initialNc.includes(meaning.meaningId)).map((meaning) => meaning.cn),
    [ncLabels, meanings, initialNc],
  )

  const ncMeanings = useMemo(
    () => meanings.filter((meaning) => selected.includes(meaning.meaningId)),
    [meanings, selected],
  )
  const totalPages = Math.max(1, Math.ceil(meanings.length / Math.max(1, perScreen)))
  const pageItems = meanings.slice(page * perScreen, page * perScreen + perScreen)

  if (!open) return null

  const tapCount = () => {
    if (phase !== 2) return
    if (!threeTapRecall) {
      const next = count + 1
      setCount(next)
      if (next >= clicksRequired) setPhase(3)
      return
    }
    const nextTap = subTapAfterTap(subTap)
    if (nextTap.countIncrement) {
      const next = count + 1
      setCount(next)
      setSubTap('full')
      if (next >= clicksRequired) setPhase(3)
    } else {
      setSubTap(nextTap.subTap)
    }
  }
  const phase2ShowMeaning = !threeTapRecall || subTap !== 'hidden'

  /** task-197：阶段2 整屏非交互区域均可计数 */
  const handlePhase2Click = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null
    if (target?.closest('button,a,input,textarea,select,[role="button"]')) return
    tapCount()
  }

  return (
    <div className="generative-stage" role="dialog" aria-label="生成式记忆">
      <div className="generative-head">
        <span className="mm-row-title">生成式记忆 · 阶段 {phase}/4</span>
        <button type="button" className="mm-btn mm-btn--sm" onClick={onClose}>
          退出
        </button>
      </div>

      {phase === 1 ? (
        <div className="generative-scroll">
          <p className="mm-caption">请记忆单词到生成元的映射，并理解它如何引申出各实际含义</p>
          <div className="generative-root" style={{ fontSize: `${Math.round(22 * rootFontScale)}px` }}>
            {word} → {shownRootLabel ?? '（未生成，请点 AI 生成或编辑）'}
          </div>
          {editingDerivation ? (
            derivationEditor
          ) : (
            <>
              <div className="generative-text">
                {shownText?.trim() ? (
                  <MarkdownText text={shownText} ncLabels={effectiveNcLabels} />
                ) : (
                  <div className="mm-caption">请点击 AI 生成或「编辑引申图」</div>
                )}
              </div>
              {/* 2026-12-06 需求5：阶段1 也可点击词根缀计入不熟悉度（与注释面同步） */}
              {rootParts && rootParts.length > 0 && onPartClick ? (
                <div className="generative-root-parts" data-testid="generative-root-parts">
                  {rootParts.map((part) => {
                    const key = normalizePartKey(part.type, part.text)
                    const stat = partStats?.[key]
                    const typeLabel =
                      part.type === 'prefix' ? '前缀' : part.type === 'root' ? '词根' : part.type === 'suffix' ? '后缀' : '其他'
                    return (
                      <button
                        type="button"
                        key={key}
                        className="generative-root-part"
                        data-testid={`generative-root-part-${key}`}
                        data-clicks={stat?.clicks ?? 0}
                        aria-label={`标记 ${part.text} 不熟悉`}
                        onClick={() => onPartClick(key)}
                      >
                        <span className="generative-root-part-type">{typeLabel}</span>
                        <span className="generative-root-part-text">{part.text}</span>
                        <span className="generative-root-part-meaning">{part.meaning}</span>
                        {stat && stat.clicks > 0 ? (
                          <span className="generative-root-part-count">{stat.clicks}</span>
                        ) : null}
                      </button>
                    )
                  })}
                  <div className="mm-caption">轻触词根缀可标记不熟悉（与注释面同步）</div>
                </div>
              ) : null}

              {/* 2026-12-05：引申图上方居中显示核心公式 */}
              <CoreFormula />
              {showMermaid ? <MermaidPreview
                source={shownMermaid ?? ''}
                ncLabels={effectiveNcLabels}
                headword={word}
                {...(shownRootLabel ? { rootLabel: shownRootLabel } : {})}
                {...(rootParagraph ? { rootParagraph } : {})}
              /> : null}
            </>
          )}
          {ncMeanings.length > 0 ? (
            <div className="generative-nc-list" data-testid="generative-nc-list">
              <span className="mm-caption">nc（不易从生成元 + 例句语境推断出的含义）：</span>
              {ncMeanings.map((meaning) => (
                <span className="mm-badge nc-badge" key={meaning.meaningId}>
                  {meaning.pos ? `[${meaning.pos}] ` : ''}
                  {meaning.cn}
                </span>
              ))}
            </div>
          ) : null}
          <div className="mm-btn-row generative-actions">
            {onAiGenerate ? (
              <button type="button" className="mm-btn" onClick={onAiGenerate} disabled={aiBusy}>
                {aiBusy ? '生成中…' : 'AI 生成'}
              </button>
            ) : null}
            {derivationEditToggle}
            {onSaveMap && !editingDerivation ? (
              <button type="button" className="mm-btn mm-btn--primary" onClick={onSaveMap}>
                保存
              </button>
            ) : null}
          </div>
          {editingDerivation && derivationSaveStatus ? (
            <div className="mm-caption" role="status" data-testid="generative-derivation-save-status-bottom">
              {derivationSaveStatus}
            </div>
          ) : null}
          {aiError ? <div className="mm-caption mm-danger-text">{aiError}</div> : null}
          {saveStatus ? (
            <div className="generative-feedback" role="status">
              {saveStatus}
            </div>
          ) : null}
          <button
            type="button"
            className="mm-btn mm-btn--primary"
            disabled={editingDerivation && Boolean(onSaveDerivation)}
            onClick={() => setPhase(2)}
          >
            下一步
          </button>
        </div>
      ) : null}

      {phase === 2 ? (
        <div className="generative-scroll generative-phase2" onClick={handlePhase2Click}>
          <div className="generative-phase2-body">
            <div
              className={`wc-card generative-wc-card generative-tap-zone${cardFlashAnimation ? ' wc-card--flash' : ''}`}
              key={cardFlashAnimation ? `gen-count-${count}` : 'gen-card'}
              style={{
                '--wc-word-size': `${Math.round(36 * rootFontScale)}px`,
                '--wc-cn-size': `${Math.round(34 * rootFontScale)}px`,
              } as CSSProperties}
            >
              <div className="wc-word">{word}</div>
              {!phase2ShowMeaning ? (
                <>
                  <div className="wc-arrow wc-hidden-arrow" aria-hidden="true">↓</div>
                  <div className="wc-hidden-question-row">
                    <span className="wc-hidden-question" aria-hidden="true">?</span>
                  </div>
                </>
              ) : null}
              {phase2ShowMeaning ? (
                <>
                  <div className="wc-arrow" aria-hidden="true">↓</div>
                  <div className="wc-cn">{rootLabel ?? '（未生成）'}</div>
                  {rootParagraph ? (
                    <p className="generative-first-paragraph">{rootParagraph}</p>
                  ) : null}
                  {rootMnemonicText ? (
                    <p className="generative-root-mnemonic">映射助记：{rootMnemonicText}</p>
                  ) : null}
                </>
              ) : null}
            </div>
            {phase2ShowMeaning ? (
              <div className="mm-btn-row generative-phase2-actions">
                {onEditRootMnemonic ? (
                  <button type="button" className="mm-btn" onClick={onEditRootMnemonic}>
                    AI助记·生成元映射
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="generative-count">
              <div className="wc-count-row">
                <span className={`wc-count${count > 0 ? ' is-bump' : ''}`} key={count}>
                  {count} / {clicksRequired}
                </span>
              </div>
              <div className="wc-dots" aria-hidden="true">
                {Array.from({ length: clicksRequired }, (_, index) => (
                  <span
                    key={index}
                    className={`wc-dot${index < count ? ' is-filled' : ''}`}
                  />
                ))}
              </div>
              <div className="mm-caption">点击屏幕任意非按钮位置计数，达到次数进入下一步</div>
            </div>
          </div>
        </div>
      ) : null}

      {phase === 3 ? (
        <div className="generative-scroll">
          <p className="mm-caption">
            代入生成元到各个实际含义的例句，看看是否可以理解各例句中该生成元的真实指代，找出并点击那些不容易理解出真实指代的实际含义（记作 nc）
          </p>
          <div className="mm-caption">
            第 {page + 1} / {totalPages} 屏 · 已选 {selected.length} 个 nc
          </div>
          {onAiMarkNc ? (
            <div className="mm-btn-row generative-phase3-nc">
              <button
                type="button"
                className="mm-btn"
                data-testid="generative-mark-nc"
                disabled={ncMarkBusy || Boolean(ncUnavailableReason)}
                title={ncUnavailableReason ?? '按「生成元 + 例句语境能否推断出具体指代」自动标 nc，判定后可逐条取消'}
                onClick={onAiMarkNc}
              >
                {ncMarkBusy ? '标 nc 中…' : '一键标 nc'}
              </button>
              <span className="mm-caption">
                依据：本义/核心义代入真实例句后推不出具体指代的含义
              </span>
            </div>
          ) : null}
          {pageItems.map((meaning) => {
            const active = selected.includes(meaning.meaningId)
            return (
              <button
                type="button"
                key={meaning.meaningId}
                className={`generative-c${active ? ' is-selected' : ''}`}
                aria-pressed={active}
                onClick={() =>
                  setSelected((prev) =>
                    prev.includes(meaning.meaningId)
                      ? prev.filter((id) => id !== meaning.meaningId)
                      : [...prev, meaning.meaningId],
                  )
                }
              >
                <span className="generative-c-title">
                  {meaning.pos ? `[${meaning.pos}] ` : ''}
                  {meaning.cn}
                  {active ? <span className="mm-badge nc-badge">nc</span> : null}
                </span>
                {meaning.examples?.slice(0, 3).map((example) => (
                  <span className="generative-example" key={example.en}>
                    <span className="generative-example-en">{example.en}</span>
                    <span className="generative-example-cn">{example.cn}</span>
                  </span>
                ))}
              </button>
            )
          })}
          <div className="mm-btn-row">
            <button type="button" className="mm-btn" disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
              上一屏
            </button>
            <button
              type="button"
              className="mm-btn"
              disabled={page + 1 >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            >
              下一屏
            </button>
            <button
              type="button"
              className="mm-btn mm-btn--primary"
              onClick={() => {
                onSaveNc(selected)
                setPhase(4)
              }}
            >
              下一步
            </button>
          </div>
        </div>
      ) : null}

      {phase === 4 ? (
        <div className="generative-scroll">
          <p className="mm-caption">请记忆、默背下述生成元到各实际含义（尤其是 nc）的引申关系</p>
          <div className="generative-root" style={{ fontSize: `${Math.round(22 * rootFontScale)}px` }}>
            {word} → {shownRootLabel ?? '—'}
          </div>
          {editingDerivation ? (
            derivationEditor
          ) : (
            <>
              <div className="generative-text">
                {shownText?.trim() ? (
                  <MarkdownText text={shownText} ncLabels={effectiveNcLabels} />
                ) : (
                  <div className="mm-caption">请点击 AI 生成或「编辑引申图」</div>
                )}
              </div>
            </>
          )}
          <div className="derivation-nc-list">
            <span className="mm-caption">nc：</span>
            {ncMeanings.length === 0 ? <span className="mm-caption">（无）</span> : null}
            {ncMeanings.map((meaning) => (
              <span className="mm-badge nc-badge" key={meaning.meaningId}>
                {meaning.cn}
              </span>
            ))}
          </div>
          {!editingDerivation && showMermaid ? <MermaidPreview
                source={shownMermaid ?? ''}
                ncLabels={effectiveNcLabels}
                headword={word}
                {...(shownRootLabel ? { rootLabel: shownRootLabel } : {})}
                {...(rootParagraph ? { rootParagraph } : {})}
              /> : null}
          <div className="mm-btn-row">
            {derivationEditToggle}
          </div>
          {editingDerivation && derivationSaveStatus ? (
            <div className="mm-caption" role="status" data-testid="generative-derivation-save-status-bottom">
              {derivationSaveStatus}
            </div>
          ) : null}
          <button
            type="button"
            className="mm-btn mm-btn--primary"
            disabled={editingDerivation && Boolean(onSaveDerivation)}
            onClick={onClose}
          >
            完成
          </button>
        </div>
      ) : null}
    </div>
  )
}
