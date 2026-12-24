import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestCoverImages } from '../../api/lib/ai-service.js'
import { readImageResponse } from '../../api/lib/agent/provider-image-storage.js'
import { recoverYunshuImageResponse, yunshuImageRecoveryBinding } from '../../api/lib/yunshu-image-result.js'

const fetch = vi.hoisted(() => vi.fn())
vi.mock('undici', async original => ({ ...await original<object>(), fetch }))
const endpoint = 'https://yunshu.chevolink.com/v1/images/generations'
const edit = 'https://yunshu.chevolink.com/v1/images/edits'
const key = 'fixture-original-key-not-persisted'
const runtime = { apiKey: key, route: { provider: 'official', modelName: 'gpt-image-fixture', providerMode: 'mock', baseUrl: endpoint } }
const request = { prompt: 'synthetic cover', size: '768x1024', count: 1 }
const identity = () => ({ userId: 'fixture-owner', attemptId: randomUUID(), requestHash: 'a'.repeat(64) })
const body = JSON.stringify({ data: [{ url: 'https://fixture.invalid/image.png' }] })
let directory: string
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'chevoink-yunshu-image-test-'))
  vi.stubEnv('AGENT_IMAGE_RESPONSE_DIR', directory)
  fetch.mockReset()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('chevoink-yunshu-image-test-')) throw Error('Unexpected test directory')
  await rm(directory, { recursive: true, force: true })
})

it.each([endpoint, edit, 'https://yunshu.chevolink.com/v1/images/generations/', 'https://yunshu.chevolink.com.evil.invalid/v1/images/generations',
  'http://yunshu.chevolink.com/v1/images/generations', 'https://other.invalid/v1/images/edits'])('adds UUID only to the exact official request (%s)', async url => {
  fetch.mockResolvedValue(new Response(body, { status: 200 }))
  const id = randomUUID()
  await requestCoverImages({ ...runtime, route: { ...runtime.route, baseUrl: url } }, request, undefined, id)
  const [target, options] = fetch.mock.calls[0]
  expect(target).toBe(url)
  if (url === endpoint || url === edit) expect(options).toMatchObject({ redirect: 'error', headers: { 'X-Chevoink-Image-Request-Id': id, Authorization: 'Bearer ' + key } })
  else expect(options.headers).not.toHaveProperty('X-Chevoink-Image-Request-Id')
})

it('adds the stable UUID to the real multipart edit endpoint only', async () => {
  fetch.mockResolvedValue(new Response(body, { status: 200 }))
  const id = randomUUID()
  await requestCoverImages(runtime, { ...request, edit: { url: edit, images: [{ buffer: Buffer.from('fixture'), mime: 'image/png' }] } }, undefined, id)
  expect(fetch).toHaveBeenCalledExactlyOnceWith(edit, expect.objectContaining({ method: 'POST', redirect: 'error',
    headers: { Authorization: 'Bearer ' + key, 'X-Chevoink-Image-Request-Id': id } }))
})

it('recovers a complete original response by GET after no POST headers, reuses the same key and sealed attempt', async () => {
  const original = identity(), binding = yunshuImageRecoveryBinding(endpoint, original.attemptId, key)!
  expect(JSON.stringify(binding)).not.toContain(key)
  fetch.mockImplementation(async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json', 'X-Chevoink-Image-Result': 'ready' } }))
  const first = await recoverYunshuImageResponse(original, binding, key, Date.now() + 1000)
  const second = await recoverYunshuImageResponse(original, binding, key, Date.now() - 1)
  expect(first).toEqual(second)
  expect(first).toMatchObject({ kind: 'saved', saved: { body } })
  expect(await readImageResponse(original)).toMatchObject({ body })
  for (const call of fetch.mock.calls) expect(call).toEqual(['https://yunshu.chevolink.com/v1/images/results/' + original.attemptId,
    expect.objectContaining({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' } })])
})

it('does not query with a different key, foreign attempt, missing legacy binding or custom endpoint', async () => {
  const original = identity(), binding = yunshuImageRecoveryBinding(endpoint, original.attemptId, key)!
  expect(await recoverYunshuImageResponse(original, binding, 'rotated-key', Date.now() + 1000)).toEqual({ kind: 'unavailable' })
  expect(await recoverYunshuImageResponse(identity(), binding, key, Date.now() + 1000)).toEqual({ kind: 'unavailable' })
  expect(await recoverYunshuImageResponse(original, undefined, key, Date.now() + 1000)).toEqual({ kind: 'unavailable' })
  expect(yunshuImageRecoveryBinding('https://custom.invalid/v1/images/generations', original.attemptId, key)).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
})

it.each([202, 429, 503, 'network'] as const)('uses original pending window for %s without any POST or synthetic result', async status => {
  const original = identity(), binding = yunshuImageRecoveryBinding(endpoint, original.attemptId, key)!
  if (status === 'network') fetch.mockRejectedValue(new TypeError('fixture transport lost'))
  else fetch.mockImplementation(async () => new Response(null, { status }))
  expect(await recoverYunshuImageResponse(original, binding, key, Date.now() + 1000)).toEqual({ kind: 'pending' })
  expect(await recoverYunshuImageResponse(original, binding, key, Date.now() - 1)).toEqual({ kind: 'unavailable' })
  expect(await readImageResponse(original)).toBeNull()
  expect(fetch.mock.calls.every(call => call[1].method === 'GET')).toBe(true)
})

it.each([404, 410, 401, 200])('naturally falls back when result API unavailable/old (%s)', async status => {
  const original = identity(), binding = yunshuImageRecoveryBinding(endpoint, original.attemptId, key)!
  fetch.mockImplementation(async () => new Response('old route', { status, headers: { 'content-type': 'text/html' } }))
  expect(await recoverYunshuImageResponse(original, binding, key, Date.now() + 1000)).toEqual({ kind: 'unavailable' })
  expect(await readImageResponse(original)).toBeNull()
  expect(fetch.mock.calls[0][1].method).toBe('GET')
})

it('never seals a disconnected recovery body, but the same original GET can succeed later', async () => {
  const original = identity(), binding = yunshuImageRecoveryBinding(endpoint, original.attemptId, key)!
  fetch.mockResolvedValueOnce(new Response(new ReadableStream({
    start(stream) { stream.enqueue(new TextEncoder().encode('{')); stream.error(new Error('fixture disconnect')) },
  }), { status: 200, headers: { 'content-type': 'application/json', 'X-Chevoink-Image-Result': 'ready' } }))
  expect(await recoverYunshuImageResponse(original, binding, key, Date.now() + 1000)).toEqual({ kind: 'pending' })
  expect(await readImageResponse(original)).toBeNull()
  fetch.mockResolvedValueOnce(new Response(body, { status: 200, headers: { 'content-type': 'application/json', 'X-Chevoink-Image-Result': 'ready' } }))
  expect(await recoverYunshuImageResponse(original, binding, key, Date.now() + 1000)).toMatchObject({ kind: 'saved', saved: { body } })
})

it('does not seal a plausible JSON body returned by an old proxy without the verified ready capability', async () => {
  const original = identity(), binding = yunshuImageRecoveryBinding(endpoint, original.attemptId, key)!
  fetch.mockResolvedValueOnce(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }))
  expect(await recoverYunshuImageResponse(original, binding, key, Date.now() + 1000)).toEqual({ kind: 'unavailable' })
  expect(await readImageResponse(original)).toBeNull()
})
