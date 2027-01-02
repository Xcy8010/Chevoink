import { describe, expect, it, vi } from 'vitest'
import { fixture, receipt } from './ink-assistant.fixture.js'
import { edit } from '../../api/lib/ink-assistant/workbench-input.js'
import { ALL_NOVEL_TAGS, MAX_NOVEL_TAGS } from '../../shared/contracts/novel-tags.js'
import { createNovelSchema } from '../../shared/contracts/schemas.js'
import { appendBookInfo } from '../../api/lib/novel-import/append.js'

describe('publication review', () => {
  const input = { owner: 'a', novelId: 'book', chapterId: 'chapter', title: '潮声', content: '灯光熄灭。', executionId: 'job', isCurrent: async () => true }
  it('checks the actual manuscript once and never puts the internal verdict in chat', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('{"ready":true}'))
    expect(await f.service.reviewPublication(input)).toEqual({ ready: true })
    expect(await f.boot().reviewPublication(input)).toEqual({ ready: false })
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.store.read().charges).toHaveLength(1)
    expect(JSON.stringify(await f.view())).not.toContain('ready')
  })
  it('delivers only the model question and checks cancellation again before sending', async () => {
    const f = fixture()
    await f.adopt()
    const question = '潮声这一章结尾还缺一段，你想补完再发吗？'
    f.post.mockResolvedValue(receipt(JSON.stringify({ ready: false, question })))
    expect(await f.service.reviewPublication(input)).toEqual({ ready: false, question })
    const isCurrent = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false)
    expect(await f.service.reviewPublication({ ...input, executionId: 'revoked', isCurrent })).toEqual({ ready: false })
    expect((await f.view()).turns.filter(t => t.reply.text === question)).toHaveLength(1)
  })
  it('stops before billing when cancelled', async () => {
    const f = fixture()
    await f.adopt()
    expect(await f.service.reviewPublication({ ...input, isCurrent: async () => false })).toEqual({ ready: false })
    expect(f.post).not.toHaveBeenCalled()
  })
})
describe('novel tags', () => {
  it.each([0, 6, 10, 11, 12, 13])('validates %i distinct tags after trimming and deduplication', count => {
    expect(MAX_NOVEL_TAGS).toBe(12)
    const items = ALL_NOVEL_TAGS.slice(0, count)
    const tags = count ? [...items, ' ' + items[0] + ' '] : []
    const result = createNovelSchema.safeParse({ title: '潮声', summary: '简介', tags })
    expect(result.success).toBe(count <= 12)
    if (result.success) expect(result.data.tags).toEqual(items)
    expect(edit.safeParse({ book: '潮声', change: { action: 'novel_update_meta', tags } }).success).toBe(count <= 12)
    const info = appendBookInfo({ summary: '', tagNames: items.slice(0, 1) }, { tags: items.slice(1) })
    expect(info.cards).toEqual([])
    if (count > 1) expect(info.selection.tags).toEqual(items)
  })
})
