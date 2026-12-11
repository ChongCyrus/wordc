import { useEffect, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { bootstrapM2ReadCache, cleanupOldPlans, ensureBuiltinDecks, ensureDefaultContentPacks, ensureDefaultGeneratedData, resumeIncompletePacks,
  seedContentFromAsset,
  readContentCounts,
  DEFAULT_PACKS_META_KEY,
  DEFAULT_PACKS_VERSION,
  applyContentKvToIdbCacheLight, getIdbFactCounts, ensureM4b0Schema, healTodayPlanAfterStartup, markStartupPhase, requestSourceRecovery, getLearningWriteSource, shouldReloadForSourceRecovery, recoverInterruptedWriteSource, ensureLegacyIdbMigratedToSqlite, createFactsPreBackup, ensureRootEtymologyPreinstall, getSettings, restoreSettingsWriteMode, setContentBackupStorage, runContentAutoBackup, scheduleStateCheckpoint, setSettingsCheckpointScheduler, setSqliteFactsCheckpointBridge, flushSqliteFactsCheckpointAuto, consumeInterruptedContentRestore, getContentWriteSource, isNativeContentSqliteRuntime, assertContentSchemaVersion, countIdbMutableContent } from '../../data'
// 0.19 H-3：内容 cache 自愈入口直接取自模块，避免改 data/index.ts（并行任务在同文件加导出）
import { healContentIdbCacheIfNeeded } from '../../data/content-cache-rebuild'
import { TAB_ITEMS, tabForPath } from '../routes'
import { registerNativeBack } from '../../ui/study/lib/native-back'
import { goToDesignParent } from '../design-back'
import { useToast } from '../toast'
import { createAutoBackupBridge, ensurePersistentStorage, restoreProgressCheckpointIfEmpty } from '../utils/auto-backup-service'
import { createContentBackupStorage } from '../utils/content-backup-storage'
import { isContentDowngradeError, CONTENT_DOWNGRADE_MESSAGE } from '../utils/content-errors'
import type { NavIcon } from '../routes'
import { AutoBackupStartupGate } from '../../ui/me/AutoBackupStartupGate'
import { GeneratedSeedIndicator } from '../../ui/components/GeneratedSeedIndicator'
import {
  BookIcon,
  ChartIcon,
  DecksIcon,
  HomeIcon,
  MeIcon,
} from '../../ui/components/icons'

function TabIcon({ icon }: { icon: NavIcon }) {
  switch (icon) {
    case 'home':
      return <HomeIcon className="tabbar-icon" />
    case 'decks':
      return <DecksIcon className="tabbar-icon" />
    case 'stats':
      return <ChartIcon className="tabbar-icon" />
    case 'me':
      return <MeIcon className="tabbar-icon" />
    default:
      return <BookIcon className="tabbar-icon" />
  }
}

/**
 * 全局骨架：内容区 + 底部 Tab 栏。
 * - 一级页面（首页/词库/统计/我的）显示 Tab；
 * - 学习页 / 词库详情 / 设置 / 关于 为沉浸式或二级页，不显示 Tab。
 * 安全区由各页面/TabBar 自行处理。
 */
export function AppShell() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  /*
   * 2026-12-08 用户报障：手机硬件返回键在多数页面会直接跳回「我的」首页，
   * 而不是回到进入前的页面。
   *
   * 根因：原生侧 MainActivity 的 handleBack 会调用 window.__mmHandleBack()，
   * 只有 StudyPage / DerivationPanel 注册了该 handler；其余页面没注册 →
   * 原生 fallbackBack() → webView.canGoBack() ? goBack() : super.onBackPressed()。
   * 而 HashRouter 下 navigate() 产生的历史与 WebView 的 canGoBack 不同步，
   * 于是表现为「直接回到我的」。
   *
   * 修复：在全局布局里统一注册 handler（细节见下方 parentPathOf 处注释）。
   * 更具体的页面（如学习页弹层）会覆盖此 handler，因为 registerNativeBack 是栈式。
   */
  // 2026-12-08：记住每个 tab 下最后停留的路径（供底部 tab 点击时恢复）
  useEffect(() => {
    const owner = tabForPath(pathname)
    if (!owner) return
    // 只在「不是该 tab 首屏」时才记，避免首屏覆盖掉更深的位置
    if (pathname === owner.path) return
    try {
      window.sessionStorage.setItem(`momo:tabLast:${owner.path}`, pathname)
    } catch {
      /* ignore */
    }
  }, [pathname])

  useEffect(() => {
    /*
     * 2026-12-08 用户澄清：应回到**设计上的父页面**，不是「时间上的上一页」。
     * 所以不再用 navigate(-1)（依赖 history 栈，会被 tab 切换/直接打开链接打乱），
     * 改由 design-back 按路由层级推导父级，显式跳转。
     * 返回 null = 已是根级（首页/各 tab 首屏）→ 交还系统（退出应用）。
     */
    const unregister = registerNativeBack(() => {
      // 统一走设计层级（与页内返回按钮、其它页面共用同一实现）
      return goToDesignParent(pathname, (to, opts) => navigate(to, opts))
    })
    return unregister
  }, [pathname, navigate])
  const toast = useToast()
  const isImmersive = pathname === '/study'
  const [contentRestoreInterrupted, setContentRestoreInterrupted] = useState(false)
  /**
   * 0.19 H-2：seed 被拦下的原因。
   * - null：未拦截
   * - { kind: 'user-content', counts }：IDB 仍有不可再生的用户内容
   * - { kind: 'probe-failed' }：探测失败，fail-closed 不 seed
   */
  const [contentSeedBlocked, setContentSeedBlocked] = useState<
    | null
    | { kind: 'user-content'; counts: { total: number; customDecks: number; customWords: number; userOverlays: number; packs: number; packItems: number; rejects: number } }
    | { kind: 'probe-failed' }
  >(null)
  /**
   * 0.19 H-3：内容 cache 自愈失败的原因（null = 正常/无需自愈）。
   * 自愈失败必须让用户可见：否则用户看到的是「词库在但词根/笔记/自定义词缺失」且无从判断。
   */
  const [contentCacheHealFailed, setContentCacheHealFailed] = useState<{ error: string; code?: string } | null>(null)
  /** 0.19 H-3：自愈进行中（用户此时看到的内容表可能只填充了一部分） */
  const [contentCacheHealing, setContentCacheHealing] = useState(false)

  // 首次启动种入内置词库（幂等、并发安全；失败时由各页面自身空态兜底）
  // 并清理 7 天前的旧今日计划（SPEC-v2 §6.4，幂等、失败不阻塞）
  // 最后自动导入内置内容包（task-87：公开版大纲 pack；幂等、离线失败下次重试，fire-and-forget 不阻塞首屏）
  useEffect(() => {
    const bridge = createAutoBackupBridge()
    setContentBackupStorage(createContentBackupStorage(bridge))
    let contentInterval: ReturnType<typeof setInterval> | null = null
    const contentStart = setTimeout(() => {
      void runContentAutoBackup().then((result) => {
        if (result.ok) return
        if (isContentDowngradeError(result.error)) toast.error(CONTENT_DOWNGRADE_MESSAGE)
      }).catch((error) => {
        if (isContentDowngradeError(error)) toast.error(CONTENT_DOWNGRADE_MESSAGE)
      })
      contentInterval = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return
        void runContentAutoBackup().then((result) => {
        if (result.ok) return
        if (isContentDowngradeError(result.error)) toast.error(CONTENT_DOWNGRADE_MESSAGE)
      }).catch((error) => {
        if (isContentDowngradeError(error)) toast.error(CONTENT_DOWNGRADE_MESSAGE)
      })
      }, 30 * 60 * 1000)
    }, 7_000)
    setSettingsCheckpointScheduler(() => scheduleStateCheckpoint(bridge))
    setSqliteFactsCheckpointBridge(bridge)
    const flush = () => {
      void flushSqliteFactsCheckpointAuto()
    }
    window.addEventListener('pagehide', flush)
    return () => {
      clearTimeout(contentStart)
      if (contentInterval) clearInterval(contentInterval)
      window.removeEventListener('pagehide', flush)
      setSettingsCheckpointScheduler(null)
      setSqliteFactsCheckpointBridge(null)
    }
  }, [])

  // 0.16：启动对账——SQLite facts 非空但写源 readonly/IDB cache 空时，强制以 SQLite 重建并刷新
  useEffect(() => {
    let cancelled = false
    const before: 'idb' | 'sqlite' | 'readonly' = getLearningWriteSource()
    const RELOAD_ONCE_KEY = 'momo:sourceRecoveryReloaded'
    void requestSourceRecovery('startup-reload-check').then((after: 'idb' | 'sqlite' | 'readonly') => {
      if (cancelled) return
      const already = (() => { try { return sessionStorage.getItem(RELOAD_ONCE_KEY) === '1' } catch { return true } })()
      if (!shouldReloadForSourceRecovery(before, after, already)) return
      try { sessionStorage.setItem(RELOAD_ONCE_KEY, '1') } catch { return }
      window.location.reload()
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [])

  // P1-4：内容恢复被 kill 后首次启动只做引导，不从半替换 kv 自动重建
  useEffect(() => {
    void consumeInterruptedContentRestore()
      .then((result) => setContentRestoreInterrupted(result.interrupted))
      .catch(() => undefined)
  }, [])

  // 0.19 H-3（审计C 高危）：覆盖安装 / WebView 回收 IDB 后，content_kv 非空但 IDB 内容表空/落后 → 自愈。
  // - 独立 effect，不动上面的 seed 门禁（task-341 负责）；
  // - 不阻塞首屏：延迟到启动链基本跑完（内含 counts/新鲜度检查，fresh 时只读一次 counts 就跳过）；
  // - 与 seed 路径的轻量 apply 幂等（同一批 content_kv 行，写同样的值）；
  // - 自愈失败：写 meta diag + localStorage + 顶部提示，用户可见可重试（下次启动会再试）。
  useEffect(() => {
    let cancelled = false
    let healingIndicator: ReturnType<typeof setTimeout> | null = null
    const timer = setTimeout(() => {
      // 自愈是分页 apply：期间 IDB 内容表只填了一部分，UI 可能看到不完整的词库。
      // 「修复中」提示延迟 1.2s 才显示：新鲜时自愈是秒回（只读几次 counts），不应该闪一下横幅；
      // 真在修（IDB 内容表为空的覆盖安装）才让用户知道这是暂时状态，不是词丢了。
      healingIndicator = setTimeout(() => { if (!cancelled) setContentCacheHealing(true) }, 1_200)
      void healContentIdbCacheIfNeeded()
        .then((result) => {
          if (healingIndicator) clearTimeout(healingIndicator)
          if (cancelled) return
          setContentCacheHealing(false)
          if (result.ok) return
          setContentCacheHealFailed({ error: result.error ?? '内容缓存自愈失败', ...(result.code ? { code: result.code } : {}) })
          try {
            window.localStorage.setItem(
              'momo:content-cache-heal-diag',
              JSON.stringify({ at: Date.now(), ...result }),
            )
          } catch { /* ignore */ }
        })
        .catch((error: unknown) => {
          if (healingIndicator) clearTimeout(healingIndicator)
          if (cancelled) return
          setContentCacheHealing(false)
          const message = error instanceof Error ? error.message : String(error)
          setContentCacheHealFailed({ error: message })
          try {
            window.localStorage.setItem('momo:content-cache-heal-diag', JSON.stringify({ at: Date.now(), error: message }))
          } catch { /* ignore */ }
        })
    }, 6_000)
    return () => {
      cancelled = true
      if (healingIndicator) clearTimeout(healingIndicator)
      setContentCacheHealing(false)
      clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    markStartupPhase('effect')
    // 0.11.0 启动性能打点（data/startup-timing，随诊断包导出）
    // 0.11.0 M4b-0：先完成 SQLite schema 升级/门禁，再 bootstrap 读缓存；串行避免 onUpgrade 锁竞争。
    const startupSqlite = (async () => {
      try {
        const expectedCounts = await getIdbFactCounts()
        await ensureM4b0Schema({ expectedCounts })
        markStartupPhase('m4b0')
      } catch (error) {
        try {
          window.localStorage.setItem(
            'momo:m4b0-schema-diag',
            JSON.stringify({ at: Date.now(), error: error instanceof Error ? error.message : String(error) }),
          )
        } catch {
          /* ignore */
        }
      }
      const upgrade = await ensureLegacyIdbMigratedToSqlite({ preBackup: async () => { const r = await createFactsPreBackup(createAutoBackupBridge()); return { ok: r.ok, ...(r.error ? { error: r.error } : {}) } } }).catch((error: unknown) => ({ mode: 'failed' as const, error: error instanceof Error ? error.message : String(error) }))
      if (upgrade.mode === 'failed') {
        try { window.localStorage.setItem('momo:legacy-upgrade-diag', JSON.stringify({ at: Date.now(), ...upgrade })) } catch { /* ignore */ }
      }
      await bootstrapM2ReadCache().catch((error) => {
        try {
          window.localStorage.setItem(
            'momo:m2-bootstrap-diag',
            JSON.stringify({ at: Date.now(), error: error instanceof Error ? error.message : String(error) }),
          )
        } catch {
          /* ignore */
        }
      })
      // M4b-1：恢复持久化 settings 写源（失败自动回 IDB 并写 diag）
      // M4b-1：写源恢复与 plan 自愈不阻塞首屏/点击，后台执行
      void restoreSettingsWriteMode().catch(() => undefined)
      void requestSourceRecovery('startup-sqlite')
        .then(() => recoverInterruptedWriteSource())
        .catch(() => undefined)
      void healTodayPlanAfterStartup().catch(() => undefined)
      markStartupPhase('sqlite-background')
    })()
    /*
     * boot-diag 落盘调度：合并多次阶段写入为一次，避免每次启动产生 20+ 个文件。
     * 只在**首次**真正落盘时覆盖同名文件（saveBlobFile 内部会重名加序号，
     * 所以这里固定文件名 + 只写一次 = 每次启动最多 1 个文件）。
     */
    /*
     * 2026-12-11 用户再报：改完后仍然每启动产生 3 个左右 boot-diag 文件
     *（调度器 1 个 + dumpBootDiag 的 seed-done / packs-start 各 1 个），
     * 且 saveBlobFile 每次经 MediaStore 新建记录、重名自动加 (N)，越积越多。
     *
     * 结论：启动诊断属于**排障期临时手段**，日常运行不该产生任何文件。
     * 现在默认**关闭**，只在调试页手动开启（localStorage: mm.bootDiag = '1'）后才写。
     */
    const bootDiagOn = () => {
      try {
        return localStorage.getItem('mm.bootDiag') === '1'
      } catch {
        return false
      }
    }
    let bootDiagTimer: ReturnType<typeof setTimeout> | null = null
    let bootDiagFlushed = false
    const scheduleBootDiagFlush = (name: string, snapshot: unknown[]) => {
      if (!bootDiagOn()) return
      if (bootDiagFlushed) return
      if (bootDiagTimer) clearTimeout(bootDiagTimer)
      bootDiagTimer = setTimeout(() => {
        bootDiagTimer = null
        if (bootDiagFlushed) return
        bootDiagFlushed = true
        void (async () => {
          try {
            const { saveBlobFile } = await import('../utils/files')
            let version: string | null = null
            try {
              version = localStorage.getItem('mm.appVersion')
            } catch {
              /* ignore */
            }
            const payload = { at: Date.now(), name, version, stages: snapshot }
            await saveBlobFile(
              new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
              'boot-diag.json',
              'application/json',
            )
          } catch {
            /* ignore */
          }
        })()
      }, 2000)
    }

    // 首屏先可交互：重活与 SQLite 升级解耦，延迟到后台执行
    const bootStage = (name: string, extra?: unknown) => {
      let snapshot: unknown[] = []
      try {
        const key = 'momo:boot-stages'
        const prev = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[]
        prev.push({ t: Math.round(performance.now()), name, extra })
        snapshot = prev.slice(-40)
        localStorage.setItem(key, JSON.stringify(snapshot))
      } catch { /* ignore */ }
      /*
       * 2026-12-09 修复「应用导出目录下堆积大量 boot-diag 垃圾文件」：
       *
       * 原实现**每个启动阶段都写一次文件**（每次启动 20+ 次），
       * 而 saveBlobFile 走 MediaStore 每次都会 `insert` 一条新记录
       *（重名时自动加 (1)(2)(3)…），于是每启动一次就多 20 多个文件。
       * 又因为 MediaStore 的 is_pending 事务在某些机型上没被正确提交，
       * 文件名残留 `.pending-<时间戳>-boot-diag.json`。
       *
       * 现在：阶段只累积在 localStorage/in-memory，
       * 落盘**合并为一次**（防抖 2 秒，且每次启动最多写一次），
       * 不再为每个阶段建文件。
       */
      scheduleBootDiagFlush(name, snapshot)
    }
    // 0.17.6：把启动诊断写到 Download/DSH-Go/boot-diag.json，便于无前台时排查
    const dumpBootDiag = async (tag: string) => {
      if (!bootDiagOn()) return
      try {
        const { saveBlobFile } = await import('../utils/files')
        const counts = await readContentCounts().catch(() => null)
        const payload = {
          at: Date.now(),
          tag,
          version: (() => { try { return localStorage.getItem('mm.appVersion') } catch { return null } })(),
          stages: (() => { try { return JSON.parse(localStorage.getItem('momo:boot-stages') ?? '[]') } catch { return [] } })(),
          content: counts ? { total: counts.total, deleted: counts.deleted, revision: counts.revision } : null,
        }
        await saveBlobFile(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), 'boot-diag.json', 'application/json')
      } catch { /* 诊断写入失败不影响启动 */ }
    }
    bootStage('chain-start')
    void startupSqlite
    let seededFromAsset = false
    setTimeout(() => {
      void ensurePersistentStorage()
      .catch((error) => {
        try {
          window.localStorage.setItem(
            'momo:persist-diag',
            JSON.stringify({ at: Date.now(), error: error instanceof Error ? error.message : String(error) }),
          )
        } catch {
          /* 记录失败不影响启动 */
        }
      })
      .then(() => { markStartupPhase('persist'); bootStage('persist'); return ensureBuiltinDecks() })
      .then(() => {
        markStartupPhase('decks')
        bootStage('decks-done')
      })
      .then(async () => {
        const restored = await restoreProgressCheckpointIfEmpty().catch((error: unknown) => ({
          state: 'failed' as const,
          error: error instanceof Error ? error.message : String(error),
        }))
        if (restored?.state === 'restored' && (restored.restored?.states ?? 0) > 0) {
          toast.success(`已从本地检查点恢复 ${restored.restored?.states ?? 0} 条学习状态`)
        } else if (restored?.state === 'failed') {
          toast.error('检查点恢复失败，可到我的→数据重试')
        }
        markStartupPhase('checkpoint')
        bootStage('checkpoint-done')
        // 0.16.7：plan 清理绝不能阻断预装链；超时/异常都吞掉并记诊断
        bootStage('cleanup-start')
        try {
          await Promise.race([
            cleanupOldPlans({ keepDays: 7 }),
            new Promise((resolve) => setTimeout(resolve, 8_000)),
          ])
          bootStage('cleanup-done')
        } catch (error) {
          bootStage('cleanup-error', error instanceof Error ? error.message : String(error))
          try {
            window.localStorage.setItem('momo:cleanup-plans-diag', JSON.stringify({ at: Date.now(), error: error instanceof Error ? error.message : String(error) }))
          } catch { /* ignore */ }
        }
      })
      // 0.7.5：rootEtymology 预装只调一次（单飞），且不依赖内容包/autoSeed；
      // 失败写入 meta 供下次重试，后台执行不阻塞首屏。
      .then(async () => {
        // 0.17：内容空库 + 原生 APK → 先用内置 seed 库一次性灌入（1~3 秒），成功则跳过三条预装链
        seededFromAsset = false
        bootStage('seed-block-start')
        try {
          bootStage('seed-counts-start')
          // 0.17：seed 前必须等 schema 升级/门禁链结束（原 v15 是在 ensureM4b0Schema 之后才跑的，
          // 这里显式 await 以保持同样的时序保证，避免首启在 schema 未就绪时误判空库/误灌 seed）
          await startupSqlite
          const counts = await readContentCounts().catch(() => null)
          const liveContent = counts ? Math.max(0, counts.total - counts.deleted) : -1
          bootStage('seed-counts-done', { liveContent })
          // 0.17：内容来源是 APK 内置 seed 库（v15 迁移已删除），原生运行时 + 空库即可直接 seed。
          // 保留原 v15 路径的 schema v3 门禁（不放松数据安全）：schema 不符时绝不灌 seed。
          const schemaOk = liveContent === 0 && isNativeContentSqliteRuntime()
            ? await assertContentSchemaVersion().then((result) => result.ok).catch(() => false)
            : false
          bootStage('seed-schema-check', { schemaOk })
          // 0.19 H-2（审计A）：恢复被删 v15 的 `E_V15_LEGACY_KV_EMPTY` 守卫。
          // 只看 content_kv 是否为空是不够的：若 kv 空但 IDB 仍有用户自定义 deck/词/笔记，
          // 直接 seed + 后续 cache 重建会把这些 IDB-only 内容**永久删除**（备份也救不回）。
          // 探测失败按 fail-closed 处理：不 seed，宁可不灌内容也不误删用户数据。
          let idbMutable: Awaited<ReturnType<typeof countIdbMutableContent>> | null = null
          let idbProbeFailed = false
          if (liveContent === 0 && isNativeContentSqliteRuntime() && schemaOk) {
            try {
              idbMutable = await countIdbMutableContent()
            } catch (error) {
              idbProbeFailed = true
              bootStage('seed-idb-probe-error', error instanceof Error ? error.message : String(error))
            }
          }
          const idbHasUserContent = idbMutable != null && idbMutable.total > 0
          bootStage('seed-idb-check', {
            idbProbeFailed,
            ...(idbMutable ? { idbMutable } : {}),
          })
          if (idbHasUserContent && idbMutable) {
            // 拒绝 seed：写诊断 + 设置用户可见提示（引导走备份恢复，而不是静默丢内容）
            setContentSeedBlocked({ kind: 'user-content', counts: idbMutable })
            try {
              window.localStorage.setItem(
                'momo:seed-blocked-diag',
                JSON.stringify({ at: Date.now(), reason: 'idb-has-mutable-content', liveContent, idbMutable }),
              )
            } catch { /* ignore */ }
            bootStage('seed-blocked-idb-content', idbMutable)
          } else if (idbProbeFailed) {
            // 探测失败：fail-closed 不 seed（避免把「读不到」误当「空库」）
            setContentSeedBlocked({ kind: 'probe-failed' })
            try {
              window.localStorage.setItem(
                'momo:seed-blocked-diag',
                JSON.stringify({ at: Date.now(), reason: 'idb-probe-failed', liveContent }),
              )
            } catch { /* ignore */ }
            bootStage('seed-blocked-probe-failed')
          }
          if (liveContent === 0 && isNativeContentSqliteRuntime() && schemaOk && !idbHasUserContent && !idbProbeFailed) {
            bootStage('seed-call-start')
            const seeded = await seedContentFromAsset()
            bootStage('seed-result', seeded)
            await dumpBootDiag('seed-done')
            seededFromAsset = seeded.ok && seeded.contentRows > 0
            if (seededFromAsset) {
              // 标记默认包已就绪，避免下次启动再走语义包导入
              try {
                const { getDb } = await import('../../data/db')
                await getDb().meta.put({ key: DEFAULT_PACKS_META_KEY, value: { version: DEFAULT_PACKS_VERSION, at: Date.now(), seeded: 'asset' }, updatedAt: Date.now() })
              } catch { /* ignore */ }
              // seed 直接写 SQLite，必须重建 IDB cache 才能让 Dexie 读路径看到内容
              try {
                // seed 直写 SQLite content_kv → 必须重建「内容 cache」（不是事实 cache）
                const rebuilt = await applyContentKvToIdbCacheLight()
                bootStage('content-cache-rebuild', rebuilt)
              } catch (error) {
                bootStage('content-cache-rebuild-error', error instanceof Error ? error.message : String(error))
              }
            }
            try {
              window.localStorage.setItem('momo:seed-diag', JSON.stringify({ at: Date.now(), ...seeded }))
            } catch { /* ignore */ }
          }
        } catch (error) { bootStage('seed-error', error instanceof Error ? error.message : String(error)) }
        if (seededFromAsset) return
        const runRootPreinstall = () => {
          setTimeout(() => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
            // 0.17：原生内容事实源固定 sqlite（v15 迁移已删除），不再需要迁移完成守卫
            void getContentWriteSource()
              .then((source) => {
                if (source === 'sqlite') void ensureRootEtymologyPreinstall({ nativeOnly: true }).catch(() => undefined)
              })
              .catch(() => undefined)
          }, 3000)
        }
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
          document.addEventListener('visibilitychange', runRootPreinstall, { once: true })
        } else {
          runRootPreinstall()
        }
      })
      // task-270：私版预生成数据必须在内容包 apply 之后导入（本义匹配依赖 effective coreSenses）
      .then(async () => {
        // 0.11.0 启动性能：内容包 apply 是重活，首帧后延迟，避免冷启动阻塞点击。
        await new Promise((resolve) => setTimeout(resolve, 3000))
        if ((await getContentWriteSource()) !== 'sqlite') return
        markStartupPhase('packs-start')
        bootStage('packs-start', { seededFromAsset })
        await dumpBootDiag('packs-start')
        // 0.16.3：首启先导语义包（本义/词根依赖），大体积例句包推迟到预生成数据之后再后台补。
        const DEFERRED_PACK_IDS = ['dagang-examples-phrases-full']
        if (seededFromAsset) {
          // 0.17：内容已由 seed 就绪 → 只后台补例句包，跳过语义包/迁移/预生成数据
          markStartupPhase('packs')
          markStartupPhase('startup-done')
          setTimeout(() => {
            void ensureDefaultContentPacks({ force: true, onlyIds: DEFERRED_PACK_IDS }).catch(() => undefined)
          }, 20_000)
          return
        }
        const packs = await ensureDefaultContentPacks({ deferIds: DEFERRED_PACK_IDS })
        markStartupPhase('packs')
        // 0.16.5：断点续传——上次导入被冻结/杀进程打断时，继续把未应用条目跑完（幂等，不阻塞首屏）
        void resumeIncompletePacks().catch(() => undefined)
        markStartupPhase('startup-done')
        if (!packs.ok) return
        // 0.3.92：默认不自动预装（data.generatedAutoSeed=false）；手动按钮走 forceImportDefaultGeneratedData
        const settings = await getSettings()
        if (settings['data.generatedAutoSeed'] !== true) return
        // 0.16.3：预生成数据启动后，后台补导被推迟的例句包（不阻塞本义/引申图就绪）。
        // 每次启动重试，完成一次后记 localStorage，避免重复全量 reapply。
        const DEFERRED_DONE_KEY = 'momo:deferredPacks:examples:v1'
        const runDeferredPacks = () => {
          try {
            if (localStorage.getItem(DEFERRED_DONE_KEY) === '1') return
          } catch {
            /* localStorage 不可用则照常尝试 */
          }
          void ensureDefaultContentPacks({ force: true, onlyIds: DEFERRED_PACK_IDS })
            .then((result) => {
              if (result.ok) {
                try {
                  localStorage.setItem(DEFERRED_DONE_KEY, '1')
                } catch {
                  /* ignore */
                }
              }
            })
            .catch(() => undefined)
        }
        setTimeout(() => {
          if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
            document.addEventListener('visibilitychange', function onVisible() {
              if (document.visibilityState !== 'visible') return
              document.removeEventListener('visibilitychange', onVisible)
              runDeferredPacks()
            })
            return
          }
          runDeferredPacks()
        }, 20_000)
        // 首帧后延迟 2.5s 且页面可见才导入预生成数据，避免阻塞路由/点击
        const run = () => {
          setTimeout(() => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
            void ensureDefaultGeneratedData({ autoMode: true })
          }, 2500)
        }
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
          document.addEventListener('visibilitychange', run, { once: true })
        } else {
          run()
        }
      })
      .catch(() => undefined)
    }, 150)
  }, [])
  const activeTab = tabForPath(pathname)
  const showTabBar = activeTab != null && !isImmersive

  return (
    <div className="app-shell">
      {contentSeedBlocked ? (
        <div role="alert" style={{ position: 'sticky', top: 0, zIndex: 9999, background: '#7a4b00', color: '#fff', padding: '10px 14px', fontSize: 13, lineHeight: 1.5 }}>
          {contentSeedBlocked.kind === 'user-content' ? (
            <>
              检测到本机仍有 {contentSeedBlocked.counts.total} 条未同步到 SQLite 的自定义内容（词库 {contentSeedBlocked.counts.customDecks}、自定义词 {contentSeedBlocked.counts.customWords}、笔记/助记 {contentSeedBlocked.counts.userOverlays}
              {contentSeedBlocked.counts.packs + contentSeedBlocked.counts.packItems > 0 ? `、内容包 ${contentSeedBlocked.counts.packs + contentSeedBlocked.counts.packItems}` : ''}
              {contentSeedBlocked.counts.rejects > 0 ? `、拒绝记录 ${contentSeedBlocked.counts.rejects}` : ''}）。
              为避免覆盖丢失，本次未导入内置内容。请先到 <Link to="/me" style={{ color: '#fff', textDecoration: 'underline' }}>我的 → 数据</Link> 备份或恢复数据后再继续。
            </>
          ) : (
            <>
              无法确认本机是否还有自定义内容，为避免误覆盖，本次未导入内置内容。请到{' '}
              <Link to="/me" style={{ color: '#fff', textDecoration: 'underline' }}>我的 → 数据</Link> 检查或恢复数据后重启应用。
            </>
          )}
        </div>
      ) : null}
      {contentCacheHealing && !contentCacheHealFailed ? (
        <div role="status" style={{ position: 'sticky', top: 0, zIndex: 9999, background: '#2f5d7a', color: '#fff', padding: '10px 14px', fontSize: 13, lineHeight: 1.5 }}>
          正在修复本机内容缓存（词库/词根/笔记）… 修复期间部分内容可能暂时显示不全，请稍等，不要退出应用。已完成会自动消失。
        </div>
      ) : null}
      {contentCacheHealFailed ? (
        <div role="alert" style={{ position: 'sticky', top: 0, zIndex: 9999, background: '#8a2b2b', color: '#fff', padding: '10px 14px', fontSize: 13, lineHeight: 1.5 }}>
          本机内容缓存不完整（词根/笔记/自定义词可能显示不出来），自动修复未成功：{contentCacheHealFailed.error.slice(0, 120)}。
          请到 <Link to="/me/debug" style={{ color: '#fff', textDecoration: 'underline' }}>我的 → 调试</Link> 点「重建内容缓存」后重启应用。
        </div>
      ) : null}
      {contentRestoreInterrupted ? (
        <div role="alert" style={{ position: 'sticky', top: 0, zIndex: 9999, background: '#8a2b2b', color: '#fff', padding: '10px 14px', fontSize: 13 }}>
          上次内容恢复被中断，内容可能不完整。请先到 <Link to="/me" style={{ color: '#fff', textDecoration: 'underline' }}>我的 → 数据</Link> 恢复备份，再继续编辑。
        </div>
      ) : null}
      <main className={`app-main${isImmersive ? ' app-main--immersive' : ''}`} id="main">
        <Outlet />
      </main>
      {showTabBar ? <TabBar pathname={pathname} /> : null}
      <AutoBackupStartupGate />
      <GeneratedSeedIndicator />
    </div>
  )
}

