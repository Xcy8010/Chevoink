import { describe, expect, it } from 'vitest'
import { coverGenerationDecision, coverQuestionGrant, precedingCoverOffer } from '../../api/lib/agent/cover-generation-authority.js'

describe('cover generation author intent', () => {
  it.each([
    '不要生成封面。',
    '我的要求是先不要生成封面。',
    '是否不要生成封面？',
    '先写正文，不要生成任何新封面。',
    '请别再制作作品封面。',
    '封面先不要生成，继续写正文。',
    '先不要生成。用一句话推荐一个末日封面方案，最后问我要不要生成。',
    '用一句话推荐一个末日封面方案，最后问我要不要生成。',
    '展示一份生成封面的提示词。',
    '给我讲讲怎么生成封面。',
    '封面生成好贵。',
    '替我写《废土》的开场。',
    '先查一下封面生成多少钱。',
    '只同意查一下封面价格。',
    '先应用已有封面。',
    '生成封面前先让我确认。',
    '等我确认再生成一张封面。',
    '如果没有可用的候选图，生成一张封面。',
    '请先把生成封面的提示词给我确认，确认后再生成封面。',
  ])('blocks paid generation for %s', text => {
    expect(coverGenerationDecision(text, '要不要生成一张封面？')).toBe('denied')
  })

  it.each([
    '不要生成无文字的封面。请生成一张带书名的封面。',
    '用我给的提示词做一张封面。',
    '请帮我设计一张封面，图一参考构图，图二参考书名字形。',
    '图1参考构图，图2参考色调，帮我生成一张封面。',
    '封面交给你处理。',
    '我想请你为《站台》做一张封面。',
    '请制作两张封面供我挑选。',
    '不要应用封面，只生成候选。',
    '不要主动报价，按上文生成一张封面。',
    '台词写成“不要生成封面”，然后给小说做封面。',
  ])('preserves existing authority and creative constraints for %s', text => {
    expect(coverGenerationDecision(text)).toBe('unchanged')
  })

  it('accepts the actual scoped answer to the generation question and keeps a refusal', () => {
    const ctx = { userId: 'author', novelId: 'novel', runId: 'run',
      authorQuestionAnswers: new Map([['ask-call', {
        userId: 'author', novelId: 'novel', runId: 'run', question: '要不要生成一张末日封面？\n生成\n暂不',
        answer: '好的', answeredAt: new Date('2026-12-06T16:00:00Z'),
      }]]) }
    expect(coverQuestionGrant(ctx)).toEqual({ kind: 'one', sourceMessageId: 'ask:run:ask-call', offer: '要不要生成一张末日封面？' })
    expect(coverQuestionGrant({ ...ctx, runId: 'another-run' })).toBeUndefined()
    expect(coverQuestionGrant(ctx, new Date('2026-12-06T16:00:01Z'))).toBeUndefined()
    expect(coverQuestionGrant(ctx, new Date('2026-12-06T15:59:59Z'))?.kind).toBe('one')
    ctx.authorQuestionAnswers.get('ask-call')!.question = '要不要先讨论如何生成封面？'
    expect(coverQuestionGrant(ctx)).toEqual({ kind: 'denied' })
    ctx.authorQuestionAnswers.get('ask-call')!.question = '要不要生成一张末日封面？'
    ctx.authorQuestionAnswers.get('ask-call')!.answer = '暂不生成'
    expect(coverQuestionGrant(ctx)).toEqual({ kind: 'denied' })
  })

  it.each(['只生成一张封面。', '封面最多生成一张。', '请给我生成一张封面就够。'])('caps %s to one image', prompt => {
    expect(coverGenerationDecision(prompt)).toBe('one')
  })

  it.each([
    '要不要先讨论如何生成封面？',
    '要不要给你生成封面的提示词？',
    '要不要先制作封面专用提示词？',
    '我可以设计封面构图方案。',
    '是否不要生成封面？',
    '如果没有现成候选，我可以生成一张封面。',
    '我可以生成封面，但需要你先确认。',
    '要不要等你确认完再生成封面？',
  ])('does not read a short acknowledgment as agreement to %s', offer => {
    expect(precedingCoverOffer(offer)).toBeUndefined()
    expect(coverGenerationDecision('好', offer)).toBe('denied')
  })

  it('binds a short answer only to a unique, final cover offer', () => {
    const offer = '要不要按这个方案生成一张封面？'
    expect(coverGenerationDecision('好的。', '方向已定。\n\n' + offer)).toBe('one')
    expect(precedingCoverOffer('方向已定。\n\n' + offer)).toBe(offer)
    expect(coverGenerationDecision('好的。')).toBe('denied')
    expect(coverGenerationDecision('好的。', '是生成一张封面，还是编写全书大纲？')).toBe('denied')
    expect(coverGenerationDecision('好的。', offer + '\n\n要不要先编写大纲？')).toBe('denied')
    expect(coverGenerationDecision('好的。', offer + '也要不要先编写大纲？')).toBe('denied')
    expect(coverGenerationDecision('好的。', '“' + offer + '”是文案示例。')).toBe('denied')
  })
})
