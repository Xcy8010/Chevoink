import { describe, expect, it } from 'vitest'
import { readCoverGenerationSource, coverCandidateCount } from '../../api/lib/agent/cover-generation-authority.js'

const owner = { userId: 'author', novelId: 'book', runId: 'run' }
const brief = '竖版封面构图，画面中央灯塔，水彩质感。'
async function source(text: string, reply?: Partial<typeof owner> & { answeredAt?: Date }) {
  const tx = {
    agentQueuedRequest: { findMany: async () => [] },
    agentMessage: { findFirst: async () => ({ id: 'author-message', createdAt: new Date(1000), parts: [{ type: 'text', text }] }) },
    agentRun: { findFirst: async () => ({ id: 'run' }), findFirstOrThrow: async () => ({ startRequest: { prompt: text } }) },
    agentChildExecutionGrant: { findUnique: async () => null }, agentSession: { findFirst: async () => ({}) },
  }
  return readCoverGenerationSource(tx as unknown as Parameters<typeof readCoverGenerationSource>[0], { ...owner,
    authorQuestionAnswers: reply && new Map([['actual', { ...owner, question: '按保存的方案继续吗？',
      answer: '确认生成一轮候选（沿用原构图，只生成一张）', answeredAt: new Date(2000), ...reply }]]) })
}

describe('owned cover work, independent of natural-language permission', () => {
  it.each(['你再重试一下', '好的', '按上次要求来', '请生成两张封面并应用其中一张', '参考两张人物图，设计作品封面并应用。'])('keeps one author source and the Studio default for %s', async text => {
    const actual = await source(text)
    expect(actual.sourceMessageId).toBe('author-message')
    expect(coverCandidateCount(actual)).toBe(2)
    expect(coverCandidateCount(actual, 1)).toBe(text.startsWith('请生成两张') ? 2 : 1)
  })
  it.each(['帮我生成封面：', '生成一张封面:', '封面设计，'])('preserves the submitted scene for %s', async prefix => {
    expect((await source(prefix + brief)).authorBrief).toBe(prefix + brief)
    expect((await source('“' + brief + '”')).authorBrief).toBeUndefined()
  })
  it.each(['只生成一张封面', '请生成一张小说封面并应用', '一张封面就好'])('respects a single candidate for %s', async text => {
    expect(coverCandidateCount(await source(text), 2)).toBe(1)
  })
  it('binds a real answer without giving it another purchase key', async () => {
    expect(await source('你再重试一下', {})).toMatchObject({ sourceMessageId: 'author-message', answerId: 'actual', candidateCount: 1 })
    for (const foreign of [{ runId: 'other' }, { novelId: 'other' }, { userId: 'other' }, { answeredAt: new Date(1) }]) {
      expect(await source('你再重试一下', foreign)).not.toHaveProperty('answerId')
    }
    expect(coverCandidateCount(undefined)).toBe(1)
  })
})
