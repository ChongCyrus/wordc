import { useEffect, useRef, useState } from 'react'
import {
  clearFinishedGenerationJobs,
  deleteGenerationJob,
  listGenerationJobs,
  renameGenerationJob,
  resumeGenerationJob,
  pauseGenerationJob,
  getGenerationJob,
  getGenerationJobProgress,
  healStalledGenerationJobs,
  loadAiSettings,
  runGenerationJob,
  cancelGenerationJob,
} from '../../data'
import type { GenerationJob } from '../../data'
import { useToast } from '../../app/toast'
import { GenerationJobDetail } from './GenerationJobDetail'
import { registerNativeBack } from '../study/lib/native-back'
import { PageShell } from '../components/PageShell'
import { EmptyState } from '../components/EmptyState'

const STATUS_LABEL: Record<GenerationJob['status'], string> = {
  queued: '排队中',
  running: '进行中',
  paused: '已暂停',
  completed: '已完成',
  failed: '失败',
  canceled: '已取消',
}

const KIND_LABEL: Record<string, string> = {
  examples: '例句',
  phrases: '词组',
  mnemonics: '助记',
  semantics: '语义',
  'root-etymology': '词根词缀词源',
  'rare-meanings': '不常考',
  nc: 'nc',
  derivation: '引申图',
}

