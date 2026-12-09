/**
 * 并发真正生效（2026-12-09 用户反馈「并发 8 和并发 1 感觉一样」）
 *
 * 根因：runner 的 worker 每处理完一块，对**每个词**分别读写整条 job 记录；
 * SQLite 模式下每次都是原生桥往返，且 results 越长越慢，
 * 8 个 worker 并发写同一记录互相排队 → 并发收益被抵消。
 * 修复：批量写（一次读、一次写）+ 暂停检查降频。
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const runner = readFileSync('src/data/ai/generation-runner.ts', 'utf8')
const jobs = readFileSync('src/data/generation-jobs.ts', 'utf8')

describe('批量写替代逐条写', () => {
  it('新增 appendGenerationJobBatch（一次读、一次写）', () => {
    expect(jobs).toContain('export async function appendGenerationJobBatch')
  })

  it('runner 使用批量入口', () => {
    expect(runner).toContain('appendGenerationJobBatch(')
  })

  it('runner 不再对每个词单独 appendGenerationJobResult', () => {
    // 允许 import 残留但循环内不得调用
    expect(runner).not.toContain('await appendGenerationJobResult(job.id, {')
  })

  it('热路径不再逐词写失败（只剩「未知生成类型」的冷分支）', () => {
    // 允许：未知类型的兜底（每类最多调用一次，不在并发热路径）
    const calls = runner.match(/await appendGenerationJobFailed\(job\.id, \{/g) ?? []
    expect(calls.length).toBe(1)
    expect(runner).toContain('未知生成类型')
  })

  it('批量函数合并 results/failed 且做长度上限', () => {
    expect(jobs).toContain('nextResults.slice(-5000)')
    expect(jobs).toContain('nextFailed.slice(-2000)')
  })
})

describe('暂停状态检查降频（减少并发下的 DB 读排队）', () => {
  it('引入 PAUSE_POLL_EVERY 抽样', () => {
    expect(runner).toContain('PAUSE_POLL_EVERY')
    expect(runner).toContain('pollTick')
  })

  it('仍然保留暂停检测语义', () => {
    expect(runner).toContain("if (current === 'paused')")
  })
})

describe('并发参数传递链完整', () => {
  it('在 runner 内被 clamp 到 1-8', () => {
    expect(runner).toContain('Math.min(8, Math.floor(opts.concurrency ?? job.concurrency ?? 2))')
  })

  it('worker 数量按并发与块数取小', () => {
    expect(runner).toContain('Math.min(concurrency, chunks.length)')
  })
})
