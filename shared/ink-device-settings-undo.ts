import { z } from 'zod'

export const displayFields = ['theme', 'bodyFont', 'fontSize', 'lineHeight', 'contentWidth',
  'reducedMotion', 'autoFollow', 'fullscreenEnabled'] as const
export type DisplayField = typeof displayFields[number]
export const modeFields = ['perspective', 'creativeFreedom'] as const
const settings = [...displayFields, ...modeFields] as const
export type InkDeviceField = typeof settings[number]

export const deviceOutcome = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('undone'), fields: z.array(z.enum(settings)).min(1).max(settings.length) }),
  z.strictObject({ status: z.enum(['missing', 'conflict', 'busy', 'failed', 'window']) }),
])
export type InkDeviceOutcome = z.infer<typeof deviceOutcome>
