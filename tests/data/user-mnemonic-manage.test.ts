/**
 * 2026-12-13 用户报障（两个真实 bug）：
 *  1) 不能点击助记内容进入编辑
 *  2) 重复 AI 生成不会覆盖，而是不断累加重复项
 */
import './test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createDeck,
  deleteUserMnemonic,
  getDb,
  listUserMnemonics,
  resetDatabase,
  upsertUserMnemonic,
} from '../../src/data'
// @ts-expect-error 项目未装 @types/node
import { readFileSync } from 'node:fs'

const annotation = readFileSync('src/ui/study/components/AnnotationStage.tsx', 'utf8')
const userContent = readFileSync('src/ui/study/components/UserContent.tsx', 'utf8')
const page = readFileSync('src/ui/study/StudyPage.tsx', 'utf8')

async function seedOne() {
  const deck = await createDeck({ name: 'D', source: 'builtin' } as never)
  const deckId = (deck as { id: string }).id
  await getDb().words.put({
    id: 'w1',
    deckId,
    headword: 'clip',
    headwordLower: 'clip',
    meanings: [
      { id: 'w1-m1', cn: '剪、修剪', pos: 'v' },
      { id: 'w1-m2', cn: '夹子', pos: 'n' },
    ],
    examples: [], phrases: [], mnemonics: [],
  } as never)
  return deckId
}

describe('助记行可点击进入编辑', () => {
  it('UserMnemonicLine 支持 onEdit 且整行可点', () => {
    expect(userContent).toContain('onEdit?: () => void')
    expect(userContent).toContain("role: 'button'")
    expect(userContent).toContain('onClick: onEdit')
  })

  it('UserNoteLine 同样支持 onEdit', () => {
    const i = userContent.indexOf('export function UserNoteLine')
    const block = userContent.slice(i, i + 900)
    expect(block).toContain('onEdit')
    expect(block).toContain("role: 'button'")
  })

  it('AnnotationStage 两处助记渲染都传了 onEdit（词级 + 含义级）', () => {
    const hits = annotation.match(/onEdit: \(\) =>\s*onEditUserMnemonic\(/g) ?? []
    // 词级一处 + 含义级一处（含义级是多行写法，用另一模式兜底）
    const multi = annotation.match(/onEdit: \(\) =>\s*\n\s*onEditUserMnemonic\(/g) ?? []
    expect(hits.length + multi.length).toBeGreaterThanOrEqual(2)
  })

  it('按 mnemonicId 精确定位，而不是永远取第一条', () => {
    expect(page).toContain('all.find((item) => item.id === target.mnemonicId)')
  })
})

describe('AI 重新生成应覆盖而非累加', () => {
  beforeEach(async () => {
    await resetDatabase()
    await seedOne()
  })

  it('replaceForMeaning：同含义多次写入只保留一条', async () => {
    await upsertUserMnemonic('w1', { type: '谐音', text: '第一版助记', meaningId: 'w1-m1', replaceForMeaning: true })
    await upsertUserMnemonic('w1', { type: '谐音', text: '第二版助记', meaningId: 'w1-m1', replaceForMeaning: true })
    await upsertUserMnemonic('w1', { type: '谐音', text: '第三版助记', meaningId: 'w1-m1', replaceForMeaning: true })
    const list = await listUserMnemonics('w1', 'w1-m1')
    expect(list).toHaveLength(1)
    expect(list[0]!.text).toBe('第三版助记')
  })

  it('不带 replaceForMeaning 时仍可累加（手动加多条是合法的）', async () => {
    await upsertUserMnemonic('w1', { type: '联想', text: '手动 A', meaningId: 'w1-m1' })
    await upsertUserMnemonic('w1', { type: '联想', text: '手动 B', meaningId: 'w1-m1' })
    const list = await listUserMnemonics('w1', 'w1-m1')
    expect(list).toHaveLength(2)
  })

  it('覆盖只影响同一含义，不误伤别的含义', async () => {
    await upsertUserMnemonic('w1', { type: '谐音', text: '剪的助记', meaningId: 'w1-m1', replaceForMeaning: true })
    await upsertUserMnemonic('w1', { type: '谐音', text: '夹子的助记', meaningId: 'w1-m2', replaceForMeaning: true })
    await upsertUserMnemonic('w1', { type: '谐音', text: '剪的助记 v2', meaningId: 'w1-m1', replaceForMeaning: true })
    expect(await listUserMnemonics('w1', 'w1-m1')).toHaveLength(1)
    expect(await listUserMnemonics('w1', 'w1-m2')).toHaveLength(1)
  })

  it('编辑指定 id 可改内容', async () => {
    const a = await upsertUserMnemonic('w1', { type: '谐音', text: '原文', meaningId: 'w1-m1' })
    await upsertUserMnemonic('w1', { id: a.id, type: '联想', text: '改后', meaningId: 'w1-m1' })
    const list = await listUserMnemonics('w1', 'w1-m1')
    expect(list).toHaveLength(1)
    expect(list[0]!.text).toBe('改后')
    expect(list[0]!.type).toBe('联想')
  })

  it('删除可用（编辑弹层的删除入口依赖它）', async () => {
    const a = await upsertUserMnemonic('w1', { type: '谐音', text: '要删的', meaningId: 'w1-m1' })
    expect(await deleteUserMnemonic('w1', a.id)).toBe(true)
    expect(await listUserMnemonics('w1', 'w1-m1')).toHaveLength(0)
  })

  it('AI 生成路径带上了 replaceForMeaning 与 fromAi 标记', () => {
    expect(page).toContain('fromAi: true')
    expect(page).toContain('userEditor.fromAi ? { replaceForMeaning: true }')
  })
})
