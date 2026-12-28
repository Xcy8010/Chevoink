import type { Prisma } from '@prisma/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { readableAssets, sourceKey, type Source } from '../../api/lib/ink-assistant/catalog-access.js'
import { readLibrary } from '../../api/lib/ink-assistant/library.js'
import { libraryRequest, type LibraryQuery } from '../../api/lib/ink-assistant/catalog-query.js'
import type { HistoryRow } from '../../api/lib/ink-assistant/task-history-rows.js'

const fake = vi.hoisted(() => ({
  read: vi.fn(), rules: vi.fn(), extract: vi.fn(), query: vi.fn(),
}))
vi.mock('../../api/lib/agent-attachment-storage.js', async original => ({
  ...await original<typeof import('../../api/lib/agent-attachment-storage.js')>(), readAuthorizedAgentAttachment: fake.read,
}))
vi.mock('../../api/lib/agent/tools/document-attachment.js', () => ({ readChatAttachment: fake.extract }))
vi.mock('../../api/lib/agent/personalization.js', () => ({ readPersonalizationRules: fake.rules }))

const url = '/api/uploads/agent-attachments/a/example.txt'
const row: HistoryRow = { id: 'file-id', title: '白昼', book: '夜航', thread: 's', novel: 'b', slot: 1, kind: 'attachment',
  data: { kind: 'file', name: '笔记.txt', url, size: 703 }, position: 1, total: 1, at: new Date() }
const db = { $queryRaw: fake.query } as unknown as Prisma.TransactionClient
const read = (query: LibraryQuery) => readLibrary(db, 'a', query, async () => [])
const explicit = () => libraryRequest('读一下当前会话的附件“笔记.txt”的正文', 'b', 's')!
const active = new Map([['s', 'b']])
beforeEach(() => {
  fake.query.mockReset().mockImplementation(() => [{ ...row }])
  fake.read.mockReset().mockResolvedValue(Buffer.from('仅在测试中'))
  fake.rules.mockReset().mockResolvedValue([])
  fake.extract.mockReset().mockResolvedValue({ text: '靴子上有水渍。', totalChars: 7, notice: url })
})

it('reads one explicit document in the current transaction; permission and file changes invalidate replay', async () => {
  const inventory = await read(libraryRequest('当前会话的全部附件', 'b', 's')!)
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
  fake.read.mockResolvedValueOnce(Buffer.from('已更改'))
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

it('returns only a previously visible excerpt for a missing file and never falls back on a refused grant', async () => {
  fake.read.mockRejectedValueOnce({ code: 'ATTACHMENT_NOT_FOUND' })
  fake.query.mockResolvedValueOnce([{ ...row }]).mockResolvedValueOnce([{ id: 'saved', slot: 1, excerpt: '旧片段', total: 1 }])
  const saved = await read(explicit())
  expect(JSON.stringify(saved.facts)).toContain('旧片段')
  expect(JSON.stringify(saved.facts)).toContain('仅有会话中已展示的节选')
  expect(fake.extract).not.toHaveBeenCalled()
  fake.read.mockRejectedValueOnce({ code: 'FORBIDDEN' })
  expect(JSON.stringify((await read(explicit())).facts)).not.toContain('旧片段')
  expect(fake.query).toHaveBeenCalledTimes(3)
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
