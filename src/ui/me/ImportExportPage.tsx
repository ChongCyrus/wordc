import { useState } from 'react'
import { useSettings } from '../../app/hooks/useSettings'
import { useNavigate } from 'react-router-dom'
import {
  exportMigrationText,
  importMigration,
  parseRareMarksPack,
  parseExamFreqPack,
  importExamFreqPack,
  importRareMarksPack,
  createFactsPreBackup,
  FULL_BACKUP_MAX_BYTES,
  exportRootEtymologyBundleText,
  importRootEtymologyBundle,
  isRootEtymologyBundle,
  exportCoreSenseMnemonicJson,
  coreSenseMnemonicFileName,
  previewCoreSenseMnemonicImport,
  applyCoreSenseMnemonicImportParsed,
  exportAllDerivationMaps,
  importDerivationBundle,
  parseDerivationBundle,
} from '../../data'
import { useToast } from '../../app/toast'
import {
  buildSafetyDiagnosticsText,
  createAutoBackupBridge,
  listAutoBackupsForUi,
  findLatestRestorableAutoBackupForUi,
  restoreAutoBackupForUi,
} from '../../app/utils/auto-backup-service'
import { exportBackupToDownloads } from '../../app/utils/auto-backup'
import {
  datedFileName,
  pickTextFile,
  saveBlobFileStreaming,
  saveResultMessage,
} from '../../app/utils/files'
import { BRAND } from '../../app/brand'
import { mapContentError } from '../../app/utils/content-errors'
import { PageShell } from '../components/PageShell'
import { SectionBand } from '../components/SectionBand'
import { SettingRow } from '../components/SettingRow'
import { gzipBlob, readJsonFileMaybeGzip, supportsGzip } from '../../app/utils/compress'
import { Switch } from '../components/Switch'

function reportText(report: Awaited<ReturnType<typeof importMigration>>): string {
  if (report.ok) return `导入完成：${report.counts.decks} 词库 / ${report.counts.words} 词 / ${report.counts.states} 条状态`
  const issue = report.issues.find((item) => item.level === 'error')
  return issue ? `导入失败：${issue.message}` : '导入失败'
}

