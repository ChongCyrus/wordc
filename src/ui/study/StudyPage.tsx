import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import type { Rating } from '../../core'
import { useStudySession } from './hooks/useStudySession'
import { speakWord, warmUpVoices } from './lib/speech'
import { BoardStage } from './components/BoardStage'
import { AnnotationStage } from './components/AnnotationStage'
import { MemoryStage } from './components/MemoryStage'
import { RootAffixStage } from './components/RootAffixStage'
import { ActionBar } from './components/ActionBar'
import { CompletionPage } from './components/CompletionPage'
import { useLiveQuery } from 'dexie-react-hooks'
import { StudyTopBar } from './components/StudyTopBar'
import { RootEtymologyCard, normalizePartKey } from './components/RootEtymologyCard'
import { RootEtymologyEditDialog } from './components/RootEtymologyEditDialog'
import { TempReviewSummaryView } from './components/TempReviewSummaryView'
import { ConfirmDialog, ActionSheet } from './components/StudyOverlay'
import { QuickSettingsSheet } from './components/QuickSettingsSheet'
import { BackRevertNotice } from './components/BackRevertNotice'
import { AiGeneratePanel } from '../ai/AiGeneratePanel'
import { buildSafetyDiagnosticsText } from '../../app/utils/auto-backup-service'
import { datedFileName, saveBlobFile, saveResultMessage } from '../../app/utils/files'
import { UserContentEditor } from './components/UserContent'
import { SubwordDialog, type SubwordMeaning } from './components/SubwordDialog'
import {
  GenerativeMemoryStage,
  extractRootParagraph,
} from './components/GenerativeMemoryStage'
import { ncPipelineSummary, runNcPipeline } from './lib/nc-pipeline'
import type { NcPipelineStepResult } from './lib/nc-pipeline'
import { RootMnemonicDialog } from './components/RootMnemonicDialog'
import { NcMarkPreviewDialog } from './components/NcMarkPreviewDialog'
import { RareMeaningsPreviewDialog } from './components/RareMeaningsPreviewDialog'
import { SenseMnemonicPanel } from './components/SenseMnemonicPanel'
import { SenseMnemonicEditDialog } from './components/SenseMnemonicEditDialog'
import { CoreSenseOverviewEditDialog } from './components/CoreSenseOverviewEditDialog'
import { CoreSenseAIPanel } from './components/CoreSenseAIPanel'
import { readGenerativeSettings } from '../../app/hooks/generativeSettings'
import { DerivationPanel } from './components/DerivationPanel'
import { useStudyPanelGesture } from './lib/use-study-panel-gesture'
import { readDerivationMarkdown } from './lib/derivation-markdown'
import { mergeGeneratedDerivation } from './lib/derivation-map'
import { generativeMeaningsForStage3 } from './lib/generative-meanings'
import type { DerivationMapContent } from './components/types'

/**
 * 2026-12-06 用户需求：按设置决定引申图生成依据（含义集合 / 本义集合）。
 * 返回要发给 generateDerivationMap 的额外字段，避免三处调用点各写一遍。
 */
function derivationSourceSetOf(
  settings: Record<string, unknown> | null | undefined,
  coreSenses: Array<{ label: string; note?: string; origin?: string }> | null | undefined,
  rareCoreSenseIndexes: readonly number[] | null | undefined = [],
): { sourceSet: 'meanings' | 'coreSenses'; coreSenses?: Array<{ index: number; label: string; gloss?: string }> } {
  const chosen = settings?.['derivation.sourceSet'] === 'coreSenses' ? 'coreSenses' : 'meanings'
  // 没有本义数据时自动回退含义集合，避免发出空输入
  if (chosen !== 'coreSenses' || !coreSenses?.length) return { sourceSet: 'meanings' }
  // 2026-12-06：与含义集合保持同一语义——排除被标记为「不常考」的本义。
  // 否则两套输入集合口径不一致，AI 容易把索引填错/填空导致格式校验失败。
  const rare = new Set(rareCoreSenseIndexes ?? [])
  const kept = coreSenses
    .map((sense, i) => ({ sense, index: i + 1 }))
    .filter((item) => !rare.has(item.index))
  // 全被排除时回退：宁可不排除也不发空输入
  const list = kept.length > 0 ? kept : coreSenses.map((sense, i) => ({ sense, index: i + 1 }))
  return {
    sourceSet: 'coreSenses',
    coreSenses: list.map(({ sense, index }) => ({
      index,
      label: sense.label,
      ...(sense.note ? { gloss: sense.note } : {}),
    })),
  }
}

import type { UserMnemonicType } from './components/types'
import { applyDailyGoalChange } from '../../app/hooks/useDailyGoal'
import {
  buildDerivationJson,
  findSubwordMeanings,
  generateDerivationMap,
  derivationMeaningsOf,
  getDerivationMap,
  getNcMeaningIds,
  getRootEtymology,
  getCoreSenseOverview,
  getRareCoreSenseIndexes,
  getRareMeaningIds,
  listRareCoreSenseViews,
  setRareCoreSenseIndexes,
  getRootMnemonic,
  listSenseMnemonicViews,
  generateRareMeanings,
  generateExamFrequency,
  generateMeaningMnemonic,
  looksEtymological,
  setExamFrequency,
  generateRootMnemonic,
  saveRootMnemonic,
  setRareMeaningIds as saveRareMeaningIds,
  listUserMnemonics,
  resolveCoreSenseStatKey,
  listUserNotes,
  loadAiConfig,
  parseDerivationJson,
  saveDerivationMap,
  setNcMeaningIds as saveNcMeaningIds,
  applyNcMeaningIds,
  ncCandidateMeanings,
  ncMeaningIdsFromIndexes,
  ncRootSourceOf,
  generateNcMark,
  deleteWord,
  getWordsPage,
  buildRootAffixMappings,
  getPartStats,
  getPartTotals,
  recordPartClick,
  recordPartEncounters,
  getEffectiveContent,
} from '../../data'
import { aiErrorMessage } from '../../app/hooks/aiUi'
import { useSettings } from '../../app/hooks/useSettings'
import {
  coreSenseFamiliarity,
  memoryShowMeaning,
  memorySummaryEntries,
  memoryViewPhase,
  shouldRecordCoreSenseEncounters,
  weightedSettingsFromSettings,
} from '../../core'
import {
  hasBoardShowMeaningPhrasesSetting,
  readBoardShowMeaningPhrases,
} from '../../app/hooks/boardPhrases'
import './styles/study.css'

import {
  DERIVATION_WIDTH_DEFAULT,
  DERIVATION_WIDTH_MAX,
  DERIVATION_WIDTH_MIN,
  derivationWidthFromDrag,
  clampLiveDerivationWidth,
  readSwipeSensitivity,
} from './lib/derivation-width'
import { registerNativeBack } from './lib/native-back'
import { goToDesignParent } from '../../app/design-back'
import {
  partEncounterInstanceKey,
  shouldRecordPartEncountersNow,
} from './lib/part-encounters'

/**
 * 学习页（/study，沉浸式全屏，无底部 Tab）。
 * 三态在同一路由内切换：白板面 → 注释面 → 记忆 w-c 页 → 注释面 → 评分 → 下一词。
 * 业务流程/持久化都在 useStudySession → core/data；这里只管渲染与页面级交互（确认弹窗/菜单/发音）。
 */
