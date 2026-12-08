import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { addDays, localDateKey } from '../../core'
import type { DailyStatPoint } from '../../core'
import { PageShell } from '../components/PageShell'
import { SectionBand } from '../components/SectionBand'
import { Card } from '../components/SectionBand'
import { Button } from '../components/Buttons'
import { HomeTaskCard } from './HomeTaskCard'
import { AddTodayWordsDialog } from './AddTodayWordsDialog'
import { RootTreeEntries } from './RootTreeEntries'
import type { HomeStateLike } from './home-state-view'
import { ThemeToggleButton } from '../components/ThemeToggleButton'
import { useToast } from '../../app/toast'
import { useSettings } from '../../app/hooks/useSettings'
import { useDailyStats, useStatsOverview } from '../../app/hooks/useStats'
import { useStudyProgress } from '../../app/hooks/useStudyProgress'
import { useHomeStudy } from '../../app/hooks/useHomeStudy'
import { resolvePendingNew, resolvePendingReview } from './home-kpi'
import { readDailyReviewCap } from '../../app/hooks/dailyReviewCap'
import { useLearningEfficiency } from '../../app/hooks/useLearningEfficiency'
import { secondsToMinutes } from '../../core'

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六']

interface WeekDay {
  date: string
  label: string
  reviewed: number
  isToday: boolean
}

/** 最近 7 天（含今天，按日期升序） */
function buildWeek(points: DailyStatPoint[]): WeekDay[] {
  const map = new Map(points.map((point) => [point.date, point]))
  const now = Date.now()
  const days: WeekDay[] = []
  for (let offset = 6; offset >= 0; offset -= 1) {
    const timestamp = addDays(now, -offset)
    const date = localDateKey(timestamp)
    const weekday = new Date(timestamp).getDay()
    days.push({
      date,
      label: WEEKDAY_LABELS[weekday] ?? '',
      reviewed: map.get(date)?.reviewed ?? 0,
      isToday: offset === 0,
    })
  }
  return days
}

/**
 * 首页「今日任务仪表盘」（D19，SPEC §8.3 / 03-ui §4.1）：
 * 今日任务（待复习/待新学/进度/开始学习）+ 当前词库 + 连续打卡。
 */
