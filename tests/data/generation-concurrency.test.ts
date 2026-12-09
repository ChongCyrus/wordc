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

describe('暂停检查：每轮执行但用轻量查询（2026-12-09 修正）', () => {
  /*
   * 曾经的降频方案（PAUSE_POLL_EVERY + 共享 pollTick）有两个 bug：
   * 1) pollTick 被 8 个 worker 共享，检查时机不可控
   * 2) 暂停后仍会跑完当前窗口的块 → 用户看到「已暂停但进度仍增长」
   * 现改为：每轮都查，但用只取 status 的轻量接口。
   */
  it('不再使用共享抽样计数器', () => {
    const code = runner.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toContain('PAUSE_POLL_EVERY')
    expect(code).not.toContain('pollTick')
  })

  it('每轮用轻量查询检查暂停', () => {
    expect(runner).toContain('getGenerationJobStatus(job.id)')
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

describe('准备阶段也必须并发（用户第三次反馈「极其慢」的真主因）', () => {
  it('buildSource 不再是串行 for-await', () => {
    // 旧写法：for (const target of kindTargets) { ... await buildSource(...) }
    expect(runner).not.toContain('sources.push(await buildSource(target, key, job.kind))')
  })

  it('改为有限并发 + 按原顺序落位', () => {
    expect(runner).toContain('BUILD_CONCURRENCY')
    expect(runner).toContain('buildWorker')
    // 结果按 index 赋值，保证 chunks 顺序不变
    expect(runner).toContain('sources[index] = await buildSource(')
  })

  it('并发上限与请求并发同量级（不放大到无限制）', () => {
    expect(runner).toContain('Math.min(8, concurrency)')
  })
})
