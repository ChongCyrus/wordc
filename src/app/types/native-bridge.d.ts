/**
 * APK 原生桥接（由 arch 的 WebView 壳注入；浏览器/PWA 下不存在）。
 *
 * 协议（task-32 定死）：
 *   window.MomoBridge.isNativeApp(): string  → 'momo-apk'
 *   window.MomoBridge.saveBase64File(fileName, mime, base64): string
 *     → 'ok:<绝对路径>' | 'err:<原因>'
 */
export {}

declare global {
  interface MomoBridgeApi {
    isNativeApp?: () => string
    saveBase64File?: (fileName: string, mime: string, base64: string) => string
    /** task-253 自动备份 */
    saveAutoBackup?: (fileName: string, base64: string) => string
    listAutoBackups?: () => string
    readAutoBackup?: (fileName: string) => string
    deleteAutoBackup?: (fileName: string) => string
    pruneAutoBackups?: (keep: number) => string
    getFlag?: (key: string) => string
    setFlag?: (key: string, value: string) => string
    getWebViewStorageInfo?: () => string
    appendDiagLog?: (text: string) => string
    saveDiagnosticFile?: (fileName: string, text: string) => string
    readDiagnosticFile?: () => string
    exportBackupToDownloads?: (fileName: string) => string
    selfTestAutoBackup?: () => string
    /**
     * 2026-12-09 流式分块写入（修导出 OOM）。
     * JS 侧分块调用，原生逐块落盘，内存恒定；替代一次性 saveBase64File。
     */
    beginStreamFile?: (fileName: string, mime: string) => string
    appendStreamFile?: (token: number, base64: string) => string
    endStreamFile?: (token: number, commit: boolean) => string
    /**
     * 2026-12-11：数据库文件直出（.db）。
     * 原生侧先 WAL checkpoint，再流式复制 momo.db 到「下载」。
     * → 'ok:<绝对路径>|wal:<剩余字节>|checkpoint:<结果>' | 'err:<原因>'
     */
    exportSqliteDb?: (fileName: string) => string
  }

  interface Window {
    MomoBridge?: MomoBridgeApi
  }
}
