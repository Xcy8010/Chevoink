import type { Prisma } from '@prisma/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { readLibrary } from '../../api/lib/ink-assistant/library.js'
import { replayableSearch } from '../../api/lib/ink-assistant/lookup-tools.js'
import type { HistoryRow } from '../../api/lib/ink-assistant/task-history-rows.js'
import { address, command, fixture, origin, receipt } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const fake = vi.hoisted(() => ({ version: vi.fn(), read: vi.fn(), extract: vi.fn(), rules: vi.fn(), query: vi.fn() }))
vi.mock('../../api/lib/agent-attachment-storage.js', async original => ({
  ...await original<typeof import('../../api/lib/agent-attachment-storage.js')>(), readAuthorizedAgentAttachment: fake.read,
}))
vi.mock('../../api/lib/ink-assistant/task-history-object.js', () => ({ fileVersion: fake.version }))
vi.mock('../../api/lib/agent/tools/document-attachment.js', () => ({ readChatAttachment: fake.extract }))
vi.mock('../../api/lib/agent/personalization.js', () => ({ readPersonalizationRules: fake.rules }))

const file = '灯塔手记.txt'
const url = '/api/uploads/agent-attachments/a/example.txt'
const first: HistoryRow = { id: 'first', slot: 1, thread: 'thread', novel: 'book', title: '白昼', book: '夜航',
  at: new Date(origin - 5000), kind: 'attachment', data: { kind: 'file', name: file, url }, position: 1, total: 1 }
const second = { ...first, id: 'second', at: new Date(origin - 1000), data: { ...first.data, url: url.replace('example', 'second') } }
const db = { $queryRaw: fake.query } as unknown as Prisma.TransactionClient
const body = (keyword = file) => nativeCall('ink_find', {
  area: 'task_history', view: 'attachments', attachmentText: true, current: 'session', keyword,
})
const operation = { name: 'ink_find', args: { purpose: 'attachment_body', current: 'session', file } }
const request = (text: string) => command({ kind: 'chat', text, ...address })
const explicit = '请读当前会话里“灯塔手记.txt”的正文。'
const labels = [first, second].map((row, i) => '附件' + (i + 1) + '（' + row.at.toISOString() + '）')

beforeEach(() => {
  fake.query.mockReset().mockResolvedValue([first])
  fake.rules.mockReset().mockResolvedValue([])
  fake.version.mockReset().mockResolvedValue('a'.repeat(64))
  fake.read.mockReset().mockResolvedValue(Buffer.from('synthetic'))
  fake.extract.mockReset().mockResolvedValue({ text: '一段合成样本', totalChars: 6 })
})

async function setup() {
  const f = fixture()
  await f.adopt()
  f.studio.library.mockImplementation((owner, query) => readLibrary(db, owner, query, async () => []))
  f.studio.readable.mockImplementation(async (_, refs) => ({
    books: new Set(['book']), sessions: new Map([['thread', 'book']]), chapters: new Map(),
    assets: new Set(refs.assets?.keys()),
  }))
  return f
}

async function confirmBody(f: Awaited<ReturnType<typeof setup>>) {
  const row = [...f.store.read().entries.values()].at(-1)!
  expect(row.actionOffer?.action.kind).toBe('historyDocument')
  expect(fake.read).not.toHaveBeenCalled()
  expect(fake.extract).not.toHaveBeenCalled()
  expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain('一段合成样本')
  const count = f.model.prepare.mock.calls.length
  f.post.mockResolvedValueOnce(receipt('读好了。'))
  const confirm = command({ kind: 'actionConfirm', offerId: row.turn.id })
  await f.service.execute('a', confirm)
  expect(f.model.prepare.mock.calls).toHaveLength(count + 1)
  const draft = f.model.prepare.mock.calls.at(-1)![0]
  expect(draft.tools?.length ?? 0).toBe(0)
  expect(draft.messages.at(-1)?.content).toContain('一段合成样本')
  expect(JSON.stringify(f.store.read().entries.get(confirm.id))).not.toMatch(/uploads|一段合成样本/)
  await f.boot().execute('a', confirm)
  expect(fake.read).toHaveBeenCalledOnce()
  expect(f.model.prepare.mock.calls).toHaveLength(count + 1)
}

