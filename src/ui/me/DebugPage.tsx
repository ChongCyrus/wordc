import { useEffect, useState } from 'react'
import {
  getDb,
  getContentWriteSource,
  readContentCounts,
  isSqliteAvailable,
  sqliteCall,
  migrateIdbToSqlite,
  repairMigratedPlans,
  getLearningWriteSource,
  repairLearningWriteSource,
  getSqliteFactsManifest,
  rebuildIdbCacheFromSqlite,
  getImportStageDiagnostics,
  requestSourceRecovery,
} from '../../data'
import { readDiagnosticFile } from '../../app/utils/auto-backup'
import { buildExamFreqDiagnostic } from '../../data'
import { buildSafetyDiagnosticsText, createPreBackup } from '../../app/utils/auto-backup-service'
import { mapContentError } from '../../app/utils/content-errors'
import { datedFileName, saveBlobFile, saveResultMessage } from '../../app/utils/files'
import { PageShell } from '../components/PageShell'
import { SectionBand } from '../components/SectionBand'
import { SettingRow } from '../components/SettingRow'
import { Dialog } from '../components/Dialog'
import { useToast } from '../../app/toast'

export function describeContentWriteError(error: unknown): string {
  return mapContentError(error)
}

/** 0.11.1：我的→数据→调试 独立页；默认从主列表隐藏 */
export default function DebugPage() {
  const toast = useToast()
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [bootDiag, setBootDiag] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mm.bootDiag') === '1'
    } catch {
      return false
    }
  })
  const [busy, setBusy] = useState(false)
  /** 2026-12-12：单独一个 busy，避免与其它诊断按钮互斥 */
  const [diagBusy, setDiagBusy] = useState(false)
  const [writeSource, setWriteSource] = useState(() => getLearningWriteSource())
  const [manifestText, setManifestText] = useState('尚未读取 SQLite manifest')
  const [contentState, setContentState] = useState<{
    source: 'idb' | 'sqlite' | null
    counts: { total?: number } & Record<string, unknown>
    revision?: number
    error?: string
  } | null>(null)
  const [restoreDiag, setRestoreDiag] = useState<unknown>(null)

  useEffect(() => {
    setWriteSource(getLearningWriteSource())
  }, [])

  const refreshContentState = async () => {
    try {
      const [source, counts, restoreRow] = await Promise.all([
        getContentWriteSource(),
        readContentCounts().catch(() => ({}) as Record<string, unknown>),
        getDb().meta.get('restore.diag').catch(() => null),
      ])
      setRestoreDiag(restoreRow?.value ?? null)
      setContentState({
        source,
        counts: counts as { total?: number } & Record<string, unknown>,
        ...((counts as { revision?: number }).revision != null ? { revision: (counts as { revision?: number }).revision } : {}),
      })
    } catch (error) {
      setContentState({
        source: null,
        counts: {},
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  useEffect(() => {
    void refreshContentState()
    const onUpdated = () => void refreshContentState()
    window.addEventListener('momo:content-backup-updated', onUpdated)
    window.addEventListener('focus', onUpdated)
    document.addEventListener('visibilitychange', onUpdated)
    return () => {
      window.removeEventListener('momo:content-backup-updated', onUpdated)
      window.removeEventListener('focus', onUpdated)
      document.removeEventListener('visibilitychange', onUpdated)
    }
  }, [])

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    setOpen(true)
    setText('执行中…')
    try {
      setText(JSON.stringify(await action(), null, 2))
    } catch (error) {
      setText(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }, null, 2))
      toast.error(error instanceof Error ? error.message : '调试操作失败')
    } finally {
      setBusy(false)
      void refreshContentState()
    }
  }

  return (
    <PageShell title="调试" backTo="/me">
      <SectionBand title="数据与 SQLite" />
      <div className="mm-list">
        <SettingRow
          label="启动诊断文件"
          hint={
            bootDiag
              ? '已开启：每次启动会在 Download/DSH-Go 写 boot-diag.json（仅排障用，日常建议关闭）'
              : '已关闭：不再产生 boot-diag 文件；仅在排查「卡在启动」时临时开启'
          }
          value={bootDiag ? '已开启' : '已关闭'}
          chevron
          onClick={() => {
            const next = !bootDiag
            try {
              if (next) localStorage.setItem('mm.bootDiag', '1')
              else localStorage.removeItem('mm.bootDiag')
            } catch {
              /* ignore */
            }
            setBootDiag(next)
            toast.success(next ? '启动诊断已开启（下次启动生效）' : '启动诊断已关闭（下次启动生效）')
          }}
        />
        <SettingRow
          label="导出考研频次诊断"
          hint="把「词库/词数/已判定数/抽样」写成文件到 Download/DSH-Go，用于排查导入后看不到频次"
          value={diagBusy ? '生成中…' : undefined}
          disabled={busy || diagBusy}
          chevron
          onClick={() => {
            void (async () => {
              try {
                setDiagBusy(true)
                const text = await buildExamFreqDiagnostic()
                const result = await saveBlobFile(
                  new Blob([text], { type: 'text/plain' }),
                  datedFileName('考研频次诊断', 'txt'),
                  'text/plain',
                )
                const info = saveResultMessage(result)
                if (info.ok) toast.success(info.message)
                else toast.error(info.message)
              } catch (error) {
                toast.error(error instanceof Error ? error.message : '生成诊断失败')
              } finally {
                setDiagBusy(false)
              }
            })()
          }}
        />
        <SettingRow
          label="存储诊断"
          hint="读取内部诊断文件并显示 JSON"
          value={busy ? '读取中…' : undefined}
          chevron
          onClick={() => {
            setBusy(true)
            setOpen(true)
            setText('读取中…')
            try {
              setText(readDiagnosticFile() ?? '暂无诊断文件')
            } catch (error) {
              setText(String(error))
            } finally {
              setBusy(false)
            }
          }}
        />
        <SettingRow
          label="SQLite M1 自检"
          hint="health + integrity"
          chevron
          onClick={() =>
            void run(async () => ({
              available: isSqliteAvailable(),
              health: await sqliteCall({ method: 'health', timeoutMs: 10_000 }),
              integrity: await sqliteCall({ method: 'integrity', timeoutMs: 20_000 }),
            }))
          }
        />
        <SettingRow
          label="内容写入源"
          hint={`${contentState?.source ?? '读取失败/未知'}${contentState?.revision != null ? ` · revision ${contentState.revision}` : ''}${contentState?.error ? ` · ${contentState.error}` : ''}`}
          value={contentState?.source === 'sqlite' ? 'SQLite' : contentState?.source === 'idb' ? 'IDB' : '未知'}
        />
        <SettingRow label="restore.diag" hint={restoreDiag ? JSON.stringify(restoreDiag) : '暂无恢复诊断'} value={restoreDiag ? '有' : '无'} />
        <details className="mm-card" style={{ margin: '4px 0' }}>
          <summary className="mm-row-title">内容 counts / 错误详情（可展开）</summary>
          <pre className="mm-caption" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>
            {contentState ? JSON.stringify(contentState, null, 2) : '读取中…'}
          </pre>
        </details>
        <SettingRow
          label="重建内容缓存"
          hint="从 SQLite facts 重建 IDB 内容缓存；cache 可丢弃，失败不回写事实源"
          value={busy ? '重建中…' : undefined}
          disabled={busy}
          chevron
          onClick={() =>
            void run(async () => {
              const mod = (await import('../../data')) as {
                rebuildContentCacheFromSqlite?: () => Promise<{ ok: boolean; rows?: number; error?: string }>
              }
              if (!mod.rebuildContentCacheFromSqlite) throw new Error('重建缓存接口未就绪')
              const result = await mod.rebuildContentCacheFromSqlite()
              if (!result.ok) throw new Error(describeContentWriteError(result.error ?? '重建失败'))
              return result
            })
          }
        />
        <SettingRow
          label="强制修复 IDB cache（以 SQLite 为准）"
          hint="分叉时先备份，再丢弃 IDB 分叉内容并完全按 SQLite 重建；不写 SQLite 事实源"
          disabled={busy}
          chevron
          onClick={() =>
            void run(async () => {
              if (!window.confirm('强制修复会用 SQLite 覆盖 IDB cache（先完整备份）。继续？')) return { skipped: true }
              const backup = await createPreBackup()
              if (!backup.ok) throw new Error(`预备份失败：${backup.error ?? '未知错误'}`)
              const result = await rebuildIdbCacheFromSqlite({
                dryRun: false,
                batchSize: 500,
                force: true,
                preBackup: async () => ({ ok: true }),
              })
              if (!result.ok) throw new Error(result.error ?? result.conflict ?? '强制修复失败')
              return result
            })
          }
        />
        <SettingRow
          label="M3 迁移演练（dryRun）"
          hint="IDB counts / 批次 / 可迁移"
          chevron
          onClick={() => void run(() => migrateIdbToSqlite({ dryRun: true, batchSize: 200 }))}
        />
        <SettingRow
          label="强制 IDB→SQLite facts 迁移（修复写源）"
          hint="把当前 IDB states/plans/settings/logs 写入 SQLite，再修复写源；仅数据恢复用"
          chevron
          onClick={() =>
            void run(async () => {
              const migrated = await migrateIdbToSqlite({ dryRun: false, batchSize: 200 })
              const repaired = await repairLearningWriteSource()
              setWriteSource(getLearningWriteSource())
              return { migrated, repaired, writeSource: getLearningWriteSource() }
            })
          }
        />
        <SettingRow
          label="M4b2 plan 修复演练（dryRun）"
          hint="扫描 plan 字段问题"
          chevron
          onClick={() => void run(() => repairMigratedPlans({ dryRun: true }))}
        />
        <SettingRow
          label="SQLite facts manifest"
          hint={manifestText}
          chevron
          onClick={() =>
            void getSqliteFactsManifest()
              .then((manifest) => {
                setManifestText(
                  manifest
                    ? `states ${manifest.counts.states} / plans ${manifest.counts.plans} / settings ${manifest.counts.settings} · epoch ${manifest.dataEpoch} · v${manifest.userVersion}`
                    : '尚未读取 SQLite manifest',
                )
              })
              .catch((error) => toast.error(error instanceof Error ? error.message : '读取失败'))
          }
        />
        <SettingRow
          label="启动自愈：SQLite→IDB 写源"
          hint="SQLite 有事实但写源 readonly/IDB 空时强制重建"
          chevron
          onClick={() => void run(() => requestSourceRecovery('debug'))}
        />
        <SettingRow
          label="当前学习写源"
          hint={`${writeSource}${writeSource === 'readonly' ? '（需修复）' : ''}`}
          value={writeSource === 'readonly' ? '修复' : undefined}
          chevron
          onClick={() =>
            void run(async () => {
              const before = getLearningWriteSource()
              const result = await repairLearningWriteSource()
              const after = getLearningWriteSource()
              setWriteSource(after)
              return { before, after, result }
            })
          }
        />
        <SettingRow
          label="读取导入阶段诊断"
          hint="stageNow / stageTiming / stageDiag"
          chevron
          onClick={() => void run(() => getImportStageDiagnostics())}
        />
        <SettingRow
          label="导出安全诊断包"
          hint="保存到 Download/DSH-Go"
          chevron
          onClick={() =>
            void run(async () => {
              const payload = await buildSafetyDiagnosticsText()
              const saved = await saveBlobFile(
                new Blob([payload], { type: 'application/json' }),
                datedFileName('数据安全诊断', 'data-safety-diagnostics.json'),
                'application/json',
              )
              return saveResultMessage(saved)
            })
          }
        />
      </div>
      <Dialog
        open={open}
        title="调试结果"
        onClose={() => setOpen(false)}
        actions={<button type="button" className="mm-btn mm-btn--primary" onClick={() => setOpen(false)}>关闭</button>}
      >
        <pre className="mm-caption" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '55vh', overflow: 'auto', margin: 0 }}>
          {text}
        </pre>
      </Dialog>
    </PageShell>
  )
}
