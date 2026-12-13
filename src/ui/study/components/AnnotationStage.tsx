import { useState } from 'react'
import { WordHead } from './WordHead'
import { DerivationChain } from './DerivationChain'
import { AiBadge, MineBadge, UserMnemonicLine, UserNoteLine } from './UserContent'
import type { UserMnemonicView, UserNoteView } from './types'
import { MeaningRow } from './MeaningRow'
import { HighlightedText } from './HighlightedText'
import type { ExampleView, MeaningView, MnemonicView, PhraseView } from './types'
import { senseMnemonicLabel as mnemonicLabel } from './SenseMnemonicPanel'
import { FamiliarityBar, FamiliarityPercent } from './FamiliarityBar'
import { clickRatioLabel } from '../lib/familiarity-display'

export interface AnnotationStageProps {
  headword: string
  phonetic?: string
  showPhonetic: boolean
  /** 该词全部本义（task-98/101；来自 getEffectiveContent().coreSenses，无则不渲染） */
  coreSenses?: Array<{ label: string; note?: string; origin?: string }>
  /** A10/C：nc 含义 id 列表 */
  ncMeaningIds?: string[]
  /** task-197：生成元映射（无数据不渲染；有 label 无 text 仍显示映射行） */
  rootLabel?: string
  rootParagraph?: string
  rootMnemonicText?: string
  onEditRootMnemonic?: () => void
  /** task-197：不常考含义 */
  rareMeaningIds?: string[]
  onToggleRareMeaning?: (meaningId: string) => void
  /**
   * 2026-12-12：考研频次（单词本身）。
   * 显示当前判定，并支持手动调整 / 撤销 / AI 判定。
   */
  examFreq?: { score?: number; lowFreq?: boolean; source?: 'ai' | 'manual' | 'import' }
  /** 手动设置频次（score 1–10；lowFreq 由 score 推导） */
  onSetExamFreq?: (score: number) => void
  /** 撤销频次判定（回到未判定） */
  onClearExamFreq?: () => void
  /** AI 判定该词频次 */
  onAiMarkExamFreq?: () => void
  /** AI 判定中 */
  examFreqBusy?: boolean
  /**
   * 2026-12-13 用户需求：给**某条含义**生成 AI 助记（谐音/联想，禁止词源）。
   * 传入含义信息即渲染按钮；生成结果由父层预览后保存。
   */
  onAiMeaningMnemonic?: (input: { meaningId: string; meaningCn: string; pos?: string }) => void
  /** 正在为该含义生成助记（key = meaningId） */
  meaningMnemonicBusyId?: string | null
  /** A：当前词 AI 标记不常考 */
  onAiMarkRare?: () => void
  /**
   * 0.23.0：一键标 nc（要求已有引申图；没有时传 undefined 不显示按钮，
   * 传 'disabled' 显示但置灰并给出提示）。
   */
  onAiMarkNc?: (() => void) | null
  /** 一键标 nc 不可用原因（有值时按钮置灰 + title） */
  ncUnavailableReason?: string | null
  /** 一键标 nc 进行中 */
  ncMarkBusy?: boolean
  /**
   * 0.23.3：一键完整流程（AI 标记不常考 → AI 生成并保存引申图 → 一键标 nc）。
   * 不传不显示；传了在 AI 操作区出现按钮。
   */
  onRunPipeline?: () => void
  /** 完整流程进行中 */
  pipelineBusy?: boolean
  /** 完整流程逐步结果（按顺序展示） */
  pipelineSteps?: Array<{ step: 'rare' | 'derivation' | 'nc'; status: 'ok' | 'failed' | 'skipped'; message: string }>
  /** 0.3.69：本义不常考标记 */
  rareCoreSenseIndexes?: number[]
  rareCoreSenseStale?: Array<{ coreSenseIndex: number; label: string; updatedAt: number }>
  hideRareBlocks?: boolean
  onCancelRareCoreSense?: (coreSenseIndex: number, label: string) => void
  onClearStaleRareCoreSenses?: () => void
  /** 0.3.71：手动标记/取消本义不常考（marked=true 立即标记；false 走二次确认） */
  onToggleRareCoreSense?: (coreSenseIndex: number, label: string, marked: boolean) => void
  /** 0.3.73：本义串联记忆（注释面顶部展示） */
  coreSenseOverview?: string | null
  onEditCoreSenseOverview?: () => void
  /**
   * 2026-12-07 用户需求：灰色标题行可折叠。
   * collapsed 为已折叠的 section key 集合；onToggle 切换并持久化（跨单词保持）。
   */
  collapsedSections?: readonly string[]
  onToggleSection?: (key: string, nextCollapsed: boolean) => void
  /** 0.3.70：本义级不熟悉度（独立于 c） */
  coreSenseStatsByIndex?: Record<number, { clicks: number; encounters: number }>
  coreSenseFamiliarityByIndex?: Record<number, number | null>
  onCoreSenseClick?: (coreSenseIndex: number, label: string) => void
  /** task-200：本义助记（与生成元映射助记区分） */
  senseMnemonics?: Array<{ coreSenseIndex: number; label: string; text: string; source: 'manual' | 'ai' }>
  onOpenSenseMnemonicPanel?: () => void
  /** 点击本义助记块直接编辑该本义（深链） */
  onEditSenseMnemonic?: (coreSenseIndex: number) => void
  /** A9：点击单词弹出局部/接近词 */
  onHeadwordClick?: () => void
  /** F6：用户笔记/助记（word 级 + c 级） */
  userNotes?: UserNoteView[]
  userMnemonics?: UserMnemonicView[]
  /** F6：打开用户笔记编辑（meaningId 缺省=词级） */
  onEditUserNote?: (target: { meaningId?: string; meaningCn?: string }) => void
  /** F6：新增/编辑用户助记（meaningId 缺省=词级） */
  onEditUserMnemonic?: (target: { meaningId?: string; meaningCn?: string; mnemonicId?: string }) => void
  /** F6 补充：编辑/删除 AI 或内置助记（保存为用户副本并隐藏原条目） */
  onEditMnemonic?: (target: {
    meaningId?: string
    meaningCn?: string
    mnemonic: { type: string; text: string }
  }) => void
  meanings: MeaningView[]
  examples: ExampleView[]
  mnemonics: MnemonicView[]
  phrases: PhraseView[]
  /** 词组开关（D32：无数据时整块隐藏，设置仍保持有效） */
  showPhrases: boolean
  speaking?: boolean
  onSpeak: () => void
  /** 点含义行 = 标记「该含义不熟」 */
  onMarkMeaning: (meaningId: string) => void
}

