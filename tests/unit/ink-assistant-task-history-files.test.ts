import type { Prisma } from '@prisma/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { readableAssets, sourceKey, type Source } from '../../api/lib/ink-assistant/catalog-access.js'
import { readLibrary } from '../../api/lib/ink-assistant/library.js'
import type { LibraryQuery } from '../../api/lib/ink-assistant/catalog-query.js'
import { queryFor } from '../../api/lib/ink-assistant/lookup-tools.js'
import { authorizeDocument, grantConfirmedDocument } from '../../api/lib/ink-assistant/task-history-review.js'
import { decisions } from '../../api/lib/ink-assistant/direct-review.js'
import type { ToolContext } from '../../api/lib/ink-assistant/tool-contract.js'
import type { HistoryRow } from '../../api/lib/ink-assistant/task-history-rows.js'

const fake = vi.hoisted(() => ({
  version: vi.fn(), read: vi.fn(), rules: vi.fn(), extract: vi.fn(), query: vi.fn(),
}))
vi.mock('../../api/lib/agent-attachment-storage.js', async original => ({
  ...await original<typeof import('../../api/lib/agent-attachment-storage.js')>(), readAuthorizedAgentAttachment: fake.read,
}))
vi.mock('../../api/lib/ink-assistant/task-history-object.js', () => ({ fileVersion: fake.version }))
vi.mock('../../api/lib/agent/tools/document-attachment.js', () => ({ readChatAttachment: fake.extract }))
vi.mock('../../api/lib/agent/personalization.js', () => ({ readPersonalizationRules: fake.rules }))

const url = '/api/uploads/agent-attachments/a/example.txt'
const row: HistoryRow = { id: 'file-id', title: '白昼', book: '夜航', thread: 's', novel: 'b', slot: 1, kind: 'attachment',
  data: { kind: 'file', name: '笔记.txt', url, size: 703 }, position: 1, total: 1, at: new Date() }
const db = { $queryRaw: fake.query } as unknown as Prisma.TransactionClient
const text = '读一下当前会话的附件“笔记.txt”的正文'
const read = async (query: LibraryQuery) => {
  if (query.taskHistory?.attachmentText) {
    const ctx = { owner: 'a', action: { kind: 'chat', text, novelId: 'b', sessionId: 's' },
      entry: { epoch: 1, version: 2, turn: { message: text } }, tx: { account: { epoch: 1, version: 2 } } } as ToolContext
    const grants = decisions(undefined, { names: ['ink_find'], version: 2 }, text, [{
      name: 'ink_find', args: { purpose: 'attachment_body', file: '笔记.txt', current: 'session' },
      source: text, speech: 'decision', effective: 'now', authority: 'speaker',
    }])
    expect(await authorizeDocument(ctx, query, grants)).toBe(true)
  }
  const count = fake.read.mock.calls.length
  const preview = await readLibrary(db, 'a', query, async () => [])
  expect(fake.read).toHaveBeenCalledTimes(count)
  if (!preview.documentOffer) return preview
  expect(JSON.stringify(preview.facts)).not.toMatch(/水渍|旧片段/)
  grantConfirmedDocument('a', query, preview.documentOffer)
  return readLibrary(db, 'a', query, async () => [])
}
const explicit = () => queryFor({ area: 'task_history', current: 'session', keyword: '笔记.txt', view: 'attachments', attachmentText: true },
  undefined, { kind: 'chat', text, novelId: 'b', sessionId: 's' })!
const active = new Map([['s', 'b']])
beforeEach(() => {
  fake.query.mockReset().mockImplementation(() => [{ ...row }])
  fake.version.mockReset().mockResolvedValue('a'.repeat(64))
  fake.read.mockReset().mockResolvedValue(Buffer.from('仅在测试中'))
  fake.rules.mockReset().mockResolvedValue([])
  fake.extract.mockReset().mockResolvedValue({ text: '靴子上有水渍。', totalChars: 7, notice: url })
})

