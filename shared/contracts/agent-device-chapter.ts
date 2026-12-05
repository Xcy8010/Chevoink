import { z } from 'zod'
import { ChapterCompositionError, composeChapterBody } from '../structure/chapter-composition.js'

export const deviceChapterActions = ['chapter_write', 'chapter_append', 'chapter_edit_range'] as const

export const deviceChapterResultSchema = z.object({
  operationId: z.string().min(1).max(64),
  inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  after: z.string().max(2 * 1024 * 1024).nullable(),
}).strict()

export type DeviceChapterResult = z.infer<typeof deviceChapterResultSchema>
export type DeviceChapterWork = Omit<DeviceChapterResult, 'after'> & {
  before: string | null
  effect: Parameters<typeof composeChapterBody>[1]
  args: Parameters<typeof composeChapterBody>[2]
  anchorProtocol: 1 | 2
}

/** Run from the device scheduler. The server checks the proposal against its
 * immutable operation and current chapter revision before committing. */
export function composeDeviceChapter(work: DeviceChapterWork): DeviceChapterResult {
  const { operationId, inputHash, before, effect, args, anchorProtocol } = work
  if (before === null) return { operationId, inputHash, after: null }
  try {
    return { operationId, inputHash, after: composeChapterBody(before, effect, args, anchorProtocol).after }
  } catch (error) {
    if (error instanceof ChapterCompositionError) return { operationId, inputHash, after: null }
    throw error
  }
}
