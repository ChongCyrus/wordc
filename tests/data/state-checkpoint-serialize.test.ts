/**
 * state-checkpoint 单次序列化等价性（2026-12-03 perf 修复）。
 *
 * 原实现：stableStringify(payload) 算 checksum，再 stableStringify(checkpoint) 生成文本
 *        → 同一份数据序列化两次（5528 states 时各 ~135ms，白扔一次）。
 * 新实现：只序列化 payload 一次，checksum 按 key 字母序恒排最前，直接字符串前插。
 *
 * 本测试锁定：新旧两种方式产出的 text **完全一致**（否则 checksum 校验会全部失效）。
 */
import { describe, expect, it } from 'vitest'
import { stableStringify } from '../../src/data/checksum'

/** 复刻 buildStateCheckpoint 的两种序列化方式 */
function oldWay(payload: Record<string, unknown>, checksumHex: string): string {
  return stableStringify({ ...payload, checksum: checksumHex })
}
function newWay(payload: Record<string, unknown>, checksumHex: string): string {
  const payloadText = stableStringify(payload)
  return `{"checksum":${JSON.stringify(checksumHex)},${payloadText.slice(1)}`
}

function makePayload(stateCount: number) {
  return {
    format: 'momo-state-checkpoint',
    formatVersion: 1,
    createdAt: 1796000000000,
    counts: { states: stateCount, plans: 1, settings: 3 },
    states: Array.from({ length: stateCount }, (_, i) => ({
      id: `word:${i}`,
      wordId: `dagang:${i}`,
      familiarity: i / 100,
      dueAt: 1796000000000 + i,
      difficulty: 1 + (i % 9),
      meaningStats: [{ index: 0, clicks: i % 5, encounters: i % 7 }],
    })),
    plans: [{ id: 'p1', wordIds: ['a', 'b'], index: 1 }],
    settings: [{ key: 'k1', value: true }],
  }
}

describe('buildStateCheckpoint 序列化：新旧方式必须完全一致', () => {
  for (const n of [0, 1, 10, 500, 3000]) {
    it(`${n} 条 states 时 text 逐字节相同`, () => {
      const payload = makePayload(n)
      const hex = 'deadbeef0123456789abcdef'
      expect(newWay(payload, hex)).toBe(oldWay(payload, hex))
    })
  }

  it('checksum 字段在字母序最前（这是前插合法的前提）', () => {
    const payload = makePayload(3)
    const text = stableStringify(payload)
    const firstKey = text.slice(1, text.indexOf(':') - 0).replace(/^"|"$/g, '')
    // payload 的 key 排序后第一个是 counts；checksum 排在 counts 之前
    expect(firstKey).toBe('counts')
    expect('checksum' < 'counts').toBe(true)
  })

  it('含特殊字符/中文/引号时仍等价', () => {
    const payload = {
      format: 'x',
      createdAt: 1,
      counts: { states: 1 },
      states: [{ id: 'a', term: '马克思主义的鲜明特征', note: '含"引号"和\n换行' }],
      plans: [],
      settings: [],
    }
    const hex = 'abc'
    expect(newWay(payload, hex)).toBe(oldWay(payload, hex))
  })
})
