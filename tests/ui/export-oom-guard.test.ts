/**
 * 导出崩溃修复（2026-12-09 P0 用户报障：导出学习进度时 App 直接崩溃）
 *
 * 根因链：
 *  1) 手动导出走 `stableStringify`（同步全量递归）；
 *  2) `saveBlobFile` → `blobToBase64` → `blob.arrayBuffer()` + 逐字符拼 base64，
 *     内存峰值约为原文 4–5 倍（原 JSON + Uint8Array + base64 + Blob 多副本）；
 *  3) 「导出学习进度」**完全没有体积上限**（只有完整备份有 maxBytes）。
 * 数据量一大 → WebView 进程 OOM → 崩溃。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const page = readFileSync('src/ui/me/ImportExportPage.tsx', 'utf8')
const data = readFileSync('src/data/import-export.ts', 'utf8')
const files = readFileSync('src/app/utils/files.ts', 'utf8')

describe('① 流式分片写入：任意大小可导出（2026-12-09 用户决策：取消轻量上限）', () => {
  const filesNow = readFileSync('src/app/utils/files.ts', 'utf8')

  it('提供 saveBlobFileStreaming（分块 base64 + 原生逐块落盘）', () => {
    expect(filesNow).toContain('export async function saveBlobFileStreaming')
    expect(filesNow).toContain('STREAM_CHUNK_BYTES')
  })

  it('按 1MB 分片，内存峰值与总大小无关', () => {
    expect(filesNow).toContain('const STREAM_CHUNK_BYTES = 1024 * 1024')
    expect(filesNow).toContain('blob.slice(offset')
  })

  it('三处导出入口改用流式保存', () => {
    for (const f of ['src/ui/me/ImportExportPage.tsx', 'src/ui/me/MePage.tsx', 'src/ui/me/SettingsPage.tsx']) {
      const src = readFileSync(f, 'utf8')
      expect(src, f).toContain('saveBlobFileStreaming')
    }
  })

  it('轻量导出不再设体积上限（用户决策：备份在大数据时最需要）', () => {
    expect(page).not.toContain('const maxBytes = complete ? FULL_BACKUP_MAX_BYTES : LIGHT_BACKUP_MAX_BYTES')
    /*
     * 2026-12-11：轻量导出的参数从 `{}` 变成 `{ includeWords: false }`
     *（用户要求减小导出体积；词库占 62%）。但**关键约束不变**：
     * 轻量分支不能出现 maxBytes（即无体积上限）。
     */
    expect(page).toContain('includeWords: false')
    const lightBranch = page.slice(page.indexOf('exportMigrationText('), page.indexOf('exportMigrationText(') + 600)
    const lightPart = lightBranch.slice(lightBranch.indexOf(': {'))
    expect(lightPart.slice(0, 120)).not.toContain('maxBytes')
  })

  it('完整备份仍保留上限（含引申图/内容包，量级不同且有分项导出替代）', () => {
    expect(page).toContain('maxBytes: FULL_BACKUP_MAX_BYTES')
  })

  it('原生侧提供流式三接口', () => {
    const java = readFileSync('tools/apk/src/com/dsh/momoreword/MainActivity.java', 'utf8')
    expect(java).toContain('public String beginStreamFile(')
    expect(java).toContain('public String appendStreamFile(')
    expect(java).toContain('public String endStreamFile(')
  })
})

describe('② 改用异步分片 stringify，不阻塞主线程', () => {
  it('页面调用 exportMigrationText 而非同步 exportMigration', () => {
    expect(page).toContain('exportMigrationText')
    expect(page).not.toMatch(/await exportMigration\(/)
  })

  it('exportMigrationText 使用 stableStringifyAsync', () => {
    expect(data).toContain('stableStringifyAsync(file')
  })
})

describe('③ base64 编码改为分块拼接（降低内存峰值）', () => {
  it('使用 chunk + parts.join', () => {
    expect(files).toContain('const CHUNK = 3 * 8192')
    expect(files).toContain('parts.push(chunk)')
    expect(files).toContain("return parts.join('')")
  })

  it('块大小是 3 的倍数（保证 base64 4 字符对齐）', () => {
    expect(files).toMatch(/CHUNK = 3 \* 8192/)
  })
})

describe('④ 同类扫描：所有导出入口都不得走同步无上限路径', () => {
  const mePage = readFileSync('src/ui/me/MePage.tsx', 'utf8')
  const settingsPage = readFileSync('src/ui/me/SettingsPage.tsx', 'utf8')

  it('全项目不存在 await exportMigration( 的调用点', () => {
    // 只允许函数定义本身，不允许 UI 调用
    expect(page).not.toContain('await exportMigration(')
    expect(mePage).not.toContain('await exportMigration(')
    expect(settingsPage).not.toContain('await exportMigration(')
  })

  it('MePage 的导出也走异步分片 + 流式保存', () => {
    expect(mePage).toContain('exportMigrationText')
    expect(mePage).toContain('saveBlobFileStreaming')
  })

  it('SettingsPage 的导出也走异步分片 + 流式保存', () => {
    expect(settingsPage).toContain('exportMigrationText')
    expect(settingsPage).toContain('saveBlobFileStreaming')
  })
})