export default function StudyPage() {
  const navigate = useNavigate()
  const location = useLocation()

  /* ---------- toast ---------- */
  const [toast, setToast] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const showToast = useCallback((message: string) => {
    setToast(message)
    if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null
      setToast(null)
    }, 1600)
  }, [])
  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) window.clearTimeout(toastTimerRef.current)
    }
  }, [])

  const [studySearchParams] = useSearchParams()
  const detailWordId = studySearchParams.get('detailWord') ?? undefined
  const detailReturnTo = studySearchParams.get('returnTo') ?? '/'
  const detailMode = Boolean(detailWordId)
  const tempWordIds = (studySearchParams.get('tempWords') ?? '').split(',').filter(Boolean)
  const tempRecordMode = (studySearchParams.get('tempRecordMode') ?? 'rate') as
    | 'practice'
    | 'rate'
    | 'rate-only'
  const tempAutoRequeue = studySearchParams.get('autoRequeue') === '1'
  const tempReturnTo = studySearchParams.get('returnTo') ?? '/'
  const tempMode = tempWordIds.length > 0
  const study = useStudySession({
    onToast: showToast,
    detailWordId,
    detailReturnTo,
    tempWordIds: tempMode ? tempWordIds : undefined,
    tempRecordMode,
    tempAutoRequeue,
  })
  const { settings: appSettings, update: updateAppSettings } = useSettings()
  // 2026-12-07：注释面灰色标题行的折叠状态（从设置读取，跨单词/重启保持）
  const collapsedSections = (() => {
    const raw = appSettings?.['annotation.collapsedSections']
    return typeof raw === 'string' && raw.trim() ? raw.split(',').map((x) => x.trim()).filter(Boolean) : []
  })()
  const markRareCoreSenses = appSettings?.['study.markRareCoreSenses'] !== false
  const hideRareBlocks = appSettings?.['study.hideRareBlocks'] !== false
  const { session, settings, stage, actions, word } = study
  const stageRef = useRef(stage)
  const ignoreNextPopRef = useRef(false)
  const actionsRef = useRef(actions)
  stageRef.current = stage
  actionsRef.current = actions
  const rootEtymology = useLiveQuery(
    () => (session?.word.wordId ? getRootEtymology(session.word.wordId) : Promise.resolve(null)),
    [session?.word.wordId],
  )

  /* ---------- 页面级 UI 状态 ---------- */
  const [exitTarget, setExitTarget] = useState<'study' | 'memory' | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [quickSettingsOpen, setQuickSettingsOpen] = useState(false)
  const [aiGenerateOpen, setAiGenerateOpen] = useState(false)
  const [confirmUserDelete, setConfirmUserDelete] = useState(false)
  const pageRef = useRef<HTMLDivElement | null>(null)
  const [derivationPanelOpen, setDerivationPanelOpen] = useState(false)
  const [derivationPanelFullscreen, setDerivationPanelFullscreen] = useState(false)
  const [derivationWidth, setDerivationWidth] = useState(DERIVATION_WIDTH_DEFAULT)
  const derivationDragRef = useRef<null | { startX: number; startWidth: number; vw: number }>(null)
  const [derivationContents, setDerivationContents] = useState<
    Record<string, DerivationMapContent>
  >({})
  const [derivationAiBusy, setDerivationAiBusy] = useState(false)
  const [derivationAiError, setDerivationAiError] = useState<string | null>(null)
  const [derivationMode, setDerivationMode] = useState<'text' | 'mermaid'>('text')
  const [derivationUsageOpen, setDerivationUsageOpen] = useState(false)
  const [derivationViewerOpen, setDerivationViewerOpen] = useState(false)
  const [sensePanelOpen, setSensePanelOpen] = useState(false)
  const [senseEditIndex, setSenseEditIndex] = useState<number | null>(null)
  const [senseEditDialog, setSenseEditDialog] = useState<null | {
    coreSenseIndex: number
    label: string
    text: string
  }>(null)
  const [coreSenseAiOpen, setCoreSenseAiOpen] = useState(false)
  const [overviewEditOpen, setOverviewEditOpen] = useState(false)
  const [rootEtymologyEditOpen, setRootEtymologyEditOpen] = useState(false)
  const [rootAffixDeckWords, setRootAffixDeckWords] = useState<Array<{ id?: string; headword: string; difficulty?: number | null; meanings?: Array<{ cn?: string }> }>>([])
  const [partStats, setPartStats] = useState<Record<string, { clicks: number; encounters: number }>>({})
  const [remotePartTotals, setRemotePartTotals] = useState<Record<string, number>>({})
  const partEncounteredRef = useRef<Set<string>>(new Set())

  const rootAffixEnabled = (appSettings as Record<string, unknown> | null)?.['memory.rootAffixOnly'] === true
  /** 0.23.8：只记词根缀模式下，由 RootAffixStage 上报真实卡片进度（顶部计数用） */
  const [rootAffixProgress, setRootAffixProgress] = useState<{ completed: number; total: number } | null>(null)
  const rootAffixDeckId = study.word?.deckId ?? ''
  useEffect(() => {
    if (!rootAffixEnabled || !rootAffixDeckId) return
    let alive = true
    void (async () => {
      const all: Array<{ id?: string; headword: string; difficulty?: number | null; meanings?: Array<{ cn?: string }> }> = []
      for (let offset = 0; ; offset += 500) {
        const page = await getWordsPage(rootAffixDeckId, { limit: 500, offset })
        if (!alive) return
        all.push(
          ...page.words.map((word) => ({
            id: word.id,
            headword: word.headword,
            difficulty: (word as { difficulty?: number | null }).difficulty ?? null,
            meanings: word.meanings.map((meaning) => ({ cn: meaning.cn })),
          })),
        )
        if (all.length >= page.total || page.words.length === 0) break
      }
      if (!alive) return
      setRootAffixDeckWords(all)
    })().catch(() => undefined)
    return () => {
      alive = false
    }
  }, [rootAffixEnabled, rootAffixDeckId])
  const [derivationSaving, setDerivationSaving] = useState(false)
  const [ncMeaningIds, setNcMeaningIds] = useState<string[]>([])
  const [rareMeaningIds, setRareMeaningIds] = useState<string[]>([])
  const [rareCoreSenseIndexes, setRareCoreSenseIndexesState] = useState<number[]>([])

  const [rareCoreSenseStale, setRareCoreSenseStale] = useState<Array<{ coreSenseIndex: number; label: string; updatedAt: number }>>([])
  const [pendingRareCoreCancel, setPendingRareCoreCancel] = useState<null | { coreSenseIndex: number; label: string }>(null)
  const [rootMnemonicText, setRootMnemonicText] = useState('')
  const [rootMnemonicOpen, setRootMnemonicOpen] = useState(false)
  const [rootMnemonicBusy, setRootMnemonicBusy] = useState(false)
  const [rootMnemonicError, setRootMnemonicError] = useState<string | null>(null)
  const [rootMnemonicSaveStatus, setRootMnemonicSaveStatus] = useState<string | null>(null)
  const [rootMnemonicCandidates, setRootMnemonicCandidates] = useState<string[]>([])
  // 0.23.0：一键标 nc（预览勾选后应用）
  const [ncPreviewOpen, setNcPreviewOpen] = useState(false)
  const [ncPreviewItems, setNcPreviewItems] = useState<
    Array<{ meaningId: string; pos?: string; cn: string }>
  >([])
  const [ncPreviewSelected, setNcPreviewSelected] = useState<string[]>([])
  const [ncMarkBusy, setNcMarkBusy] = useState(false)
  const [ncMarkError, setNcMarkError] = useState<string | null>(null)

  /**
   * 0.23.0/0.23.1：一键标 nc（注释面按钮 + 生成式记忆阶段 3 共用）。
   * - 前提：引申图已生成（无图直接提示，不发请求）；
   * - 候选默认排除「不常考」；
   * - AI 返回逐条明细 → 预览弹窗（带理由）→ 用户确认后并集写回。
   */
  const runNcMark = async (
    rootOverride?: { rootLabel: string; firstParagraph?: string; text?: string } | null,
  ): Promise<{ ok: boolean; message: string; skipped?: boolean }> => {
    const current = session
    if (!current) return { ok: false, message: '没有正在学习的单词' }
    const wordId = current.word.wordId
    // 0.23.2：默认只取「生成元/本义核心义」那一段；是否连推导段落+逻辑一起发由设置控制
    // 0.23.3：pipeline 第 2 步刚保存的引申图还在异步 state 里，这里允许直接传入（避免读到旧闭包）
    const root =
      rootOverride ??
      ncRootSourceOf(derivationContents[wordId], {
        includeDerivationDetail: appSettings?.['derivation.ncSendDerivationDetail'] === true,
      })
    if (!root) {
      showToast('该词还没有引申图：请先生成或编辑保存引申图')
      return { ok: false, message: '该词还没有引申图' }
    }
    setNcMarkBusy(true)
    setNcMarkError(null)
    try {
      const config = await loadAiConfig()
      if (!config.apiKey) throw Object.assign(new Error('未配置 AI Key'), { code: 'AI_NO_KEY' })
      const candidates = ncCandidateMeanings(
        { meanings: current.word.meanings, rareMeaningIds },
        { excludeRare: appSettings?.['derivation.excludeRareMeanings'] !== false },
      )
      if (candidates.length === 0) {
        showToast('没有可判定的含义')
        return { ok: false, message: '没有可判定的含义' }
      }
      const result = await generateNcMark(
        {
          word: current.word.headword,
          rootLabel: root.rootLabel,
          ...(root.firstParagraph ? { rootFirstParagraph: root.firstParagraph } : {}),
          ...(root.text ? { rootText: root.text } : {}),
          meanings: candidates,
        },
        config,
      )
      // 逐条理由按含义 id 索引，供预览展示「为什么标/不标」
      const judgementByIndex = new Map(result.judgements.map((item) => [item.index, item]))
      const ids = ncMeaningIdsFromIndexes(current.word.meanings, result.ncMeaningIndexes).filter(
        (id) => !ncMeaningIds.includes(id),
      )
      if (ids.length === 0) {
        const why = result.judgements
          .slice(0, 3)
          .map((item) => `${item.index}:${item.reason ?? '非 nc'}`)
          .join('；')
        showToast(why ? `AI 认为没有需要标记为 nc（${why}）` : 'AI 认为没有需要标记为 nc 的含义')
        return {
          ok: true,
          skipped: true,
          message: `nc：没有新标记（${result.judgements.length} 条含义均判为非 nc 或已是 nc）`,
        }
      }
      setNcPreviewItems(
        current.word.meanings
          .filter((meaning) => ids.includes(meaning.meaningId))
          .map((meaning) => {
            const index = current.word.meanings.findIndex((item) => item.meaningId === meaning.meaningId) + 1
            const judgement = judgementByIndex.get(index)
            return {
              meaningId: meaning.meaningId,
              ...(meaning.pos ? { pos: meaning.pos } : {}),
              cn: meaning.cn,
              ...(judgement?.reason ? { reason: judgement.reason } : {}),
              ...(judgement?.exampleSentence ? { exampleSentence: judgement.exampleSentence } : {}),
            }
          }),
      )
      setNcPreviewSelected(ids)
      setNcPreviewOpen(true)
      return { ok: true, message: `nc：AI 建议新增 ${ids.length} 条，请在弹窗确认` }
    } catch (error) {
      const code = (error as { code?: string })?.code
      const message = aiErrorMessage(code, 'AI 标 nc 失败')
      setNcMarkError(message)
      showToast(message)
      return { ok: false, message: `nc：${message}` }
    } finally {
      setNcMarkBusy(false)
    }
  }
  // 0.23.3：一键完整流程（AI 标记不常考 → AI 生成并保存引申图 → 一键标 nc）
  const [pipelineBusy, setPipelineBusy] = useState(false)
  /** 0.23.3：pipeline 第 2 步刚生成的生成元（避免第 3 步读到旧 state） */
  const generatedRootRef = useRef<{ rootLabel: string; firstParagraph?: string; text?: string } | null>(null)
  const [pipelineSteps, setPipelineSteps] = useState<
    Array<{ step: 'rare' | 'derivation' | 'nc'; status: 'ok' | 'failed' | 'skipped'; message: string }>
  >([])
  const [rarePreviewOpen, setRarePreviewOpen] = useState(false)
  const [rarePreviewItems, setRarePreviewItems] = useState<
    Array<{ meaningId: string; pos?: string; cn: string }>
  >([])
  const [rarePreviewSelected, setRarePreviewSelected] = useState<string[]>([])
  const [rareCorePreviewItems, setRareCorePreviewItems] = useState<
    Array<{ coreSenseIndex: number; label: string; cn?: string }>
  >([])
  const [rareCorePreviewSelected, setRareCorePreviewSelected] = useState<number[]>([])
  const [rareAiBusy, setRareAiBusy] = useState(false)
  /** 2026-12-12：AI 判定考研频次进行中 */
  const [examFreqBusy, setExamFreqBusy] = useState(false)
  /** 2026-12-13：正在为哪条含义生成 AI 助记 */
  const [meaningMnemonicBusyId, setMeaningMnemonicBusyId] = useState<string | null>(null)
  const [rareAiError, setRareAiError] = useState<string | null>(null)
  const [coreSenseOverview, setCoreSenseOverview] = useState<string | null>(null)
  const [senseMnemonics, setSenseMnemonics] = useState<
    Array<{ coreSenseIndex: number; label: string; text: string; source: 'manual' | 'ai' }>
  >([])
  const [subwords, setSubwords] = useState<SubwordMeaning[] | null>(null)
  const [subwordLoading, setSubwordLoading] = useState(false)
  const [generativeOpen, setGenerativeOpen] = useState(false)
  const [generativeSaveStatus, setGenerativeSaveStatus] = useState<string | null>(null)
  // 0.22.0：生成式记忆内「编辑引申图」保存状态
  const [generativeDerivationSaving, setGenerativeDerivationSaving] = useState(false)
  const [generativeDerivationStatus, setGenerativeDerivationStatus] = useState<string | null>(null)
  const [generativeSettings] = useState(readGenerativeSettings)
  const [userEditor, setUserEditor] = useState<null | {
    mode: 'note' | 'mnemonic'
    targetLabel: string
    meaningId?: string
    noteId?: string
    mnemonicId?: string
    aiMnemonic?: { meaningId?: string; type: string; text: string }
    initialText: string
    initialType: UserMnemonicType
    /** 2026-12-13：本次是 AI 生成（保存时对该含义覆盖旧助记） */
    fromAi?: boolean
  }>(null)
  const [speaking, setSpeaking] = useState(false)
  const [ratingLocked, setRatingLocked] = useState(false)
  const [progressSaveState, setProgressSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [weightedModeBusy, setWeightedModeBusy] = useState(false)
  const [lastRating, setLastRating] = useState<Rating | null>(null)
  const lastRatedWordIdRef = useRef<string | null>(null)
  const saveStateTimerRef = useRef<number | null>(null)
  const [rateCooldown, setRateCooldown] = useState(false)
  const speakTimerRef = useRef<number | null>(null)
  const cooldownTimerRef = useRef<number | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const panelWordIdRef = useRef<string | null>(null)
  const memoryScrollRef = useRef(0)
  const previousStageRef = useRef(stage)

  const currentWordId = session?.word.wordId ?? null
  useEffect(() => {
    if (panelWordIdRef.current !== currentWordId) {
      panelWordIdRef.current = currentWordId
      setDerivationPanelOpen(false)
      setDerivationPanelFullscreen(false)
      setDerivationViewerOpen(false)
      // 0.23.7：换词要清掉上一个词的「一键完整流程」日志 / nc 预览 / 各类 AI 错误与提示，
      // 否则会一直挂在新词的注释面上，直到退出学习重进。
      setPipelineSteps([])
      setNcPreviewOpen(false)
      setNcPreviewItems([])
      setNcPreviewSelected([])
      setNcMarkError(null)
      setRarePreviewOpen(false)
      setRarePreviewItems([])
      setRarePreviewSelected([])
      setRareCorePreviewItems([])
      setRareCorePreviewSelected([])
      setRareAiError(null)
      setGenerativeSaveStatus(null)
      setGenerativeDerivationStatus(null)
      setRootAffixProgress(null)
    }
  }, [currentWordId])


  useEffect(() => {
    if (!currentWordId) return
    let alive = true
    void getNcMeaningIds(currentWordId)
      .then((ids) => {
        if (alive) setNcMeaningIds(ids)
      })
      .catch(() => undefined)
    void getRareMeaningIds(currentWordId)
      .then((ids) => {
        if (alive) setRareMeaningIds(ids)
      })
      .catch(() => undefined)
    void getRareCoreSenseIndexes(currentWordId)
      .then((indexes) => {
        if (alive) setRareCoreSenseIndexesState(indexes)
      })
      .catch(() => undefined)
    void listRareCoreSenseViews(currentWordId)
      .then((views) => {
        if (alive) setRareCoreSenseStale(views.stale)
      })
      .catch(() => undefined)
    void listSenseMnemonicViews(currentWordId)
      .then((views) => {
        if (!alive) return
        setSenseMnemonics(
          views.current
            .filter((view) => view.mnemonic)
            .map((view) => ({
              coreSenseIndex: view.coreSenseIndex,
              label: view.label,
              text: view.mnemonic!.text,
              source: view.mnemonic!.source,
            })),
        )
      })
      .catch(() => undefined)
    void getCoreSenseOverview(currentWordId)
      .then((overview) => {
        if (alive) setCoreSenseOverview(overview?.text ?? null)
      })
      .catch(() => undefined)
    void getRootMnemonic(currentWordId)
      .then((entry) => {
        if (alive) setRootMnemonicText(entry?.text ?? '')
      })
      .catch(() => undefined)
    void getDerivationMap(currentWordId)
      .then((map) => {
        if (!alive || !map) return
        setDerivationContents((prev) => ({
          ...prev,
          [currentWordId]: {
            mode: map.mermaid ? 'mermaid' : 'text',
            text: map.text ?? '',
            mermaid: map.mermaid ?? '',
            ...(map.rootLabel ? { rootLabel: map.rootLabel } : {}),
            ...(map.lines?.length ? { lines: map.lines } : {}),
            ...(map.source ? { source: map.source } : {}),
          },
        }))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [currentWordId])

  // task-184：原生 touch + 方向锁 + 打开/调宽两阶段的右页手势（接线见 lib/use-study-panel-gesture）
  useStudyPanelGesture({
    // task-185：用页面根容器做手势捕获（覆盖右侧空白/无 class 的容器），
    // 全屏右页/弹层打开时禁用手势，避免误调宽。
    enabled:
      stage === 'annotation' &&
      !derivationPanelFullscreen &&
      !derivationUsageOpen &&
      !derivationViewerOpen &&
      !generativeOpen,
    containerRef: pageRef,
    isOpen: derivationPanelOpen,
    widthPercent: derivationWidth,
    sensitivity: readSwipeSensitivity(settings),
    onOpen: (widthPercent) => {
      setDerivationPanelOpen(true)
      setDerivationMode('text')
      setDerivationPanelFullscreen(false)
      setDerivationWidth(clampLiveDerivationWidth(widthPercent))
    },
    onClose: () => setDerivationPanelOpen(false),
    onResize: (percent) => setDerivationWidth(clampLiveDerivationWidth(percent)),
  })

  useEffect(() => {
    warmUpVoices()
    return () => {
      if (speakTimerRef.current != null) window.clearTimeout(speakTimerRef.current)
      if (cooldownTimerRef.current != null) window.clearTimeout(cooldownTimerRef.current)
    }
  }, [])

  /* 进入注释面后 300ms 内禁用评分三键（防误触直接点「认识」，SPEC §4.1 / D13） */
  useEffect(() => {
    if (stage !== 'annotation') return
    setRatingLocked(true)
    const timer = window.setTimeout(() => setRatingLocked(false), 300)
    return () => window.clearTimeout(timer)
  }, [stage, session?.word.wordId])

  /* 记忆页返回注释面时恢复滚动位置（SPEC §4.1 规则 3） */
  useEffect(() => {
    const previous = previousStageRef.current
    previousStageRef.current = stage
    if (stage === 'memory') {
      /*
       * 2026-12-08 真根因修复（用户第三次报障「下一页自动跳到顶部」）：
       *
       * 这段本意是「**刚进入**记忆页时把注释面滚动位置存起来并归零」，
       * 但依赖数组里有 `actions`，而 useStudySession 返回的 `actions` 是
       * **每次渲染都新建的对象字面量**（未 memo）。于是本 effect 每次渲染都重跑，
       * 在记忆页里每点一次卡片（session 变化 → 重渲染）就把 scrollTop 归零
       * → 表现为「翻到下一页自动跳回顶部」。
       *
       * 为什么「只记本义」没这个现象：它的 .memory-stage 有 overflow-y:auto，
       * 真正的滚动容器是 stage 内部，bodyRef（.study-body）的 scrollTop 恒为 0，
       * 把 0 归零自然看不出效果 —— 所以问题只在其它模式暴露。
       *
       * 修复：只有**从别的阶段进入**记忆页时才记录并归零；
       * 同一记忆阶段内的翻页 / 计数变化一律不动滚动位置。
       */
      if (previous !== 'memory') {
        memoryScrollRef.current = bodyRef.current?.scrollTop ?? 0
        /*
         * 2026-12-10 用户需求：进入 w-c 页时让**卡片垂直居中**于屏幕。
         *
         * 背景：此前为修「翻页跳回顶部」把 .memory-stage 改成顶部对齐
         * （justify-content: flex-start），于是进入时卡片偏下、甚至被截断。
         * 这里在**刚进入**记忆页时按卡片实际位置滚动，使其在视口居中；
         * 记忆页内部的翻页/计数变化不触发（保持位置稳定）。
         */
        const centerCard = () => {
          const body = bodyRef.current
          if (!body) return
          const card = body.querySelector('.wc-card') as HTMLElement | null
          if (!card) {
            body.scrollTop = 0
            return
          }
          const bodyRect = body.getBoundingClientRect()
          const cardRect = card.getBoundingClientRect()
          // 卡片在滚动内容中的绝对顶部
          const cardTopInContent = cardRect.top - bodyRect.top + body.scrollTop
          // 让卡片中线对齐视口中线；卡片比视口还高时同样居中（上下均分裁切）
          const target = cardTopInContent - (body.clientHeight - cardRect.height) / 2
          body.scrollTop = Math.max(0, target)
        }
        // 双 RAF：等首帧布局/字体度量稳定后再算，避免用未排版的尺寸居中
        window.requestAnimationFrame(() => window.requestAnimationFrame(centerCard))
      }
      return
    }
    if (stage === 'annotation' && previous === 'memory') {
      const target = memoryScrollRef.current
      window.requestAnimationFrame(() => {
        if (bodyRef.current) bodyRef.current.scrollTop = target
      })
    }
  }, [actions, detailMode, detailReturnTo, navigate, stage, tempMode, tempReturnTo])

  /* 换词后回到顶部 */
  useEffect(() => {
    if (stage === 'board' && bodyRef.current) bodyRef.current.scrollTop = 0
  }, [stage, session?.word.wordId])


  /* ---------- 返回上一词（plan 驱动：浏览不改状态，点评分才改判） ---------- */
  const canGoBack = study.canGoBack
  const handleGoBack = useCallback(() => {
    void actions.goBack()
  }, [actions])

  /* ---------- 发音 ---------- */
  const handleSpeak = useCallback(() => {
    const headword = session?.word.headword
    if (!headword) return
    const ok = speakWord(headword)
    if (!ok) {
      showToast('当前浏览器不支持发音')
      return
    }
    setSpeaking(true)
    if (speakTimerRef.current != null) window.clearTimeout(speakTimerRef.current)
    speakTimerRef.current = window.setTimeout(() => setSpeaking(false), 900)
  }, [session?.word.headword, showToast])

  /** 学习页内改每日学习量（task-35）：data resync 后刷新 plan，不打断当前词 */
  const handleDailyGoalChange = useCallback(
    (goal: number) => {
      void applyDailyGoalChange(goal)
        .then(async (outcome) => {
          showToast(outcome.message)
          if (outcome.resynced) {
            // 刷新 plan 数字（当前词/w-c 状态保留，不打断）
            await actions.refreshPlan()
          }
        })
        .catch((error: unknown) =>
          showToast(error instanceof Error ? error.message : '保存失败'),
        )
    },
    [actions, showToast],
  )

  /* ---------- 评分 ---------- */
  const handleRate = useCallback(
    (rating: Rating) => {
      if (ratingLocked || rateCooldown || study.submitting) return
      setRateCooldown(true)
      if (cooldownTimerRef.current != null) window.clearTimeout(cooldownTimerRef.current)
      cooldownTimerRef.current = window.setTimeout(() => setRateCooldown(false), 400)
      setLastRating(rating)
      lastRatedWordIdRef.current = study.word?.id ?? null
      setProgressSaveState('saving')
      if (saveStateTimerRef.current != null) window.clearTimeout(saveStateTimerRef.current)
      // 评分成功即事实已入 SQLite/IDB；检查点只是额外副本，不能因检查点不可用/延迟把成功误报为失败
      void actions.rate(rating).then(
        () => {
          setProgressSaveState('saved')
          saveStateTimerRef.current = window.setTimeout(() => setProgressSaveState('idle'), 2400)
        },
        () => setProgressSaveState('error'),
      )
    },
    [actions, rateCooldown, ratingLocked, study.submitting, study.word?.id],
  )

  /* ---------- 退出 / 菜单 ---------- */
  const handleCloseTopBar = useCallback(() => {
    if (tempMode) {
      navigate(tempReturnTo)
      return
    }
    if (detailMode) {
      if (stage === 'memory') {
        actions.exitMemory()
        return
      }
      // 立即返回，快照后台刷新，避免卡在 loading/被首启导入阻塞
      navigate(detailReturnTo)
      void actions.flushSnapshot().catch(() => undefined)
      return
    }
    if (stage === 'memory') {
      setExitTarget('memory')
    } else {
      setExitTarget('study')
    }
  }, [stage])

  const handleConfirmExit = useCallback(async () => {
    const target = exitTarget
    setExitTarget(null)
    if (target === 'memory') {
      actions.exitMemory()
      return
    }
    await actions.flushSnapshot()
    navigate('/')
  }, [actions, exitTarget, navigate])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (exitTarget != null || menuOpen || quickSettingsOpen) return
      setExitTarget(stage === 'memory' ? 'memory' : 'study')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [exitTarget, menuOpen, quickSettingsOpen, stage])

  const handleQuitStudy = useCallback(() => {
    setExitTarget('study')
  }, [])

  // 0.3.98：浏览器/PWA 返回键在 w-c 页也回注释面（只挂载一次，handler 用 ref 取最新 stage/actions）
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      if (ignoreNextPopRef.current) {
        ignoreNextPopRef.current = false
        event.stopImmediatePropagation()
        return
      }
      if (stageRef.current !== 'memory') return
      event.stopImmediatePropagation()
      // 这次 back 已消费哨兵，保留 /study 原历史，不再压新哨兵
      actionsRef.current.exitMemory()
    }
    window.addEventListener('popstate', onPopState, true)
    return () => window.removeEventListener('popstate', onPopState, true)
  }, [])

  // 进入 memory 时压一条同 URL 哨兵历史；不在 cleanup 里 back，避免反复弹历史
  useEffect(() => {
    if (stage === 'memory') {
      try {
        window.history.pushState({ momoWcBack: true }, '', window.location.href)
      } catch {
        /* 忽略 history 失败 */
      }
    } else if ((window.history.state as { momoWcBack?: boolean } | null)?.momoWcBack) {
      try {
        // UI 正常退出记忆：消费掉哨兵历史；忽略这次 pop，不再 exitMemory
        ignoreNextPopRef.current = true
        window.history.back()
      } catch {
        ignoreNextPopRef.current = false
      }
    }
  }, [stage])

  useEffect(() => {
    const unregister = registerNativeBack(() => {
      if (generativeOpen) {
        setGenerativeOpen(false)
        return true
      }
      if (subwords != null || subwordLoading) {
        setSubwords(null)
        setSubwordLoading(false)
        return true
      }
      if (userEditor) {
        setUserEditor(null)
        return true
      }
      if (confirmUserDelete) {
        setConfirmUserDelete(false)
        return true
      }
      if (derivationUsageOpen) {
        setDerivationUsageOpen(false)
        return true
      }
      if (derivationPanelOpen) {
        if (derivationPanelFullscreen) {
          setDerivationPanelFullscreen(false)
          return true
        }
        setDerivationPanelOpen(false)
        setDerivationUsageOpen(false)
        return true
      }
      // 0.3.98：w-c 记忆页系统返回键 = 退出记忆回注释面（不再继续回首页）
      if (stage === 'memory') {
        actions.exitMemory()
        return true
      }
      /*
       * 2026-12-08 修复：这里原来 return false，原生会 fallbackBack() →
       * webView.goBack() → 回到「时间上的上一页」（用户三次报障的第三处根因）。
       * 改为按设计层级返回：学习页的设计父级是首页。
       */
      return goToDesignParent(location.pathname, (to, opts) => navigate(to, opts))
    })
    return unregister
  }, [
    actions,
    confirmUserDelete,
    derivationPanelFullscreen,
    derivationPanelOpen,
    derivationUsageOpen,
    generativeOpen,
    subwordLoading,
    stage,
    subwords,
    userEditor,
  ])


  /* ---------- 完成 / 空状态 ---------- */
  /**
   * 词根/缀 encounters：**每个学习实例只记一次**。
   *
   * 去重不能只看 `session.startedAt`：加权记忆（`openWeightedNow`）会重建 session，
   * 若重建换了 startedAt，返回注释面就会被当成新实例再 +1（用户报的 bug）。
   * 现在两层保证：
   *   1) 语义层：`session.partEncountersRecorded` 是权威判据，同一实例重建时由 hook 继承；
   *   2) 计数层：ref 挡 StrictMode/同一 tick 的重复 effect（key 用实例内稳定的 startedAt）。
   * 新一次学习（下一词 / 回炉）会新建 session（flag=false、新 startedAt）→ 正常记一次。
   */
  useEffect(() => {
    if (!study.word) return
    const wordId = study.word.id
    const instanceKey = partEncounterInstanceKey(wordId, session?.startedAt ?? null)
    const shouldRecord = shouldRecordPartEncountersNow({
      stage,
      partEncountersRecorded: session?.partEncountersRecorded === true,
      instanceKeyRecorded: partEncounteredRef.current.has(instanceKey),
    })
    if (shouldRecord) {
      const parts = rootEtymology && Array.isArray((rootEtymology as { parts?: unknown }).parts)
        ? (rootEtymology as { parts: Array<{ type: string; text: string }> }).parts
        : []
      if (parts.length > 0) {
        partEncounteredRef.current.add(instanceKey)
        // 先落「本实例已记」语义，再写库：即便随后 session 重建也不会重复 +1
        actionsRef.current.markPartEncountersRecorded(wordId)
        void recordPartEncounters(wordId, parts as never).then(setPartStats).catch(() => undefined)
        return
      }
    }
    void getPartStats(wordId).then(setPartStats).catch(() => undefined)
    // 只依赖原始值：session/actions 每次渲染都是新对象（session 还会因标记自身变化），
    // 放进依赖会自激循环；partEncountersRecorded 由语义判定 + ref 兜住。
  }, [stage, study.word, rootEtymology, session?.startedAt, session?.partEncountersRecorded])

  /**
   * task-340：本义 encounters —— 只要用户**看到了本义**就记一次，不看进入路径。
   *
   * 原来只有 `boardTap`（白板整屏点击）会记；`startAt:'annotation'`（回退浏览 / 加权模式
   * 切换）、详情页、回炉、恢复快照都会直接 `tapBoard` 跳过 boardTap，导致本义 encounters
   * 恒为 0 而 clicks 照常 +1 → 显示 `2/0`（clicks>encounters 的脏数据）。
   *
   * 去重语义与 part 那套一致：`session.coreSenseEncountersRecorded` 是权威判据，
   * 同一实例重建（加权记忆往返、详情页重进）由 hook 继承；下一词/回炉是新实例，正常记一次。
   * 注意：这里只记 encounters；“看到本义”以 `study.coreSenses` 非空为准。
   */
  useEffect(() => {
    if (!study.word || stage !== 'annotation') return
    if (session && !shouldRecordCoreSenseEncounters(session)) return
    // 本义列表还没加载出来（冷启动/pack 未就绪）时先不试；hook 内部也会回源读，
    // 但这里避免每次渲染都打一发无效调用。coreSenses 到位后本 effect 会重新执行。
    if (study.coreSenses.length === 0) return
    void actionsRef.current.recordCoreSenseEncounters(study.word.id).catch(() => undefined)
    // 只依赖原始值（session 每渲染都是新对象，放进依赖会自激循环）
  }, [stage, study.word, study.coreSenses.length, session?.coreSenseEncountersRecorded])

  useEffect(() => {
    if (!study.word || !session?.weightedTotals) return
    const base = Math.max(1, Math.min(10, Number(appSettings?.['memory.totalRepeats'] ?? 3) || 3))
    // task-332：把设置的 min/max/k 真正传进加权计算，否则「只记词根缀」固定 1–10
    void getPartTotals(study.word.id, base, weightedSettingsFromSettings(appSettings))
      .then(setRemotePartTotals)
      .catch(() => setRemotePartTotals({}))
  }, [study.word, session?.weightedTotals, appSettings])

  if (tempMode && study.tempSummary) {
    return (
      <TempReviewSummaryView
        summary={study.tempSummary}
        totalWords={study.tempTotalWords}
        skipped={study.tempSkipped}
        onBack={() => navigate(tempReturnTo)}
        onApply={study.tempSession ? actions.applyTempToDhp : undefined}
      />
    )
  }

  if (study.phase === 'loading') {
    return (
      <div className="study-page">
        <div className="study-loading">正在加载今日学习…</div>
        {detailMode || tempMode ? (
          <div className="completion-actions">
            <button
              type="button"
              className="study-btn"
              onClick={() => navigate(detailMode ? detailReturnTo : tempReturnTo)}
            >
              返回
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  if (study.phase === 'error') {
    return (
      <div className="study-page">
        <div className="study-error">
          <h1 className="study-error-title">学习页加载失败</h1>
          <p className="study-error-message">{study.errorMessage ?? '未知错误'}</p>
          <div className="completion-actions">
            <button
              type="button"
              className="study-btn study-btn--primary"
              onClick={() => void actions.reload()}
            >
              重试
            </button>
            <button
              type="button"
              className="study-btn study-btn--primary"
              onClick={() => navigate('/me?restoreCheckpoint=1')}
            >
              从最新可靠备份恢复
            </button>
            <button
              type="button"
              className="study-btn"
              onClick={() =>
                navigate(detailMode ? detailReturnTo : tempMode ? tempReturnTo : '/')
              }
            >
              {detailMode || tempMode ? '返回' : '回首页'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (study.phase === 'done' || study.phase === 'empty' || study.phase === 'no-deck') {
    const variant = study.phase === 'done' ? 'done' : study.phase === 'empty' ? 'empty' : 'no-deck'
    return (
      <div className="study-page">
        <CompletionPage
          variant={variant}
          learnedCount={study.learnedCount}
          minutes={study.minutes}
          onPrimary={() => navigate(variant === 'done' ? '/stats' : '/decks')}
          onSecondary={() => navigate('/')}
        />
        {variant !== 'done' ? (
          <div className="completion-actions" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="study-btn study-btn--primary"
              onClick={() => navigate('/me?restoreCheckpoint=1')}
            >
              从最新可靠备份恢复
            </button>
            <button
              type="button"
              className="study-btn"
              onClick={() => {
                void buildSafetyDiagnosticsText()
                  .then((text) =>
                    saveBlobFile(
                      new Blob([text], { type: 'application/json' }),
                      datedFileName('数据安全诊断', 'data-safety-diagnostics.json'),
                      'application/json',
                    ),
                  )
                  .then((result) => {
                    const info = saveResultMessage(result)
                    if (info.ok) window.alert(`诊断包已导出：${info.message}`)
                    else window.alert(info.message)
                  })
                  .catch(() => window.alert('导出诊断包失败'))
              }}
            >
              导出安全诊断包
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  /* ---------- 学习中 ---------- */
  const isMemory = stage === 'memory'
  /**
   * 0.23.8：w-c 页顶部进度。
   * 「只记词根缀」的实际练习单元是 mapping.items（前缀/词根 + 整词卡），
   * 与 `session.word.meanings` 不是同一集合 —— 用 memoryProgress 会永远显示 0 / N。
   * 这里优先用 RootAffixStage 上报的卡片进度；普通模式仍用 memoryProgress。
   */
  const memoryDoneCount = rootAffixProgress
    ? rootAffixProgress.completed
    : study.memoryProgress.completed
  const memoryDoneTotal = rootAffixProgress
    ? rootAffixProgress.total
    : study.memoryProgress.total
  const topTitle = tempMode
    ? `临时复习 ${session?.word.headword ?? ''}`
    : detailMode
    ? `${session?.word.headword ?? ''}`
    : isMemory
      ? `${memoryDoneCount} / ${memoryDoneTotal} 个含义`
      : `${study.progress.index} / ${study.progress.total}`
  const topProgress = tempMode
    ? 1
    : detailMode
      ? 1
      : isMemory
        ? memoryDoneTotal === 0
          ? 0
          : Math.min(1, memoryDoneCount / memoryDoneTotal)
        : study.progress.fraction
  const memoryShowPhrases = session?.settings.showPhrases ?? settings?.['memory.showPhrases'] ?? true
  const fontScale = settings?.['memory.fontScale'] ?? 1
  const cardSize = settings?.['memory.cardSize'] ?? 1
  const ratingDisabled = study.submitting || ratingLocked || rateCooldown

  const menuItems = [
    ...(detailMode
      ? [
          {
            label: '编辑词条',
            onSelect: () => navigate(`${detailReturnTo}?edit=${encodeURIComponent(session?.word.wordId ?? '')}`),
          },
          {
            label: '删除词条',
            danger: true,
            onSelect: () => {
              if (!session?.word.wordId) return
              if (!window.confirm('删除该词条？该操作不可撤销。')) return
              void deleteWord(session.word.wordId)
                .then(() => navigate(detailReturnTo, { replace: true }))
                .catch((error: unknown) => showToast(`删除失败：${error instanceof Error ? error.message : String(error)}`))
            },
          },
        ]
      : []),
    {
      label: '记忆设置',
      onSelect: () => setQuickSettingsOpen(true),
    },
    ...(isMemory
      ? [{ label: '退出记忆', danger: true, onSelect: () => setExitTarget('memory') }]
      : [{ label: '退出学习', danger: true, onSelect: handleQuitStudy }]),
  ]


  const partUnfamiliarity: Record<string, number> = {}
  for (const [key, stat] of Object.entries(partStats)) {
    partUnfamiliarity[key] = Math.max(0, Math.min(1, stat.clicks / Math.max(1, stat.encounters)))
  }
  const repeatBase = Math.max(1, Math.min(10, Number(appSettings?.['memory.totalRepeats'] ?? 3) || 3))
  // task-332：加权记忆上下界（max 可到 20）；未设置时 normalize 给默认 {1,10}
  // 注意：这里位于 early return 之后，**不能用 useMemo/useCallback 等 Hook**，
  // 否则 Hook 调用数量会随 loading/tempSummary 分支变化（React 会报错，学习页白屏）。
  const normalizedWeighted = weightedSettingsFromSettings(appSettings)
  const weightedBounds = { min: normalizedWeighted.minRepeats, max: normalizedWeighted.maxRepeats }
  const partTotals: Record<string, number> = {}
  for (const [key, total] of Object.entries(remotePartTotals)) partTotals[key] = total
  const markPartUnfamiliar = (key: string) => {
    const wordId = study.word?.id
    const parts = rootEtymology && Array.isArray((rootEtymology as { parts?: unknown }).parts)
      ? (rootEtymology as { parts: Array<{ type: string; text: string }> }).parts
      : []
    const part = parts.find((item) => normalizePartKey(item.type, item.text) === key)
    if (!wordId || !part) return
    // 立即乐观 +1，快速连点不等待原生写；后台串行写失败再回读校正
    setPartStats((prev) => {
      const stat = prev[key] ?? { clicks: 0, encounters: 0 }
      return { ...prev, [key]: { clicks: stat.clicks + 1, encounters: stat.encounters } }
    })
    void recordPartClick(wordId, part as never).catch(() => {
      void getPartStats(wordId).then(setPartStats).catch(() => undefined)
    })
  }

  const changeWeightedMemoryMode = async (mode: 'normal' | 'core' | 'root') => {
    if (weightedModeBusy) return
    setWeightedModeBusy(true)
    try {
      await study.actions.setWeightedMemoryMode(mode)
    } finally {
      setWeightedModeBusy(false)
    }
  }

  const rootAffixMapping = study.word
    ? buildRootAffixMappings(study.word as never, { deckWords: rootAffixDeckWords, limit: 3 })
    : null
  const rootAffixAvailable = rootAffixMapping?.ok === true && rootAffixMapping.items.length > 0

  /**
   * 0.23.3：一键完整流程 —— 依次执行
   *   ① AI 标记不常考（自动应用，不弹预览）
   *   ② 引申图 AI 生成 + 保存（已有引申图则跳过，避免覆盖用户数据）
   *   ③ 一键标 nc（复用 runNcMark → 弹预览确认）
   * 三步串行、逐步记录结果；② 失败则跳过 ③（nc 依赖生成元）。
   */
  const runPipeline = async () => {
    const current = session
    if (!current) return
    if (pipelineBusy) return
    const wordId = current.word.wordId
    setPipelineBusy(true)
    setPipelineSteps([])
    generatedRootRef.current = null
    // 0.23.7：流程跑完前用户可能已切到下一个词 —— 只把结果写回发起时的那个词
    const stillSameWord = () => panelWordIdRef.current === wordId
    try {
      const config = await loadAiConfig()
      if (!config.apiKey) {
        showToast('未配置 AI API Key：请在设置页填写')
        return
      }
      const result = await runNcPipeline({
        markRare: async () => {
          /*
           * 2026-12-12 用户指出的关键风险：
           * 只发 index+cn 时，AI 不知道哪些义项已被隐藏；它在「去冗余选代表」时
           * 可能把已被标记的义项当作代表保留 → 写回并集后该等价组全被标记、
           * 一个可见代表都不剩。所以必须把 marked 状态一起发过去。
           */
          const markedIdSet = new Set(rareMeaningIds)
          const sources = current.word.meanings.map((meaning, index) => ({
            index: index + 1,
            cn: meaning.cn,
            ...(meaning.pos ? { pos: meaning.pos } : {}),
            ...(meaning.meaningId && markedIdSet.has(meaning.meaningId) ? { marked: true } : {}),
          }))
          const coreSenseSources = study.coreSenses.map((sense, index) => ({
            index: index + 1,
            label: sense.label,
            ...(sense.note ? { note: sense.note } : {}),
            ...(sense.origin ? { origin: sense.origin } : {}),
          }))
          let rare: Awaited<ReturnType<typeof generateRareMeanings>>
          try {
            rare = await generateRareMeanings(
              {
                word: current.word.headword,
                meanings: sources,
                ...(markRareCoreSenses ? { coreSenses: coreSenseSources } : {}),
              },
              config,
              { markCoreSenses: markRareCoreSenses },
            )
          } catch (error) {
            const code = (error as { code?: string })?.code
            return { ok: false, message: `不常考：${aiErrorMessage(code, 'AI 标记失败')}` }
          }
          /*
           * 2026-12-12 用户要求：默认在「已标记」基础上增量标记。
           *
           * 但仅靠提示词约束 AI「每组留一个未标记代表」不够可靠——模型可能不遵守。
           * 这里加一道**硬兜底**：若本次判定导致「某词的含义被全部标记」，
           * 就把 AI 选中的标记回退到「至少保留一个未标记」的状态
           * （优先保留 AI 未标记的第一个义项；若 AI 全标了，则保留 index 最小的未标记项）。
           */
          let newIndexes = [...new Set(rare.rareMeaningIndexes)].filter(
            (index) => index >= 1 && index <= current.word.meanings.length,
          )
          const totalMeanings = current.word.meanings.length
          const markedAfter = new Set([...rareMeaningIds])
          for (const index of newIndexes) {
            const id = current.word.meanings[index - 1]?.meaningId
            if (id) markedAfter.add(id)
          }
          if (totalMeanings > 1 && markedAfter.size >= totalMeanings) {
            // 已全标：取消对「最小 index」那个义项的新增标记，保证留一个可见代表
            const keepIndex = newIndexes.includes(1) ? 1 : Math.min(...newIndexes)
            newIndexes = newIndexes.filter((index) => index !== keepIndex)
            showToast(`已避免「${current.word.headword}」全部含义被标记：保留第 ${keepIndex} 条可见`)
          }
          const ids = newIndexes
            .map((index) => current.word.meanings[index - 1]?.meaningId)
            .filter((id): id is string => Boolean(id))
          const coreIndexes = (rare.rareCoreSenseIndexes ?? []).filter(
            (index) => study.coreSenses[index - 1],
          )
          if (ids.length === 0 && coreIndexes.length === 0) {
            return { ok: true, skipped: true, message: '不常考：AI 认为没有需要标记的' }
          }
          const savedRare = await saveRareMeaningIds(wordId, [
            ...new Set([...rareMeaningIds, ...ids]),
          ])
          setRareMeaningIds(savedRare)
          if (markRareCoreSenses && coreIndexes.length > 0) {
            await setRareCoreSenseIndexes(wordId, [
              ...new Set([...rareCoreSenseIndexes, ...coreIndexes]),
            ])
            setRareCoreSenseIndexesState(await getRareCoreSenseIndexes(wordId))
          }
          await actions.reloadCurrentWord()
          return {
            ok: true,
            message: `不常考：标记含义 ${ids.length} 条${coreIndexes.length > 0 ? ` · 本义 ${coreIndexes.length} 条` : ''}`,
          }
        },
        generateAndSaveDerivation: async () => {
          const existing = derivationContents[wordId]
          const hasContent = Boolean(
            existing && (existing.rootLabel?.trim() || existing.text?.trim() || existing.mermaid?.trim()),
          )
          // 2026-12-06：按设置决定是否覆盖已有引申图（默认不覆盖，保护手工编辑）
          const overwrite = appSettings?.['derivation.pipelineOverwrite'] === true
          if (hasContent && !overwrite) {
            generatedRootRef.current = ncRootSourceOf(existing, {
              includeDerivationDetail: appSettings?.['derivation.ncSendDerivationDetail'] === true,
            })
            return { ok: true, skipped: true, message: '引申图：已有内容，未覆盖（可在设置里允许覆盖）' }
          }
          const sources = derivationMeaningsOf(
            { meanings: current.word.meanings, rareMeaningIds },
            { excludeRare: appSettings?.['derivation.excludeRareMeanings'] !== false },
          ).meanings
          // 2026-12-06：按设置决定生成依据；本义集合需按 wordId 取 effective content
          const batchCoreSenses =
            appSettings?.['derivation.sourceSet'] === 'coreSenses'
              ? (await getEffectiveContent(wordId).catch(() => null))?.coreSenses
              : undefined
          const generated = await generateDerivationMap(
            {
              word: current.word.headword,
              meanings: sources,
              ...derivationSourceSetOf(appSettings, batchCoreSenses, rareCoreSenseIndexes),
            },
            config,
          )
          const saved = await saveDerivationMap(wordId, {
            ...(generated.rootLabel ? { rootLabel: generated.rootLabel } : {}),
            text: generated.text ?? '',
            mermaid: generated.mermaid ?? '',
            ...(generated.lines?.length ? { lines: generated.lines } : {}),
            source: 'ai',
          })
          setDerivationContents((prev) => ({
            ...prev,
            [wordId]: {
              mode: prev[wordId]?.mode ?? derivationMode,
              text: saved.text ?? generated.text ?? '',
              mermaid: saved.mermaid ?? generated.mermaid ?? '',
              ...(saved.rootLabel ? { rootLabel: saved.rootLabel } : {}),
              ...(saved.lines?.length ? { lines: saved.lines } : {}),
              source: 'ai',
            },
          }))
          const rootForNc = ncRootSourceOf(saved, {
            includeDerivationDetail: appSettings?.['derivation.ncSendDerivationDetail'] === true,
          })
          generatedRootRef.current = rootForNc
          return {
            ok: true,
            message: `引申图：已生成并保存${saved.rootLabel ? `（生成元「${saved.rootLabel}」）` : ''}`,
          }
        },
        markNc: async () => {
          // 优先用第 2 步刚生成/保存的引申图（state 可能还没刷新），否则回退 DB
          const includeDetail = appSettings?.['derivation.ncSendDerivationDetail'] === true
          const fromStep = generatedRootRef.current
          const map = fromStep ? null : await getDerivationMap(wordId).catch(() => null)
          const root = fromStep ?? ncRootSourceOf(map, { includeDerivationDetail: includeDetail })
          if (!root) {
            return { ok: false, message: 'nc：引申图缺失，无法判定' }
          }
          return runNcMark(root)
        },
        onStep: (step: NcPipelineStepResult) => {
          if (!stillSameWord()) return
          setPipelineSteps((prev) => [...prev, step])
        },
      })
      showToast(ncPipelineSummary(result))
    } catch (error) {
      const code = (error as { code?: string })?.code
      showToast(aiErrorMessage(code, '一键完整流程失败'))
    } finally {
      setPipelineBusy(false)
      if (!stillSameWord()) setPipelineSteps([])
    }
  }


  return (
    <div
      ref={pageRef}
      className={`study-page study-page--${stage}${study.browseBack ? ' study-page--browse' : ''}${derivationPanelOpen ? ' study-page--side' : ''}${derivationPanelFullscreen ? ' study-page--side-full' : ''}`}
      style={{ '--derivation-panel-width': `${derivationWidth}%` } as Record<string, string>}
    >
      <StudyTopBar
        title={topTitle}
        progress={topProgress}
        onClose={handleCloseTopBar}
        onMenu={() => setMenuOpen(true)}
        closeLabel={tempMode ? '退出临时复习' : detailMode ? '返回详情' : isMemory ? '退出记忆' : '退出学习'}
        onBack={detailMode ? undefined : canGoBack ? handleGoBack : undefined}
      />

      {progressSaveState !== 'idle' ? (
        <div className={`study-save-status is-${progressSaveState}`} role="status">
          {progressSaveState === 'saving' ? '保存中…' : progressSaveState === 'saved' ? '已保存 ✓' : (
            <>
            <button
              type="button"
              className="study-save-retry"
              onClick={() => {
                // 只允许对“刚提交失败的那个词”重试；评分成功已切到下一词时重试会用旧评分错评新词
                if (lastRating && lastRatedWordIdRef.current === study.word?.id) handleRate(lastRating)
              }}
            >
              保存失败，点此重试
            </button>
            <button
              type="button"
              className="study-save-retry"
              onClick={() => navigate('/me')}
            >
              去我的→数据恢复
            </button>
            </>
          )}
        </div>
      ) : null}

      <div
        className="study-body"
        ref={bodyRef}
      >
        {stage === 'board' && session ? (
          <BoardStage
            headword={session.word.headword}
            meanings={study.meanings.map((meaning) => ({
              pos: meaning.pos,
              examples: meaning.examples,
              meaningId: meaning.meaningId,
            }))}
            showMeaningPhrases={
              hasBoardShowMeaningPhrasesSetting(settings) &&
              readBoardShowMeaningPhrases(settings)
            }
            phrases={((session.word.phrases ?? []) as unknown as Array<{ en: string; meaningId?: string }>).map((phrase) => ({
              en: phrase.en,
              ...(phrase.meaningId ? { meaningId: phrase.meaningId } : {}),
            }))}
            phonetic={session.word.phonetic}
            showPhonetic={session.settings.showPhonetic}
            examples={study.examples}
            ncMeanings={session.word.meanings
              .filter((meaning) => ncMeaningIds.includes(meaning.meaningId))
              .map((meaning) => ({
                ...(meaning.pos ? { pos: meaning.pos } : {}),
                cn: meaning.cn,
              }))}
            exampleCount={session.settings.exampleCount}
            speaking={speaking}
            onSpeak={handleSpeak}
            onNext={() => void actions.boardTap()}
            showRecallFormula={appSettings?.['board.showRecallFormula'] === true}
            onToggleRecallFormula={(next) => void updateAppSettings({ 'board.showRecallFormula': next })}
          />
        ) : null}

        {stage === 'annotation' && session ? (
          <div
            className={derivationPanelOpen ? 'study-annotation-wrap is-side' : 'study-annotation-wrap'}
            style={
              derivationPanelOpen && derivationPanelFullscreen
                ? { display: 'none' }
                : undefined
            }
          >
          {appSettings?.['study.showRootEtymology'] !== false ? (
            <RootEtymologyCard
              data={(rootEtymology as never) ?? null}
              onEdit={() => setRootEtymologyEditOpen(true)}
              partUnfamiliarity={partUnfamiliarity}
              onPartClick={markPartUnfamiliar}
            />
          ) : null}
          <AnnotationStage
            headword={session.word.headword}
            coreSenses={study.coreSenses}
            coreSenseOverview={coreSenseOverview}
            onEditCoreSenseOverview={() => setOverviewEditOpen(true)}
            // 2026-12-07：注释面折叠状态（持久化，跨单词保持）
            collapsedSections={collapsedSections}
            onToggleSection={(key, nextCollapsed) => {
              const set = new Set(collapsedSections)
              if (nextCollapsed) set.add(key)
              else set.delete(key)
              void updateAppSettings({ 'annotation.collapsedSections': [...set].join(',') })
            }}
            coreSenseStatsByIndex={Object.fromEntries(
              study.coreSenses.map((sense, index) => {
                const statKey = resolveCoreSenseStatKey(study.coreSenseStats, {
                  index: index + 1,
                  label: sense.label,
                })
                const stat = statKey ? study.coreSenseStats[statKey] : undefined
                return [index + 1, stat ? { clicks: stat.clicks, encounters: stat.encounters } : { clicks: 0, encounters: 0 }]
              }),
            )}
            coreSenseFamiliarityByIndex={Object.fromEntries(
              study.coreSenses.map((sense, index) => [
                index + 1,
                coreSenseFamiliarity(study.coreSenseStats, { index: index + 1, label: sense.label }),
              ]),
            )}
            onCoreSenseClick={(coreSenseIndex, label) => {
              void study.actions.markCoreSense(coreSenseIndex, label)
            }}
            phonetic={session.word.phonetic}
            showPhonetic={session.settings.showPhonetic}
            meanings={study.meanings}
            examples={study.examples}
            mnemonics={study.mnemonics}
            ncMeaningIds={ncMeaningIds}
            rootLabel={derivationContents[session.word.wordId]?.rootLabel}
            rootParagraph={extractRootParagraph(derivationContents[session.word.wordId]?.text)}
            rootMnemonicText={rootMnemonicText}
            onEditRootMnemonic={() => {
              setRootMnemonicError(null)
              setRootMnemonicSaveStatus(null)
              setRootMnemonicCandidates([])
              setRootMnemonicOpen(true)
            }}
            rareMeaningIds={rareMeaningIds}
            rareCoreSenseIndexes={rareCoreSenseIndexes}
            rareCoreSenseStale={rareCoreSenseStale}
            hideRareBlocks={hideRareBlocks}
            onCancelRareCoreSense={(coreSenseIndex, label) =>
              setPendingRareCoreCancel({ coreSenseIndex, label })
            }
            onToggleRareCoreSense={(coreSenseIndex, label, marked) => {
              if (!session) return
              if (!marked) {
                setPendingRareCoreCancel({ coreSenseIndex, label })
                return
              }
              const next = [...new Set([...rareCoreSenseIndexes, coreSenseIndex])]
              void setRareCoreSenseIndexes(session.word.wordId, next)
                .then(async () => {
                  setRareCoreSenseIndexesState(await getRareCoreSenseIndexes(session.word.wordId))
                  setRareCoreSenseStale((await listRareCoreSenseViews(session.word.wordId)).stale)
                  showToast('已标记本义不常考')
                })
                .catch(() => showToast('标记本义不常考失败'))
            }}
            onClearStaleRareCoreSenses={() => {
              if (!session) return
              void setRareCoreSenseIndexes(session.word.wordId, rareCoreSenseIndexes)
                .then(async () => {
                  setRareCoreSenseStale(
                    (await listRareCoreSenseViews(session.word.wordId)).stale,
                  )
                  showToast('已清理旧的本义不常考标记')
                })
                .catch(() => showToast('清理旧标记失败'))
            }}
            senseMnemonics={senseMnemonics}
            onOpenSenseMnemonicPanel={() => {
              setSenseEditIndex(null)
              setSensePanelOpen(true)
            }}
            onEditSenseMnemonic={(coreSenseIndex) => {
              const label =
                study.coreSenses[coreSenseIndex - 1]?.label ?? `本义${coreSenseIndex}`
              const text =
                senseMnemonics.find((item) => item.coreSenseIndex === coreSenseIndex)?.text ?? ''
              setSenseEditDialog({ coreSenseIndex, label, text })
            }}
            ncMarkBusy={ncMarkBusy}
            ncUnavailableReason={
              session && !ncRootSourceOf(derivationContents[session.word.wordId])
                ? '该词还没有引申图：请先在右页「生成元 → 含义」里 AI 生成或编辑保存'
                : null
            }
            onAiMarkNc={session ? () => void runNcMark() : undefined}
            onRunPipeline={() => void runPipeline()}
            pipelineBusy={pipelineBusy}
            pipelineSteps={pipelineSteps}
            /*
             * 2026-12-12 用户需求：注释面支持查看/手动设置/AI 判定「单词本身」的考研频次。
             */
            /*
             * 2026-12-12 真机测试发现：手动设置/撤销频次后**当前页面不刷新**，
             * 必须退出重进才看到新值。
             *
             * 原因：`actions.reloadCurrentWord()` 依赖「今日计划」遍历定位当前词
             * （loadWordAt 走 plan.wordIds），而这里是**从词库详情打开的注释面**，
             * 该词不在今日计划里 → 遍历不到 → session 不会更新。
             *
             * 修复：改为读 hook 暴露的 `word` state，并用 `refreshUserContent()`
             * （直接按 wordId 重读，不依赖 plan）。这样两个入口都正确刷新。
             */
            examFreq={{
              ...(typeof word?.examFrequencyScore === 'number' ? { score: word.examFrequencyScore } : {}),
              ...(typeof word?.examLowFreq === 'boolean' ? { lowFreq: word.examLowFreq } : {}),
              ...(word?.examFreqSource ? { source: word.examFreqSource } : {}),
            }}
            examFreqBusy={examFreqBusy}
            onSetExamFreq={(score) => {
              void (async () => {
                await setExamFrequency(session.word.wordId, { score, source: 'manual' })
                await actions.refreshUserContent()
              })()
            }}
            onClearExamFreq={() => {
              void (async () => {
                await setExamFrequency(session.word.wordId, { score: null, lowFreq: null, source: 'manual' })
                await actions.refreshUserContent()
              })()
            }}
            onAiMarkExamFreq={() => {
              void (async () => {
                setExamFreqBusy(true)
                try {
                  const config = await loadAiConfig()
                  if (!config.apiKey) throw Object.assign(new Error('未配置 AI Key'), { code: 'AI_NO_KEY' })
                  const r = await generateExamFrequency(
                    {
                      word: session.word.headword,
                      meanings: session.word.meanings.map((m) => m.cn),
                    },
                    config,
                  )
                  /*
                   * AI 不覆盖用户手工判定：skipIfManual 由数据层保证；
                   * 这里再按来源提示一下，避免用户以为没生效。
                   */
                  const written = await setExamFrequency(session.word.wordId, {
                    score: r.score,
                    lowFreq: r.lowFreq,
                    source: 'ai',
                    skipIfManual: true,
                  })
                  await actions.refreshUserContent()
                  showToast(
                    written.written
                      ? `考研频次：${r.score}/10${r.lowFreq ? '（低频）' : ''}`
                      : '该词已有手工判定，AI 结果未覆盖',
                  )
                } catch (error) {
                  showToast(aiErrorMessage((error as { code?: string })?.code, 'AI 判定频次失败'))
                } finally {
                  setExamFreqBusy(false)
                }
              })()
            }}
            onAiMarkRare={() => {
              if (!session) return
              void (async () => {
                setRareAiBusy(true)
                setRareAiError(null)
                try {
                  const config = await loadAiConfig()
                  if (!config.apiKey)
                    throw Object.assign(new Error('未配置 AI Key'), { code: 'AI_NO_KEY' })
                  const sources = session.word.meanings.map((meaning, index) => ({
                    index: index + 1,
                    cn: meaning.cn,
                    ...(meaning.pos ? { pos: meaning.pos } : {}),
                  }))
                  const coreSenseSources = study.coreSenses.map((sense, index) => ({
                    index: index + 1,
                    label: sense.label,
                    ...(sense.note ? { note: sense.note } : {}),
                    ...(sense.origin ? { origin: sense.origin } : {}),
                  }))
                  const result = await generateRareMeanings(
                    {
                      word: session.word.headword,
                      meanings: sources,
                      ...(markRareCoreSenses ? { coreSenses: coreSenseSources } : {}),
                    },
                    config,
                    { markCoreSenses: markRareCoreSenses },
                  )
                  const ids = result.rareMeaningIndexes
                    .map((index) => session.word.meanings[index - 1]?.meaningId)
                    .filter((id): id is string => Boolean(id))
                  const coreIndexes = (result.rareCoreSenseIndexes ?? []).filter(
                    (index) => study.coreSenses[index - 1],
                  )
                  if (ids.length === 0 && coreIndexes.length === 0) {
                    showToast(
                      markRareCoreSenses
                        ? '没有需要标记的含义或本义'
                        : '没有需要标记的含义',
                    )
                    return
                  }
                  setRarePreviewItems(
                    session.word.meanings
                      .filter((meaning) => ids.includes(meaning.meaningId))
                      .map((meaning) => ({
                        meaningId: meaning.meaningId,
                        ...(meaning.pos ? { pos: meaning.pos } : {}),
                        cn: meaning.cn,
                      })),
                  )
                  setRarePreviewSelected(ids.filter((id) => !rareMeaningIds.includes(id)))
                  setRareCorePreviewItems(
                    coreIndexes.map((index) => {
                      const sense = study.coreSenses[index - 1]!
                      return {
                        coreSenseIndex: index,
                        label: sense.label,
                        ...(sense.note ? { cn: sense.note } : {}),
                      }
                    }),
                  )
                  setRareCorePreviewSelected(
                    coreIndexes.filter((index) => !rareCoreSenseIndexes.includes(index)),
                  )
                  setRarePreviewOpen(true)
                } catch (error) {
                  const code = (error as { code?: string })?.code
                  setRareAiError(aiErrorMessage(code, 'AI 标记不常考失败'))
                  showToast(aiErrorMessage(code, 'AI 标记不常考失败'))
                } finally {
                  setRareAiBusy(false)
                }
              })()
            }}
            onToggleRareMeaning={(meaningId) => {
              void (async () => {
                const next = rareMeaningIds.includes(meaningId)
                  ? rareMeaningIds.filter((id) => id !== meaningId)
                  : [...rareMeaningIds, meaningId]
                try {
                  const saved = await saveRareMeaningIds(session.word.wordId, next)
                  setRareMeaningIds(saved)
                } catch (error) {
                  showToast(error instanceof Error ? error.message : '保存不常考含义失败')
                }
              })()
            }}
            onHeadwordClick={() => {
              setSubwordLoading(true)
              setSubwords(null)
              void findSubwordMeanings(
                session.word.wordId,
                session.word.deckId,
                20,
              )
                .then((items) => {
                  setSubwords(items)
                })
                .catch(() => setSubwords([]))
                .finally(() => setSubwordLoading(false))
            }}
            userNotes={study.userNotes}
            userMnemonics={study.userMnemonics}
            onEditUserNote={(target) => {
              void (async () => {
                const wordId = session.word.wordId
                const existing = (
                  await listUserNotes(wordId, target.meaningId ?? undefined).catch(() => [])
                )[0]
                setUserEditor({
                  mode: 'note',
                  targetLabel: target.meaningId ? `c：${target.meaningCn ?? ''}` : session.word.headword,
                  ...(target.meaningId ? { meaningId: target.meaningId } : {}),
                  ...(existing ? { noteId: existing.id } : {}),
                  initialText: existing?.text ?? '',
                  initialType: '联想',
                })
              })()
            }}
            /*
             * 2026-12-13：AI 含义助记（谐音/联想，禁止词源）。
             * 生成后**不直接写库**，而是打开既有的助记编辑器让用户预览/修改再保存，
             * 避免 AI 硬凑的助记污染数据。
             */
            onAiMeaningMnemonic={(target) => {
              void (async () => {
                setMeaningMnemonicBusyId(target.meaningId)
                try {
                  const config = await loadAiConfig()
                  if (!config.apiKey) {
                    showToast('未配置 AI Key：请在设置页填写')
                    return
                  }
                  const otherMeanings = session.word.meanings
                    .filter((m) => m.meaningId !== target.meaningId)
                    .map((m) => m.cn)
                  const r = await generateMeaningMnemonic(
                    {
                      word: session.word.headword,
                      meaningCn: target.meaningCn,
                      ...(target.pos ? { pos: target.pos } : {}),
                      ...(otherMeanings.length > 0 ? { otherMeanings } : {}),
                    },
                    config,
                  )
                  if (!r.mnemonic) {
                    showToast('AI 认为这条含义想不出可靠联想（不做硬凑），可手动写一条')
                    return
                  }
                  /*
                   * 二次防线：即使用户改坏了提示词，也拦下词源式助记
                   *（用户明确要求不要拉丁/希腊、词源助记）。
                   */
                  if (looksEtymological(r.mnemonic)) {
                    showToast('AI 返回了词源式助记（已按你的要求拦截）；可重试或手动写一条')
                    return
                  }
                  /*
                   * 2026-12-13 用户报障「重复生成不会覆盖」：
                   * 原来每次生成都不带 mnemonicId → upsert 走 push 分支 → 累加多条重复。
                   * 现在先查该含义下已有的**我的助记**，有则带上 id 覆盖它（保留用户可能改过的 type）。
                   */
                  const existingForMeaning = await listUserMnemonics(session.word.wordId, target.meaningId).catch(() => [])
                  const previous = existingForMeaning[0]
                  setUserEditor({
                    mode: 'mnemonic',
                    targetLabel: `c：${target.meaningCn}`,
                    meaningId: target.meaningId,
                    ...(previous ? { mnemonicId: previous.id } : {}),
                    initialText: r.mnemonic,
                    initialType: (previous?.type as UserMnemonicType) ?? '谐音',
                    fromAi: true,
                  })
                } catch (error) {
                  showToast(aiErrorMessage((error as { code?: string })?.code, 'AI 含义助记失败'))
                } finally {
                  setMeaningMnemonicBusyId(null)
                }
              })()
            }}
            meaningMnemonicBusyId={meaningMnemonicBusyId}
            onEditUserMnemonic={(target) => {
              void (async () => {
                const wordId = session.word.wordId
                /*
                 * 2026-12-13：点击助记行进入编辑时，按 mnemonicId 精确定位那一条
                 * （原来一律取第一条，点第二条会编辑到第一条）。
                 */
                const all = await listUserMnemonics(wordId, target.meaningId ?? undefined).catch(() => [])
                const existing = target.mnemonicId
                  ? all.find((item) => item.id === target.mnemonicId) ?? all[0]
                  : all[0]
                setUserEditor({
                  mode: 'mnemonic',
                  targetLabel: target.meaningId ? `c：${target.meaningCn ?? ''}` : session.word.headword,
                  ...(target.meaningId ? { meaningId: target.meaningId } : {}),
                  ...(existing ? { mnemonicId: existing.id } : {}),
                  initialText: existing?.text ?? '',
                  initialType: (existing?.type as UserMnemonicType) ?? '联想',
                })
              })()
            }}
            onEditMnemonic={(target) => {
              setUserEditor({
                mode: 'mnemonic',
                targetLabel: target.meaningId ? `c：${target.meaningCn ?? ''}` : session.word.headword,
                ...(target.meaningId ? { meaningId: target.meaningId } : {}),
                aiMnemonic: target.mnemonic,
                initialText: target.mnemonic.text,
                initialType: target.mnemonic.type as UserMnemonicType,
              })
            }}
            phrases={session.word.phrases ?? []}
            showPhrases
            speaking={speaking}
            onSpeak={handleSpeak}
            onMarkMeaning={(meaningId) => void actions.markMeaning(meaningId)}
          />
          </div>
        ) : null}

      {isMemory ? (
        <div className="memory-top-stack">
          <label className="memory-3tap-toggle">
            <input
              type="checkbox"
              checked={appSettings?.['memory.threeTapRecall'] !== false}
              onChange={(event) => {
                const next = event.target.checked
                void study.actions.updateStudySettings({ 'memory.threeTapRecall': next })
              }}
            />
            <span>三小次模式</span>
          </label>
          {session?.weightedTotals ? (
            <>
              <label className="weighted-core-only-toggle">
                <input
                  type="checkbox"
                  disabled={weightedModeBusy}
                  checked={appSettings?.['memory.weightedCoreSenseOnly'] === true}
                  onChange={(event) => void changeWeightedMemoryMode(event.target.checked ? 'core' : 'normal')}
                />
                <span>只记本义</span>
              </label>
              {rootAffixAvailable ? (
                <label className="weighted-core-only-toggle">
                  <input
                    type="checkbox"
                    disabled={weightedModeBusy}
                    checked={rootAffixEnabled}
                    onChange={(event) => void changeWeightedMemoryMode(event.target.checked ? 'root' : 'normal')}
                  />
                  <span>只记词根缀</span>
                </label>
              ) : null}
            </>
          ) : null}
          {study.activeCoreSense ? (
            <button type="button" className="core-sense-ai-btn" disabled={study.submitting} onClick={() => setCoreSenseAiOpen(true)}>
              AI 本义内容
            </button>
          ) : null}
        </div>
      ) : null}
        {stage === 'memory' && session ? (
          rootAffixEnabled && rootAffixMapping?.ok && rootAffixMapping.items.length > 0 ? (
            <RootAffixStage
              mapping={rootAffixMapping}
              threeTapRecall={appSettings?.['memory.threeTapRecall'] !== false}
              fontScale={fontScale}
              partTotals={partTotals}
              baseTotal={repeatBase}
              partUnfamiliarity={partUnfamiliarity}
              weightedBounds={weightedBounds}
              cardStyle={appSettings?.['study.rootAffixCardStyle'] ?? 'compact'}
              onExit={() => actions.exitMemory()}
              onProgress={setRootAffixProgress}
            />
          ) : (
          <MemoryStage
            headword={session.word.headword}
            derivation={study.memoryDerivation}
            memoryPhase={memoryViewPhase(session)}
            showMeaning={memoryShowMeaning(session)}
            summaryEntries={memorySummaryEntries(session)}
            examples={study.activeCoreSense ? [] : study.memoryExamples}
          coreSenseMnemonic={study.coreSenseContent?.mnemonic ?? null}
          rootEtymology={
            appSettings?.['study.showRootEtymology'] !== false
              ? ((rootEtymology as never) ?? null)
              : null
          }
          hasTopControls={study.activeCoreSense != null}
          /*
           * 2026-12-08 用户需求：w-c 页侧边「增加不熟悉度」按钮（设置可关）。
           * 点击等价于在注释面点该含义行 → 复用 actions.markMeaning。
           * 只在「记忆具体含义」阶段显示；本义阶段（activeCoreSense）不显示。
           */
          {...(appSettings?.['memory.showFamiliarityButton'] === true &&
          !study.activeCoreSense &&
          session.activeMeaningId
            ? {
                onMarkUnfamiliar: () => void actions.markMeaning(session.activeMeaningId!),
              }
            : {})}
          threeTapRecall={appSettings?.['memory.threeTapRecall'] !== false}
          cardFlashAnimation={(appSettings as Record<string, unknown> | undefined)?.['memory.cardFlashAnimation'] === true}
          coreSenseGloss={study.coreSenseContent?.gloss ?? null}
          coreSenseOverview={coreSenseOverview}
          coreSenseExamples={
            study.activeCoreSense ? (study.coreSenseContent?.examples ?? []) : []
          }
            mnemonics={study.memoryMnemonics}
            familiarity={study.memoryFamiliarity}
            unfamiliarityRank={study.memoryRank}
            rootLabel={derivationContents[session.word.wordId]?.rootLabel}
            currentLine={(() => {
              const map = derivationContents[session.word.wordId]
              if (!map?.lines?.length || !session.activeMeaningId) return undefined
              const index =
                session.word.meanings.findIndex(
                  (meaning) => meaning.meaningId === session.activeMeaningId,
                ) + 1
              return map.lines.find((line) => line.meaningIndexes.includes(index))?.text
            })()}
            isNc={
              session.activeMeaningId != null && ncMeaningIds.includes(session.activeMeaningId)
            }
            userNotes={study.memoryUserNotes}
            userMnemonics={study.memoryUserMnemonics}
            meaningCn={study.activeMeaningCn ?? ''}
            meaningPos={
              study.meanings.find((meaning) => meaning.meaningId === session.activeMeaningId)?.pos
            }
            count={study.memoryCount}
            total={study.memoryTotal}
            phraseLines={
              study.activeCoreSense
                ? (study.coreSenseContent?.phrases ?? []).map((phrase) => ({
                    en: phrase.en,
                    cn: phrase.cn,
                  }))
                : study.memoryPhrases
            }
            showPhrases={
              study.activeCoreSense
                ? (appSettings?.['memory.coreSensePhraseCount'] ?? 2) > 0
                : memoryShowPhrases
            }
            fontScale={fontScale}
            cardSize={cardSize}
            onTap={actions.memoryTap}
          />
          )
        ) : null}
      </div>

      {stage === 'annotation' && session ? (
        <>
          {/* task-186：始终渲染（打开时用 CSS 隐藏），手势中 target 不被卸载，Chrome 才能持续派发 touchmove/touchend */}
          <button
            type="button"
            className={`derivation-handle${derivationPanelOpen ? ' derivation-handle--hidden' : ''}`}
            aria-label="展开生成元引申"
            aria-hidden={derivationPanelOpen}
            tabIndex={derivationPanelOpen ? -1 : 0}
            onClick={() => {
              if (derivationPanelOpen) return
              setDerivationPanelOpen(true)
              setDerivationWidth(DERIVATION_WIDTH_DEFAULT)
            }}
          >
            ‹ 引申
          </button>
          {derivationPanelOpen &&
          !derivationPanelFullscreen &&
          !derivationUsageOpen &&
          !derivationViewerOpen &&
          !generativeOpen &&
          subwords == null &&
          !subwordLoading &&
          !userEditor &&
          !confirmUserDelete ? (
            <div
              className="derivation-resize-handle"
              role="separator"
              aria-label="拖动调整引申页宽度"
              aria-orientation="vertical"
              aria-valuemin={DERIVATION_WIDTH_MIN}
              aria-valuemax={DERIVATION_WIDTH_MAX}
              aria-valuenow={derivationWidth}
              tabIndex={0}
              onPointerDown={(event) => {
                event.preventDefault()
                event.currentTarget.setPointerCapture?.(event.pointerId)
                derivationDragRef.current = {
                  startX: event.clientX,
                  startWidth: derivationWidth,
                  vw: window.innerWidth || 1,
                }
              }}
              onPointerMove={(event) => {
                const drag = derivationDragRef.current
                if (!drag) return
                const next = derivationWidthFromDrag({
                  startWidth: drag.startWidth,
                  dx: event.clientX - drag.startX,
                  viewportWidth: drag.vw,
                })
                // 同一宽度立即写到根节点 CSS 变量，保证左栏/右页同一帧同步
                ;(document.querySelector('.study-page') as HTMLElement | null)?.style.setProperty(
                  '--derivation-panel-width',
                  `${next}%`,
                )
                setDerivationWidth(next)
              }}
              onPointerUp={() => {
                derivationDragRef.current = null
              }}
              onPointerCancel={() => {
                derivationDragRef.current = null
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft') setDerivationWidth((w) => Math.min(DERIVATION_WIDTH_MAX, w + 2))
                if (event.key === 'ArrowRight') setDerivationWidth((w) => Math.max(DERIVATION_WIDTH_MIN, w - 2))
              }}
            />
          ) : null}
          <DerivationPanel
            open={derivationPanelOpen}
            mode={derivationMode}
            onModeChange={setDerivationMode}
            onUsageOpenChange={setDerivationUsageOpen}
            onViewerOpenChange={setDerivationViewerOpen}
            markdown={readDerivationMarkdown(settings)}
            ncLabels={session.word.meanings
              .filter((meaning) => ncMeaningIds.includes(meaning.meaningId))
              .map((meaning) => meaning.cn)}
            onExportJson={() => {
              void (async () => {
                try {
                  const map = await getDerivationMap(session.word.wordId)
                  if (!map) {
                    showToast('当前词还没有引申图可导出')
                    return
                  }
                  const json = buildDerivationJson(session.word.headword, map)
                  const blob = new Blob([JSON.stringify(json, null, 2)], {
                    type: 'application/json',
                  })
                  const url = URL.createObjectURL(blob)
                  const link = document.createElement('a')
                  link.href = url
                  link.download = `${session.word.headword}-derivation.json`
                  link.click()
                  URL.revokeObjectURL(url)
                  showToast('已导出当前词引申图')
                } catch (error) {
                  showToast(error instanceof Error ? error.message : '导出失败')
                }
              })()
            }}
            onImportJson={(text) => {
              void (async () => {
                const parsed = parseDerivationJson(text)
                if (!parsed.ok) {
                  showToast(`JSON 无效：${parsed.errors[0] ?? '格式错误'}`)
                  return
                }
                try {
                  const saved = await saveDerivationMap(session.word.wordId, {
                    ...(parsed.value.rootLabel ? { rootLabel: parsed.value.rootLabel } : {}),
                    text: parsed.value.text ?? '',
                    mermaid: parsed.value.mermaid ?? '',
                    ...(parsed.value.lines ? { lines: parsed.value.lines } : {}),
                    source: 'manual',
                  })
                  setDerivationContents((prev) => ({
                    ...prev,
                    [session.word.wordId]: {
                      mode: 'text',
                      text: saved.text ?? '',
                      mermaid: saved.mermaid ?? '',
                      ...(saved.rootLabel ? { rootLabel: saved.rootLabel } : {}),
                      ...(saved.lines ? { lines: saved.lines } : {}),
                      source: saved.source ?? 'manual',
                    },
                  }))
                  setDerivationMode('text')
                  showToast('已导入当前词引申图')
                } catch (error) {
                  showToast(error instanceof Error ? error.message : '导入失败')
                }
              })()
            }}
            fullscreen={derivationPanelFullscreen}
            onToggleFullscreen={() => setDerivationPanelFullscreen((value) => !value)}
            headword={session.word.headword}
            content={
              derivationContents[session.word.wordId] ?? {
                mode: 'text',
                text: study.coreSenses.length
                  ? `生成元（本义）→ 各含义\n\n${study.coreSenses
                      .map((sense, index) => `${index + 1}. ${sense.label}`)
                      .join('\n')}`
                  : '暂无引申内容：点「编辑」或「AI 生成」。',
                mermaid: '',
              }
            }
            onClose={() => {
              setDerivationPanelOpen(false)
              setDerivationPanelFullscreen(false)
              setDerivationUsageOpen(false)
              setDerivationViewerOpen(false)
              setDerivationAiError(null)
            }}
            saving={derivationSaving}
            aiBusy={derivationAiBusy}
            aiError={derivationAiError}
            onSave={(content) => {
              void (async () => {
                setDerivationSaving(true)
                try {
                  const saved = await saveDerivationMap(session.word.wordId, {
                    ...(content.rootLabel ? { rootLabel: content.rootLabel } : {}),
                    text: content.text,
                    mermaid: content.mermaid,
                    ...(content.lines ? { lines: content.lines } : {}),
                    source: content.source === 'ai' ? 'ai' : 'manual',
                  })
                  setDerivationContents((prev) => ({
                    ...prev,
                    [session.word.wordId]: {
                      mode: content.mode,
                      text: saved.text ?? content.text,
                      mermaid: saved.mermaid ?? content.mermaid,
                      ...(saved.rootLabel ? { rootLabel: saved.rootLabel } : {}),
                      ...(saved.lines?.length ? { lines: saved.lines } : content.lines?.length ? { lines: content.lines } : {}),
                      source: saved.source ?? content.source ?? 'manual',
                    },
                  }))
                  showToast('已保存引申内容')
                } catch (error) {
                  showToast(error instanceof Error ? error.message : '保存引申内容失败')
                } finally {
                  setDerivationSaving(false)
                }
              })()
            }}
            onAiGenerate={() => {
              void (async () => {
                setDerivationAiBusy(true)
                setDerivationAiError(null)
                try {
                  const config = await loadAiConfig()
                  if (!config.apiKey) throw Object.assign(new Error('未配置 Key'), { code: 'AI_NO_KEY' })
                  // 0.22.0：默认不把「不常考」含义发给 AI（设置可关）；index 仍是原始序号
                  const meanings = derivationMeaningsOf(
                    { meanings: session.word.meanings, rareMeaningIds },
                    { excludeRare: appSettings?.['derivation.excludeRareMeanings'] !== false },
                  ).meanings
                  const result = await generateDerivationMap(
                    {
                      word: session.word.headword,
                      meanings,
                      ...derivationSourceSetOf(appSettings, study.coreSenses, rareCoreSenseIndexes),
                    },
                    config,
                  )
                  setDerivationContents((prev) => {
                    const current =
                      prev[session.word.wordId] ?? {
                        mode: derivationMode,
                        text: '',
                        mermaid: '',
                      }
                    return {
                      ...prev,
                      [session.word.wordId]: mergeGeneratedDerivation({
                        current: { ...current, mode: derivationMode },
                        generated: result,
                      }),
                    }
                  })
                  showToast('AI 引申图已生成预览：确认后点「保存」写入')
                } catch (error) {
                  const code = (error as { code?: string })?.code
                  setDerivationAiError(aiErrorMessage(code, 'AI 生成引申图失败'))
                } finally {
                  setDerivationAiBusy(false)
                }
              })()
            }}
          />
        </>
      ) : null}

      {stage === 'annotation' ? (
        <ActionBar
          onMemory={actions.openMemory}
          onWeightedMemory={stage === 'annotation' ? actions.openWeightedMemory : undefined}
          onGenerativeMemory={
            stage === 'annotation'
              ? () => {
                  setDerivationPanelOpen(false)
                  setDerivationPanelFullscreen(false)
                  setDerivationUsageOpen(false)
                  setDerivationViewerOpen(false)
                  setSubwords(null)
                  setGenerativeSaveStatus(null)
                  setGenerativeDerivationStatus(null)
                  setGenerativeOpen(true)
                }
              : undefined
          }
          onRate={handleRate}
          labels={study.ratingLabels}
          nextHints={study.nextHints}
          highlighted={study.browseBack ? study.lastChoice : null}
          notice={
            study.browseBack ? (
              <BackRevertNotice
                rating={study.lastChoice}
                onContinue={() => void actions.continueForward()}
              />
            ) : null
          }
          ratingDisabled={ratingDisabled}
          hideRating={detailMode || (tempMode && tempRecordMode === 'practice')}
        />
      ) : null}

      {session && rootEtymologyEditOpen ? (
        <RootEtymologyEditDialog
          open={rootEtymologyEditOpen}
          wordId={session.word.wordId}
          headword={session.word.headword}
          onClose={() => setRootEtymologyEditOpen(false)}
          onChanged={() => setRootEtymologyEditOpen(false)}
        />
      ) : null}

      {toast ? (
        <div className="study-toast" role="status" aria-live="polite">
          {toast}
        </div>
      ) : null}

      {menuOpen ? <ActionSheet items={menuItems} onClose={() => setMenuOpen(false)} /> : null}

      {confirmUserDelete ? (
      <ConfirmDialog
        title="删除我的内容？"
        body="将删除这条「我的」笔记/助记（AI 原条目仅隐藏，AI 包数据不删除）。"
        confirmLabel="删除"
        danger
        onCancel={() => setConfirmUserDelete(false)}
        onConfirm={() => {
          void (async () => {
            try {
              if (userEditor?.noteId) await actions.deleteUserNoteById(userEditor.noteId)
              else if (userEditor?.mnemonicId)
                await actions.deleteUserMnemonicById(userEditor.mnemonicId)
              else if (userEditor?.aiMnemonic) await actions.hideAiMnemonic(userEditor.aiMnemonic)
              setConfirmUserDelete(false)
              setUserEditor(null)
              showToast('已删除')
            } catch (error) {
              showToast(error instanceof Error ? error.message : '删除失败')
            }
          })()
        }}
      />
      ) : null}

      {session ? (
        <GenerativeMemoryStage
          open={generativeOpen}
          word={session.word.headword}
          rootLabel={derivationContents[session.word.wordId]?.rootLabel}
          partStats={partStats}
          onPartClick={markPartUnfamiliar}
          rootParts={
            rootEtymology && Array.isArray((rootEtymology as { parts?: unknown }).parts)
              ? (rootEtymology as { parts: Array<{ type: string; text: string; meaning: string }> }).parts
              : undefined
          }
          text={derivationContents[session.word.wordId]?.text}
          mermaid={derivationContents[session.word.wordId]?.mermaid}
          showMermaid={generativeSettings.showMermaid}
          rootFontScale={generativeSettings.rootFontScale}
          clicksRequired={generativeSettings.clicks}
          threeTapRecall={appSettings?.['memory.threeTapRecall'] !== false}
          cardFlashAnimation={(appSettings as Record<string, unknown> | undefined)?.['memory.cardFlashAnimation'] === true}
          perScreen={generativeSettings.perScreen}
          meanings={generativeMeaningsForStage3(
            study.meanings,
            rareMeaningIds,
            hideRareBlocks,
          ).map((meaning) => ({
            meaningId: meaning.meaningId,
            pos: meaning.pos,
            cn: meaning.cn,
            examples: meaning.examples,
          }))}
          initialNc={ncMeaningIds}
          ncLabels={session.word.meanings.filter((meaning) => ncMeaningIds.includes(meaning.meaningId)).map((meaning) => meaning.cn)}
          saveStatus={generativeSaveStatus}
          rootMnemonicText={rootMnemonicText}
          onEditRootMnemonic={() => {
            setRootMnemonicError(null)
            setRootMnemonicSaveStatus(null)
            setRootMnemonicCandidates([])
            setRootMnemonicOpen(true)
          }}
          aiBusy={derivationAiBusy}
          aiError={derivationAiError}
          derivationSaving={generativeDerivationSaving}
          derivationSaveStatus={generativeDerivationStatus}
          onSaveDerivation={(draft) =>
            (async () => {
              setGenerativeDerivationSaving(true)
              setGenerativeDerivationStatus(null)
              try {
                // 与右页编辑同一数据源：Word.derivationMap（本机 overlay）
                const saved = await saveDerivationMap(session.word.wordId, {
                  text: draft.text,
                  mermaid: draft.mermaid,
                  ...(draft.rootLabel ? { rootLabel: draft.rootLabel } : {}),
                  source: 'manual',
                })
                setDerivationContents((prev) => {
                  const current =
                    prev[session.word.wordId] ??
                    { mode: derivationMode, text: '', mermaid: '' }
                  return {
                    ...prev,
                    [session.word.wordId]: {
                      mode: current.mode,
                      text: saved.text ?? draft.text,
                      mermaid: saved.mermaid ?? draft.mermaid,
                      ...(saved.rootLabel ? { rootLabel: saved.rootLabel } : {}),
                      ...(saved.lines?.length ? { lines: saved.lines } : {}),
                      source: saved.source ?? 'manual',
                    },
                  }
                })
                setGenerativeDerivationStatus('已保存引申图')
                showToast('已保存引申图')
              } catch (error) {
                const message = error instanceof Error ? error.message : '保存引申图失败'
                setGenerativeDerivationStatus(`保存失败：${message}`)
                showToast(message)
                throw error
              } finally {
                setGenerativeDerivationSaving(false)
              }
            })()
          }
          onClose={() => setGenerativeOpen(false)}
          onAiMarkNc={() => void runNcMark()}
          ncMarkBusy={ncMarkBusy}
          ncUnavailableReason={
            session && !ncRootSourceOf(derivationContents[session.word.wordId])
              ? '该词还没有引申图：请先在右页「生成元 → 含义」里 AI 生成或编辑保存'
              : null
          }
          onSaveNc={(ids) => {
            void (async () => {
              try {
                await saveNcMeaningIds(session.word.wordId, ids)
                setNcMeaningIds(ids)
                showToast('已保存 nc')
              } catch (error) {
                showToast(error instanceof Error ? error.message : '保存 nc 失败')
              }
            })()
          }}
          onSaveMap={() => {
            const content = derivationContents[session.word.wordId]
            if (!content) {
              showToast('还没有引申图可保存')
              return
            }
            setGenerativeSaveStatus('保存中…')
            void (async () => {
              try {
                await saveDerivationMap(session.word.wordId, {
                  ...(content.rootLabel ? { rootLabel: content.rootLabel } : {}),
                  text: content.text,
                  mermaid: content.mermaid,
                  ...(content.lines ? { lines: content.lines } : {}),
                  source: 'ai',
                })
                setGenerativeSaveStatus('已保存引申图')
                showToast('已保存引申图')
              } catch (error) {
                const message = error instanceof Error ? error.message : '保存引申图失败'
                setGenerativeSaveStatus(`保存失败：${message}`)
                showToast(message)
              }
            })()
          }}
          onAiGenerate={() => {
            void (async () => {
              setDerivationAiBusy(true)
              setDerivationAiError(null)
              try {
                const config = await loadAiConfig()
                if (!config.apiKey) throw Object.assign(new Error('未配置 Key'), { code: 'AI_NO_KEY' })
                // 0.22.0：默认不把「不常考」含义发给 AI（设置可关）；index 仍是原始序号
                const result = await generateDerivationMap(
                  {
                    word: session.word.headword,
                    ...derivationSourceSetOf(appSettings, study.coreSenses, rareCoreSenseIndexes),
                    meanings: derivationMeaningsOf(
                      { meanings: session.word.meanings, rareMeaningIds },
                      { excludeRare: appSettings?.['derivation.excludeRareMeanings'] !== false },
                    ).meanings,
                  },
                  config,
                )
                setDerivationContents((prev) => {
                  const current = prev[session.word.wordId] ?? {
                    mode: 'text' as const,
                    text: '',
                    mermaid: '',
                  }
                  return {
                    ...prev,
                    [session.word.wordId]: mergeGeneratedDerivation({
                      current,
                      generated: result,
                    }),
                  }
                })
                showToast('AI 引申图已生成预览')
              } catch (error) {
                const code = (error as { code?: string })?.code
                setDerivationAiError(aiErrorMessage(code, 'AI 生成引申图失败'))
              } finally {
                setDerivationAiBusy(false)
              }
            })()
          }}
        />
      ) : null}

      <SenseMnemonicEditDialog
        open={senseEditDialog != null}
        wordId={session?.word.wordId ?? ''}
        word={session?.word.headword ?? ''}
        coreSenseIndex={senseEditDialog?.coreSenseIndex ?? 1}
        label={senseEditDialog?.label ?? ''}
        initialText={senseEditDialog?.text ?? ''}
        onClose={() => setSenseEditDialog(null)}
        onChanged={() => {
          if (!session) return
          void listSenseMnemonicViews(session.word.wordId)
            .then((views) =>
              setSenseMnemonics(
                views.current
                  .filter((view) => view.mnemonic)
                  .map((view) => ({
                    coreSenseIndex: view.coreSenseIndex,
                    label: view.label,
                    text: view.mnemonic!.text,
                    source: view.mnemonic!.source,
                  })),
              ),
            )
            .catch(() => undefined)
          study.actions.refreshCoreSenseContent()
        }}
      />

      <CoreSenseOverviewEditDialog
        open={overviewEditOpen}
        wordId={session?.word.wordId ?? ''}
        word={session?.word.headword ?? ''}
        initialText={coreSenseOverview ?? ''}
        onClose={() => setOverviewEditOpen(false)}
        onChanged={() => {
          if (!session) return
          void getCoreSenseOverview(session.word.wordId)
            .then((overview) => setCoreSenseOverview(overview?.text ?? null))
            .catch(() => undefined)
          study.actions.refreshCoreSenseContent()
        }}
      />

      <SenseMnemonicPanel
        open={sensePanelOpen}
        wordId={session?.word.wordId ?? ''}
        word={session?.word.headword ?? ''}
        coreSenses={study.coreSenses}
        initialEditIndex={senseEditIndex}
        onClose={() => {
          setSensePanelOpen(false)
          setSenseEditIndex(null)
        }}
        onChanged={() => {
          if (!session) return
          void getCoreSenseOverview(session.word.wordId).then((overview) =>
            setCoreSenseOverview(overview?.text ?? null),
          ).catch(() => undefined)
          void listSenseMnemonicViews(session.word.wordId).then((views) =>
            setSenseMnemonics(
              views.current
                .filter((view) => view.mnemonic)
                .map((view) => ({
                  coreSenseIndex: view.coreSenseIndex,
                  label: view.label,
                  text: view.mnemonic!.text,
                  source: view.mnemonic!.source,
                })),
            ),
          )
        }}
      />

      {pendingRareCoreCancel ? (
      <ConfirmDialog
        title="取消本义不常考标记？"
        body={`将取消本义${pendingRareCoreCancel.coreSenseIndex}「${pendingRareCoreCancel.label}」的不常考标记。`}
        onCancel={() => setPendingRareCoreCancel(null)}
        onConfirm={() => {
          const target = pendingRareCoreCancel
          setPendingRareCoreCancel(null)
          if (!target || !session) return
          const next = rareCoreSenseIndexes.filter((index) => index !== target.coreSenseIndex)
          void setRareCoreSenseIndexes(session.word.wordId, next)
            .then(async () => {
              setRareCoreSenseIndexesState(await getRareCoreSenseIndexes(session.word.wordId))
              setRareCoreSenseStale((await listRareCoreSenseViews(session.word.wordId)).stale)
              showToast('已取消本义不常考标记')
            })
            .catch(() => showToast('取消本义标记失败'))
        }}
      />
      ) : null}

      <CoreSenseAIPanel
        open={coreSenseAiOpen}
        wordId={session?.word.wordId ?? ''}
        word={session?.word.headword ?? ''}
        coreSenseIndex={study.activeCoreSense?.index ?? 1}
        label={study.activeCoreSense?.label ?? ''}
        exampleCount={appSettings?.['memory.coreSenseExampleCount'] ?? 2}
        phraseCount={appSettings?.['memory.coreSensePhraseCount'] ?? 2}
        onClose={() => setCoreSenseAiOpen(false)}
        onChanged={() => {
          setCoreSenseAiOpen(false)
          study.actions.refreshCoreSenseContent()
          showToast('已保存本义 AI 内容')
          if (session) {
            void listSenseMnemonicViews(session.word.wordId)
              .then((views) =>
                setSenseMnemonics(
                  views.current
                    .filter((view) => view.mnemonic)
                    .map((view) => ({
                      coreSenseIndex: view.coreSenseIndex,
                      label: view.label,
                      text: view.mnemonic!.text,
                      source: view.mnemonic!.source,
                    })),
                ),
              )
              .catch(() => undefined)
          }
        }}
      />

      <NcMarkPreviewDialog
        open={ncPreviewOpen}
        word={session?.word.headword ?? ''}
        rootLabel={
          session ? ncRootSourceOf(derivationContents[session.word.wordId])?.rootLabel : undefined
        }
        items={ncPreviewItems}
        selected={ncPreviewSelected}
        busy={ncMarkBusy}
        error={ncMarkError}
        onToggle={(meaningId) =>
          setNcPreviewSelected((prev) =>
            prev.includes(meaningId) ? prev.filter((id) => id !== meaningId) : [...prev, meaningId],
          )
        }
        onApply={() => {
          if (!session) return
          void (async () => {
            setNcMarkBusy(true)
            setNcMarkError(null)
            try {
              // 与已有 nc 取并集（不覆盖手工标记）
              const saved = await applyNcMeaningIds(session.word.wordId, ncPreviewSelected)
              setNcMeaningIds(saved)
              setNcPreviewOpen(false)
              setNcPreviewSelected([])
              await actions.reloadCurrentWord()
              showToast('已标记 nc')
            } catch (error) {
              const message = error instanceof Error ? error.message : '保存 nc 失败'
              setNcMarkError(message)
            } finally {
              setNcMarkBusy(false)
            }
          })()
        }}
        onClose={() => setNcPreviewOpen(false)}
      />

      <RareMeaningsPreviewDialog
        open={rarePreviewOpen}
        word={session?.word.headword ?? ''}
        items={rarePreviewItems}
        selected={rarePreviewSelected}
        coreItems={markRareCoreSenses ? rareCorePreviewItems : []}
        coreSelected={markRareCoreSenses ? rareCorePreviewSelected : []}
        onToggleCore={(coreSenseIndex) =>
          setRareCorePreviewSelected((prev) =>
            prev.includes(coreSenseIndex)
              ? prev.filter((index) => index !== coreSenseIndex)
              : [...prev, coreSenseIndex],
          )
        }
        busy={rareAiBusy}
        error={rareAiError}
        onToggle={(meaningId) =>
          setRarePreviewSelected((prev) =>
            prev.includes(meaningId) ? prev.filter((id) => id !== meaningId) : [...prev, meaningId],
          )
        }
        onApply={() => {
          if (!session) return
          void (async () => {
            setRareAiBusy(true)
            setRareAiError(null)
            try {
              const next = [...new Set([...rareMeaningIds, ...rarePreviewSelected])]
              const saved = await saveRareMeaningIds(session.word.wordId, next)
              setRareMeaningIds(saved)
              if (markRareCoreSenses && rareCorePreviewSelected.length > 0) {
                await setRareCoreSenseIndexes(
                  session.word.wordId,
                  [...new Set([...rareCoreSenseIndexes, ...rareCorePreviewSelected])],
                )
                setRareCoreSenseIndexesState(
                  await getRareCoreSenseIndexes(session.word.wordId),
                )
              }
              setRarePreviewOpen(false)
              setRarePreviewSelected([])
              await actions.reloadCurrentWord()
              showToast('已保存不常考标记')
            } catch (error) {
              const message = error instanceof Error ? error.message : '保存不常考标记失败'
              setRareAiError(message)
            } finally {
              setRareAiBusy(false)
            }
          })()
        }}
        onClose={() => setRarePreviewOpen(false)}
      />

      <RootMnemonicDialog
        open={rootMnemonicOpen}
        word={session?.word.headword ?? ''}
        rootLabel={session ? derivationContents[session.word.wordId]?.rootLabel : undefined}
        initialText={rootMnemonicText}
        candidates={rootMnemonicCandidates}
        busy={rootMnemonicBusy}
        error={rootMnemonicError}
        saveStatus={rootMnemonicSaveStatus}
        onClose={() => setRootMnemonicOpen(false)}
        onGenerate={() => {
          if (!session) return
          void (async () => {
            setRootMnemonicBusy(true)
            setRootMnemonicError(null)
            try {
              const config = await loadAiConfig()
              if (!config.apiKey) throw Object.assign(new Error('未配置 AI Key'), { code: 'AI_NO_KEY' })
              const content = derivationContents[session.word.wordId]
              const result = await generateRootMnemonic(
                {
                  word: session.word.headword,
                  rootLabel: content?.rootLabel ?? '',
                  ...(extractRootParagraph(content?.text)
                    ? { firstParagraph: extractRootParagraph(content?.text) }
                    : {}),
                },
                config,
              )
              setRootMnemonicCandidates(result.mnemonics)
            } catch (error) {
              const code = (error as { code?: string })?.code
              setRootMnemonicError(aiErrorMessage(code, 'AI 生成映射助记失败'))
            } finally {
              setRootMnemonicBusy(false)
            }
          })()
        }}
        onSave={(text) => {
          if (!session) return
          void (async () => {
            setRootMnemonicBusy(true)
            setRootMnemonicError(null)
            try {
              const saved = await saveRootMnemonic(session.word.wordId, text, 'manual')
              setRootMnemonicText(saved.text)
              setRootMnemonicSaveStatus('已保存映射助记（两处已同步）')
            } catch (error) {
              setRootMnemonicError(error instanceof Error ? error.message : '保存映射助记失败')
            } finally {
              setRootMnemonicBusy(false)
            }
          })()
        }}
      />

      <SubwordDialog
        open={subwords != null || subwordLoading}
        headword={session?.word.headword ?? ''}
        loading={subwordLoading}
        items={subwords ?? []}
        onClose={() => {
          setSubwords(null)
          setSubwordLoading(false)
        }}
      />

      <UserContentEditor
        key={
          userEditor
            ? `${userEditor.mode}:${userEditor.meaningId ?? 'w'}:${userEditor.noteId ?? userEditor.mnemonicId ?? 'new'}:${userEditor.aiMnemonic?.text ?? ''}`
            : 'closed'
        }
        open={userEditor != null}
        targetLabel={userEditor?.targetLabel ?? ''}
        mode={userEditor?.mode ?? 'note'}
        initialText={userEditor?.initialText ?? ''}
        initialType={userEditor?.initialType ?? '联想'}
        onClose={() => setUserEditor(null)}
        onDelete={
          userEditor && (userEditor.noteId || userEditor.mnemonicId || userEditor.aiMnemonic)
            ? () => setConfirmUserDelete(true)
            : undefined
        }
        onSave={(input) => {
          void (async () => {
            try {
              if (!userEditor) return
              if (userEditor.mode === 'note') {
                await actions.saveUserNote({
                  ...(userEditor.noteId ? { id: userEditor.noteId } : {}),
                  text: input.text,
                  ...(userEditor.meaningId ? { meaningId: userEditor.meaningId } : {}),
                })
              } else {
                await actions.saveUserMnemonic({
                  ...(userEditor.mnemonicId ? { id: userEditor.mnemonicId } : {}),
                  type: (input.type ?? userEditor.initialType) as UserMnemonicType,
                  text: input.text,
                  ...(userEditor.meaningId ? { meaningId: userEditor.meaningId } : {}),
                  /*
                   * 2026-12-13：AI 助记走**覆盖**语义（同一含义只留一条），
                   * 避免重复生成时不断累加重复项。
                   * 手动新增助记（非 AI 来源）仍保持可加多条。
                   */
                  ...(userEditor.fromAi ? { replaceForMeaning: true } : {}),
                })
                if (userEditor.aiMnemonic) {
                  await actions.hideAiMnemonic(userEditor.aiMnemonic)
                }
              }
              setUserEditor(null)
              showToast('已保存（我的）')
            } catch (error) {
              showToast(error instanceof Error ? error.message : '保存失败')
            }
          })()
        }}
      />

      <AiGeneratePanel
        open={aiGenerateOpen}
        initialScope={session ? 'word' : 'today'}
        currentWordId={session?.word.wordId}
        onClose={() => setAiGenerateOpen(false)}
        onApplied={() => void actions.reloadCurrentWord()}
      />

      {quickSettingsOpen && settings ? (
        <QuickSettingsSheet
          settings={settings}
          onPatch={(patch) => void actions.updateStudySettings(patch)}
          onDailyGoalChange={handleDailyGoalChange}
          onClose={() => setQuickSettingsOpen(false)}
        />
      ) : null}

      {exitTarget === 'memory' ? (
        <ConfirmDialog
          title="退出记忆？"
          body="已完成部分会保留，下次进入记忆可继续。"
          cancelLabel="继续记忆"
          confirmLabel="退出记忆"
          danger
          onCancel={() => setExitTarget(null)}
          onConfirm={() => void handleConfirmExit()}
        />
      ) : null}

      {exitTarget === 'study' ? (
        <ConfirmDialog
          title="退出学习？"
          body="今天的进度会自动保存，下次可继续。"
          cancelLabel="继续学习"
          confirmLabel="退出"
          danger
          onCancel={() => setExitTarget(null)}
          onConfirm={() => void handleConfirmExit()}
        />
      ) : null}
    </div>
  )
}
