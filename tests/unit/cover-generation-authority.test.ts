import { describe, expect, it, vi } from 'vitest'
import { mayOfferCoverGeneration, offerCoverTool, readCoverGenerationAuthority, coverGenerationDecision, coverQuestionGrant, precedingCoverOffer } from '../../api/lib/agent/cover-generation-authority.js'

describe('cover generation author intent', () => {
  it.each(['先帮我设计一下封面并且应用。', '请生成书封后直接应用到当前作品', '做一张封面并设为作品封面'])('accepts a combined creation and application request: %s', prompt => {
    expect(mayOfferCoverGeneration(prompt)).toBe(true)
    expect(coverGenerationDecision(prompt)).not.toBe('denied')
  })

  it.each(['把我生成的封面直接应用', '将之前制作的书封应用到当前作品', '把生成的封面然后应用', '把我生成的封面图再应用', '把我之前做的封面再应用', '生成过的封面再应用', '设计好的封面图再应用'])('never buys another image for %s', prompt => {
    expect(mayOfferCoverGeneration(prompt)).toBe(false)
    expect(coverGenerationDecision(prompt)).toBe('denied')
  })

  it.each([
    '只应用已有封面，不要生成。',
    '先帮我设计一下封面并且应用，等我确认后再生成。',
    '帮我设计封面方案并且应用',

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
    '可以帮我生成一张封面吗？',
    '生成一张封面，书名叫《免费午餐》。',
    '修改提示词后直接生成一张封面。',
    '生成封面，画面里有一个写着价格的标牌。',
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
    ctx.authorQuestionAnswers.get('ask-call')!.question = '封面选什么风格？'
    ctx.authorQuestionAnswers.get('ask-call')!.answer = '不用了，取消生图'
    expect(coverQuestionGrant(ctx)).toEqual({ kind: 'denied' })
    ctx.authorQuestionAnswers.get('ask-call')!.answer = '水墨风'
    expect(coverQuestionGrant(ctx)).toBeUndefined()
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

describe('standalone author cover brief', () => {
  const brief = '悬疑，竖版封面构图，顶部留白排标题。画面中央一座灯塔，背景是海面，冷色调，水彩质感。'
  async function decide(text: string, attachmentOnly = false, prompt = text, question?: string, answer = '好的') {
    const tx = { agentMessage: { findFirst: vi.fn().mockResolvedValue({ id: 'author-message' }).mockResolvedValueOnce({ id: text === prompt ? 'author-message' : 'live-continue', parts: attachmentOnly ? [{ type: 'attachment' }] : [{ type: 'text', text }] }) } }
    const request = await import('../../api/lib/agent/original-request.js')
    const spy = vi.spyOn(request, 'readOriginalTaskRequest').mockResolvedValue({
      prompt, sourceRunId: 'run', parentRunId: null, spec: null, taskId: 'task',
    })
    try {
      return await readCoverGenerationAuthority(tx as unknown as Parameters<typeof readCoverGenerationAuthority>[0], { userId: 'author', novelId: 'book', runId: 'run',
        authorQuestionAnswers: question ? new Map([['ask', { userId: 'author', novelId: 'book', runId: 'run', question, answer, answeredAt: new Date() }]]) : undefined })
    } finally { spy.mockRestore() }
  }

  it.each([
    '我想写一本。 东方玄幻类型的长篇小说。 最好带点悬疑。 小说的设定可以参考一下目前主流的类似小说。 最后帮我设置一下作品名称、简介和标签最后帮我设计一下作品封面并应用。',
    '我想写一本东方玄幻悬疑小说。最后帮我设计一下作品封面并应用。',
    '我想写一本玄幻小说。' + '故事发生在山城。'.repeat(180) + '最后请设计封面并应用。',
    '设计并应用封面',
    '把作品名称简介标签设置好后帮我制作并应用一张封面',
    '最后给这本书配一张封面',
    '参考市场上主流作品，帮我设计一版符合题材的封面并应用',
    '设计封面：雪夜，一盏灯。',
    '第一章写多少字？先保存书名简介和标签，再设计封面并应用。',
    '书名、简介和标签都请你定，封面也请你设计好并直接用到这本书上。',
    '你觉得主角怎么出场？先整理人物关系。接下来给这本小说做一张书封并应用。',
    '完成前面的规划之后，麻烦你顺手把这本书的封面也给我画出来，作为当前作品的正式封面。',
    '先设好简介和标签，别问我了，直接设计封面并用上。',
    '设计一下作品封面并应用，之后告诉我你是怎么构思的。',
    '最后给我设计封面并应用。' + '后续另有安排。'.repeat(200),
  ])('uses the same author request for long tasks and dispatch: %s', async prompt => {
    expect(mayOfferCoverGeneration(prompt)).toBe(true)
    expect((await decide(prompt)).kind).not.toBe('denied')
  })

  it.each([
    '请给封面生成一句宣传语',
    '请生成封面上的宣传语',
    '请生成一段关于封面的介绍',
    '请创作一个以封面为线索的故事',
    '请生成书名和简介并把上传图片设为封面',
    '帮我写一段主角在设计封面的剧情。',
    '我想开本书，最后不要帮我设计封面并应用。',
    '完成书名简介后，先别给我制作封面。',
    '整理大纲，最后只设计封面提示词，不要出图。',
    '最后把设计好的作品封面应用上去。',
    '最后帮我看看怎么生成封面并应用。',
    '请应用我之前生成的那张封面。',
    '整理小说资料，最后生成封面并应用需要多少钱？',
    '写好简介后，如果我同意再制作封面并应用。',
    '用户说：“最后帮我设计一下作品封面并应用。”请翻译成英文。',
  ])('does not turn a mentioned, refused or existing image into a purchase: %s', async prompt => {
    expect((await decide(prompt)).kind).toBe('denied')
  })

  it.each(['生成一张封面', '生成一张水墨风封面并应用', '请做1版小说封面'])('honors a single requested image: %s', async text => {
    expect(await decide(text)).toEqual({ kind: 'one', sourceMessageId: 'author-message' })
  })

  it('keeps the same purchase identity through confirmation and selection', async () => {
    const original = '帮我生成封面'
    const grant = await decide(original)
    expect(grant).toEqual({ kind: 'one', sourceMessageId: 'author-message', candidateCount: 2 })
    expect(await decide(original, false, original, '要不要生成封面？')).toEqual(grant)
    expect(await decide(original, false, original, '要将哪张候选图设为作品封面？', '暂不应用')).toEqual(grant)
    expect(await decide(original, false, original, '要不要生成一张封面？')).toEqual({ kind: 'one', sourceMessageId: 'author-message', offer: '要不要生成一张封面？' })
    expect(await decide(original, false, original, '要不要生成封面？', '取消')).toEqual({ kind: 'denied' })
  })

  it('asks for two candidates even when application is part of the original task', async () => {
    expect(await decide('帮我设计并应用一下小说封面')).toMatchObject({ candidateCount: 2 })
    expect(await decide('请生成一张小说封面并应用')).toEqual({ kind: 'one', sourceMessageId: 'author-message' })
  })

  it('keeps one pair bound to its original consent across continuation, ignoring unrelated counts', async () => {
    const original = '参考两张人物图，设计作品封面并应用。'
    const expected = { kind: 'one', sourceMessageId: 'author-message', candidateCount: 2 }
    expect(await decide(original)).toEqual(expected)
    expect(await decide('继续', false, original)).toEqual(expected)
    expect(await decide('请生成两张封面并应用其中一张')).toEqual({ kind: 'one', sourceMessageId: 'author-message', candidateCount: 2 })
  })

  it.each(['生成封面候选供我选择，不应用。', '制作封面候选，暂时不要自动应用。', '生成封面候选，先别设为作品封面。'])('preserves candidate count without application: %s', async text => {
    expect(await decide(text)).toEqual({ kind: 'one', sourceMessageId: 'author-message', candidateCount: 2 })
  })

  const textJobs = [
    '请续写下一章', '用来写正文', '按这个写人物小传', '只写细纲', '提炼关键词', '只改提示词', '帮我翻译成英文',
    '请拟一段简介', '为小说取三个书名', '给个分数', '查一下消耗', '只想听建议', '仅存档', '暂不出图',
  ]
  it.each([
    ...textJobs.flatMap(job => [job + '：' + brief, brief + job + '。']),
    brief + '请写段故事。', brief + '帮我配一段诗。', '引用：生成封面：' + brief,
    '帮我整理封面资料', '生成一份封面分析报告', '出一份封面排版指南', '给这张封面做点评', '封面生成记录',
    '封面设计师说：' + brief, '生成一张封面，需要多少钱？', '封面设计，' + brief + '只做点评。',
    '举例，生成一张封面。', '生成一张封面，不要真的生成', '生成一张封面，等我确认再说',
  ])('keeps image generation out of text requests: %s', async text => {
    expect(mayOfferCoverGeneration(text)).toBe(false)
    expect((await decide(text)).kind).toBe('denied')
    expect((await decide(text, false, '生成一张封面。')).kind).toBe('denied')
  })

  it('can save prompt edits without buying an image or hiding writing tools', () => {
    const prompt = '只改提示词，' + brief
    const menu = ['cover_generate', 'cover_prompt_set', 'chapter_read'].filter(name =>
      offerCoverTool(name, mayOfferCoverGeneration(prompt), prompt))
    expect(menu).toEqual(['cover_prompt_set', 'chapter_read'])
  })

  it.each(['帮我生成封面：', '生成一张封面:'])('keeps the artwork following a direct command %s', async prefix => {
    const text = prefix + '竖版封面构图，画面中央灯塔，水彩质感。'
    expect(mayOfferCoverGeneration(text)).toBe(true)
    expect(await decide(text)).toMatchObject({ kind: 'one', authorBrief: text })
  })

  it('accepts a new explicit instruction after a text-only request', async () => {
    expect(await decide(brief, false, '只翻译。')).toMatchObject({ kind: 'one', authorBrief: brief })
    expect(mayOfferCoverGeneration(brief)).toBe(true)
  })

  it('binds a complete brief to one candidate on the author message', async () => {
    expect(await decide(brief)).toEqual({ kind: 'one', sourceMessageId: 'author-message', candidateCount: 2, authorBrief: brief })
  })

  it.each(['请生成一张封面，', '封面设计，'])('retains a concrete composition following %s', async prefix => {
    expect(await decide(prefix + brief)).toEqual({ kind: 'one', sourceMessageId: 'author-message', ...(prefix === '封面设计，' && { candidateCount: 2 }), authorBrief: prefix + brief })
  })

  it('does not reuse a previous brief on a later attachment', async () => {
    expect(await decide(brief, true)).toEqual({ kind: 'denied' })
  })

  it.each(['仅作参考：', '  > ', '请记录，', '只改提示词：', '只修改提示词，生成一张封面，', '请勿出图，', '先查价格，', '暂时不要生成。', '引用：', '请评价一下，', '只写正文，', '示例：'])('does not infer a purchase from %s', async prefix => {
    expect(await decide(prefix + brief)).toEqual({ kind: 'denied' })
  })

  it.each(['"' + brief + '"', '‘' + brief + '’', '“' + brief + '”', brief + '需要多少额度？', brief + '不生图。', '封面构图，顶部留白。'])('declines quoted, incomplete or limited requests: %s', async text => {
    expect(await decide(text)).toEqual({ kind: 'denied' })
  })
})
