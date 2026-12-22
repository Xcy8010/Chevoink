import { describe, expect, it, vi } from 'vitest'
import { chapterPreviewDraft, chapterPreviewSink } from '../../api/lib/agent/chapter-preview'
import { readAgentWait } from '../../api/lib/agent/runtime-wait'

describe('live chapter snapshots', () => {
  it('only shows the prose string, waiting for incomplete escapes and surrogate pairs', () => {
    const raw = '{"chapterId":"ch","other":"hidden","content":"他\\n说\\"好\\uD83D'
    expect(chapterPreviewDraft('chapter_write', raw)).toEqual({
      kind: 'chapter', targetId: 'ch', toolName: 'chapter_write', content: '他\n说"好',
    })
    expect(chapterPreviewDraft('chapter_write', raw + '\\uD')).toMatchObject({ content: '他\n说"好' })
    expect(chapterPreviewDraft('chapter_write', raw + '\\uDE00\\')).toMatchObject({ content: '他\n说"好😀' })
    expect(chapterPreviewDraft('chapter_append', '{"content":"松涛')).toMatchObject({ content: '松涛', targetId: undefined })
    expect(chapterPreviewDraft('chapter_create', '{"title":"雨","content":"下雨了。')).toMatchObject({ title: '雨', content: '下雨了。' })
    expect(chapterPreviewDraft('chapter_append', '{"content":"松涛","chapterId":"cha')).toBeUndefined()
    expect(chapterPreviewDraft('chapter_write', '{"extra":{"content":"hidden')).toBeUndefined()
    expect(chapterPreviewDraft('memory_save', raw)).toBeUndefined()
  })

  it.each([true, false])('sends only the public introduction with the first draft when silent=%s', async silent => {
    const publish = vi.fn(async (_value: unknown) => {})
    const sink = chapterPreviewSink('m', ['chapter_write'], publish)
    sink.onChunk({ type: 'reasoning-delta', delta: 'internal' })
    if (!silent) sink.onChunk({ type: 'text-delta', delta: '<activity-title>写第一章</activity-title>\n我从码头写起。' })
    sink.onChunk({ type: 'tool-call-start', id: 'c', name: 'chapter_write' })
    sink.onChunk({ type: 'tool-call-arguments-delta', id: 'c', delta: '{"content":"码头' })
    await sink.close()
    expect(publish.mock.calls[0][0]).toHaveProperty('draft')
    if (silent) expect(publish.mock.calls[0][0]).not.toHaveProperty('preface')
    else expect(publish.mock.calls[0][0]).toMatchObject({ preface: '我从码头写起。' })
  })

  it('publishes the trailing burst without requiring another provider packet', async () => {
    vi.useFakeTimers()
    try {
      const publish = vi.fn((_snapshot: unknown) => Promise.resolve())
      const sink = chapterPreviewSink('m', ['chapter_write'], publish)
      sink.onChunk({ type: 'tool-call-start', id: 'w', name: 'chapter_write' })
      const push = (delta: string) => sink.onChunk({ type: 'tool-call-arguments-delta', id: 'w', delta })
      push('{"content":"')
      push('春')
      push('风又绿江南岸')
      expect(publish).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(500)
      expect(publish.mock.calls.at(-1)?.[0]).toMatchObject({ draft: { content: '春风又绿江南岸' } })
      push('。')
      await sink.close()
      await vi.advanceTimersByTimeAsync(600)
      expect(publish).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('coalesces provider batches and does not mix distinct calls, text or reasoning', async () => {
    const publish = vi.fn(async () => {})
    const sink = chapterPreviewSink('m', ['chapter_write'], publish)
    const send = (delta: string, id = 'writer') => sink.onChunk({ type: 'tool-call-arguments-delta', id, delta })
    sink.onChunk({ type: 'tool-call-start', id: 'other', name: 'chapter_create' })
    sink.onChunk({ type: 'tool-call-start', id: 'writer', name: 'chapter_write' })
    send('{"content":"private"}', 'other')
    sink.onChunk({ type: 'reasoning-delta', delta: 'private' })
    send('{"content":"海')
    send('边')
    expect(publish).toHaveBeenCalledExactlyOnceWith({ callId: 'writer', messageId: 'm', draft: {
      kind: 'chapter', toolName: 'chapter_write', targetId: undefined, content: '海' } })
    await sink.close()
    send('滩')
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('only passes the current epoch to a viewer of the dispatched run, without another idle query', async () => {
    const receive = vi.fn()
    const viewer = { userId: 'u', receive }
    const snapshot = { epoch: '3', callId: 'c', messageId: 'm', draft: { kind: 'chapter', content: '雨' } }
    const row = { id: 'p', type: 'chapter.preview', publishedAt: new Date(), operationId: 'op', payload: snapshot }
    const lease = vi.fn().mockResolvedValueOnce({ epoch: 3n }).mockResolvedValueOnce({ epoch: 4n })
    const find = vi.fn().mockResolvedValueOnce(row).mockResolvedValueOnce(row).mockResolvedValue(null)
    const db = { agentExecutionOutbox: { findFirst: find }, agentRunLease: { findFirst: lease } } as unknown as Parameters<typeof readAgentWait>[0]
    await readAgentWait(db, 'r', viewer)
    expect(lease).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      runId: 'r', run: expect.objectContaining({ userId: 'u', status: 'running' }),
    }) }))
    expect(receive).toHaveBeenCalledWith('p', snapshot)
    await readAgentWait(db, 'r', viewer)
    expect(receive).toHaveBeenCalledTimes(1)
    find.mockClear()
    await readAgentWait(db, 'r', viewer)
    expect(find).toHaveBeenCalledTimes(1)
  })
})
