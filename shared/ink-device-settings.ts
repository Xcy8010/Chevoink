import { z } from 'zod'
import { CREATIVE_FREEDOM_LABELS } from './contracts/agent-window-configuration.js'
import { deviceOutcome, type DisplayField } from './ink-device-settings-undo.js'

export type { DisplayField, InkDeviceField, InkDeviceOutcome } from './ink-device-settings-undo.js'

const fontSizes = [15, 16, 18] as const
const heights = [1.65, 1.8, 2] as const
const widths = [720, 880, 1040] as const
const windowResult = z.union([
  z.strictObject({ perspective: z.enum(['work', 'ide']) }),
  z.strictObject({ creativeFreedom: z.enum(['stable', 'balanced', 'bold']) }),
  z.strictObject({ perspective: z.enum(['work', 'ide']), creativeFreedom: z.enum(['stable', 'balanced', 'bold']) }),
  z.strictObject({ issue: z.enum(['missing', 'busy', 'disabled', 'changed', 'not_sent', 'temporary']) }),
  z.strictObject({ issue: z.literal('unverified'), observed: z.literal('requested').optional() }),
])
export type InkWindowResult = z.infer<typeof windowResult>
export type InkWindowRequest =
  | { field: 'perspective'; value?: 'work' | 'ide' }
  | { field: 'creativeFreedom'; value?: keyof typeof CREATIVE_FREEDOM_LABELS }
  | { field: 'clarify'; choice: 'work' | 'writing' | 'both' }

// Only values exposed by Studio's settings. Native shells do not expose the
// browser's fullscreen preference. No device identifier or account fields.
export const inkDeviceState = z.strictObject({
  theme: z.enum(['system', 'light', 'dark']),
  bodyFont: z.enum(['sans', 'serif']),
  fontSize: z.literal(fontSizes),
  lineHeight: z.literal(heights),
  contentWidth: z.literal(widths),
  reducedMotion: z.boolean(),
  autoFollow: z.boolean(),
  fullscreenEnabled: z.boolean().optional(),
  window: windowResult.optional(),
  undoOf: z.uuid().optional(),
  modified: z.literal(true).optional(),
  outcome: deviceOutcome.optional(),
})
export type InkDeviceState = z.infer<typeof inkDeviceState>
type Field = DisplayField
export type InkModeAction = Exclude<InkWindowRequest, { field: 'clarify' }>
export type DisplayPatch = Partial<Pick<InkDeviceState, Field>>
