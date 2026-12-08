/**
 * AI 生成任务详情（2026-12-08 用户需求）
 *
 * 解决三件事：
 *  1. 看得见：逐条列出每个词的生成结果（成功/失败/已应用）与标记内容
 *  2. 筛得动：按状态筛选（全部/待应用/已应用/失败），可按词搜索
 *  3. 应用得了：勾选后点「应用」写入数据库（合并语义、幂等）
 *
 * 背景：此前任务卡片只显示「成功 40 · 失败 10」，用户既看不到哪条、
 * 也无法应用，且 rare-meanings 类型根本没有 applyItem（结果从不落库）。
 */
import { useMemo, useRef, useState } from 'react'
import { useToast } from '../../app/toast'
import {
  applyGenerationJobResults,
  getGenerationJob,
  prepareRetryFailedGenerationJob,
  type GenerationJob,
} from '../../data/generation-jobs'
import { loadAiSettings, runGenerationJob } from '../../data'

type FilterKey = 'all' | 'pending' | 'applied' | 'failed'

const FILTER_LABEL: Record<FilterKey, string> = {
  all: '全部',
  pending: '待应用',
  applied: '已应用',
  failed: '失败',
}

/** 把 payload 渲染成可读摘要（不同 kind 字段不同） */
function summarizePayload(kind: string | undefined, payload: unknown): string {
  if (payload == null) return '（无内容）'
  const p = payload as Record<string, unknown>
  if (kind === 'rare-meanings') {
    const m = Array.isArray(p.rareMeaningIndexes) ? (p.rareMeaningIndexes as number[]) : []
    const c = Array.isArray(p.rareCoreSenseIndexes) ? (p.rareCoreSenseIndexes as number[]) : []
    const parts: string[] = []
    if (m.length) parts.push(`含义 ${m.length} 条（index ${m.join(',')}）`)
    if (c.length) parts.push(`本义 ${c.length} 条（index ${c.join(',')}）`)
    return parts.length ? parts.join(' · ') : '无可标记项（AI 判定全为常考）'
  }
  const keys = Object.keys(p).filter((k) => p[k] != null)
  if (keys.length === 0) return '（空结果）'
  return keys
    .slice(0, 4)
    .map((k) => {
      const v = p[k]
      if (Array.isArray(v)) return `${k}: ${v.length} 项`
      if (typeof v === 'string') return `${k}: ${v.slice(0, 40)}`
      return `${k}: …`
    })
    .join(' · ')
}

