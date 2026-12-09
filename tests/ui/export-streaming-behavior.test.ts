/**
 * 流式导出的**行为**测试（不只源码断言）
 * 用假的 MomoBridge 模拟原生侧，验证：
 *  - 分片数量与大小正确
 *  - 重组后字节完全一致（不损坏文件）
 *  - 中途失败会调 endStreamFile(commit=false) 清理
 *  - 非原生环境降级
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境用 Buffer 做 base64 参照
import { Buffer } from 'node:buffer'

// 假桥：把每个分片收集起来，模拟原生累加
function installFakeBridge(opts: { failAtChunk?: number } = {}) {
  const chunks: Uint8Array[] = []
  let token = 0
  let closed = false
  const calls = { begin: 0, append: 0, end: 0, commit: false as boolean }
  const bridge = {
    isNativeApp: () => 'momo-apk',
    beginStreamFile: (_name: string, _mime: string) => {
      calls.begin += 1
      token = 42
      chunks.length = 0
      closed = false
      return `ok:${token}`
    },
    appendStreamFile: (_t: number, base64: string) => {
      calls.append += 1
      if (opts.failAtChunk != null && calls.append === opts.failAtChunk) {
        return 'err:模拟写入失败'
      }
      const bin = Buffer.from(base64, 'base64')
      chunks.push(new Uint8Array(bin))
      return `ok:${chunks.reduce((n, c) => n + c.length, 0)}`
    },
    endStreamFile: (_t: number, commit: boolean) => {
      calls.end += 1
      calls.commit = commit
      closed = true
      return commit ? 'ok:/fake/path.json' : 'err:已取消'
    },
    saveBase64File: () => 'ok:/fake/legacy.json',
  }
  ;(globalThis as unknown as { window: unknown }).window = { MomoBridge: bridge }
  return { bridge, chunks, calls, isClosed: () => closed }
}

async function loadModule() {
  vi.resetModules()
  return import('../../src/app/utils/files')
}

describe('saveBlobFileStreaming 行为', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('大文件按 1MB 分片，重组后字节完全一致', async () => {
    const { chunks, calls } = installFakeBridge()
    const { saveBlobFileStreaming } = await loadModule()
    // 2.5MB 数据（跨 3 个分片）
    const size = Math.floor(2.5 * 1024 * 1024)
    const src = new Uint8Array(size)
    for (let i = 0; i < size; i++) src[i] = (i * 17 + 5) & 0xff
    const blob = new Blob([src])

    const result = await saveBlobFileStreaming(blob, 'x.json', 'application/json')
    expect(result.mode).toBe('native')
    expect(calls.begin).toBe(1)
    // 2.5MB / 1MB → 3 个分片
    expect(calls.append).toBe(3)
    expect(calls.end).toBe(1)
    expect(calls.commit).toBe(true)

    const rejoined = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let offset = 0
    for (const c of chunks) {
      rejoined.set(c, offset)
      offset += c.length
    }
    expect(rejoined.length).toBe(src.length)
    expect(Buffer.from(rejoined).equals(Buffer.from(src))).toBe(true)
  })

  it('分片大小不超过 1MB（内存恒定保证）', async () => {
    const { chunks } = installFakeBridge()
    const { saveBlobFileStreaming } = await loadModule()
    const blob = new Blob([new Uint8Array(3 * 1024 * 1024)])
    await saveBlobFileStreaming(blob, 'x.json', 'application/json')
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1024 * 1024)
  })

  it('中途失败：调 endStreamFile(commit=false) 清理，返回 error', async () => {
    const { calls } = installFakeBridge({ failAtChunk: 2 })
    const { saveBlobFileStreaming } = await loadModule()
    const blob = new Blob([new Uint8Array(3 * 1024 * 1024)])
    const result = await saveBlobFileStreaming(blob, 'x.json', 'application/json')
    expect(result.mode).toBe('error')
    expect(result.error).toContain('模拟写入失败')
    expect(calls.commit).toBe(false)
  })

  it('非原生环境降级到浏览器下载（不调用原生流式）', async () => {
    ;(globalThis as unknown as { window: unknown }).window = {}
    const { saveBlobFileStreaming } = await loadModule()
    const blob = new Blob([new Uint8Array(10)])
    const result = await saveBlobFileStreaming(blob, 'x.json', 'application/json')
    expect(result.mode).toBe('browser')
  })
})

describe('审计补充项', () => {
  it('导出期间有进度回调（避免大文件像卡死）', async () => {
    // 源码级：ImportExportPage 给 saveBlobFileStreaming 传了 onProgress
    // @ts-expect-error 项目未装 @types/node
    const { readFileSync } = await import('node:fs')
    const page = readFileSync('src/ui/me/ImportExportPage.tsx', 'utf8')
    expect(page).toContain('setBusy(`')
    expect(page).toMatch(/\(written, total\) => \{/)
  })

  it('原生侧在 onDestroy 回收未完成会话（防句柄泄漏）', async () => {
    // @ts-expect-error 项目未装 @types/node
    const { readFileSync } = await import('node:fs')
    const java = readFileSync('tools/apk/src/com/dsh/momoreword/MainActivity.java', 'utf8')
    expect(java).toContain('releaseAllStreams()')
    expect(java).toContain('void releaseStreams()')
    expect(java).toMatch(/onDestroy\(\)\s*\{\s*releaseAllStreams\(\)/)
  })
})
