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

describe('① 学习进度导出必须有体积上限', () => {
  it('定义 LIGHT_BACKUP_MAX_BYTES', () => {
    expect(data).toContain('export const LIGHT_BACKUP_MAX_BYTES')
  })

  it('轻量导出也传 maxBytes（此前为 undefined，无保护）', () => {
    expect(page).toContain('const maxBytes = complete ? FULL_BACKUP_MAX_BYTES : LIGHT_BACKUP_MAX_BYTES')
    // 反向断言：不能出现「轻量路径不传 maxBytes」的旧写法
    expect(page).not.toContain(': undefined,\n      )')
  })

  it('超限走 MigrationTooLargeError（提示而非崩溃）', () => {
    expect(data).toContain('export class MigrationTooLargeError')
    expect(data).toContain('超过安全上限')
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

  it('MePage 的导出（含完整备份）也走异步分片 + 上限', () => {
    expect(mePage).toContain('exportMigrationText')
    expect(mePage).toContain('LIGHT_BACKUP_MAX_BYTES')
  })

  it('SettingsPage 的导出也加上限', () => {
    expect(settingsPage).toContain("exportMigrationText({ maxBytes: LIGHT_BACKUP_MAX_BYTES })")
  })
})
