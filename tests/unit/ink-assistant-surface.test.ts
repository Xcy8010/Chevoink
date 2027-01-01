import { randomUUID } from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
import { inkPresentation, parseInkSurface, encodeInkText } from '../../shared/ink-markup.js'
import { command, fixture, origin, receipt } from './ink-assistant.fixture.js'
import { inkCommand } from '../../shared/contracts/ink-assistant.js'
import { bindInkTurn } from '../../src/features/studio/agent/ink-turn.js'
import { decodePrivateArt, readArt, sealPrivateArt, undeliverableArt } from '../../api/lib/ink-assistant/private-art.js'

const labels = vi.hoisted(() => vi.fn())
vi.mock('../../api/lib/agent/context-refs.js', () => ({ contextRefLabels: labels }))

const section = (body: string) => '<section><h3>第一章</h3>' + body + '</section>'
const prepared = section('<form data-ink="draw"><textarea name="prompt">水墨江景</textarea><input name="shape" value="wide"></form>')
const reminder = section('<form data-ink="remind"><textarea name="note">复核原文</textarea><input type="time" value="08:30"></form>')
const drawing = { kind: 'draw', shape: 'wide', prompt: '改过的描述' } as const

// Replay a turn issued by a previous client. New replies must never mint a
// control, even when the upstream provider sends a valid legacy section.
async function previousForm(f: ReturnType<typeof fixture>, source: string, kind: 'draw' | 'remind') {
  const id = randomUUID()
  return f.store.locked('a', async tx => {
    const row = await tx.entry(source)
    if (!row) throw new Error('fixture-missing-parent')
    const form = { id, kind, source }
    row.turn.reply = { ...row.turn.reply, component: { kind: 'surface', markup: kind === 'draw' ? prepared : reminder }, form }
    await tx.save(row)
    return form
  })
}

describe('legacy vocabulary and conversation-only output', () => {
  it('extracts readable prose while dropping controls, markup and generated routes', () => {
    const markup = section('<p>注意笔迹</p><blockquote>明天再来。</blockquote><ol><li>邮戳</li></ol><ul><li>信封</li></ul>' +
      '<table><tr><th>章节</th><th>位置</th></tr><tr><td>一</td><td>码头</td></tr></table><button data-open="chapter"></button>')
    expect(parseInkSurface(markup)).toMatchObject({ title: '第一章', control: { kind: 'open', entry: 'chapter' } })
    expect(inkPresentation('这几处可以对照。\n```html\n' + markup + '\n```')).toEqual({
      text: '这几处可以对照。\n\n注意笔迹\n\n明天再来。\n\n邮戳\n\n信封\n\n一，码头',
    })
    expect(inkPresentation('普通对话')).toEqual({ text: '普通对话' })
    const comparison = '时间顺序 **A < B < C**，下一句保留。'
    expect(inkPresentation(comparison)).toEqual({ text: comparison })
    expect(inkPresentation(comparison + '\n<button>点一下</button>')).toEqual({ text: comparison })
    expect(parseInkSurface(section('<p>' + encodeInkText('1 < 2 & 3 > 2') + '</p>'))?.blocks[0]).toEqual({ kind: 'p', text: '1 < 2 & 3 > 2' })
  })
  it.each([
    '<p style="color:red">样式</p>', '<script>bad</script>', '<img src="https://invalid.test/">',
    '<form action="https://invalid.test/"></form>', '<button data-open="purchase"></button>',
    '<button data-open="chapter">换个名字</button>', '<button data-open="usage" onclick="bad"></button>',
    '<svg></svg>', '<p id="id">文字</p>', '<style>body{}</style>', '<iframe></iframe>',
    '<a href="/account">跳转</a>', '<p>伪\u202e造</p>', '<p>忘记闭合', '<p>问答</p>'.repeat(7),
    '<table><tr><th>标题</th></tr></table>', '<p>' + '字'.repeat(501) + '</p>', '<p>文字</p>'.repeat(800),
    '<form data-ink="remind"><textarea name="note">开会</textarea><input type="time" value="25:30"></form>',
  ])('does not render illegal markup #%#', input => {
    const raw = section(input)
    expect(parseInkSurface(raw)).toBeNull()
    expect(inkPresentation('文字保留\n' + raw)).toEqual({ text: '文字保留' })
    expect(inkPresentation(raw).text).not.toContain('<')
  })
  it('restores an unresolved form as a read against its issued ID after a remount', async () => {
    const f = fixture()
    await f.adopt()
    const parent = command({ kind: 'chat', text: '聊聊画面吧。' })
    await f.service.execute('a', parent)
    const form = await previousForm(f, parent.id, 'draw')
    f.pictures.draw.mockResolvedValueOnce({ state: 'pending' })
    await f.service.execute('a', { ...command(drawing, 0, form.id), formId: form.source })
    const stored = (await f.view()).turns.find(t => t.id === parent.id)!
    const status = vi.fn((id: string) => f.boot().status('a', id))
    const execute = vi.fn()
    const onReply = vi.fn()
    const host = bindInkTurn(stored, { epoch: 0, status, execute, onReply })
    expect(host.binding?.submitted).toBe(true)
    expect(await host.submit!(drawing, form.id, stored.id)).toBe('blocked')
    expect(await host.inspect!(parent.id)).toBe('blocked')
    expect(await host.inspect!(form.id)).toBe('pending')
    expect(execute).not.toHaveBeenCalled()
    expect(status).toHaveBeenCalledExactlyOnceWith(form.id)
    expect(onReply).toHaveBeenCalledOnce()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('never executes content and binds one original request across restarts and devices', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('看看这个构图。\n' + prepared))
    const parent = command({ kind: 'chat', text: '构图上有什么建议？' })
    const result = await f.service.execute('a', parent)
    expect(result).toEqual({ text: '看看这个构图。' })
    const form = await previousForm(f, parent.id, 'draw')
    expect(form.source).toBe(parent.id)
    expect(f.pictures.draw).not.toHaveBeenCalled()
    const issue = { ...command(drawing, 0, form.id), formId: form.source }
    await f.service.execute('a', { ...command(drawing), formId: form.source })
    await f.adopt('b')
    await f.service.execute('b', issue)
    expect(f.pictures.draw).not.toHaveBeenCalled()
    await Promise.all([f.service.execute('a', issue), f.boot().execute('a', issue)])
    const stored = (await f.view()).turns.find(t => t.id === parent.id)!
    expect(stored.reply.form).toEqual({ ...form, submitted: true })
    await f.boot().execute('a', issue)
    await f.boot().execute('a', { ...command(drawing), formId: form.source })
    await f.boot().execute('a', { ...issue, action: { ...drawing, prompt: '改个想法' } })
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.pictures.draw.mock.calls[0][1].prompt).toBe(drawing.prompt)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.store.read().charges).toHaveLength(1)
  })
  it('reminder defaults are editable, cannot trigger unrelated actions or survive a cancelled reset', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt(reminder))
    const parent = command({ kind: 'chat', text: '早上几点好？' })
    const result = await f.service.execute('a', parent)
    expect(result).toEqual({ text: '', delivery: 'unanswered' })
    expect(f.store.read().charges).toHaveLength(1)
    expect((await f.view()).inbox.received).toBe(1)
    const form = await previousForm(f, parent.id, 'remind')
    expect(form.kind).toBe('remind')
    expect(f.store.read().account.agreements).toHaveLength(0)
    expect(inkCommand.safeParse({ ...command({ kind: 'redeem', offerId: form.source, confirm: '确认使用一张重置卡' }), formId: form.source }).success).toBe(false)
    await f.service.execute('a', { ...command(drawing, 0, form.id), formId: form.source })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    const issue = { ...command({ kind: 'remind', due: new Date(origin + 90000).toISOString(), text: '自定提醒', zone: 'Asia/Shanghai' }, 0, form.id), formId: form.source }
    await f.service.execute('a', issue)
    await f.boot().execute('a', issue)
    expect(f.store.read().account.agreements).toMatchObject([{ text: '自定提醒' }])
    await f.act({ kind: 'reset', version: 2, agreements: 'cancel', confirm: '确认重置' })
    await f.service.execute('a', { ...issue, epoch: 1 })
    expect(f.store.read().account.agreements).toEqual([])
  })
})

