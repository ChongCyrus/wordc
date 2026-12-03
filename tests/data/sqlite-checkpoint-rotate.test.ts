/**
 * sqlite checkpoint 轮转正确性（2026-12-03 数据安全修复）。
 *
 * 原生 `saveAutoBackup` 是「同名不覆盖」
 * （MainActivity: `if (target.exists()) return "err:目标已存在"`），
 * 而 saveSqliteFactsCheckpoint 原来是「read 旧档 → save 成下一档」轮转、从不 delete。
 *
 * 后果（perf-audit-static 实测复现）：
 *   第1次 -> true   latest
 *   第2次 -> false  latest + checkpoint-1
 *   第3次 -> false  ...
 *   latest 内容版本永远停在 = 1
 * → 每次评分白跑 5 次同步 bridge（主线程阻塞），且恢复会退到极旧数据。
 *
 * 本测试用**严格按 Java 语义**（同名不覆盖）的 bridge 锁住修复。
 */
import './test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { saveSqliteFactsCheckpoint, setSqliteTransport, type AutoBackupBridge, type AutoBackupEntry } from '../../src/data'

/** 严格模拟原生：save 到已存在文件必须失败；delete 幂等 */
class StrictBridge implements AutoBackupBridge {
  files = new Map<string, string>()
  isAvailable() {
    return true
  }
  save(text: string, name: string) {
    if (this.files.has(name)) {
      return { ok: false as const, mode: 'native' as const, name, path: `/p/${name}`, error: 'err:目标已存在' }
    }
    this.files.set(name, text)
    return { ok: true as const, mode: 'native' as const, name, path: `/p/${name}` }
  }
  list(): AutoBackupEntry[] {
    return [...this.files.entries()].map(([name, text], i) => ({ name, size: text.length, mtime: i, path: `/p/${name}` }))
  }
  read(name: string) {
    return this.files.get(name) ?? null
  }
  delete(name: string) {
    return this.files.delete(name)
  }
  prune() {
    return 0
  }
  getFlag() {
    return ''
  }
  setFlag() {
    return true
  }
  appendDiagLog() {}
}

/** 用项目已有的 sqlite transport 注入，模拟 1 条 states */
function installTransport(getVersion: () => number) {
  let seq = 0
  setSqliteTransport({
    sqliteCall(json) {
      const req = JSON.parse(json) as { id: string; method: string; payload?: { table?: string; offset?: number } }
      const id = `${req.id}-r${++seq}`
      setTimeout(() => {
        const cb = (globalThis as unknown as { __momoSqliteResult?: (id: string, j: string) => void })
          .__momoSqliteResult
        if (req.method === 'health') {
          cb?.(
            id,
            JSON.stringify({
              ok: true,
              userVersion: 3,
              counts: { states: 1, plans: 0, settings: 1 },
              integrityOk: true,
              readOnly: false,
            }),
          )
          return
        }
        const offset = Number(req.payload?.offset ?? 0)
        if (offset > 0) {
          cb?.(id, JSON.stringify({ ok: true, rows: [] }))
          return
        }
        if (req.payload?.table === 'states') {
          cb?.(
            id,
            JSON.stringify({
              ok: true,
              rows: [{ word_id: 'w1', deck_id: 'd', phase: 'review', updated_at: getVersion() }],
            }),
          )
          return
        }
        cb?.(id, JSON.stringify({ ok: true, rows: [] }))
      }, 0)
      return JSON.stringify({ requestId: id })
    },
  })
}

afterEach(() => setSqliteTransport(null))

describe('sqlite checkpoint 轮转（严格同名不覆盖语义）', () => {
  it('连续保存 5 次：每次都必须成功（旧实现第 2 次起全部 false）', async () => {
    let version = 1
    installTransport(() => version)
    const bridge = new StrictBridge()

    const results: boolean[] = []
    for (let i = 0; i < 5; i += 1) {
      version += 1
      results.push(await saveSqliteFactsCheckpoint(bridge))
    }

    // 修复后 5 次全部成功
    expect(results).toEqual([true, true, true, true, true])
    expect(bridge.files.has('sqlite-checkpoint-latest.state.json')).toBe(true)
  })

  it('latest 内容必须随每次保存更新（不能永远停在第一次）', async () => {
    let version = 1
    installTransport(() => version)
    const bridge = new StrictBridge()

    await saveSqliteFactsCheckpoint(bridge)
    const first = bridge.files.get('sqlite-checkpoint-latest.state.json')!

    version = 999
    await saveSqliteFactsCheckpoint(bridge)
    const second = bridge.files.get('sqlite-checkpoint-latest.state.json')!

    // 内容必须变化（旧实现第二次 save 失败 → 内容不变）
    expect(second).not.toBe(first)
    expect(second.length).toBeGreaterThan(0)
  })

  it('多次保存后历史档存在，且 latest 与历史档不互相破坏', async () => {
    let version = 1
    installTransport(() => version)
    const bridge = new StrictBridge()

    for (let i = 0; i < 5; i += 1) {
      version += 1
      await saveSqliteFactsCheckpoint(bridge)
    }

    expect(bridge.files.has('sqlite-checkpoint-latest.state.json')).toBe(true)
    expect(bridge.files.has('sqlite-checkpoint-1.state.json')).toBe(true)
    // 所有文件内容非空
    for (const [name, text] of bridge.files) {
      expect(text.length, `${name} 不应为空`).toBeGreaterThan(2)
    }
  })
})
