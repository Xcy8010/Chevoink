import express from 'express'
import request from 'supertest'
import { beforeEach, expect, it, vi } from 'vitest'
import router from '../../api/routes/novels.js'
import { DataAccessError } from '../../api/lib/prisma.js'
import { notifyChapterSaved } from '../../api/lib/chapter-revision-stream.js'

const db = vi.hoisted(() => ({
  novel: { findUnique: vi.fn(), update: vi.fn() },
  chapter: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  $queryRaw: vi.fn(), $transaction: vi.fn(),
}))
vi.mock('../../api/lib/prisma.js', async original => ({
  ...await original<typeof import('../../api/lib/prisma.js')>(), prisma: db,
}))
vi.mock('../../api/lib/auth-session.js', async original => {
  const auth = await original<typeof import('../../api/lib/auth-session.js')>()
  return { ...auth, requireSessionUserId: (req: express.Request) => req.get('x-test-user') ?? auth.requireSessionUserId(req) }
})
vi.mock('../../api/lib/chapter-revision-stream.js', () => ({ notifyChapterSaved: vi.fn() }))
vi.mock('../../api/lib/creation-failure.js', () => ({ recordCreationFailure: vi.fn(), studioStage: () => null }))

const app = express().use(express.json()).use('/api/novels', router)
const path = '/api/novels/n/chapters/c'
const patch = (body: object, user = 'owner') => request(app).patch(path).set('x-test-user', user).send(body)
const form = { expectedRevision: 4, title: 'Title', summary: '', content: 'test', status: 'draft', visibility: 'private' }
const initial = { id: 'c', novelId: 'n', authorId: 'owner', title: 'Title', summary: null, content: 'test',
  wordCount: 4, status: 'draft', visibility: 'private', publishedAt: null, revision: 4 }
let row = { ...initial }

beforeEach(() => {
  vi.resetAllMocks()
  row = { ...initial }
  db.novel.findUnique.mockResolvedValue({ id: 'n', authorId: 'owner' })
  db.$queryRaw.mockResolvedValue([{ id: 'n' }])
  db.$transaction.mockImplementation(async work => {
    const previous = row
    try { return await work(db) } catch (error) { row = previous; throw error }
  })
  db.chapter.findFirst.mockImplementation(({ where }) =>
    where.id === row.id && (where.revision === undefined || where.revision === row.revision) ? { ...row } : null)
  db.chapter.findMany.mockImplementation(() => [row])
  db.chapter.updateMany.mockImplementation(({ where, data }) => {
    if (where.AND[0].revision !== row.revision) return { count: 0 }
    row = { ...row, ...data, revision: row.revision + data.revision.increment }
    return { count: 1 }
  })
})

it('checks authentication, form types and ownership before reading the chapter', async () => {
  await request(app).patch(path).send({ content: false }).expect(401)
  for (const body of [{ expectedRevision: '4' }, { expectedRevision: 0 }, { content: 42 }]) {
    await patch(body).expect(400)
  }
  expect(db.novel.findUnique).not.toHaveBeenCalled()
  await patch(form, 'other').expect(403)
  expect(db.chapter.findFirst).not.toHaveBeenCalled()
  expect(notifyChapterSaved).not.toHaveBeenCalled()
})

it('rechecks full and legacy identical forms under lock without writes or notifications', async () => {
  for (const body of [form, { ...form, authorId: 'other', revision: 8 }, { content: 'test' }]) {
    const response = await patch(body).expect(200)
    expect(response.body.data.chapter).toMatchObject({ id: 'c', authorId: 'owner', revision: 4, summary: null })
  }
  expect(db.$queryRaw).toHaveBeenCalledTimes(3)
  expect(db.chapter.updateMany).not.toHaveBeenCalled()
  expect(db.novel.update).not.toHaveBeenCalled()
  expect(notifyChapterSaved).not.toHaveBeenCalled()
})

it('publishes only the committed revision, rejects a stale retry and accepts an identical current retry silently', async () => {
  const body = { expectedRevision: 4, content: 'changed' }
  const response = await patch(body).expect(200)
  expect(response.body.data.chapter).toMatchObject({ revision: 5, content: body.content, wordCount: 7 })
  const retry = await patch(body).expect(409)
  expect(retry.body.error.code).toBe('CHAPTER_REVISION_CONFLICT')
  await patch({ ...body, expectedRevision: 5 }).expect(200)
  expect(db.novel.update).toHaveBeenCalledTimes(1)
  expect(db.chapter.updateMany).toHaveBeenCalledTimes(1)
  expect(notifyChapterSaved).toHaveBeenCalledExactlyOnceWith('owner', 'n', 'c', 5)
})

it('returns missing and concurrent archive errors without announcing a save', async () => {
  db.chapter.findFirst.mockResolvedValueOnce(null)
  await patch(form).expect(404)
  db.chapter.findFirst.mockResolvedValueOnce(initial).mockResolvedValueOnce(null)
  await patch(form).expect(409)
  expect(db.chapter.updateMany).not.toHaveBeenCalled()
  expect(notifyChapterSaved).not.toHaveBeenCalled()
})

it('publishes neither the rejected stats update nor an uncommitted revision', async () => {
  db.novel.update.mockRejectedValueOnce(new DataAccessError(503, 'STATS_UNAVAILABLE', 'Unavailable'))
  await patch({ ...form, content: 'changed' }).expect(503)
  expect(row).toEqual(initial)
  expect(notifyChapterSaved).not.toHaveBeenCalled()
})

it('allows only one of two writers racing from the same revision to notify', async () => {
  // Both HTTP handlers see revision 4. Serialize their subsequent transactions as the novel lock would.
  const ready = Promise.withResolvers<void>()
  db.chapter.findFirst.mockImplementationOnce(async () => { await ready.promise; return initial })
    .mockImplementationOnce(() => { ready.resolve(); return initial })
  let tail = Promise.resolve()
  db.$transaction.mockImplementation(work => {
    const next = tail.then(() => work(db))
    tail = next.then(() => undefined, () => undefined)
    return next
  })
  const results = await Promise.all(['first', 'second'].map(content => patch({ expectedRevision: 4, content })))
  expect(results.map(result => result.status).sort()).toEqual([200, 409])
  expect(row.content).toEqual(results.find(result => result.status === 200)?.body.data.chapter.content)
  expect(db.chapter.updateMany).toHaveBeenCalledTimes(2)
  expect(db.novel.update).toHaveBeenCalledTimes(1)
  expect(notifyChapterSaved).toHaveBeenCalledExactlyOnceWith('owner', 'n', 'c', 5)
})
