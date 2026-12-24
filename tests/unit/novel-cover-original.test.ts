import { randomBytes } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { parseCoverImageResponse } from '../../api/lib/ai-service.js'
import { readNovelCoverBuffer, storeNovelCoverDataUrl } from '../../api/lib/novel-cover-storage.js'

it('keeps the actual original image available from owned storage after the provider CDN URL returns 404', async () => {
  const base = await realpath(os.tmpdir())
  const directory = await mkdtemp(path.join(base, 'chevoink-cover-original-'))
  if (path.dirname(directory) !== base || !path.basename(directory).startsWith('chevoink-cover-original-')) throw Error('Unexpected fixture cleanup target')
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(directory)
  const external = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }))
  try {
    const original = await sharp(randomBytes(1086 * 1448 * 3), { raw: { width: 1086, height: 1448, channels: 3 } }).png().toBuffer()
    expect(original.byteLength).toBeGreaterThan(3 * 1024 * 1024)
    const url = 'https://provider.invalid/expired.png'
    const raw = JSON.stringify({ data: [{ url, b64_json: original.toString('base64') }] })
    expect(parseCoverImageResponse(200, raw)).toEqual([url])
    const [embedded] = parseCoverImageResponse(200, raw, false, true)
    expect(Buffer.from(embedded.split(',')[1], 'base64').equals(original)).toBe(true)
    const managed = await storeNovelCoverDataUrl(embedded)
    expect(managed).toMatch(/^\/api\/uploads\/novel-covers\//)
    const actual = await readNovelCoverBuffer(managed)
    expect(actual).not.toBeNull()
    const metadata = await sharp(actual!.buffer).metadata()
    expect(metadata.width).toBe(900)
    expect(metadata.height).toBe(1200)
    expect(external).not.toHaveBeenCalled()
  } finally {
    external.mockRestore()
    cwd.mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