/** 0.4.0/task-283 B2：AI 生成任务中心（列表/续跑/命名/删除/清理） */
export default function GenerationJobsPage() {
  const toast = useToast()
  const [jobs, setJobs] = useState<GenerationJob[]>([])
  const [loading, setLoading] = useState(true)
  /** 2026-12-08：当前查看详情的任务（null=列表视图） */
  const [detailJob, setDetailJob] = useState<GenerationJob | null>(null)
  /** 正在续跑的任务 id（防重复点击 + 显示进行中） */
  const [resumingId, setResumingId] = useState<string | null>(null)
  const resumeAbortRef = useRef<AbortController | null>(null)
  const [progressMap, setProgressMap] = useState<Record<string, { processed: number; total: number; success: number; failed: number; percent: number }>>({})

  const refresh = async () => {
    try {
      // 2026-12-09：先自愈僵尸任务（进度已满却仍「进行中」/ 长时间无更新的）
      await healStalledGenerationJobs().catch(() => 0)
      const nextJobs = await listGenerationJobs()
      setJobs(nextJobs)
      const entries = await Promise.all(
        nextJobs.map(async (job) => {
          try {
            const progress = await getGenerationJobProgress(job.id)
            return [job.id, progress] as const
          } catch {
            return null
          }
        }),
      )
      const nextProgress: Record<string, { processed: number; total: number; success: number; failed: number; percent: number }> = {}
      for (const entry of entries) {
        if (entry) nextProgress[entry[0]] = entry[1]
      }
      setProgressMap(nextProgress)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '读取任务失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  /*
   * 2026-12-08 用户报障（二次）：从任务详情按手机返回键，会直接回到「我的」。
   *
   * 根因：详情是**页内 state**（detailJob）而不是路由，路由始终是 /me/jobs，
   * AppShell 的全局 handler 按设计父级把它送回 /me。
   *
   * 修复：详情打开时注册更"具体"的 handler（registerNativeBack 是栈式的，
   * 会覆盖全局 handler），先关闭详情；关闭后再按才回到 /me。
   */
  useEffect(() => {
    if (!detailJob) return undefined
    return registerNativeBack(() => {
      setDetailJob(null)
      return true
    })
  }, [detailJob])

  /**
   * 2026-12-09 用户报障：点「继续」会跳到「词库」的生成页，而不是留在任务中心。
   *
   * 原因：这里硬编码了 `navigate('/decks/.../generate')`——
   * 与之前「重试」跳转是同一个问题（图省事复用了生成页的执行入口）。
   * 但 runGenerationJob 是纯数据层函数，不依赖页面组件，**无需跳转**。
   *
   * 现在：直接在当前页执行续跑，跑完刷新列表，全程留在任务中心。
   */
  const resume = async (job: GenerationJob) => {
    if (resumingId) return
    setResumingId(job.id)
    try {
      const result = await resumeGenerationJob(job.id)
      if (!result.resumable) {
        toast.error('旧任务无目标快照，无法续跑；请删除后重建任务')
        await refresh()
        return
      }
      toast.success(`从第 ${result.cursor} 项继续（剩余 ${result.targets.length} 词）`)
      const cfg = await loadAiSettings()
      if (!cfg.config.apiKey) throw new Error('未配置 AI API Key')
      const controller = new AbortController()
      resumeAbortRef.current = controller
      const runResult = await runGenerationJob({
        jobId: job.id,
        config: cfg.config,
        deps: { signal: controller.signal },
      })
      const latest = await getGenerationJob(job.id)
      const bad = latest?.failed.length ?? 0
      toast.success(`续跑完成：本次处理 ${runResult.processed}，累计失败 ${bad}`)
      await refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '续跑失败')
    } finally {
      resumeAbortRef.current = null
      setResumingId(null)
    }
  }

  return (
    <PageShell title="AI 生成任务" backTo="/me">
      <div className="mm-btn-row">
        <button type="button" className="mm-btn" onClick={() => void refresh()}>刷新</button>
        <button
          type="button"
          className="mm-btn"
          onClick={() => {
            void clearFinishedGenerationJobs().then((count) => {
              toast.success(`已清理 ${count} 个完成任务`)
              void refresh()
            })
          }}
        >
          清理已完成
        </button>
      </div>
      {detailJob ? (
        <GenerationJobDetail
          job={detailJob}
          onBack={() => setDetailJob(null)}
          onChanged={() => {
            void refresh().then(() => {
              // 刷新后同步详情里的 job（保持应用状态最新）
              void listGenerationJobs().then((list) => {
                const latest = list.find((j) => j.id === detailJob.id)
                if (latest) setDetailJob(latest)
              })
            })
          }}
        />
      ) : null}
      {!detailJob && loading ? <div className="mm-caption">加载中…</div> : null}
      {!detailJob && !loading && jobs.length === 0 ? (
        <EmptyState title="暂无生成任务" description="在注释面/AI 面板发起批量生成后会出现在这里。" />
      ) : null}
      {!detailJob && jobs.length > 0 ? (
        <div className="mm-list">
          {jobs.map((job) => (
            <div className="mm-row" key={job.id}>
              <span className="mm-row-main">
                <span className="mm-row-title">{job.name}</span>
                <span className="mm-row-sub">
                  {STATUS_LABEL[job.status]} · {KIND_LABEL[job.kind] ?? job.kind} · 进度{' '}
                  {progressMap[job.id]
                    ? `${progressMap[job.id]!.processed}/${progressMap[job.id]!.total}（${progressMap[job.id]!.percent}%）· 成功 ${progressMap[job.id]!.success} · 失败 ${progressMap[job.id]!.failed}`
                    : `${job.cursor}/${job.targetTotal ?? '?'} · 成功 ${job.results.length} · 失败 ${job.failed.length}`}
                  {job.budget?.spentYuan != null ? ` · 已花费 ¥${job.budget.spentYuan.toFixed(2)}` : ''}
                  {job.concurrency != null ? ` · 并发 ${job.concurrency}` : ''}
                  {job.batchSize != null ? ` · 批次 ${job.batchSize}` : ''}
                  {job.kinds?.length ? ` · 类型 ${job.kinds.join('/')}` : ''}
                </span>
                {job.error ? <span className="mm-row-sub mm-danger-text">{job.error}</span> : null}
              </span>
              <span className="generation-job-actions">
                {job.status === 'running' || job.status === 'queued' ? (
                  <button
                    type="button"
                    className="mm-btn mm-btn--sm"
                    onClick={() => {
                      void pauseGenerationJob(job.id)
                        .then(refresh)
                        .catch((error) => toast.error(error instanceof Error ? error.message : '暂停失败'))
                    }}
                  >
                    暂停
                  </button>
                ) : null}
                {/* 2026-12-08：任意状态都可查看逐条结果并筛选应用 */}
                <button
                  type="button"
                  className="mm-btn mm-btn--sm"
                  onClick={() => setDetailJob(job)}
                >
                  查看详情
                </button>
                {!['completed', 'canceled'].includes(job.status) ? (
                  <button
                    type="button"
                    className="mm-btn mm-btn--sm"
                    onClick={() => {
                      void cancelGenerationJob(job.id)
                        .then(refresh)
                        .catch((error) => toast.error(error instanceof Error ? error.message : '取消失败'))
                    }}
                  >
                    取消
                  </button>
                ) : null}
                {job.status !== 'completed' && job.status !== 'running' ? (
                  <button
                    type="button"
                    className="mm-btn mm-btn--sm"
                    disabled={resumingId != null}
                    onClick={() => void resume(job)}
                  >
                    {resumingId === job.id ? '续跑中…' : '继续'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="mm-btn mm-btn--sm"
                  onClick={() => {
                    const name = window.prompt('任务名称', job.name)
                    if (!name || name.trim() === job.name) return
                    void renameGenerationJob(job.id, name)
                      .then(refresh)
                      .catch((error) => toast.error(error instanceof Error ? error.message : '重命名失败'))
                  }}
                >
                  重命名
                </button>
                <button
                  type="button"
                  className="mm-btn mm-btn--sm"
                  onClick={() => {
                    void deleteGenerationJob(job.id).then(refresh)
                  }}
                >
                  删除
                </button>
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </PageShell>
  )
}