export function GenerationJobDetail({
  job,
  onBack,
  onChanged,
}: {
  job: GenerationJob
  onBack: () => void
  onChanged: () => void
}) {
  const toast = useToast()
  const [filter, setFilter] = useState<FilterKey>('all')
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  /** 是否正在重试失败项（与「应用」的 busy 分开，避免按钮文案串台） */
  const [retrying, setRetrying] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  /** 归一化每行：成功结果 + 失败结果各成一行 */
  const rows = useMemo(() => {
    const out: Array<{
      key: string
      headword: string
      wordId?: string
      kind?: string
      state: 'pending' | 'applied' | 'failed'
      summary: string
      message?: string
    }> = []
    for (const r of job.results) {
      const key = r.targetKey ?? r.wordId ?? `${r.headword ?? ''}-${r.at}`
      out.push({
        key,
        headword: r.headword ?? r.wordId ?? '(未知词)',
        ...(r.wordId ? { wordId: r.wordId } : {}),
        ...(r.kind ? { kind: r.kind } : {}),
        state: r.applied ? 'applied' : 'pending',
        summary: summarizePayload(r.kind, r.payload),
      })
    }
    for (const f of job.failed) {
      out.push({
        key: `failed:${f.wordId ?? f.message}`,
        headword: f.headword ?? f.wordId ?? '(未知词)',
        ...(f.wordId ? { wordId: f.wordId } : {}),
        ...(f.code ? { kind: f.code } : {}),
        state: 'failed',
        summary: '',
        message: f.message,
      })
    }
    return out
  }, [job])

  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return rows.filter((row) => {
      if (filter === 'pending' && row.state !== 'pending') return false
      if (filter === 'applied' && row.state !== 'applied') return false
      if (filter === 'failed' && row.state !== 'failed') return false
      if (kw && !row.headword.toLowerCase().includes(kw)) return false
      return true
    })
  }, [rows, filter, keyword])

  const counts = useMemo(() => ({
    all: rows.length,
    pending: rows.filter((r) => r.state === 'pending').length,
    applied: rows.filter((r) => r.state === 'applied').length,
    failed: rows.filter((r) => r.state === 'failed').length,
  }), [rows])

  const toggleOne = (key: string) => {
    const next = new Set(selected)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setSelected(next)
  }

  const selectAllPending = () => {
    setSelected(new Set(visible.filter((r) => r.state === 'pending').map((r) => r.key)))
  }

  /**
   * 2026-12-08 用户要求（二次修正）：失败项在**原任务内**重试。
   * 不在新建任务、也不离开本页：清掉失败记录 → 用 retryTargetKeys 重跑子集。
   */
  const retryFailed = async () => {
    if (counts.failed === 0) {
      toast.error('该任务没有失败项')
      return
    }
    setBusy(true)
    setRetrying(true)
    try {
      const { targetKeys, cleared } = await prepareRetryFailedGenerationJob(job.id)
      toast.success(`开始重试 ${cleared} 项…`)
      const cfg = await loadAiSettings()
      if (!cfg.config.apiKey) throw new Error('未配置 AI API Key')
      const controller = new AbortController()
      abortRef.current = controller
      const result = await runGenerationJob({
        jobId: job.id,
        config: cfg.config,
        retryTargetKeys: targetKeys,
        deps: { signal: controller.signal },
      })
      const latest = await getGenerationJob(job.id)
      const bad = latest?.failed.length ?? 0
      toast.success(`重试完成：本次处理 ${result.processed}，仍失败 ${bad}${bad > 0 ? '（可再次重试）' : ''}`)
      onChanged()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '重试失败')
    } finally {
      abortRef.current = null
      setBusy(false)
      setRetrying(false)
    }
  }

  const applySelected = async () => {
    const keys = selected.size > 0
      ? [...selected]
      : visible.filter((r) => r.state === 'pending').map((r) => r.key)
    if (keys.length === 0) {
      toast.error('没有可应用的结果')
      return
    }
    setBusy(true)
    try {
      const r = await applyGenerationJobResults(job.id, keys)
      if (r.applied === 0 && r.skipped > 0) {
        // 2026-12-08：应用 0 条时必须说明原因，否则用户无法判断是 bug 还是数据问题
        toast.error(`已应用 0 条，跳过 ${r.skipped} 条：该任务为旧版本创建，未保存生成内容，无法应用。请重新发起一次生成任务。`)
      } else if (r.failed.length > 0) {
        toast.error(`应用完成：成功 ${r.applied}，失败 ${r.failed.length}（首条：${r.failed[0]!.message}）`)
      } else {
        toast.success(`已应用 ${r.applied} 条${r.skipped > 0 ? `，跳过 ${r.skipped} 条` : ''}`)
      }
      setSelected(new Set())
      onChanged()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '应用失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="job-detail">
      <div className="job-detail-head">
        <button type="button" className="mm-btn mm-btn--sm" onClick={onBack}>返回</button>
        <span className="job-detail-title">{job.name ?? 'AI 生成任务'}</span>
      </div>

      <div className="job-detail-stats">
        共 {counts.all} · 待应用 {counts.pending} · 已应用 {counts.applied} · 失败 {counts.failed}
      </div>

      <div className="job-detail-filters">
        {(Object.keys(FILTER_LABEL) as FilterKey[]).map((k) => (
          <button
            key={k}
            type="button"
            className={`mm-btn mm-btn--sm${filter === k ? ' is-active' : ''}`}
            onClick={() => setFilter(k)}
          >
            {FILTER_LABEL[k]}（{counts[k]}）
          </button>
        ))}
      </div>

      <input
        className="mm-input job-detail-search"
        placeholder="按单词搜索"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />

      <div className="job-detail-actions">
        <button type="button" className="mm-btn mm-btn--sm" onClick={selectAllPending} disabled={busy}>
          全选待应用
        </button>
        {counts.failed > 0 ? (
          <button
            type="button"
            className="mm-btn mm-btn--sm"
            onClick={() => void retryFailed()}
            disabled={busy}
          >
            {retrying ? '重试中…' : `重试失败 ${counts.failed} 项`}
          </button>
        ) : null}
        <button
          type="button"
          className="mm-btn mm-btn--sm mm-btn--primary"
          onClick={() => void applySelected()}
          disabled={busy}
        >
          {busy && !retrying ? '应用中…' : `应用${selected.size > 0 ? `选中的 ${selected.size} 条` : '全部待应用'}`}
        </button>
      </div>

      <div className="job-detail-list">
        {visible.length === 0 ? (
          <div className="mm-caption">当前筛选下没有条目</div>
        ) : (
          visible.map((row) => (
            <label className="job-detail-row" key={row.key}>
              {row.state === 'pending' ? (
                <input
                  type="checkbox"
                  checked={selected.has(row.key)}
                  onChange={() => toggleOne(row.key)}
                />
              ) : (
                <span className="job-detail-row-icon">{row.state === 'applied' ? '✓' : '✕'}</span>
              )}
              <span className="job-detail-row-main">
                <span className="job-detail-row-word">{row.headword}</span>
                <span className="job-detail-row-sub">
                  {row.state === 'failed' ? `失败：${row.message ?? '未知原因'}` : row.summary}
                </span>
              </span>
              {row.state === 'applied' ? <span className="mm-badge">已应用</span> : null}
            </label>
          ))
        )}
      </div>
    </div>
  )
}
