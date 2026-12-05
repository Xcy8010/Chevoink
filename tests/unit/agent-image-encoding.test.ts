import { expect, it } from 'vitest'
import { encodeAgentJpeg, targetAgentImageSize } from '../../src/features/studio/agent/agent-image-encoding'

it('retains the original format inside both limits and preserves aspect ratio on resize', () => {
  expect(targetAgentImageSize(1600, 1200, 409_599)).toBeNull()
  expect(targetAgentImageSize(1600, 1200, 409_600)).toEqual({ width: 1600, height: 1200 })
  expect(targetAgentImageSize(900, 2400, 200_000)).toEqual({ width: 600, height: 1600 })
})

it('selects the first JPEG under the target and preserves the original hard limit', async () => {
  const qualities: number[] = []
  const jpeg = 'data:image/jpeg;base64,'
  const oversized = jpeg + 'A'.repeat(700_000)
  const target = jpeg + 'A'.repeat(500_000)
  await expect(encodeAgentJpeg(quality => {
    qualities.push(quality)
    return quality === 0.82 ? oversized : target
  })).resolves.toBe(target)
  expect(qualities).toEqual([0.82, 0.7])
  await expect(encodeAgentJpeg(() => oversized)).resolves.toBe(oversized)
  await expect(encodeAgentJpeg(() => jpeg + 'A'.repeat(2_099_000))).rejects.toThrow('压缩后仍然过大')
})