it.each([
  ['当前会话有几份 txt 附件？', 'question', 'txt'],
  ['当前会话里有灯塔手记.txt 吗？', 'question', file],
  ['当前会话的灯塔手记.txt 不要打开。', 'denial', file],
  ['之前要你看当前会话的灯塔手记.txt，算了。', 'withdrawal', file],
  ['请转述“请读当前会话的灯塔手记.txt 正文”。', 'decision', file],
  ['标题《请读当前会话的灯塔手记.txt 正文》怎么样？', 'decision', file],
  ['请读当前会话的灯塔手记.txt 正文', 'decision', 'txt'],
])('never treats an executor proposal as consent for %s', async (text, speech, keyword) => {
  const f = await setup()
  f.review.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('report_identity_requests', {
    changes: [], operations: [{ ...operation, source: text, speech, effective: 'now', authority: 'speaker' }],
  })] })
  queueTools(f, [[body(keyword)]])
  const req = request(text)
  await f.service.execute('a', req)
  expect(f.studio.library).not.toHaveBeenCalled()
  expect(fake.read).not.toHaveBeenCalled()
  expect(fake.extract).not.toHaveBeenCalled()
  expect(f.store.read().entries.get(req.id)?.tools?.steps[0]).toMatchObject({ state: 'failed', error: 'denied' })
})

it('does not review inventory, but requires a current independent receipt to read a body', async () => {
  const f = await setup()
  const inventory = nativeCall('ink_find', { area: 'task_history', view: 'attachments', current: 'session' })
  queueTools(f, [[inventory]])
  await f.service.execute('a', request('列一下当前会话附件。'))
  expect(f.review).not.toHaveBeenCalled()
  expect(fake.read).not.toHaveBeenCalled()
  expect(replayableSearch(inventory)).toBe(true)
  expect(replayableSearch(body())).toBe(false)
  directReview(f, operation)
  queueTools(f, [[body()]])
  const req = request(explicit)
  await f.service.execute('a', req)
  expect(f.review).toHaveBeenCalledOnce()
  await confirmBody(f)
  expect(fake.read).toHaveBeenCalledWith(url, 'a', db)
  expect(fake.extract).toHaveBeenCalledOnce()
  const review = f.model.prepare.mock.calls.find(([draft]) => draft.tools?.[0]?.function.name === 'report_identity_requests')![0]
  expect(review.messages.at(-1)?.content).toBe(explicit)
  expect(JSON.stringify(review.messages)).not.toMatch(/uploads|一段合成样本|列一下当前会话附件/)
  expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('一段合成样本')
  expect(JSON.stringify(f.store.read().entries.get(req.id))).not.toMatch(/uploads|一段合成样本/)
  await f.boot().execute('a', req)
  expect(fake.read).toHaveBeenCalledOnce()
  expect(f.review).toHaveBeenCalledOnce()
})

it.each(['selected', 'stale', 'moved', 'changed', 'wrong', 'unshown', 'revoked', 'tampered', 'withdrawn'])(
  'requires a fresh, displayed and independently selected duplicate file (%s)', async mode => {
    const f = await setup()
    fake.query.mockResolvedValueOnce([second, first])
    directReview(f, operation)
    queueTools(f, [[body()]], mode === 'unshown' ? '请选择附件。' : labels.join('，'))
    const req = request(explicit)
    await f.service.execute('a', req)
    const prior = f.store.read().entries.get(req.id)!
    expect(prior.historyQuery?.taskHistory?.fileList?.proof).toBeTruthy()
    expect(fake.read).not.toHaveBeenCalled()
    if (mode === 'stale') f.state.now += 300001
    if (mode === 'revoked') fake.rules.mockResolvedValue([{ toolName: 'read_file', permission: 'ask' }])
    if (mode === 'tampered') await f.store.locked('a', async tx => {
      const saved = (await tx.entry(req.id))!
      saved.historyQuery!.taskHistory!.pins![1].key = 'tampered'
      await tx.save(saved)
    })
    fake.query.mockResolvedValueOnce([first, mode === 'changed' ? { ...second, slot: 4 } : second])
    if (mode !== 'withdrawn') directReview(f, { name: 'ink_find', args: { purpose: 'attachment_body', item: mode === 'wrong' ? 1 : 2 } })
    queueTools(f, [[nativeCall('ink_find', { area: 'task_history', attachmentText: true, item: 2 })]])
    await f.act({ kind: 'chat', ...address, sessionId: mode === 'moved' ? 'other' : 'thread',
      text: mode === 'withdrawn' ? '先别打开' : '请读第2号附件正文。' })
    if (mode === 'selected') {
      fake.query.mockResolvedValue([first, second])
      await confirmBody(f)
      expect(fake.read).toHaveBeenCalledOnce()
      expect(fake.read).toHaveBeenCalledWith(second.data.url, 'a', db)
      expect(fake.extract).toHaveBeenCalledOnce()
    } else expect(fake.read).not.toHaveBeenCalled()
  })
