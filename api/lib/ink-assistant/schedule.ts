// Older journal entries may contain these clarification snapshots.
import { type QuietQuestion } from './quiet-hours.js'

export type ScheduleQuestion =
  | QuietQuestion
  | { kind: 'agreement'; ids: string[]; askedAt: number; zone?: string; change?: string; offset?: number }
  | { kind: 'timezone'; time: string; text: string; askedAt: number; agreementId?: string }