it('reads one explicit document in the current transaction; permission and file changes invalidate replay', async () => {
  const inventory = await read(queryFor({ area: 'task_history', current: 'session', view: 'attachments' }, undefined,
    { kind: 'chat', text: '当前会话的全部附件', novelId: 'b', sessionId: 's' })!)
  expect(JSON.stringify(inventory.facts)).toContain('笔记.txt')
  expect(fake.read).not.toHaveBeenCalled()
  expect(explicit()).toMatchObject({ keyword: '笔记.txt', taskHistory: { view: 'attachments', attachmentText: true } })
  const result = await read(explicit())
  expect(fake.read).toHaveBeenCalledWith(url, 'a', db)
  expect(fake.rules).toHaveBeenCalledWith('a', db, 'share')
  expect(fake.extract).toHaveBeenCalledWith(expect.any(Buffer), 'example.txt', url, 0, expect.any(AbortSignal), expect.any(Number))
  expect(JSON.stringify(result.facts)).toContain('水渍')
  expect(JSON.stringify(result.facts)).not.toMatch(/uploads|file-id|owner|example/)
  const refs = result.dependencies.filter((ref): ref is Source => 'asset' in ref)
  expect(await readableAssets(db, 'a', refs, active)).toEqual(new Set(refs.map(sourceKey)))
  expect(fake.extract).toHaveBeenCalledTimes(1)
  fake.version.mockResolvedValueOnce('b'.repeat(64))
  expect((await readableAssets(db, 'a', refs, active)).size).toBe(0)
  fake.rules.mockResolvedValue([{ toolName: 'read_file', permission: 'ask' }])
  expect((await readableAssets(db, 'a', refs, active)).size).toBe(0)
  expect(JSON.stringify((await read(explicit())).facts)).not.toContain('水渍')
  expect(fake.extract).toHaveBeenCalledTimes(1)
})

it('never reads binary content when names collide or access belongs to another author', async () => {
  fake.query.mockResolvedValueOnce([{ ...row, total: 2 }, { ...row, id: 'other', position: 2, total: 2 }])
  expect(JSON.stringify((await read(explicit())).facts)).toContain('先按序号')
  fake.query.mockResolvedValueOnce([{ ...row, data: { ...row.data, url: url.replace('/a/', '/other/') } }])
  expect(JSON.stringify((await read(explicit())).facts)).not.toContain('笔记')
  expect(fake.read).not.toHaveBeenCalled()
})

it('rejects a bare request, a replayed query and legacy body references before opening a document', async () => {
  const query = explicit()
  const raw = () => readLibrary(db, 'a', query, async () => [])
  expect((await raw()).restricted).toBeTruthy()
  expect(fake.query).not.toHaveBeenCalled()
  const checked = await read(query)
  expect((await raw()).restricted).toBeTruthy()
  const legacy = checked.dependencies.flatMap(ref => 'asset' in ref && ref.asset === 'task-history' && ref.document
    ? [{ ...ref, document: ref.document.split(':').at(-1) }] : [])
  expect(legacy).toHaveLength(1)
  expect((await readableAssets(db, 'a', legacy, active)).size).toBe(0)
  expect(fake.read).toHaveBeenCalledOnce()
  expect(fake.extract).toHaveBeenCalledOnce()
})

it.each([{ thread: 'elsewhere' }, { novel: 'elsewhere' }, { data: { ...row.data, name: '旧笔记.txt' } },
  { data: { ...row.data, name: '笔记.txt.bak' } }, { data: { ...row.data, kind: 'image' } }])(
  'rejects loosely matched and unrelated rows even after independent review %o', async change => {
    fake.query.mockResolvedValueOnce([{ ...row, ...change }])
    const result = await read(explicit())
    expect(result.facts.任务历史).toMatchObject({ 本页: [] })
    expect(fake.read).not.toHaveBeenCalled()
  })

it('returns only a previously visible excerpt for a missing file and never falls back on a refused grant', async () => {
  fake.version.mockResolvedValue('missing')
  const card = { id: 'saved', slot: 1, version: '1', total: 1 }
  fake.query.mockResolvedValueOnce([row]).mockResolvedValueOnce([card])
    .mockResolvedValueOnce([row]).mockResolvedValueOnce([card]).mockResolvedValueOnce([{ ...card, excerpt: '旧片段' }])
  const saved = await read(explicit())
  expect(JSON.stringify(saved.facts)).toContain('旧片段')
  expect(JSON.stringify(saved.facts)).toContain('仅有会话中已展示的节选')
  expect(fake.extract).not.toHaveBeenCalled()
  expect(fake.read).not.toHaveBeenCalled()
  fake.version.mockResolvedValue('a'.repeat(64))
  fake.read.mockRejectedValueOnce({ code: 'FORBIDDEN' })
  expect(JSON.stringify((await read(explicit())).facts)).not.toContain('旧片段')
  expect(fake.query).toHaveBeenCalledTimes(7)
})

it('resolves the legacy attachment grant against the supplied transaction before attempting any file access', async () => {
  const { readAuthorizedAgentAttachment } = await vi.importActual<typeof import('../../api/lib/agent-attachment-storage.js')>(
    '../../api/lib/agent-attachment-storage.js')
  const findUnique = vi.fn().mockResolvedValue({ ownerUserId: 'a', revokedAt: new Date() })
  const tx = { legacyAgentAttachmentGrant: { findUnique } } as unknown as Prisma.TransactionClient
  const legacy = '/api/uploads/agent-attachments/legacy.txt'
  await expect(readAuthorizedAgentAttachment(legacy, 'a', tx)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(findUnique).toHaveBeenCalledWith({ where: { url: legacy } })
})