/**
 * 注释面：单词/音标 + 含义行（可点标记不熟 + 不熟悉度条）+ 例句/助记/词组。
 * 底部操作区由页面渲染（固定定位），便于滚动时保持可见。
 */
/** 旧 v3 违规 label 判定（task-101）：>6 字或含说明性关键词 */
export function isLegacySenseLabel(label: string): boolean {
  const text = label.trim()
  if (text.length > 6) return true
  return /是否|看|检查|源自|英语|希腊|拉丁|词源|→/.test(text)
}

/**
 * 可折叠的灰色标题行（2026-12-07 用户需求）
 * 未传 onToggle 时退化为原来的静态 section-band，保持既有行为。
 */
function CollapsibleSectionBand({
  title,
  sectionKey,
  collapsed,
  onToggle,
}: {
  title: string
  sectionKey: string
  collapsed: boolean
  onToggle?: ((key: string, nextCollapsed: boolean) => void) | undefined
}) {
  if (!onToggle) return <div className="section-band">{title}</div>
  return (
    <button
      type="button"
      className={`section-band section-band--toggle${collapsed ? ' is-collapsed' : ''}`}
      aria-expanded={!collapsed}
      aria-label={`${collapsed ? '展开' : '折叠'}${title}`}
      data-testid={`section-band-${sectionKey}`}
      onClick={() => onToggle(sectionKey, !collapsed)}
    >
      <span className="section-band__title">{title}</span>
      <span className="section-band__chevron" aria-hidden="true">
        {collapsed ? '▸' : '▾'}
      </span>
    </button>
  )
}

