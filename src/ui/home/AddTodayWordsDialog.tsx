import { useEffect, useState } from 'react'
import type { DeckChapterSummary, Word } from '../../data'
import {
  appendNewWordsToTodayPlan,
  getDeckChapters,
  getManualNewWordCandidateIds,
  getManualNewWordCandidates,
  getTodayPlan,
  pickUnlearnedNewWords,
  removeUnlearnedAutoNewWords,
} from '../../data'
import { useSettings } from '../../app/hooks/useSettings'
import { useToast } from '../../app/toast'
import { Dialog } from '../components/Dialog'
import { BulkSelectToolbar } from '../components/BulkSelectToolbar'

type Mode = 'manual' | 'random' | 'order'
type PendingAction = 'keep' | 'remove-then-add' | 'remove-only'

export function AddTodayWordsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast()
  const { settings, update: patchSettings } = useSettings()
  const deckId = settings?.['data.selectedDeckId'] ?? ''
  const [mode, setMode] = useState<Mode>('manual')
  const [countInput, setCountInput] = useState('20')
  const [query, setQuery] = useState('')
  const [chapter, setChapter] = useState('')
  const [sort, setSort] = useState<'order' | 'alpha' | 'due' | 'familiarity'>('order')
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc')
  const [chapters, setChapters] = useState<DeckChapterSummary[]>([])
  const [candidates, setCandidates] = useState<Word[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [planOpen, setPlanOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [planHasWords, setPlanHasWords] = useState(false)
  const [doneMessage, setDoneMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const savedMode = (settings as Record<string, unknown> | undefined)?.['study.addWordMode']
    const savedCount = (settings as Record<string, unknown> | undefined)?.['study.addWordCount']
    if (savedMode === 'manual' || savedMode === 'random' || savedMode === 'order') setMode(savedMode)
    if (typeof savedCount === 'number' && savedCount >= 1 && savedCount <= 999) setCountInput(String(savedCount))
    setSelected([])
    setQuery('')
    setChapter('')
    setPlanHasWords(false)
    if (!deckId) return
    void getDeckChapters(deckId)
      .then(setChapters)
      .catch(() => setChapters([]))
  }, [open, deckId])

  useEffect(() => {
    if (!open || mode !== 'manual' || !deckId) return
    let alive = true
    void getManualNewWordCandidates({ query, chapter: chapter || undefined, sort, direction, limit: 200, offset: 0 }).then(
      (result) => alive && setCandidates(result.words),
    )
    return () => {
      alive = false
    }
  }, [open, mode, deckId, query, chapter, sort, direction])

  const parsedCount = () => {
    const value = Number.parseInt(countInput, 10)
    if (!Number.isFinite(value) || value < 1) return 20
    return Math.min(999, value)
  }

  const commitCount = () => {
    let next = 20
    if (countInput.trim() !== '') {
      const value = Number.parseInt(countInput, 10)
      next = Number.isFinite(value) ? Math.min(999, Math.max(1, value)) : 20
    }
    setCountInput(String(next))
    void patchSettings({ 'study.addWordCount': next } as never)
  }

  const selectAllManual = async () => {
    const ids = await getManualNewWordCandidateIds({ query, chapter: chapter || undefined, sort, direction, max: 999 })
    setSelected(ids)
    if (ids.length >= 999) toast.error('最多批量选择 999 个词')
  }

  const invertManual = async () => {
    const ids = await getManualNewWordCandidateIds({ query, chapter: chapter || undefined, sort, direction, max: 999 })
    setSelected(ids.filter((id) => !selected.includes(id)))
  }

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))

  /*
   * 2026-12-12 用户需求：加词时可选择「是否包含考研低频词」「高频程度范围」，
   * 以及选好后「是否按考频排序」安排今日学习顺序。
   */
  const [excludeLowFreq, setExcludeLowFreq] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mm.addWords.excludeLowFreq') === '1'
    } catch {
      return false
    }
  })
  const [freqRange, setFreqRange] = useState<[number, number]>(() => {
    try {
      const raw = localStorage.getItem('mm.addWords.freqRange')
      if (raw) {
        const parsed = JSON.parse(raw) as [number, number]
        if (Array.isArray(parsed) && parsed.length === 2) return parsed
      }
    } catch {
      /* ignore */
    }
    return [1, 10]
  })
  const [sortByFreq, setSortByFreq] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mm.addWords.sortByFreq') === '1'
    } catch {
      return false
    }
  })
  const doAppend = async (action: PendingAction) => {
    setBusy(true)
    try {
      if (action !== 'keep') {
        const removed = await removeUnlearnedAutoNewWords()
        if (action === 'remove-only') {
          toast.success(`已移除 ${removed.removed} 个未学自动新词`)
          onClose()
          return
        }
        if (removed.removed > 0) toast.success(`已移除 ${removed.removed} 个未学自动新词`)
      }
      let result
      if (mode === 'manual') {
        /*
         * 2026-12-12 真机测试发现：手动模式下**没选任何词**时（直接点添加），
         * 内部会退化成「自动挑词」，但这里没把考研频次过滤条件传下去，
         * 于是「不包含考研低频词 / 频次区间」完全失效（实测加进来的是 0 分未判定词）。
         * 现在与自动模式一致地传参；wordIds 非空时内部优先用 wordIds，不受影响。
         */
        result = await appendNewWordsToTodayPlan({
          wordIds: selected,
          mode: 'manual',
          ...(excludeLowFreq ? { excludeLowFreq: true } : {}),
          ...(freqRange[0] > 1 || freqRange[1] < 10 ? { minScore: freqRange[0], maxScore: freqRange[1] } : {}),
          sortByExamFrequency: sortByFreq,
        })
      } else {
        result = await appendNewWordsToTodayPlan({
          mode,
          count: parsedCount(),
          ...(excludeLowFreq ? { excludeLowFreq: true } : {}),
          ...(freqRange[0] > 1 || freqRange[1] < 10 ? { minScore: freqRange[0], maxScore: freqRange[1] } : {}),
          sortByExamFrequency: sortByFreq,
        })
      }
      const message = `已追加 ${result.added} 个新词到今日计划${
        result.plan.index >= result.plan.wordIds.length ? '，可继续学习' : ''
      }`
      toast.success(message)
      // 兜底可见反馈：即使 toast 被弹层/缓存吞掉，也显示确认弹窗
      setDoneMessage(message)
      setPlanOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '添加今日新词失败')
    } finally {
      setBusy(false)
      setPlanOpen(false)
    }
  }

  const submit = async () => {
    if (!deckId) {
      toast.error('请先选择词库')
      return
    }
    if (mode === 'manual' && selected.length === 0) {
      toast.error('请先勾选单词')
      return
    }
    if (mode === 'manual') {
      const picked = candidates.filter((word) => selected.includes(word.id))
      if (picked.length === 0) {
        toast.error('所选单词已不在候选中，请刷新')
        return
      }
    } else {
      const picked = await pickUnlearnedNewWords({ deckId, count: parsedCount(), mode })
      if (picked.length === 0) {
        toast.error('当前词库没有可添加的未学单词')
        return
      }
    }
    try {
      const plan = await getTodayPlan({ deckId })
      if (plan.wordIds.length > 0) {
        setPlanHasWords(true)
        setPlanOpen(true)
      } else {
        await doAppend('keep')
      }
    } catch {
      await doAppend('keep')
    }
  }

  return (
    <>
      <Dialog
        open={open && !planOpen}
        title="添加今日新单词"
        overlayClassName="mm-mask--add-words"
        onClose={() => {
          if (!busy) onClose()
        }}
        actions={
          <>
            <button type="button" className="mm-btn" disabled={busy} onClick={onClose}>
              取消
            </button>
            <button type="button" className="mm-btn mm-btn--primary" disabled={busy} onClick={() => void submit()}>
              添加
            </button>
          </>
        }
      >
        <div className="mm-btn-row add-word-modes">
          {(
            [
              ['manual', '手动筛选'],
              ['random', '随机选择'],
              ['order', '顺序选择'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`mm-btn mm-btn--sm${mode === value ? ' mm-btn--primary' : ''}`}
              onClick={() => {
                setMode(value)
                void patchSettings({ 'study.addWordMode': value } as never)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {/* 2026-12-12：考研频次条件 + 按考频排序（手动模式选词在下方工具栏之后仍生效于排序） */}
        <div className="add-words-freq">
          <label className="mm-check-row">
            <input
              type="checkbox"
              checked={excludeLowFreq}
              onChange={(e) => {
                const next = e.target.checked
                setExcludeLowFreq(next)
                try {
                  localStorage.setItem('mm.addWords.excludeLowFreq', next ? '1' : '0')
                } catch {
                  /* ignore */
                }
              }}
            />
            <span>不包含考研低频词</span>
          </label>
          <div className="mm-field-row">
            <span className="mm-field-label">考研高频程度</span>
            <select
              className="mm-input"
              value={freqRange[0]}
              onChange={(e) => {
                const next: [number, number] = [Number(e.target.value), freqRange[1]]
                setFreqRange(next)
                try {
                  localStorage.setItem('mm.addWords.freqRange', JSON.stringify(next))
                } catch {
                  /* ignore */
                }
              }}
            >
              {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  ≥ {n}
                </option>
              ))}
            </select>
            <span className="mm-field-label">–</span>
            <select
              className="mm-input"
              value={freqRange[1]}
              onChange={(e) => {
                const next: [number, number] = [freqRange[0], Number(e.target.value)]
                setFreqRange(next)
                try {
                  localStorage.setItem('mm.addWords.freqRange', JSON.stringify(next))
                } catch {
                  /* ignore */
                }
              }}
            >
              {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  ≤ {n}
                </option>
              ))}
            </select>
          </div>
          <label className="mm-check-row">
            <input
              type="checkbox"
              checked={sortByFreq}
              onChange={(e) => {
                const next = e.target.checked
                setSortByFreq(next)
                try {
                  localStorage.setItem('mm.addWords.sortByFreq', next ? '1' : '0')
                } catch {
                  /* ignore */
                }
              }}
            />
            <span>按考研考频排序今日学习顺序（高→低）</span>
          </label>
        </div>
        {mode === 'manual' ? (
          <>
            <BulkSelectToolbar
              query={query}
              onQueryChange={setQuery}
              searchLabel="搜索未学单词"
              sort={sort}
              sortOptions={[
                { value: 'order', label: '词库顺序' },
                { value: 'alpha', label: '字母 A-Z' },
                { value: 'familiarity', label: '不熟悉度' },
                { value: 'due', label: '到期时间' },
              ]}
              onSortChange={setSort}
              direction={direction}
              onDirectionChange={setDirection}
              selectedCount={selected.length}
              total={candidates.length}
              onSelectAll={() => void selectAllManual()}
              onInvert={() => void invertManual()}
              onClear={() => setSelected([])}
        onSelectFirstN={async (n) => {
          setSelected(await getManualNewWordCandidateIds({ query, chapter: chapter || undefined, sort, direction, max: n }))
        }}
              extra={
                <select
                  className="mm-input bulk-toolbar-select"
                  aria-label="选择单元"
                  value={chapter}
                  onChange={(event) => setChapter(event.target.value)}
                >
                  <option value="">全部单元</option>
                  {chapters.map((item) => (
                    <option key={item.chapter} value={item.chapter}>
                      {item.chapter}（{item.newCount} 未学）
                    </option>
                  ))}
                </select>
              }
            />
            <div className="mm-list add-word-candidates">
              {candidates.map((word) => (
                <label className="mm-row" key={word.id}>
                  <span className="mm-row-main">
                    <span className="mm-row-title">{word.headword}</span>
                    <span className="mm-row-sub">
                      {word.meanings.map((meaning) => meaning.cn).slice(0, 2).join('；')}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    aria-label={`选择 ${word.headword}`}
                    checked={selected.includes(word.id)}
                    onChange={() => toggle(word.id)}
                  />
                </label>
              ))}
            </div>
          </>
        ) : (
          <div className="mm-input-row">
            <label className="mm-caption" htmlFor="add-word-count">
              数量
            </label>
            <input
              id="add-word-count"
              className="mm-input"
              type="number"
              min={1}
              max={999}
              value={countInput}
              inputMode="numeric"
              onChange={(event) => setCountInput(event.target.value)}
              onBlur={commitCount}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitCount()
              }}
            />
          </div>
        )}
      </Dialog>
      <Dialog
        open={doneMessage != null}
        title="添加完成"
        onClose={() => {
          setDoneMessage(null)
          onClose()
        }}
        actions={
          <button
            type="button"
            className="mm-btn mm-btn--primary"
            onClick={() => {
              setDoneMessage(null)
              onClose()
            }}
          >
            确定
          </button>
        }
      >
        <div className="mm-caption">{doneMessage}</div>
      </Dialog>
      <Dialog
        open={planOpen}
        title="已有今日计划"
        overlayClassName="mm-mask--add-words"
        onClose={() => setPlanOpen(false)}
        actions={
          <button type="button" className="mm-btn" disabled={busy} onClick={() => setPlanOpen(false)}>
            取消
          </button>
        }
      >
        <div className="mm-caption">今日计划已有内容，请选择处理方式（{planHasWords ? '已学词/复习词不会删除' : ''}）：</div>
        <div className="mm-list">
          <button type="button" className="mm-row" disabled={busy} onClick={() => void doAppend('keep')}>
            保留今日计划并追加
          </button>
          <button type="button" className="mm-row" disabled={busy} onClick={() => void doAppend('remove-then-add')}>
            移除今天未学的自动新词后追加
          </button>
          <button type="button" className="mm-row" disabled={busy} onClick={() => void doAppend('remove-only')}>
            仅移除未学的自动新词
          </button>
        </div>
      </Dialog>
    </>
  )
}
