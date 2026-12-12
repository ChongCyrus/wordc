/**
 * 考研频次导入：性能与完整性（2026-12-12 用户反馈「导入太慢、导完看不到频次」）
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createDeck,
  getDb,
  importExamFreqPack,
  parseExamFreqPack,
  resetDatabase,
} from '../../src/data'

async function seedMany(n: number) {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const deckId = (deck as { id: string }).id
  const words = Array.from({ length: n }, (_, i) => ({
    id: `w${i}`,
    deckId,
    headword: `word${i}`,
    headwordLower: `word${i}`,
    meanings: [{ id: `w${i}-m1`, cn: '义', pos: 'n' }],
    examples: [],
    phrases: [],
    mnemonics: [],
  }))
  await getDb().words.bulkPut(words as never)
  return { deckId, words }
}

describe('频次导入性能与完整性', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('500 词导入：全部写入（不是只写一部分）', async () => {
    const { deckId, words } = await seedMany(500)
    const pack = {
      format: 'momo-exam-freq',
      formatVersion: 1,
      items: words.map((w, i) => ({
        headword: w.headword,
        examFrequencyScore: (i % 10) + 1,
        examLowFreq: (i % 10) + 1 <= 3,
      })),
    }
    const parsed = parseExamFreqPack(JSON.stringify(pack))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const progress: number[] = []
    const report = await importExamFreqPack(parsed.pack, {
      deckId,
      onProgress: ({ done }) => progress.push(done),
    })
    expect(report.applied).toBe(500)
    // 全部真的写进 IDB
    const rows = await getDb().words.bulkGet(words.map((w) => w.id))
    const withScore = rows.filter((w) => typeof w?.examFrequencyScore === 'number')
    expect(withScore).toHaveLength(500)
    // 有进度回调
    expect(progress.length).toBeGreaterThan(0)
  })

  it('导入耗时应在合理范围（500 词 < 5 秒）', async () => {
    const { deckId, words } = await seedMany(500)
    const parsed = parseExamFreqPack(
      JSON.stringify({
        format: 'momo-exam-freq',
        formatVersion: 1,
        items: words.map((w) => ({ headword: w.headword, examFrequencyScore: 5 })),
      }),
    )
    if (!parsed.ok) throw new Error('parse')
    const started = Date.now()
    await importExamFreqPack(parsed.pack, { deckId })
    const elapsed = Date.now() - started
    console.log(`PERF_INFO 500词导入耗时=${elapsed}ms`)
    expect(elapsed).toBeLessThan(5000)
  })

  it('批量写把 N 次读+写降为少量批（验证走的是 bulkPut 路径）', async () => {
    const { deckId, words } = await seedMany(200)
    const parsed = parseExamFreqPack(
      JSON.stringify({
        format: 'momo-exam-freq',
        formatVersion: 1,
        items: words.map((w) => ({ headword: w.headword, examFrequencyScore: 7 })),
      }),
    )
    if (!parsed.ok) throw new Error('parse')
    let putCalls = 0
    const db = getDb()
    const origPut = db.words.put.bind(db.words)
    ;(db.words as unknown as { put: typeof origPut }).put = ((...args: Parameters<typeof origPut>) => {
      putCalls += 1
      return origPut(...args)
    }) as typeof origPut
    await importExamFreqPack(parsed.pack, { deckId })
    ;(db.words as unknown as { put: typeof origPut }).put = origPut
    // 200 词若逐词写会有 200 次 put；批量应远小于此
    expect(putCalls).toBeLessThan(20)
  })
})

describe('导入回读校验（诊断「提示成功但看不到」）', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('导入后回读能读到频次（证明写入真的落地）', async () => {
    const { deckId, words } = await seedMany(50)
    const parsed = parseExamFreqPack(
      JSON.stringify({
        format: 'momo-exam-freq',
        formatVersion: 1,
        items: words.map((w) => ({ headword: w.headword, examFrequencyScore: 6 })),
      }),
    )
    if (!parsed.ok) throw new Error('parse')
    const report = await importExamFreqPack(parsed.pack, { deckId })
    expect(report.applied).toBe(50)
    // 回读抽查必须 >0，且不应报 error
    expect(report.verified).toBeGreaterThan(0)
    expect(report.error).toBeUndefined()
  })

  it('词库不匹配时 applied=0（不会假成功）', async () => {
    const { deckId } = await seedMany(10)
    const parsed = parseExamFreqPack(
      JSON.stringify({
        format: 'momo-exam-freq',
        formatVersion: 1,
        items: [{ headword: 'completely-other-word', examFrequencyScore: 5 }],
      }),
    )
    if (!parsed.ok) throw new Error('parse')
    const report = await importExamFreqPack(parsed.pack, { deckId })
    expect(report.applied).toBe(0)
    expect(report.skippedUnknown).toBe(1)
  })
})
