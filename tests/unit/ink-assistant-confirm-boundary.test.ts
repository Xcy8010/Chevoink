import { expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { readLibrary } from '../../api/lib/ink-assistant/library.js'
import { address, command, fixture, origin } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const read = vi.hoisted(() => vi.fn())
vi.mock('../../api/lib/ink-assistant/task-history-object.js', () => ({ fileVersion: async () => 'synthetic-version' }))
vi.mock('../../api/lib/agent/personalization.js', () => ({ readPersonalizationRules: async () => [] }))
vi.mock('../../api/lib/agent-attachment-storage.js', async original => ({
  ...await original<typeof import('../../api/lib/agent-attachment-storage.js')>(), readAuthorizedAgentAttachment: read,
}))

it.each(['cancel', 'expire'] as const)('two erroneous approvals still cannot change quiet hours after %s', async mode => {
  const f = fixture()
  await f.adopt()
  const args = { target: 'daily', silence: { start: 1320, end: 480, zone: 'Asia/Shanghai' } }
  directReview(f, { name: 'assistant_silence', args })
  queueTools(f, [[discover('assistant_silence')], [nativeCall('assistant_silence', args)]], '收到。')
  const req = command({ kind: 'chat', text: '不要每天晚上十点到次日八点静音。', zone: args.silence.zone })
  await f.service.execute('a', req)
  const row = f.store.read().entries.get(req.id)
  expect(row?.actionOffer?.action.kind).toBe('quiet')
  expect(row?.actionConsumedBy).toBeUndefined()
  expect(f.store.read().account).toMatchObject({ version: 1, silence: null })
  if (mode === 'cancel') await f.act({ kind: 'actionCancel', offerId: req.id })
  else f.state.now += 300001
  await f.boot().execute('a', command({ kind: 'actionConfirm', offerId: req.id }))
  expect(f.store.read().account).toMatchObject({ version: 1, silence: null })
})

it.each([
  ['请不要打开当前会话的灯塔笔记.txt。', false],
  ['当前会话里的灯塔笔记.txt，先别打开。', true],
] as const)('never opens a historical file after a denial or replay: %s', async (text, proposed) => {
  const f = fixture()
  await f.adopt()
  const file = '灯塔笔记.txt'
  const db = { $queryRaw: async () => [{ id: 'doc', slot: 1, thread: 'thread', novel: 'book', title: '白昼', book: '夜航',
    at: new Date(origin - 5000), kind: 'attachment', data: { kind: 'file', name: file,
      url: '/api/uploads/agent-attachments/a/example.txt' }, position: 1, total: 1 }] } as unknown as Prisma.TransactionClient
  f.studio.library.mockImplementation((owner, query) => readLibrary(db, owner, query, async () => []))
  f.studio.readable.mockImplementation(async (_, refs) => ({
    books: new Set(['book']), sessions: new Map([['thread', 'book']]), chapters: new Map(),
    assets: new Set(refs.assets?.keys()),
  }))
  directReview(f, { name: 'ink_find', args: { purpose: 'attachment_body', current: 'session', file } })
  queueTools(f, [[nativeCall('ink_find', { area: 'task_history', current: 'session', view: 'attachments',
    attachmentText: true, keyword: file })]], '没有读取正文。')
  const req = command({ kind: 'chat', ...address, text })
  await f.service.execute('a', req)
  if (proposed) expect(f.store.read().entries.get(req.id)?.actionOffer?.action.kind).toBe('historyDocument')
  else expect(f.studio.library).not.toHaveBeenCalled()
  await f.boot().execute('a', req)
  await f.act({ kind: 'actionCancel', offerId: req.id })
  await f.boot().execute('a', command({ kind: 'actionConfirm', offerId: req.id }))
  expect(read).not.toHaveBeenCalled()
})
