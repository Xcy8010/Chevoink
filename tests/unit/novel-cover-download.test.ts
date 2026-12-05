import express from 'express'
import request from 'supertest'
import { beforeEach, expect, it, vi } from 'vitest'
import novelsRouter from '../../api/routes/novels.js'
import { readNovelCoverBuffer } from '../../api/lib/novel-cover-storage.js'

vi.mock('../../api/lib/novel-cover-storage.js', () => ({
  readNovelCoverBuffer: vi.fn(),
  storeNovelCoverDataUrl: vi.fn(),
}))

const app = express().use('/api/novels', novelsRouter)
const candidate = 'b08b1f01-94cc-4252-9ec4-ad8c2172ce61.webp'

beforeEach(() => vi.mocked(readNovelCoverBuffer).mockReset())

it('serves the public managed cover as an attachment with its original format', async () => {
  const buffer = Buffer.from('RIFF\x10\x00\x00\x00WEBPfixture')
  vi.mocked(readNovelCoverBuffer).mockResolvedValue({ buffer, extension: 'webp' })
  const response = await request(app).get(`/api/novels/cover-download/${candidate}`)
    .buffer(true).parse((incoming, done) => {
      const chunks: Buffer[] = []
      incoming.on('data', chunk => chunks.push(chunk))
      incoming.on('end', () => done(null, Buffer.concat(chunks)))
    })
  expect(response.status).toBe(200)
  expect(response.headers['content-type']).toBe('image/webp')
  expect(response.headers['content-disposition']).toMatch(/^attachment;.*\.webp/)
  expect(response.body).toEqual(buffer)
  expect(readNovelCoverBuffer).toHaveBeenCalledExactlyOnceWith(`/api/uploads/novel-covers/${candidate}`)
})

it('returns 404 for a missing cover', async () => {
  vi.mocked(readNovelCoverBuffer).mockResolvedValue(null)
  await request(app).get(`/api/novels/cover-download/${candidate}`).expect(404)
})

it.each(['..%2Favatars%2Fabc.webp', 'abc.thumb.webp', 'abc.svg'])('rejects filenames outside the managed cover format (%s)', async filename => {
  await request(app).get(`/api/novels/cover-download/${filename}`).expect(404)
  expect(readNovelCoverBuffer).not.toHaveBeenCalled()
})
