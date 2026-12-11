/**
 * 导出格式（2026-12-11 用户需求「全都支持」）：
 *  ① JSON + gzip：42MB → 约 7MB
 *  ② JSON + gzip + 不含词库（轻量）：→ 约 1.7MB
 *  ③ 数据库文件直出（.db）：原生 checkpoint + 复制，不经过 base64
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node
import { readFileSync } from 'node:fs'
import { gzipBlob, gunzipBlobToText, isGzipBlob, readJsonFileMaybeGzip, supportsGzip } from '../../src/app/utils/compress'

const page = readFileSync('src/ui/me/ImportExportPage.tsx', 'utf8')
const mePage = readFileSync('src/ui/me/MePage.tsx', 'utf8')
const java = readFileSync('tools/apk/src/com/dsh/momoreword/MainActivity.java', 'utf8')
const dts = readFileSync('src/app/types/native-bridge.d.ts', 'utf8')

describe('gzip 工具（真实压缩/解压）', () => {
  it('round-trip：压缩后能还原原文', async () => {
    const text = JSON.stringify({ hello: '世界', list: Array.from({ length: 200 }, (_, i) => i) })
    const gz = await gzipBlob(new Blob([text]))
    expect(gz.size).toBeLessThan(text.length)
    expect(await gunzipBlobToText(gz)).toBe(text)
  })

  it('魔数识别：gzip 文件能被认出，明文不会误判', async () => {
    const gz = await gzipBlob(new Blob(['{"a":1}']))
    expect(await isGzipBlob(gz)).toBe(true)
    expect(await isGzipBlob(new Blob(['{"a":1}']))).toBe(false)
  })

  it('readJsonFileMaybeGzip 同时兼容旧明文包与新压缩包', async () => {
    const text = '{"format":"momo-migration"}'
    expect(await readJsonFileMaybeGzip(new Blob([text]))).toBe(text)
    expect(await readJsonFileMaybeGzip(await gzipBlob(new Blob([text])))).toBe(text)
  })

  it('当前环境支持压缩流（否则会降级为明文，功能仍可用）', () => {
    expect(supportsGzip()).toBe(true)
  })
})

describe('两个导出入口都走 gzip + 轻量不含词库', () => {
  for (const [name, src] of [['ImportExportPage', page], ['MePage', mePage]] as const) {
    it(`${name}：轻量导出传 includeWords:false`, () => {
      expect(src).toContain('includeWords: false')
    })
    it(`${name}：写盘前 gzip，文件名 .json.gz`, () => {
      expect(src).toContain('gzipBlob(')
      expect(src).toContain("'migration.json.gz'")
    })
  }
})

describe('.db 直出', () => {
  it('原生提供 exportSqliteDb，且先做 WAL checkpoint', () => {
    expect(java).toContain('public String exportSqliteDb(String fileName)')
    expect(java).toContain('PRAGMA wal_checkpoint(TRUNCATE)')
    expect(java).toContain('"momo.db"')
  })

  it('导出走流式复制，不经过 base64（避免 OOM）', () => {
    const i = java.indexOf('public String exportSqliteDb')
    const body = java.slice(i, i + 1800)
    expect(body).toContain('FileInputStream')
    expect(body).toContain('saveStreamViaMediaStore')
    expect(body).not.toContain('Base64')
  })

  it('WAL 未清空时回报剩余字节，UI 会警告', () => {
    expect(java).toContain('"|wal:"')
    expect(page).toContain('WAL 仍有')
  })

  it('桥类型与 UI 入口都在', () => {
    expect(dts).toContain('exportSqliteDb?')
    expect(page).toContain('导出数据库文件（.db）')
  })
})