export function AnnotationStage({
  headword,
  phonetic,
  showPhonetic,
  coreSenses = [],
  userNotes = [],
  userMnemonics = [],
  ncMeaningIds = [],
  rootLabel,
  rootParagraph,
  rootMnemonicText,
  onEditRootMnemonic,
  rareMeaningIds = [],
  onToggleRareMeaning,
  onAiMarkRare,
  onAiMeaningMnemonic,
  meaningMnemonicBusyId = null,
  examFreq,
  onSetExamFreq,
  onClearExamFreq,
  onAiMarkExamFreq,
  examFreqBusy = false,
  onAiMarkNc,
  ncUnavailableReason,
  ncMarkBusy = false,
  onRunPipeline,
  pipelineBusy = false,
  pipelineSteps = [],
  
  rareCoreSenseIndexes = [],
  rareCoreSenseStale = [],
  hideRareBlocks = false,
  onCancelRareCoreSense,
  onClearStaleRareCoreSenses,
  onToggleRareCoreSense,
  coreSenseOverview,
  onEditCoreSenseOverview,
  collapsedSections = [],
  onToggleSection,
  coreSenseStatsByIndex,
  coreSenseFamiliarityByIndex,
  onCoreSenseClick,
  senseMnemonics = [],
  onOpenSenseMnemonicPanel,
  onEditSenseMnemonic,
  onHeadwordClick,
  onEditUserNote,
  onEditUserMnemonic,
  onEditMnemonic,
  meanings,
  examples,
  mnemonics,
  phrases,
  showPhrases,
  speaking = false,
  onSpeak,
  onMarkMeaning,
}: AnnotationStageProps) {
  const [expandedSenses, setExpandedSenses] = useState<Set<number>>(new Set())
  const [showHiddenRare, setShowHiddenRare] = useState(false)
  const seenOrigins = new Set<string>()
  const rareCoreSet = new Set(rareCoreSenseIndexes)
  const rareMeaningSet = new Set(rareMeaningIds)
  const hiddenMeaningCount = meanings.filter((meaning) => rareMeaningSet.has(meaning.meaningId)).length
  const hiddenCoreCount = coreSenses.filter((_, index) => rareCoreSet.has(index + 1)).length
  const hiddenCount = hiddenMeaningCount + hiddenCoreCount
  const forceShowRare = !hideRareBlocks || showHiddenRare
  const visibleMeanings = forceShowRare
    ? meanings
    : meanings.filter((meaning) => !rareMeaningSet.has(meaning.meaningId))
  const visibleCoreSenses = coreSenses
    .map((sense, index) => ({ sense, index }))
    .filter(({ index }) => forceShowRare || !rareCoreSet.has(index + 1))
  return (
    <div className="annotation-stage">
      <div className="annotation-head">
        {onHeadwordClick ? (
          <div
            className="annotation-headword-button"
            role="button"
            tabIndex={0}
            aria-label={`查看 ${headword} 的局部/接近词`}
            onClick={onHeadwordClick}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onHeadwordClick()
              }
            }}
          >
        <WordHead
          headword={headword}
          phonetic={showPhonetic ? phonetic : undefined}
          size="annotation"
          showSpeak={showPhonetic}
          speaking={speaking}
          onSpeak={onSpeak}
        />
          </div>
        ) : (
          <WordHead
            headword={headword}
            phonetic={showPhonetic ? phonetic : undefined}
            size="annotation"
            showSpeak={showPhonetic}
            speaking={speaking}
            onSpeak={onSpeak}
          />
        )}
      </div>

      {onEditUserNote || onEditUserMnemonic ? (
        <div className="user-content-section">
          <div className="user-content-head">
            <span className="mm-caption">我的笔记/助记（词级）</span>
            <span style={{ display: 'flex', gap: 6 }}>
              {onEditUserNote ? (
                <button
                  type="button"
                  className="mm-btn mm-btn--ghost mm-btn--sm"
                  onClick={() => onEditUserNote({})}
                >
                  笔记
                </button>
              ) : null}
              {onEditUserMnemonic ? (
                <button
                  type="button"
                  className="mm-btn mm-btn--ghost mm-btn--sm"
                  onClick={() => onEditUserMnemonic({})}
                >
                  助记
                </button>
              ) : null}
            </span>
          </div>
          {userNotes
            .filter((note) => !note.meaningId)
            .map((note) => (
              <UserNoteLine
                key={note.id}
                note={note}
                {...(onEditUserNote ? { onEdit: () => onEditUserNote({}) } : {})}
              />
            ))}
          {userMnemonics
            .filter((mnemonic) => !mnemonic.meaningId)
            .map((mnemonic) => (
              <UserMnemonicLine
                key={mnemonic.id}
                mnemonic={mnemonic}
                {...(onEditUserMnemonic ? { onEdit: () => onEditUserMnemonic({ mnemonicId: mnemonic.id }) } : {})}
              />
            ))}
        </div>
      ) : null}

      {(rootLabel || rootParagraph) ? (
        <div className="annotation-root-mapping">
          {rootLabel ? (
            <div className="annotation-root-line">
              <span className="annotation-root-word">{headword}</span>
              <span className="annotation-root-arrow" aria-hidden="true">↓</span>
              <span className="annotation-root-label">{rootLabel}</span>
            </div>
          ) : null}
          {rootParagraph ? <p className="annotation-root-text">{rootParagraph}</p> : null}
          {rootMnemonicText ? (
            <div className="annotation-root-mnemonic">映射助记：{rootMnemonicText}</div>
          ) : null}
          {onEditRootMnemonic ? (
            <button type="button" className="mm-btn mm-btn--sm" onClick={onEditRootMnemonic}>
              AI助记·生成元映射
            </button>
          ) : null}
        </div>
      ) : null}

      {onAiMarkRare || onAiMarkNc || onRunPipeline || onOpenSenseMnemonicPanel || onAiMarkExamFreq || onSetExamFreq ? (
        <div className="annotation-ai-rare">
          {onRunPipeline ? (
            <button
              type="button"
              className="mm-btn mm-btn--sm"
              data-testid="annotation-pipeline"
              disabled={pipelineBusy}
              title="依次执行：AI 标记不常考 → AI 生成并保存引申图 → 一键标 nc"
              onClick={onRunPipeline}
            >
              {pipelineBusy ? '流程执行中…' : '一键完整流程'}
            </button>
          ) : null}
          {onAiMarkRare ? (
            <button type="button" className="mm-btn mm-btn--sm" onClick={onAiMarkRare}>
              AI 标记不常考
            </button>
          ) : null}
          {onAiMarkNc ? (
            <button
              type="button"
              className="mm-btn mm-btn--sm"
              data-testid="annotation-mark-nc"
              disabled={ncMarkBusy || Boolean(ncUnavailableReason)}
              title={ncUnavailableReason ?? '把生成元代入例句，标出无法据语境推断出具体含义的 c'}
              onClick={onAiMarkNc}
            >
              {ncMarkBusy ? '标 nc 中…' : '一键标 nc'}
            </button>
          ) : null}
          {onOpenSenseMnemonicPanel ? (
            <button type="button" className="mm-btn mm-btn--sm" onClick={onOpenSenseMnemonicPanel}>
              AI 本义助记
            </button>
          ) : null}
        </div>
      ) : null}

      {/*
        2026-12-13 用户反馈「圈起来的控件布局太丑」：
        频次控件原先是按钮流里的一串行内元素（标签/按钮/整行下拉/孤立撤销），
        现改为**独立卡片**：上行「标题 + 值 + AI 判定 + 撤销」，下行「紧凑下拉 + 档位说明」。
      */}
      {onAiMarkExamFreq || onSetExamFreq ? (
        <div className="freq-card" data-testid="annotation-freq-card">
          <div className="freq-card__head">
            <span className="freq-card__title">考研频次</span>
            <span
              className={`freq-card__value${examFreq?.lowFreq ? ' is-low' : ''}${
                typeof examFreq?.score === 'number' ? '' : ' is-empty'
              }`}
            >
              {typeof examFreq?.score === 'number' ? `${examFreq.score}/10` : '未判定'}
              {examFreq?.lowFreq ? <em>低频</em> : null}
              {examFreq?.source === 'manual' ? <em className="freq-card__src">手工</em> : null}
              {examFreq?.source === 'import' ? <em className="freq-card__src">导入</em> : null}
            </span>
            <span className="freq-card__spacer" />
            {onAiMarkExamFreq ? (
              <button
                type="button"
                className="mm-btn mm-btn--sm"
                disabled={examFreqBusy}
                onClick={onAiMarkExamFreq}
              >
                {examFreqBusy ? '判定中…' : 'AI 判定'}
              </button>
            ) : null}
            {onClearExamFreq && typeof examFreq?.score === 'number' ? (
              <button
                type="button"
                className="mm-btn mm-btn--sm freq-card__undo"
                onClick={onClearExamFreq}
                title="清除该词的考研频次判定"
              >
                撤销
              </button>
            ) : null}
          </div>
          {onSetExamFreq ? (
            <div className="freq-card__body">
              <label className="freq-card__label" htmlFor="freq-manual-select">
                手动设置
              </label>
              <select
                id="freq-manual-select"
                className="mm-input freq-card__select"
                value={typeof examFreq?.score === 'number' ? examFreq.score : ''}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isInteger(v) && v >= 1 && v <= 10) onSetExamFreq(v)
                }}
              >
                <option value="">未设置</option>
                {Array.from({ length: 10 }, (_, i) => 10 - i).map((n) => (
                  <option key={n} value={n}>
                    {n} · {n <= 3 ? '低频' : n >= 8 ? '高频' : '中频'}
                  </option>
                ))}
              </select>
              <span className="freq-card__hint">1–3 低频 · 4–7 中频 · 8–10 高频</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {pipelineSteps.length > 0 ? (
        <div className="annotation-pipeline" data-testid="annotation-pipeline-result">
          {pipelineSteps.map((step) => (
            <div className="annotation-pipeline-step" key={step.step} data-status={step.status}>
              {step.status === 'ok' ? '✓ ' : step.status === 'skipped' ? '… ' : '✗ '}
              {step.message}
            </div>
          ))}
        </div>
      ) : null}

      {hideRareBlocks && hiddenCount > 0 ? (
        <button
          type="button"
          className="annotation-hidden-rare"
          onClick={() => setShowHiddenRare((prev) => !prev)}
        >
          {showHiddenRare
            ? `已临时显示 ${hiddenCount} 条不常考 · 点此恢复隐藏`
            : `已隐藏 ${hiddenCount} 条不常考 · 点此显示`}
        </button>
      ) : null}
      {rareCoreSenseStale.length > 0 ? (
        <div className="annotation-rare-stale">
          <span>本义已变化：{rareCoreSenseStale.length} 条旧本义不常考标记对不上当前本义</span>
          {onClearStaleRareCoreSenses ? (
            <button type="button" className="mm-btn mm-btn--sm" onClick={onClearStaleRareCoreSenses}>
              清理旧标记
            </button>
          ) : null}
        </div>
      ) : null}
      {visibleCoreSenses.length > 0 ? (
        <>
          <CollapsibleSectionBand
            title="本义"
            sectionKey="coreSenses"
            collapsed={collapsedSections.includes('coreSenses')}
            onToggle={onToggleSection}
          />
          <div className="core-senses" hidden={collapsedSections.includes('coreSenses')}>
          {coreSenseOverview?.trim() ? (
            <div
              className={`core-sense-overview${onEditCoreSenseOverview ? ' is-editable' : ''}`}
              {...(onEditCoreSenseOverview
                ? {
                    role: 'button',
                    tabIndex: 0,
                    'aria-label': '编辑本义串联记忆',
                    onClick: (event: React.MouseEvent<HTMLDivElement>) => {
                      event.stopPropagation()
                      onEditCoreSenseOverview()
                    },
                    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        onEditCoreSenseOverview()
                      }
                    },
                  }
                : {})}
            >
              <div className="core-sense-overview-title">本义串联记忆</div>
              <p className="core-sense-overview-text">{coreSenseOverview}</p>
            </div>
          ) : null}
          {visibleCoreSenses.map(({ sense, index }) => {
            const legacy = isLegacySenseLabel(sense.label)
            const mnemonic = senseMnemonics.find((entry) => entry.coreSenseIndex === index + 1)
            const origin = sense.origin?.trim()
            const showOrigin = Boolean(origin && !seenOrigins.has(origin))
            if (origin) seenOrigins.add(origin)
            const expanded = expandedSenses.has(index + 1)
            const longMnemonic = (mnemonic?.text.length ?? 0) > 36
            return (
              <section
                className={`core-sense-card${rareCoreSet.has(index + 1) ? ' is-rare' : ''}`}
                key={`${sense.label}-${index}`}
                onClick={(event) => {
                  if (rareCoreSet.has(index + 1)) return
                  const target = event.target as HTMLElement | null
                  if (target?.closest('button,a,input,textarea,select')) return
                  onCoreSenseClick?.(index + 1, sense.label)
                }}
              >
                <div className="core-sense-head">
                  <span className="core-sense-badge">本义{index + 1}</span>
                  <span className="core-sense-label">
                    {legacy ? '本义待重新生成' : sense.label}
                  </span>
                  {mnemonic ? (
                    <span className="core-sense-source">{mnemonic.source === 'manual' ? '我的' : 'AI'}</span>
                  ) : null}
                  {rareCoreSet.has(index + 1) && (!hideRareBlocks || showHiddenRare) ? (
                    <button
                      type="button"
                      className="core-sense-rare-badge"
                      aria-label={`取消本义${index + 1}「${sense.label}」的不常考标记`}
                      onClick={() => onCancelRareCoreSense?.(index + 1, sense.label)}
                    >
                      不常考
                    </button>
                  ) : null}
                </div>
                {legacy ? <div className="core-sense-note">原标签：{sense.label}</div> : null}
                {sense.note ? <div className="core-sense-gloss">{sense.note}</div> : null}
                {showOrigin ? <div className="core-sense-origin">词源：{origin}</div> : null}
                {mnemonic ? (
                  <div
                    className={`core-sense-mnemonic-block${longMnemonic && !expanded ? ' is-collapsed' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${mnemonicLabel(index + 1, sense.label)} 的助记，点击编辑`}
                    onClick={(event) => {
                      event.stopPropagation()
                      if (onEditSenseMnemonic) onEditSenseMnemonic(index + 1)
                      else onOpenSenseMnemonicPanel?.()
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        if (onEditSenseMnemonic) onEditSenseMnemonic(index + 1)
                        else onOpenSenseMnemonicPanel?.()
                      }
                    }}
                  >
                    <span className="core-sense-mnemonic-text">{mnemonic.text}</span>
                    {longMnemonic ? (
                      <span
                        className="core-sense-mnemonic-toggle"
                        role="button"
                        tabIndex={0}
                        onClick={(event) => {
                          event.stopPropagation()
                          setExpandedSenses((prev) => {
                            const next = new Set(prev)
                            if (next.has(index + 1)) next.delete(index + 1)
                            else next.add(index + 1)
                            return next
                          })
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            event.stopPropagation()
                            setExpandedSenses((prev) => {
                              const next = new Set(prev)
                              if (next.has(index + 1)) next.delete(index + 1)
                              else next.add(index + 1)
                              return next
                            })
                          }
                        }}
                      >
                        {expanded ? '收起' : '展开'}
                      </span>
                    ) : null}
                  </div>
                ) : null}
                <div className="core-sense-stats">
                  <span className="core-sense-stat-ratio">
                    {clickRatioLabel(
                      coreSenseStatsByIndex?.[index + 1]?.clicks,
                      coreSenseStatsByIndex?.[index + 1]?.encounters,
                    )}
                    <span className="mm-caption">本义不熟</span>
                    <FamiliarityPercent value={coreSenseFamiliarityByIndex?.[index + 1] ?? null} />
                  </span>
                  <FamiliarityBar value={coreSenseFamiliarityByIndex?.[index + 1] ?? null} />
                </div>
                {onToggleRareCoreSense ? (
                  <button
                    type="button"
                    className={`rare-toggle-btn${rareCoreSet.has(index + 1) ? ' is-rare' : ''}`}
                    aria-label={
                      rareCoreSet.has(index + 1)
                        ? `取消本义${index + 1}「${sense.label}」的不常考标记`
                        : `标记本义${index + 1}「${sense.label}」为不常考`
                    }
                    onClick={(event) => {
                      event.stopPropagation()
                      onToggleRareCoreSense(index + 1, sense.label, !rareCoreSet.has(index + 1))
                    }}
                  >
                    {rareCoreSet.has(index + 1) ? '取消不常考' : '标记不常考'}
                  </button>
                ) : null}
              </section>
            )
          })}
          </div>
        </>
      ) : null}

      {visibleMeanings.length > 0 ? (
        <CollapsibleSectionBand
          title="含义"
          sectionKey="meanings"
          collapsed={collapsedSections.includes('meanings')}
          onToggle={onToggleSection}
        />
      ) : null}
      <div className="meanings" hidden={collapsedSections.includes('meanings')}>
        {visibleMeanings.length > 0 ? (
          visibleMeanings.map((meaning) => (
            <div key={meaning.meaningId}>
              <MeaningRow
                meaning={meaning}
                onMark={onMarkMeaning}
                isNc={ncMeaningIds.includes(meaning.meaningId)}
                isRare={rareMeaningIds.includes(meaning.meaningId)}
                {...(onToggleRareMeaning ? { onToggleRare: onToggleRareMeaning } : {})}
              />
              {meaning.derivation ? <DerivationChain {...meaning.derivation} /> : null}
              {meaning.examples?.map((example, exampleIndex) => (
                <div className="meaning-example" key={`${meaning.meaningId}-ex-${exampleIndex}`}>
                  <span className="meaning-example-en">{example.en}</span>
                  <span className="meaning-example-cn">{example.cn}</span>
                </div>
              ))}
              {mnemonics
                .filter((mnemonic) => mnemonic.meaningId === meaning.meaningId)
                .map((mnemonic, index) => (
                  <div
                    className={`meaning-mnemonic${onEditMnemonic ? ' is-editable' : ''}`}
                    key={`${meaning.meaningId}-${index}`}
                    {...(onEditMnemonic
                      ? {
                          role: 'button',
                          tabIndex: 0,
                          'aria-label': `编辑含义${meaning.cn} 的 AI 助记`,
                          onClick: () =>
                            onEditMnemonic({
                              meaningId: meaning.meaningId,
                              meaningCn: meaning.cn,
                              mnemonic,
                            }),
                          onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              onEditMnemonic({
                                meaningId: meaning.meaningId,
                                meaningCn: meaning.cn,
                                mnemonic,
                              })
                            }
                          },
                        }
                      : {})}
                  >
                    <AiBadge />
                    <span className="meaning-mnemonic-type">[{mnemonic.type}]</span>
                    {mnemonic.text}
                  </div>
                ))}
              {userNotes
                .filter((note) => note.meaningId === meaning.meaningId)
                .map((note) => (
                  <UserNoteLine key={note.id} note={note} />
                ))}
              {userMnemonics
                .filter((mnemonic) => mnemonic.meaningId === meaning.meaningId)
                .map((mnemonic) => (
                  <UserMnemonicLine
                    key={mnemonic.id}
                    mnemonic={mnemonic}
                    {...(onEditUserMnemonic
                      ? {
                          onEdit: () =>
                            onEditUserMnemonic({
                              meaningId: meaning.meaningId,
                              meaningCn: meaning.cn,
                              mnemonicId: mnemonic.id,
                            }),
                        }
                      : {})}
                  />
                ))}
              {onEditUserNote || onEditUserMnemonic || onAiMeaningMnemonic ? (
                <span className="meaning-user-actions">
                  {onAiMeaningMnemonic ? (
                    <button
                      type="button"
                      className="mm-btn mm-btn--ghost mm-btn--sm"
                      aria-label={`用 AI 为含义 ${meaning.cn} 生成助记`}
                      disabled={meaningMnemonicBusyId === meaning.meaningId}
                      title="谐音/联想记忆：单词 → 助记锚点 → 这条含义（不使用词源）"
                      onClick={() =>
                        onAiMeaningMnemonic({
                          meaningId: meaning.meaningId,
                          meaningCn: meaning.cn,
                          ...(meaning.pos ? { pos: meaning.pos } : {}),
                        })
                      }
                    >
                      {meaningMnemonicBusyId === meaning.meaningId ? '生成中…' : 'AI 含义助记'}
                    </button>
                  ) : null}
                  {onEditUserNote ? (
                    <button
                      type="button"
                      className="mm-btn mm-btn--ghost mm-btn--sm"
                      aria-label={`编辑含义 ${meaning.cn} 的我的笔记`}
                      onClick={() => onEditUserNote({ meaningId: meaning.meaningId, meaningCn: meaning.cn })}
                    >
                      <MineBadge /> 笔记
                    </button>
                  ) : null}
                  {onEditUserMnemonic ? (
                    <button
                      type="button"
                      className="mm-btn mm-btn--ghost mm-btn--sm"
                      aria-label={`编辑含义 ${meaning.cn} 的我的助记`}
                      onClick={() => onEditUserMnemonic({ meaningId: meaning.meaningId, meaningCn: meaning.cn })}
                    >
                      <MineBadge /> 助记
                    </button>
                  ) : null}
                </span>
              ) : null}
            </div>
          ))
        ) : (
          <p className="example-cn" style={{ padding: '16px 0' }}>
            暂无释义数据
          </p>
        )}
      </div>

      {examples.length > 0 ? (
        <>
          <div className="section-band">例句</div>
          <div className="section-body">
            {examples.map((example, index) => (
              <div className="example-item" key={`${example.en}-${index}`}>
                <p className="example-en">
                  <HighlightedText text={example.en} word={headword} />
                </p>
                {example.cn ? <p className="example-cn">{example.cn}</p> : null}
              </div>
            ))}
          </div>
        </>
      ) : null}

      {mnemonics.filter((mnemonic) => !mnemonic.meaningId).length > 0 ? (
        <>
          <div className="section-band">助记</div>
          <div className="section-body">
            {mnemonics
              .filter((mnemonic) => !mnemonic.meaningId)
              .map((mnemonic, index) => (
              <p className="mnemonic-item" key={`${mnemonic.text}-${index}`}>
                <span className="mnemonic-type">{mnemonic.type}</span>
                {mnemonic.text}
              </p>
            ))}
          </div>
        </>
      ) : null}

      {showPhrases && phrases.length > 0 ? (
        <>
          <div className="section-band">词组</div>
          <div className="section-body">
            {phrases.map((phrase, index) => (
              <p className="phrase-row" key={`${phrase.en}-${index}`}>
                <span className="phrase-en">{phrase.en}</span>
                <span className="phrase-cn">— {phrase.cn}</span>
              </p>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}