export function TabBar({ pathname }: { pathname: string }) {
  const active = tabForPath(pathname)

  return (
    <nav className="tabbar" aria-label="主导航">
      {TAB_ITEMS.map((item) => {
        const isActive = active?.path === item.path
        /*
         * 2026-12-08 用户报障：在高级筛选页切到「我的」再点「词库」，
         * 会回到 /decks 初始页而不是筛选页。
         * 原因：tab 链接硬编码 to={item.path}，直接跳一级页，丢失当前位置。
         *
         * 修复：记住每个 tab 下最后停留的路径（sessionStorage），
         * 点 tab 时若该 tab 下曾有更深路径则回到它。
         * 只记「归属该 tab」的路径，避免跨 tab 串味。
         */
        const remembered = (() => {
          try {
            const raw = window.sessionStorage.getItem(`momo:tabLast:${item.path}`)
            if (!raw) return undefined
            return tabForPath(raw)?.path === item.path ? raw : undefined
          } catch {
            return undefined
          }
        })()
        return (
          <Link
            key={item.path}
            to={remembered ?? item.path}
            className={`tabbar-item${isActive ? ' is-active' : ''}`}
            aria-current={isActive ? 'page' : undefined}
          >
            <TabIcon icon={item.icon} />
            <span className="tabbar-label">{item.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}