export default function ImportExportPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const { settings } = useSettings()

  const saveExport = async (complete: boolean) => {
    setBusy(complete ? '完整备份…' : '导出中…')
    try {
      /*
       * 2026-12-09 导出崩溃（P0）的最终方案：
       *
       * 原问题：同步 stableStringify + 一次性 blobToBase64（峰值约原文 4–5 倍）
       * + 轻量导出无体积上限 → 数据量大时 WebView OOM 崩溃。
       *
       * 现在分两步都做流式：
       *  1) 序列化用 exportMigrationText（异步分片，每 ~128KB 让出主线程）
       *  2) 写盘用 saveBlobFileStreaming（按 1MB 切片逐块交给原生，内存恒定）
       * 因此**轻量导出取消体积上限**（备份恰恰在大数据时最需要）；
       * 完整备份仍保留 64MB 上限（含全量引申图/内容包，且有分项导出替代路径）。
       */
      /*
       * 2026-12-11 用户需求：导出体积太大（42MB）。
       *  - 轻量（学习进度）不再带整份词库：42MB → 约 19MB
       *    （词库占导出约 62%；换机时先导词库再导进度）
       *  - 两者都走 gzip：19MB → 约 1.7MB；含词库的完整备份 45MB → 约 7.6MB
       */
      const text = await exportMigrationText(
        complete
          ? {
              includeDerivationMaps: true,
              includeContentPacks: true,
              // 完整备份仍保留上限：它含全量引申图/内容包，量级与轻量包不同，
              // 且超限有「分项导出」替代路径。轻量包已取消上限（流式写入，任意大小可导）。
              maxBytes: FULL_BACKUP_MAX_BYTES,
            }
          : { includeWords: false },
      )
      /*
       * 2026-12-09 审计补充：大文件写入期间给用户进度反馈。
       * 此前没有任何进度，几十 MB 导出时界面像卡死（用户会以为又要崩）。
       */
      const raw = new Blob([text], { type: 'application/json' })
      // 压不动就退回明文（不支持 CompressionStream 的老 WebView 也能用）
      setBusy(`${complete ? '完整备份' : '导出中'} 压缩中…`)
      const gz = supportsGzip() ? await gzipBlob(raw) : raw
      const compressed = gz.size < raw.size
      const result = await saveBlobFileStreaming(
        gz,
        datedFileName(
          `${BRAND.shortName}-${complete ? '完整备份' : '学习进度'}`,
          compressed ? 'migration.json.gz' : 'migration.json',
        ),
        compressed ? 'application/gzip' : 'application/json',
        (written, total) => {
          if (total <= 0) return
          const pct = Math.min(100, Math.round((written / total) * 100))
          setBusy(`${complete ? '完整备份' : '导出中'} ${pct}%`)
        },
      )
      const info = saveResultMessage(result)
      if (info.ok) toast.success(info.message)
      else toast.error(info.message)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导出失败')
    } finally {
      setBusy(null)
    }
  }

  const importProgress = async () => {
    try {
      const file = await pickTextFile('.json,.json.gz,.gz,application/json,application/gzip')
      if (!file) return
      const text = await readJsonFileMaybeGzip(file)
      setBusy('导入中…')
      const report = await importMigration(text, {
        strategy: 'merge',
        preBackup: async () => {
          const r = await createFactsPreBackup(createAutoBackupBridge())
          return { ok: r.ok, ...(r.error ? { error: r.error } : {}) }
        },
      })
      if (report.ok) toast.success(reportText(report))
      else toast.error(reportText(report))
    } catch (error) {
      toast.error(mapContentError(error, '导入失败'))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 2026-12-09：导入「不常考标记包」（离线生成好的结果，避免在 App 内联网跑）。
   * 按 headword 在**当前词库**内匹配，合并写入并记录检查时间。
   */
  /**
   * 2026-12-12：导入「考研频次包」（单词本身是否低频 + 高频程度 1–10）。
   * 不覆盖用户手工判定。
   */
  const importExamFreq = async () => {
    try {
      const file = await pickTextFile('.json,.json.gz,.gz,application/json,application/gzip')
      if (!file) return
      const text = await readJsonFileMaybeGzip(file)
      const parsed = parseExamFreqPack(text)
      if (!parsed.ok) {
        toast.error(parsed.error)
        return
      }
      setBusy('导入频次中…')
      const report = await importExamFreqPack(parsed.pack, {
        onProgress: ({ done, total }: { done: number; total: number }) =>
          setBusy(`导入频次 ${done}/${total}…`),
      })
      if (report.error) {
        toast.error(`导入失败：${report.error}`)
        return
      }
      /*
       * 2026-12-12：导入结果必须说清「有没有真的写进去」。
       * 用户报过「提示导入成功但注释面仍显示未判定」——把回读校验结果一并显示，
       * 避免成功提示与实际状态不一致。
       */
      const parts = [
        `已应用 ${report.applied} 个词`,
        report.skippedUnknown > 0 ? `词库无此词 ${report.skippedUnknown}` : '',
        report.skippedInvalid > 0 ? `跳过 ${report.skippedInvalid}（手工判定优先/无效）` : '',
        report.failed.length > 0 ? `失败 ${report.failed.length}` : '',
      ].filter(Boolean)
      if (report.error) {
        toast.error(`${parts.join(' · ')}｜${report.error}`)
        return
      }
      if (report.failed.length > 0) toast.error(parts.join(' · '))
      else toast.success(parts.join(' · '))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导入频次失败')
    } finally {
      setBusy(null)
    }
  }

  const importRareMarks = async (mode: 'merge' | 'replace' = 'merge') => {
    try {
      const file = await pickTextFile('.json,.json.gz,.gz,application/json,application/gzip')
      if (!file) return
      const text = await readJsonFileMaybeGzip(file)
      const parsed = parseRareMarksPack(text)
      if (!parsed.ok) {
        toast.error(parsed.error)
        return
      }
      /*
       * 2026-12-12 用户报障：点「覆盖」导入时，进度文字却显示在下面「合并」那一行。
       * 原因是两种导入共用同一个忙碌文案前缀（「导入标记」），而只有合并行绑定了 value。
       * 现在两种模式用**不同前缀**，各自行只显示自己的进度。
       */
      const busyLabel = mode === 'replace' ? '覆盖导入' : '合并导入'
      setBusy(`${busyLabel}中…`)
      const report = await importRareMarksPack(parsed.pack, {
        mode,
        onProgress: ({ done, total }: { done: number; total: number }) => setBusy(`${busyLabel} ${done}/${total}…`),
      })
      if (report.error) {
        toast.error(`导入失败：${report.error}`)
        return
      }
      const parts = [
        `已应用 ${report.applied} 个词`,
        report.cleared != null ? `先清空 ${report.cleared} 个词的旧标记` : '',
        report.skippedUnknown > 0 ? `词库无此词 ${report.skippedUnknown}` : '',
        report.skippedOutOfRange > 0 ? `含义序号越界 ${report.skippedOutOfRange}` : '',
        report.failed.length > 0 ? `写入失败 ${report.failed.length}` : '',
      ].filter(Boolean)
      if (report.failed.length > 0) toast.error(parts.join(' · '))
      else toast.success(parts.join(' · '))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导入标记失败')
    } finally {
      setBusy(null)
    }
  }

  const importProgressReplace = async () => {
    try {
      const file = await pickTextFile('.json,.json.gz,.gz,application/json,application/gzip')
      if (!file) return
      const text = await readJsonFileMaybeGzip(file)
      if (!window.confirm('替换导入会覆盖本机学习状态与复习日志，但会先自动备份当前数据。继续？')) return
      setBusy('替换导入中…')
      const report = await importMigration(text, {
        strategy: 'replace',
        preBackup: async () => {
          const r = await createFactsPreBackup(createAutoBackupBridge())
          return { ok: r.ok, ...(r.error ? { error: r.error } : {}) }
        },
      })
      if (report.ok) toast.success('替换导入完成，请重启验证：' + reportText(report))
      else toast.error(reportText(report))
    } catch (error) {
      toast.error(mapContentError(error, '替换导入失败'))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 2026-12-11 用户需求：数据库文件直出（.db）。
   * 原生侧先 WAL checkpoint 再复制 momo.db，最快、体积最小，适合快速完整备份。
   * 注意：这是原始 SQLite 文件，带有数据库结构版本；跨大版本恢复需谨慎。
   */
  const exportSqliteDbFile = async () => {
    try {
      const bridge = typeof window === 'undefined' ? undefined : window.MomoBridge
      if (!bridge?.exportSqliteDb) {
        toast.error('当前环境不支持数据库直出（需要在 App 内使用）')
        return
      }
      setBusy('导出数据库…')
      const name = datedFileName(`${BRAND.shortName}-数据库备份`, 'db')
      const raw = bridge.exportSqliteDb(name)
      if (raw.startsWith('err:')) {
        toast.error(raw.slice(4))
        return
      }
      // 形如 ok:<路径>|wal:<字节>|checkpoint:<结果>
      const path = raw.slice(3).split('|')[0] ?? ''
      const walMatch = /\|wal:(\d+)/.exec(raw)
      const walBytes = walMatch ? Number(walMatch[1]) : 0
      if (walBytes > 0) {
        toast.error(`数据库已导出，但 WAL 仍有 ${Math.round(walBytes / 1024)}KB 未合并，可能不完整；建议先重启 App 再导一次`)
      } else {
        toast.success(`数据库已导出：${path}`)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导出数据库失败')
    } finally {
      setBusy(null)
    }
  }

  const exportLatestBackup = () => {
    const latest = listAutoBackupsForUi()[0]
    if (!latest) {
      toast.error('暂无自动备份可导出')
      return
    }
    const result = exportBackupToDownloads(latest.name)
    if (result.ok) toast.success(result.path ? `已导出到下载：${result.path}` : '已导出到下载')
    else toast.error(result.error ?? '导出备份失败')
  }

  const restoreLatestBackup = async () => {
    // 0.16：清理后 JSON 备份可能已被轮换/删除，但 SQLite 自动备份仍在；
    // 必须用 validated 列表（含 sqlite .db + manifest），否则误报「暂无自动备份可恢复」。
    const latest = await findLatestRestorableAutoBackupForUi()
    if (!latest) {
      toast.error('暂无自动备份可恢复')
      return
    }
    if (!window.confirm(`从 ${new Date(latest.mtime).toLocaleString()} 的自动备份恢复？恢复前会备份当前数据。`)) return
    setBusy('恢复中…')
    try {
      const result = await restoreAutoBackupForUi(latest.name)
      if (result.ok) {
        toast.success('已从自动备份恢复，请重启验证')
        window.location.reload()
      } else {
        toast.error(result.error ?? '恢复失败')
      }
    } catch (error) {
      toast.error(mapContentError(error, '恢复失败'))
    } finally {
      setBusy(null)
    }
  }

  const exportDiagnostics = async () => {
    setBusy('导出诊断…')
    try {
      const payload = await buildSafetyDiagnosticsText()
      const saved = await saveBlobFileStreaming(
        new Blob([payload], { type: 'application/json' }),
        datedFileName('数据安全诊断', 'data-safety-diagnostics.json'),
        'application/json',
      )
      const info = saveResultMessage(saved)
      if (info.ok) toast.success(`诊断包已导出：${info.message}`)
      else toast.error(info.message)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导出失败')
    } finally {
      setBusy(null)
    }
  }

  const exportRoot = async () => {
    setBusy('导出词根缀源…')
    try {
      const text = await exportRootEtymologyBundleText()
      const saved = await saveBlobFileStreaming(
        new Blob([text], { type: 'application/json' }),
        datedFileName('词根缀源', 'root-etymology.json'),
        'application/json',
      )
      const info = saveResultMessage(saved)
      if (info.ok) toast.success(info.message)
      else toast.error(info.message)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导出失败')
    } finally {
      setBusy(null)
    }
  }

  const importRoot = async () => {
    try {
      const file = await pickTextFile('.json,.json.gz,.gz,application/json,application/gzip')
      if (!file) return
      setBusy('导入词根缀源…')
      const text = await readJsonFileMaybeGzip(file)
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        toast.error('JSON 解析失败')
        return
      }
      if (!isRootEtymologyBundle(parsed)) {
        toast.error('不是有效的词根缀源 bundle')
        return
      }
      // 根缀 bundle 只更新 words.rootEtymology（preserveManual，不删除其它数据），
      // 全量 preBackup 在 Web 端会因 27MB 导出长时间阻塞；这里不再做全量备份。
      const report = await importRootEtymologyBundle(parsed, { preserveManual: true })
      if (!report.ok) {
        toast.error(`导入失败：${report.issues[0]?.message ?? '校验失败'}`)
        return
      }
      toast.success(
        `词根缀源导入完成：更新 ${report.updated} / 跳过手改 ${report.skippedManual} / 缺词 ${report.skippedMissing} / 失败 ${report.failed.length}`,
      )
      try {
        window.dispatchEvent(new Event('momo:generated-seed-updated'))
      } catch {
        /* ignore */
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导入词根缀源失败')
    } finally {
      setBusy(null)
    }
  }

  const exportCore = async () => {
    setBusy('导出本义助记…')
    try {
      const blob = await exportCoreSenseMnemonicJson()
      const saved = await saveBlobFileStreaming(blob, coreSenseMnemonicFileName(), 'application/json')
      const info = saveResultMessage(saved)
      if (info.ok) toast.success(info.message)
      else toast.error(info.message)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导出本义助记失败')
    } finally {
      setBusy(null)
    }
  }

  const importCore = async () => {
    try {
      const file = await pickTextFile('.json,.json.gz,.gz,application/json,application/gzip')
      if (!file) return
      setBusy('导入本义助记…')
      const text = await readJsonFileMaybeGzip(file)
      const preview = await previewCoreSenseMnemonicImport(text)
      if (!preview.ok) {
        toast.error(preview.issues.find((item) => item.level === 'error')?.message ?? '本义助记文件无效')
        return
      }
      const report = await applyCoreSenseMnemonicImportParsed(preview)
      if (report.ok) toast.success('本义助记导入完成')
      else toast.error(report.issues.find((item) => item.level === 'error')?.message ?? '导入失败')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导入本义助记失败')
    } finally {
      setBusy(null)
    }
  }

  const exportDerivation = async () => {
    setBusy('导出引申图…')
    try {
      const bundle = await exportAllDerivationMaps()
      const saved = await saveBlobFileStreaming(
        new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }),
        datedFileName(`${BRAND.shortName}-引申图`, 'derivation-bundle.json'),
        'application/json',
      )
      const info = saveResultMessage(saved)
      if (info.ok) toast.success(`已导出 ${bundle.items?.length ?? 0} 条引申图`)
      else toast.error(info.message)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导出引申图失败')
    } finally {
      setBusy(null)
    }
  }

  const importDerivation = async () => {
    try {
      const file = await pickTextFile('.json,.json.gz,.gz,application/json,application/gzip')
      if (!file) return
      setBusy('导入引申图…')
      const text = await readJsonFileMaybeGzip(file)
      const parsed = parseDerivationBundle(text)
      if (!parsed.ok) {
        toast.error(`引申图文件无效：${parsed.errors[0] ?? '格式错误'}`)
        return
      }
      const result = await importDerivationBundle(text, { mode: 'merge' })
      toast.success(`导入引申图：成功 ${result.imported} / 跳过 ${result.skipped} / 失败 ${result.failed}`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导入引申图失败')
    } finally {
      setBusy(null)
    }
  }

  return (
    <PageShell title="导入与导出" backTo="/me">
      <div className="mm-caption" style={{ marginBottom: 8 }}>学习进度、完整备份与内容包导入导出。</div>
      <SectionBand title="学习进度" />
      <div className="mm-list">
        <SettingRow label="导出学习进度" hint="轻量包：学习状态 + 复习日志 + 设置（不含词库，体积小）" value={busy === '导出中…' ? '导出中…' : undefined} disabled={busy !== null} chevron onClick={() => void saveExport(false)} />
        <SettingRow label="完整备份（含引申图/内容包）" hint="体积大、较慢；含额外内容" value={busy === '完整备份…' ? '备份中…' : undefined} disabled={busy !== null} chevron onClick={() => void saveExport(true)} />
        <SettingRow
          label="导出数据库文件（.db）"
          hint="直接复制 SQLite 数据库：最快、体积最小；原始格式，跨大版本恢复需谨慎"
          value={busy === '导出数据库…' ? '导出中…' : undefined}
          disabled={busy !== null}
          chevron
          onClick={() => void exportSqliteDbFile()}
        />
        <SettingRow label="导入学习进度" hint="轻量/完整包；会先自动备份" value={busy === '导入中…' ? '导入中…' : undefined} disabled={busy !== null} chevron onClick={() => void importProgress()} />
        <SettingRow
          label="导入不常考标记包（覆盖）"
          hint="先用新版判定重算：包内出现的词先清空既有含义标记再写入（可纠正旧版误标）"
          value={busy?.startsWith('覆盖导入') ? busy : undefined}
          disabled={busy !== null && !busy.startsWith('覆盖导入')}
          chevron
          onClick={() => void importRareMarks('replace')}
        />
        <SettingRow
          label="导入不常考标记包"
          hint="离线生成好的「哪些含义不常考」结果；按词形在当前词库内匹配，合并写入"
          value={busy?.startsWith('合并导入') ? busy : undefined}
          disabled={busy !== null && !busy.startsWith('合并导入')}
          chevron
          onClick={() => void importRareMarks()}
        />
        <SettingRow
          label="导入考研频次包"
          hint="单词本身的「是否考研低频 + 高频程度 1-10」；按词形在当前词库匹配，不覆盖手工判定"
          value={busy?.startsWith('导入频次') ? busy : undefined}
          disabled={busy !== null}
          chevron
          onClick={() => void importExamFreq()}
        />
        <SettingRow label="导入并替换（含复习日志）" hint="完整替换本机学习状态/复习日志；会先自动备份；用于回滚旧备份" value={busy === '替换导入中…' ? '替换导入中…' : undefined} disabled={busy !== null} chevron onClick={() => void importProgressReplace()} />
      </div>
      <SectionBand title="自动备份" />
      <div className="mm-list">
        <SettingRow
          label="自动备份（每次启动）"
          hint="每次启动学习时自动备份；同日覆盖，保留最近 7 份"
          control={
            <Switch
              label="自动备份（每次启动）"
              checked={settings?.['data.autoBackupEnabled'] !== false}
              onChange={(checked) => {
                void import('../../data').then(({ updateSettings }) =>
                  updateSettings({ 'data.autoBackupEnabled': checked }),
                )
              }}
            />
          }
        />
        <SettingRow
          label="立即备份"
          hint="只备份学习进度 facts（states/plans/settings/logs），不含词库/内容包/引申图；内容请用完整导出"
          value={busy === '备份中…' ? '备份中…' : undefined}
          chevron
          onClick={() => {
            if (busy) return
            setBusy('备份中…')
            void import('../../app/utils/auto-backup-service')
              .then(({ startupAutoBackup }) => startupAutoBackup({ force: true }))
              .then((result) => {
                if ('mode' in result && result.mode === 'error') toast.error(result.error ?? '备份失败')
                else toast.success('自动备份完成')
              })
              .catch((error) => toast.error(error instanceof Error ? error.message : '备份失败'))
              .finally(() => setBusy(null))
          }}
        />
        <SettingRow label="导出备份到下载" hint="导出最近一份自动备份到 Download/DSH-Go" chevron onClick={exportLatestBackup} />
        <SettingRow label="从自动备份恢复" hint="恢复前会备份当前数据" value={busy === '恢复中…' ? '恢复中…' : undefined} chevron onClick={() => void restoreLatestBackup()} />
      </div>
      <SectionBand title="内容包" />
      <div className="mm-list">
        <SettingRow label="词库导入 / 导出" hint="新建、导入 JSON/CSV、导出词库" chevron onClick={() => navigate('/decks')} />
        <SettingRow label="导出词根缀源" hint="导出 bundle JSON" chevron onClick={() => void exportRoot()} />
        <SettingRow label="导入词根缀源" hint="选择 JSON，手改优先" value={busy === '导入词根缀源…' ? '导入中…' : undefined} disabled={busy !== null} chevron onClick={() => void importRoot()} />
        <SettingRow label="导出本义助记" hint="导出词/本义/助记 JSON" value={busy === '导出本义助记…' ? '导出中…' : undefined} disabled={busy !== null} chevron onClick={() => void exportCore()} />
        <SettingRow label="导入本义助记" hint="校验后合并导入" value={busy === '导入本义助记…' ? '导入中…' : undefined} disabled={busy !== null} chevron onClick={() => void importCore()} />
        <SettingRow label="导出全部引申图" hint="导出 derivation bundle" value={busy === '导出引申图…' ? '导出中…' : undefined} disabled={busy !== null} chevron onClick={() => void exportDerivation()} />
        <SettingRow label="导入引申图" hint="合并导入引申图" value={busy === '导入引申图…' ? '导入中…' : undefined} disabled={busy !== null} chevron onClick={() => void importDerivation()} />
      </div>
      <SectionBand title="诊断" />
      <div className="mm-list">
        <SettingRow label="导出安全诊断包" hint="JSON 保存到 Download/DSH-Go" value={busy === '导出诊断…' ? '导出中…' : undefined} chevron onClick={() => void exportDiagnostics()} />
        <SettingRow label="迁移与修复 / 调试" hint="SQLite 迁移、写源修复、自检" chevron onClick={() => navigate('/me/debug')} />
      </div>
    </PageShell>
  )
}
