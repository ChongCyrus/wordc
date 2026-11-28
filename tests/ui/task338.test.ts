import { describe, expect, it } from 'vitest'
// @ts-expect-error 项目未装 @types/node；仅测试 node 环境读取源码
import { readFileSync } from 'node:fs'
// @ts-expect-error 同上
import { fileURLToPath } from 'node:url'

const src = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8')
const dbg = src('ui/me/DebugPage.tsx')
const home = src('ui/home/HomePage.tsx')
const card = src('ui/home/HomeTaskCard.tsx')

describe('task-338 0.15 UI 收敛', () => {
  it('移除切源/完成自检/回退按钮，只读 source/migration', () => {
    expect(dbg).not.toContain('切换到 SQLite 内容写')
    expect(dbg).not.toContain('完成覆盖自检')
    expect(dbg).not.toContain('回退内容写源到 IDB')
    expect(dbg).toContain('contentState?.source')
    expect(dbg).toContain('重建内容缓存')
  })

  it('0.19：首页不再有内容迁移 running 禁用态（迁移机制已删除）', () => {
    expect(home).not.toContain('getContentMigrationState')
    expect(home).not.toContain('contentMigrationRunning')
    expect(home).not.toContain('内容迁移中…')
    // 添加今日新单词入口本身保留
    expect(home).toContain('添加今日新单词')
    // 卡片组件仍保留可选禁用/加载能力（供其他场景复用）
    expect(card).toContain('addWordsDisabled')
    expect(card).toContain('addWordsLoading')
  })
})