export default function HomePage() {
  const navigate = useNavigate()
  const toast = useToast()
  const [addWordsOpen, setAddWordsOpen] = useState(false)
  const { settings, loading: settingsLoading } = useSettings()
  const { data: homeData, homeState: realHomeState, loading: homeDataLoading } = useHomeStudy()
  const study = useStudyProgress()
  const { overview } = useStatsOverview()
  const { points } = useDailyStats(7)

  /*
   * 2026-12-09：把首页 plan 数据的新鲜度也算进 loading，
   * 避免首帧闪出上一次的旧数字（用户报障「先显示 49 0 再刷新为 0 239」）。
   */
  const loading = settingsLoading || study.loading || homeDataLoading
  const todayReviewed = overview?.todayReviewed ?? 0
  const dailyGoal = study.dailyGoal
  const week = buildWeek(points)
  const deck = study.deck
  const hasDecks = study.decks.length > 0
  // plan 驱动的 6 态（SPEC-v2 §6.2）：data 事实 → core.deriveHomeState；加载完成前用旧队列事实兜底
  const deckHasWords = (deck?.wordCount ?? 0) > 0
  const fallbackHomeState: HomeStateLike = !hasDecks
    ? { kind: 'no-deck' }
    : !deckHasWords
      ? { kind: 'no-words' }
      : study.totalPlanned > 0
        ? {
            kind: 'fresh',
            pendingReview: study.dueCount,
            // manual 模式新词由用户添加，无 plan 时后端待新学应为 0
            pendingNew: settings?.['study.newWordSource'] === 'auto' ? study.newCount : 0,
          }
        : { kind: 'done' }
  const homeState: HomeStateLike = (realHomeState as HomeStateLike | null) ?? fallbackHomeState
  const homeTodayReviewed = homeData?.todayReviewed ?? todayReviewed
  const homeDailyGoal = homeData?.dailyGoal ?? dailyGoal
  // task-50：今日已学拆分（task-49 的 HomeStudyData.breakdown；未就绪时 undefined，不渲染该行）
  const rawBreakdown = (
    homeData as unknown as
      | {
          breakdown?: {
            review?: { learned?: number }
            new?: { learned?: number }
          }
        }
      | null
  )?.breakdown
  const homeBreakdown =
    rawBreakdown != null
      ? {
          reviewLearned: rawBreakdown.review?.learned ?? 0,
          newLearned: rawBreakdown.new?.learned ?? 0,
        }
      : undefined
  // task-50：固定三项 KPI；待新学 = plan 内未学新词（**无 plan 用 newBudget**）
  // 注意：无 plan 时 data 的 emptyBreakdown.new.remaining = 0（非 null），不能用 ?? 直接回退。
  const homeHasPlan = homeData?.plan != null
  const breakdownRemaining = (
    homeData as unknown as
      | { breakdown?: { new?: { remaining?: number } } }
      | null
  )?.breakdown?.new?.remaining
  const manualMode = settings?.['study.newWordSource'] !== 'auto'
  const homePlanTotal = homeHasPlan
    ? (homeData?.plan?.wordIds.length ?? 0)
    : manualMode
      ? 0
      : homeDailyGoal
  // 0.3.93：有今日计划时，待复习/待新学直接取 plan 拆分的剩余数；
  // 回炉/追加的剩余词不属于 dueCount，也不属于 newBudget，原逻辑会显示 0/0。
  const breakdownReviewRemaining = (
    homeData as unknown as
      | { breakdown?: { review?: { remaining?: number } } }
      | null
  )?.breakdown?.review?.remaining
  const homePendingReview = homeHasPlan
    ? typeof breakdownReviewRemaining === 'number'
      ? breakdownReviewRemaining
      : resolvePendingReview(homeData?.dueCount, study.dueCount)
    : resolvePendingReview(homeData?.dueCount, study.dueCount)
  // task-52：超出复习上限而顺延的到期复习数
  const homeReviewBacklog = (
    homeData as unknown as { reviewBacklog?: number } | null
  )?.reviewBacklog
  const homeReviewCap = settings ? readDailyReviewCap(settings) : 0
  const homePendingNew = resolvePendingNew({
    hasPlan: homeHasPlan,
    breakdownRemaining,
    newBudget: homeData?.newBudget,
    fallbackNewCount: study.newCount,
    manual: settings?.['study.newWordSource'] !== 'auto',
  })

  // manual 模式只在“没有计划且没有到期复习”时把“添加今日新单词”作为主按钮；
  // 有到期复习时必须显示“开始学习”，否则用户无法开始复习（0.16 回归）。
  const showHomeAddCardPrimary =
    manualMode && (homeData?.plan?.wordIds.length ?? 0) === 0 && (homePendingReview ?? 0) === 0 && hasDecks && deckHasWords

  const learningEfficiency = useLearningEfficiency({
    learnedWords: homeTodayReviewed,
    remainingWords: homePendingReview + homePendingNew,
  })
  const avgSeconds = learningEfficiency.averageSecondsPerWord
  const remainingMinutes = secondsToMinutes(learningEfficiency.estimatedRemainingSeconds)

  return (
    <PageShell
      title="今日"
      hero
      actions={<ThemeToggleButton />}
    >
      {loading ? <div className="mm-loading">正在加载今日任务…</div> : null}

      {!loading ? (
        <>
          <SectionBand title="今日任务" />
          <HomeTaskCard
            state={homeState}
            pendingReview={homePendingReview}
            pendingNew={homePendingNew}
            reviewBacklog={homeReviewBacklog}
            reviewCap={homeReviewCap}
            todayReviewed={homeTodayReviewed}
            dailyGoal={homeDailyGoal}
            plannedTotal={homePlanTotal}
            manualMode={showHomeAddCardPrimary}
            onAddWords={showHomeAddCardPrimary ? () => setAddWordsOpen(true) : undefined}

            breakdown={homeBreakdown}
            onOpenTodayWords={() => navigate('/today')}
            onAction={(target) =>
              navigate(target === 'study' ? '/study' : target === 'decks' ? '/decks' : '/stats')
            }
          />
          {showHomeAddCardPrimary ? null : (
            <div className="mm-btn-row" style={{ paddingTop: 10 }}>
              <Button variant="soft" onClick={() => setAddWordsOpen(true)}>
                添加今日新单词
              </Button>
            </div>
          )}

          <SectionBand title="词根缀树" />
          <RootTreeEntries
            todayWordIds={homeData?.plan?.wordIds ?? []}
            navigate={(path) => navigate(path)}
            onOpenFail={(message) => toast.error(message)}
          />

          <div className="mm-caption" style={{ paddingTop: 10 }}>
            学习效率：平均记住一个单词{' '}
            {avgSeconds == null ? '—' : `${Math.max(1, Math.round(avgSeconds))} 秒`} · 预计还需{' '}
            {remainingMinutes == null ? '—' : `${Math.max(1, Math.round(remainingMinutes))} 分钟`}
            {avgSeconds == null && homeTodayReviewed > 0 ? '（今日样本不足，再学 1 个词后显示）' : null}
          </div>

          {hasDecks ? (
            <>
              <SectionBand title="当前词库" />
          <Card onClick={() => (deck ? navigate(`/decks/${deck.id}`) : undefined)}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                <div className="mm-row-title">{deck?.name ?? '未选择词库'}</div>
                <div className="mm-row-sub">
                  {deck?.wordCount ?? 0} 词 · 已学 {study.progress?.studiedCount ?? 0} ·{' '}
                  {Math.round((study.progress?.progress ?? 0) * 100)}%
                </div>
              </div>
              <span className="mm-chevron">›</span>
            </div>
            <div className="mm-progress mm-progress--thin">
              <div
                className="mm-progress-fill"
                style={{ width: `${Math.round((study.progress?.progress ?? 0) * 100)}%` }}
              />
            </div>
            <div className="mm-caption">
              {(() => {
                /*
                 * 2026-12-09 修复口径不一（用户报障：顶部「0 待复习」但这里显示「还能复习 4 个」）：
                 *  - 顶部待复习 = 今日 plan 剩余（plan-aware）
                 *  - 这里原来用 dueTodayCount（物理到期 − 今日已复习）
                 * 两者语义不同：到期但不在今日计划内的词会让这里多出几个。
                 * 现在**有 plan 时优先用 plan 剩余**，与顶部一致；
                 * 无 plan 时才回退到 dueTodayCount。
                 */
                const left = homeHasPlan
                  ? homePendingReview
                  : (study.progress?.dueTodayCount ?? 0)
                return left > 0 ? `今日还能复习 ${left} 个 · 点此查看词库详情` : '今日复习已完成 · 点此查看词库详情'
              })()}
            </div>
          </Card>

          <SectionBand title="连续打卡" />
          <Card>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span className="mm-kpi-value mm-kpi-value--primary">
                {overview?.streakDays ?? 0}
              </span>
              <span className="mm-kpi-label">天连续打卡</span>
              <span className="mm-badge mm-badge--soft" style={{ marginLeft: 'auto' }}>
                {todayReviewed > 0 ? '今日已打卡' : '今日未打卡'}
              </span>
            </div>
            <div className="mm-week" aria-label="最近 7 天打卡">
              {week.map((day) => (
                <div className="mm-week-day" key={day.date}>
                  <span
                    className={`mm-week-dot${day.reviewed > 0 ? ' is-done' : ''}${
                      day.isToday ? ' is-today' : ''
                    }`}
                  />
                  <span>{day.label}</span>
                </div>
              ))}
            </div>
            <div className="mm-caption">
              今日已学 {todayReviewed} 个 · 累计已学 {overview?.totalLearned ?? 0} 个
            </div>
          </Card>

              {study.dueCount > study.reviewCount ? (
                <div className="mm-caption" style={{ paddingTop: 12 }}>
                  另有 {study.dueCount - study.reviewCount} 个到期单词超出今日学习量，明天继续。
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}


      {!loading && hasDecks && !deck ? (
        <div style={{ paddingTop: 16 }}>
          <Button variant="soft" block onClick={() => navigate('/decks')}>
            选择当前词库
          </Button>
        </div>
      ) : null}
      <AddTodayWordsDialog open={addWordsOpen} onClose={() => setAddWordsOpen(false)} />
    </PageShell>
  )
}
