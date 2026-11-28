import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'

const shell = readFileSync(
  fileURLToPath(new URL('../../src/app/layout/AppShell.tsx', import.meta.url)),
  'utf8',
)

describe('task-341 H-2 · seed 前必须探测 IDB 用户内容', () => {
  it('seed 门禁包含 IDB 可变内容探测，且探测结果参与 seed 条件', () => {
    expect(shell).toContain('countIdbMutableContent')
    expect(shell).toContain('idbHasUserContent')
    expect(shell).toContain('idbProbeFailed')
    // seed 调用必须同时满足「没有用户内容」且「探测未失败」
    expect(shell).toContain('!idbHasUserContent && !idbProbeFailed')
  })

  it('被拦时写 diag 并给用户可见提示（引导备份恢复）', () => {
    expect(shell).toContain('momo:seed-blocked-diag')
    expect(shell).toContain('seed-blocked-idb-content')
    expect(shell).toContain('seed-blocked-probe-failed')
    // 用户可见提示：说明未导入内置内容 + 指向「我的 → 数据」
    expect(shell).toContain('本次未导入内置内容')
    expect(shell).toContain('我的 → 数据')
  })

  it('探测失败按 fail-closed 处理（不 seed）', () => {
    expect(shell).toContain('idbProbeFailed = true')
    expect(shell).toContain("kind: 'probe-failed'")
  })
})
