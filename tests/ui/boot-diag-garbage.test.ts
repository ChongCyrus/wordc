/**
 * boot-diag 垃圾文件堆积（2026-12-09 用户报障）
 *
 * 现象：Download/WordC/ 下堆积大量
 *      `.pending-<时间戳>-boot-diag(1)(2)(3)(4).json`。
 * 根因：
 *  1) bootStage 每个启动阶段都写一次文件（每次启动 20+ 次）
 *  2) saveBlobFile 走 MediaStore 每次 insert 新记录，重名自动加 (1)(2)…
 *  3) is_pending=0 的 update 返回值被忽略，失败时残留 `.pending-` 文件名
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'

const shell = readFileSync('src/app/layout/AppShell.tsx', 'utf8')
const java = readFileSync('tools/apk/src/com/dsh/momoreword/MainActivity.java', 'utf8')

describe('① 阶段诊断必须合并落盘，不能每阶段写文件', () => {
  it('引入合并调度器（防抖 + 每次启动最多一次）', () => {
    expect(shell).toContain('scheduleBootDiagFlush')
    expect(shell).toContain('bootDiagFlushed')
    expect(shell).toContain('bootDiagTimer')
  })

  it('bootStage 内部不再直接 saveBlobFile', () => {
    // 取 bootStage 函数体断言
    const i = shell.indexOf('const bootStage = (name: string')
    const body = shell.slice(i, shell.indexOf('scheduleBootDiagFlush(name, snapshot)'))
    expect(body).not.toContain('saveBlobFile(')
  })

  it('合并后的落盘有 2 秒防抖', () => {
    expect(shell).toContain('}, 2000)')
  })
})

describe('③ 启动诊断默认关闭（2026-12-11 再报：仍每启动产生文件）', () => {
  it('两个写入口都以 bootDiagOn() 守卫', () => {
    expect(shell).toContain('const bootDiagOn = ()')
    // 调度器入口
    const sched = shell.indexOf('const scheduleBootDiagFlush')
    expect(shell.slice(sched, sched + 400)).toContain('if (!bootDiagOn()) return')
    // dumpBootDiag 入口
    const dump = shell.indexOf('const dumpBootDiag')
    expect(shell.slice(dump, dump + 400)).toContain('if (!bootDiagOn()) return')
  })

  it('默认值不是开启（未设置时不写文件）', () => {
    expect(shell).toContain("localStorage.getItem('mm.bootDiag') === '1'")
  })

  it('调试页提供开关', () => {
    const dbg = readFileSync('src/ui/me/DebugPage.tsx', 'utf8')
    expect(dbg).toContain("localStorage.setItem('mm.bootDiag', '1')")
    expect(dbg).toContain("localStorage.removeItem('mm.bootDiag')")
    expect(dbg).toContain('启动诊断文件')
  })
})

describe('② is_pending 提交必须检查结果（防 .pending- 残留）', () => {
  it('两处 MediaStore 提交都检查 update 返回值', () => {
    const checks = java.match(/int updated = resolver\.update\(item, done, null, null\)/g) ?? []
    expect(checks.length).toBe(2)
  })

  it('提交失败时删除记录并返回错误（不返回 ok）', () => {
    expect(java).toContain('is_pending 未清除')
    const rollbacks = java.match(/resolver\.delete\(item, null, null\)/g) ?? []
    expect(rollbacks.length).toBeGreaterThanOrEqual(2)
  })
})