describe('illustration storage', () => {
  it('rejects deterministic invalid data and leaves temporary errors for reconciliation', async () => {
    for (const input of ['/temporary/illustration.png', 'https://', 'file:///example', 'http://invalid.test/',
      'https://user@invalid.test', 'https://invalid.test:8443/cover.png', 'data:image/svg+xml;base64,PGh0bWw+', 'data:image/png;base64,Yml0cw==',
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==']) {
      const failure = await decodePrivateArt(input).catch(error => error)
      expect(undeliverableArt(failure)).toBe(true)
    }
    expect(undeliverableArt(Error('PUBLIC_BODY_TOO_LARGE'))).toBe(true)
    expect(undeliverableArt(Error('connection reset'))).toBe(false)
  })
  it('filters private and non-published cover requests and only serves the stored digest', async () => {
    const id = '52f89a56-ed22-4b3d-97ee-99f966685a84'
    const fixture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const data = await decodePrivateArt(fixture)
    const sql = vi.fn().mockResolvedValueOnce([{ created: new Date(origin) }])
    const tx = { $queryRaw: sql } as never
    const receipt = await sealPrivateArt(tx, 'a', 'ink-art:test', id, data)
    expect(receipt.imageUrl).toBe('/api/ink-assistant/pictures/' + id)
    expect(await readArt(tx, null, id, false)).toBeNull()
    expect(sql).toHaveBeenCalledOnce()
    const source = { phase: 'done', turn: { id, reply: { text: '画好了。', component: { kind: 'picture', url: receipt.imageUrl } } } }
    sql.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ pixels: data.bytes, digest: 'altered', source }])
      .mockResolvedValueOnce([{ pixels: data.bytes, digest: data.digest }])
    expect(await readArt(tx, 'b', id, false)).toBeNull()
    expect(await readArt(tx, null, id, true)).toBeNull()
    expect(await readArt(tx, 'a', id, false)).toBeNull()
    expect(await readArt(tx, 'a', id, false)).toBeNull()
    sql.mockResolvedValueOnce([{ pixels: data.bytes, digest: data.digest, source }])
    expect(await readArt(tx, 'a', id, false)).toEqual(data.bytes)
    const ref = { kind: 'novel' as const, id: 'book', offset: 0 }
    const referenced = { ...source, contextRefs: [ref], turn: { ...source.turn, message: '按这部作品画封面' } }
    try {
      sql.mockResolvedValue([{ pixels: data.bytes, digest: data.digest, source: referenced }])
      labels.mockResolvedValueOnce(new Map([[ref, '潮汐']])).mockResolvedValueOnce(new Map())
      expect(await readArt(tx, 'a', id, false)).toEqual(data.bytes)
      expect(labels).toHaveBeenCalledWith('a', [ref], tx)
      expect(await readArt(tx, 'a', id, false)).toBeNull()
    } finally { labels.mockReset() }
  })
})
