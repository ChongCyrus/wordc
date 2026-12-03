import { useEffect, useMemo, useRef, useState } from 'react'
import type { RootAffixMappingsResult } from '../../../data'
import { normalizePartKey } from './RootEtymologyCard'
import { RootProcessDetails } from './RootProcessDetails'

export type RootAffixItem = RootAffixMappingsResult['items'][number]

const TYPE_LABEL: Record<string, string> = {
  prefix: '前缀',
  root: '词根',
  suffix: '后缀',
  other: '其他',
}

/**
 * 0.8.0：加权记忆「只记词根缀」。
 * 呈现形式与普通 w-c 一致：绿色词形 + ↓ + 大字含义；代表词/组合说明沿用例句行样式。
 */
/**
 * task-332：加权次数上下界默认值与设置范围一致（max 可到 20，见 core/weighted-memory）。
 * 默认 {1,10} 保持旧行为，避免未传 props 的调用方（含测试/旧路径）行为漂移。
 */
export const DEFAULT_WEIGHTED_BOUNDS = { min: 1, max: 10 } as const

export function clampPartTotal(
  raw: number | undefined,
  baseTotal: number,
  bounds?: { min?: number; max?: number } | null,
): number {
  const min = Math.max(1, Math.floor(Number(bounds?.min) || DEFAULT_WEIGHTED_BOUNDS.min))
  const max = Math.max(min, Math.floor(Number(bounds?.max) || DEFAULT_WEIGHTED_BOUNDS.max))
  const fallback = Number.isFinite(baseTotal) ? baseTotal : min
  const value = raw == null || !Number.isFinite(raw) ? fallback : raw
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function RootAffixStage({
  mapping,
  threeTapRecall,
  fontScale = 1,
  partTotals = {},
  baseTotal = 3,
  partUnfamiliarity = {},
  weightedBounds,
  cardStyle = 'compact',
  onExit,
  /** 0.23.8：把「已完成卡片数 / 总卡片数」上报给顶部计数（只记词根缀模式下顶层不再统计 meanings） */
  onProgress,
}: {
  mapping: RootAffixMappingsResult
  threeTapRecall?: boolean
  fontScale?: number
  partTotals?: Record<string, number>
  baseTotal?: number
  partUnfamiliarity?: Record<string, number>
  /** task-332：加权记忆的 min/max（来自设置）；缺省回退 {1,10} */
  weightedBounds?: { min: number; max: number } | null
  cardStyle?: 'compact' | 'standard'
  onExit?: () => void
  onProgress?: (info: { completed: number; total: number }) => void
}) {
  const cards = useMemo(
    () =>
      mapping.items.map((item) =>
        item.kind === 'part'
          ? {
              kind: 'part' as const,
              typeLabel: TYPE_LABEL[item.type] ?? item.type,
              key: item.key,
              value: item.value,
              reps: item.examples ?? [],
              total: clampPartTotal(
                partTotals[normalizePartKey(item.type, item.key)],
                baseTotal,
                weightedBounds,
              ),
              unfamiliarity: Math.max(0, Math.min(1, partUnfamiliarity[normalizePartKey(item.type, item.key)] ?? 0)),
            }
          : {
              kind: 'word' as const,
              typeLabel: '',
              key: item.key,
              value: item.value,
              reps: [] as Array<{ headword: string; meaning?: string }>,
              total: 1,
              unfamiliarity: 0,
            },
      ),
    [mapping, partTotals, baseTotal, partUnfamiliarity, weightedBounds],
  )
  // 整词「组合：…」文本（取自最后一卡 kind='word' 的 value；缺省前缀兜底）
  const compositionText = useMemo(() => {
    const wordCard = cards.find((item) => item.kind === 'word')
    const raw = String(wordCard?.value ?? '').trim()
    if (!raw) return ''
    return raw.startsWith('组合') ? raw : `组合：${raw}`
  }, [cards])
  const [index, setIndex] = useState(0)
  const [tapCount, setTapCount] = useState(0)
  const [cardCounts, setCardCounts] = useState<Record<number, number>>({})
  const card = cards[Math.min(index, cards.length - 1)]
  const showMeaning = !threeTapRecall || tapCount >= 1
  const canNext = index < cards.length - 1

  const currentCount = cardCounts[index] ?? 0
  const currentTotal = card?.total ?? 1

  /**
   * 0.23.8：已完成卡片数 —— 每张卡练满它自己的 total 才算完成。
   * 顶部「X / N 个含义」在只记词根缀模式下要用这个（而不是 session.word.meanings 的计数）。
   */
  const completedCards = useMemo(
    () =>
      cards.filter((card, cardIndex) => {
        const total = Math.max(1, card.total ?? 1)
        return (cardCounts[cardIndex] ?? 0) >= total
      }).length,
    [cards, cardCounts],
  )
  const totalCards = cards.length
  const lastReportedRef = useRef('')
  useEffect(() => {
    if (!onProgress) return
    const signature = `${completedCards}/${totalCards}`
    if (lastReportedRef.current === signature) return
    lastReportedRef.current = signature
    onProgress({ completed: completedCards, total: totalCards })
  }, [completedCards, totalCards, onProgress])

  /**
   * 0.21.0：注释面/记忆页文字可选中后，长按拖选会落到点击区上。
   * 点在「可选中文本块」里时不计数（否则复制词源文字会误加次数）。
   */
  const SELECTABLE_SELECTOR =
    '.wc-info, .root-affix-composition, .wc-root-etymology, .wc-root-process, .user-content-line'

  const tap = (event?: React.MouseEvent) => {
    const target = event?.target as HTMLElement | null
    if (target?.closest('button, a, input, label, select, textarea, summary, details')) return
    if (target?.closest(SELECTABLE_SELECTOR)) return
    if (threeTapRecall && tapCount === 0) {
      setTapCount(1)
      return
    }
    if (currentCount + 1 < currentTotal) {
      setCardCounts((prev) => ({ ...prev, [index]: currentCount + 1 }))
      return
    }
    setCardCounts((prev) => ({ ...prev, [index]: currentCount + 1 }))
    setTapCount(0)
    if (canNext) setIndex((prev) => prev + 1)
    else onExit?.()
  }

  return (
    <div className={`memory-stage root-affix-stage${cardStyle === 'standard' ? ' is-standard' : ''}`} style={{ fontSize: `${Math.round(16 * fontScale)}px` }}>
      <div className="root-affix-stage-progress">
        词根缀 {Math.min(index + 1, cards.length)} / {cards.length}
      </div>
      {/* 0.20.0 需求2：只记词根缀模式下也要有「词根词缀法记忆流程」，与普通 w-c 一致 */}
      <div className="wc-memory-reminder">
        <RootProcessDetails />
      </div>
      <div className="memory-tap-hint">轻触卡片，进入下一页</div>
      <div
        className="memory-stage-tap"
        role="button"
        tabIndex={0}
        aria-label={
          showMeaning
            ? `${card?.typeLabel ? `${card.typeLabel} ` : ''}${card?.key}：${card?.value}`
            : `${card?.typeLabel ? `${card.typeLabel} ` : ''}${card?.key}，点击显示含义`
        }
        onClick={(event) => tap(event)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            tap()
          }
        }}
      >
        <div
          className="wc-card root-affix-card-fill"
          style={{ '--part-fill': `${Math.round((card?.unfamiliarity ?? 0) * 100)}%` } as React.CSSProperties}
        >
          {card?.kind === 'part' ? (
            <div className="root-affix-type">{card.typeLabel}</div>
          ) : null}
          <div className="wc-word">{card?.key}</div>
          {showMeaning ? (
            <>
              <div className="wc-arrow" aria-hidden="true">
                ↓
              </div>
              <div className="wc-cn">{card?.value}</div>
            </>
          ) : (
            <div className="wc-hidden-question-row">
              <span className="wc-hidden-question" aria-hidden="true">?</span>
            </div>
          )}
        </div>
        {/* 0.20.0 需求1（已与用户确认）：每张词根缀卡翻转出含义后，卡片下方显示整词「组合：…」 */}
        {showMeaning && card?.kind === 'part' && compositionText ? (
          <div className="root-affix-composition" onClick={(event) => event.stopPropagation()}>
            {compositionText}
          </div>
        ) : null}
        {showMeaning ? (
          <div className="wc-info" onClick={(event) => event.stopPropagation()}>
            {card?.kind === 'part' ? (
              <>
                <div className="wc-info-caption">代表词</div>
                {card.reps.length > 0 ? (
                  card.reps.map((rep) => (
                    <div className="wc-info-example" key={rep.headword}>
                      <span className="wc-info-en">{rep.headword}</span>
                      {rep.meaning ? <span className="wc-info-cn">{rep.meaning}</span> : null}
                    </div>
                  ))
                ) : (
                  <div className="wc-info-example"><span className="wc-info-cn">词库暂无匹配代表词</span></div>
                )}
              </>
            ) : (
              <>
                <div className="wc-info-caption">组合</div>
                <div className="wc-info-example"><span className="wc-info-cn">{card?.value}</span></div>
              </>
            )}
          </div>
        ) : null}
      </div>
      <div className="wc-count-row">
        <span className="wc-count" key={`${index}-${currentCount}`}>
          {Math.min(currentCount, currentTotal)} / {currentTotal}
        </span>
      </div>
      <div className="wc-dots" aria-hidden="true">
        {Array.from({ length: currentTotal }, (_, dotIndex) => (
          <span key={dotIndex} className={`wc-dot${dotIndex < currentCount ? ' is-filled' : ''}`} />
        ))}
      </div>
    </div>
  )
}
