import { z } from 'zod'
import { startAgentLoopRunSchema } from './schemas.js'
import { inkDeviceState } from '../ink-device-settings.js'
import type { InkActivity } from '../ink-activity.js'
import { publicWebQuestionSchema } from './public-web-research.js'

// This input belongs to the private assistant. Actor, price, plan, approval
// capabilities, model selection and system content never come from a client.
const ref = z.string().min(1).max(64).regex(/^[\w-]+$/u)
const copy = (max: number) => z.string().trim().min(1).max(max).refine(text => !text.includes('\0'))
const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const direction = z.strictObject({ root: z.uuid(), rank: version })
export type InkDirection = z.infer<typeof direction>
const profile = { name: copy(24), look: z.enum(['ink', 'fish']) }
const repeat = z.enum(['daily', 'weekdays', 'weekly'])
export type InkRepeat = z.infer<typeof repeat>
const minute = z.number().int().min(0).max(1439)
const silence = z.strictObject({ start: minute, end: minute, zone: copy(64) }).refine(({ start, end, zone }) => {
  if (start === end) return false
  try { new Intl.DateTimeFormat('zh-CN', { timeZone: zone }); return true } catch { return false }
}).nullable()
export type InkSilence = z.infer<typeof silence>
const scope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('personal') }),
  z.strictObject({ kind: z.literal('work'), novelId: ref }),
])
const source = z.strictObject({ turnId: z.uuid(), side: z.enum(['user', 'ink', 'ack']) })
export type InkSource = z.infer<typeof source>
// A single emoji cluster (including ZWJ families, skin tones, flags and keycaps).
// A tag cannot smuggle another message, URL or instruction into the conversation.
const emoji = z.string().min(1).max(40).refine(value =>
  /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*|🏴[\u{E0020}-\u{E007E}]+\u{E007F})$/u.test(value))
export const inkHistoryCheck = z.strictObject({ epoch: version, items: z.array(z.strictObject({
  id: z.uuid(), stamp: z.string().max(64),
})).min(1).max(200) })
export type InkHistoryCheck = z.infer<typeof inkHistoryCheck>
export type InkHistoryDelta = { epoch: number; version: number; inbox: InkInbox; changed: InkTurn[]; missing: string[] }
// The visible message never changes ID. An attempt names just one confirmed
// failure, so even a delayed second click cannot authorize another retry.
export const inkRetry = z.strictObject({ epoch: version, request: z.uuid(), attempt: z.uuid().optional() })
export const inkSeen = z.strictObject({ epoch: version, through: version })
export type InkInbox = { epoch: number; received: number; seen: number }
export const inkReaction = z.strictObject({ epoch: version, target: source, revision: version, emoji: emoji.nullable() })
export type InkReaction = z.infer<typeof inkReaction>
export type InkTag = { revision: number; emoji: string | null; question?: string }
// One bounded raster per slot. Clients cannot choose a URL or a stored asset ID.
const raster = z.string().max(2_400_000).regex(/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/u)
const attachment = z.strictObject({ data: raster, reference: raster.optional(), revise: z.boolean() })
  .refine(v => !v.reference || v.revise)
const action = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('adopt'), ...profile }),
  z.strictObject({ kind: z.literal('profile'), ...profile, version }),
  z.strictObject({ kind: z.literal('chat'), text: copy(4000), surface: z.enum(['web', 'narrow', 'android', 'windows']).optional(), drawing: direction.optional(), deviceCheck: z.literal(true).optional(), device: inkDeviceState.optional(), novelId: ref.optional(), replyTo: source.optional(), image: attachment.optional(),
    attachments: startAgentLoopRunSchema.shape.attachments.unwrap().min(1).optional(),
    coverQuestionId: z.uuid().optional(), document: z.strictObject({ name: copy(128), text: copy(4000) }).optional(),
    sessionId: ref.optional(), zone: copy(64).optional() }),
  z.strictObject({ kind: z.literal('remember'), noteId: z.uuid().optional(), scope, label: copy(48), value: copy(640), version }),
  z.strictObject({ kind: z.literal('forget'), noteId: z.uuid(), manage: z.literal(true).optional(), version }),
  // A direct author instruction or an explicit selection, never an LLM tool.
  z.strictObject({ kind: z.literal('delegate'), novelId: ref, sessionId: ref, text: copy(4000) }),
  z.strictObject({ kind: z.literal('search'), novelId: ref, sessionId: ref, query: publicWebQuestionSchema.refine(text => !text.includes('\0')) }),
  z.strictObject({ kind: z.literal('draw'), prompt: copy(1800), shape: z.enum(['wide', 'square', 'tall', 'jacket']).default('square') }),
  z.strictObject({ kind: z.literal('choose-book'), imageId: z.uuid(), filter: copy(100).optional() }),
  z.strictObject({ kind: z.literal('apply-cover'), offerId: z.uuid(), novelId: ref, confirm: z.literal('设为作品封面') }),
  z.strictObject({ kind: z.literal('cover'), novelId: ref, sessionId: ref, brief: copy(1400) }),
  z.strictObject({ kind: z.literal('profileAvatarConfirm'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('profileAvatarCancel'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('draftBook'), offerId: z.uuid(), accept: z.boolean() }),
  z.strictObject({ kind: z.literal('studioConfirm'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('studioCancel'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('craftConfirm'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('communitySendConfirm'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('communitySendCancel'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('authorModelConfirm'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('authorModelCancel'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('global-memory'), offerId: z.uuid(), id: z.uuid(), accept: z.boolean() }),
  z.strictObject({ kind: z.literal('redeem'), offerId: z.uuid(), confirm: z.literal('确认使用一张重置卡') }),
  z.strictObject({ kind: z.literal('withdraw'), deliveryId: z.uuid() }),
  z.strictObject({ kind: z.literal('remind'), repeat: repeat.optional(), text: copy(160), due: z.iso.datetime({ offset: true }), zone: copy(64), novelId: ref.optional() }),
  z.strictObject({ kind: z.literal('watch'), novelId: ref, text: copy(160) }),
  z.strictObject({ kind: z.literal('reschedule'), repeat: repeat.optional(), agreementId: z.uuid(), due: z.iso.datetime({ offset: true }), zone: copy(64), version }),
  z.strictObject({ kind: z.literal('cancel'), agreementId: z.uuid(), version }),
  z.strictObject({ kind: z.literal('silence'), silence, version,
    once: z.strictObject({ start: z.number().int().nonnegative(), end: z.number().int().positive() })
      .refine(({ start, end }) => start < end && end - start <= 36 * 60 * 60 * 1000).optional(),
  }),
  z.strictObject({ kind: z.literal('reset'), confirm: z.literal('确认重置'), agreements: z.enum(['keep', 'cancel']), keepIds: z.array(z.uuid()).optional(), version }),
])

export const inkCommand = z.strictObject({ id: z.uuid(), epoch: version, action, formId: z.uuid().optional() })
  .refine(c => c.action.kind !== 'chat' || !(c.action.image && c.action.document))
  .refine(({ action: a }) => a.kind !== 'chat' || !a.attachments ||
    !(a.document || a.image || a.replyTo || a.drawing || a.deviceCheck || a.coverQuestionId))
  .refine(c => !c.formId || c.action.kind === 'draw' || c.action.kind === 'remind')
export type InkCommand = z.infer<typeof inkCommand>
export type InkAction = InkCommand['action']
export type InkScope = z.infer<typeof scope>
export type InkMemory = {
  id: string; scope: InkScope; label: string; value: string; updated: number
  workTitle?: string; origin?: string; stale?: true
}
export type InkMemories = { epoch: number; version: number; items: InkMemory[]; before?: string }
export type InkProfile = Pick<Extract<InkAction, { kind: 'profile' }>, 'name' | 'look'>
export type InkTarget = { sessionId: string; title: string; novelId: string; novelTitle: string }
export type InkResult = { summary?: string; sources?: { title: string; url: string }[]; covers?: string[] }
export type InkComponent =
  | { kind: 'greeting' }
  | { kind: 'studio'; label: string }
  | { kind: 'craft'; label: string }
  | { kind: 'draftBook' }
  | { kind: 'profileAvatar'; url: string }
  | { kind: 'communitySend'; label: string }
  | { kind: 'authorModel'; label: string; cancellable?: true }
  | { kind: 'global-memory'; id: string; label: string }
  | { kind: 'surface'; markup: string }
  | { kind: 'book'; novelId: string; title: string }
  | { kind: 'session'; sessionId: string; novelId: string }
  | { kind: 'passage'; novelId: string; chapterId: string; title: string; quote: string }
  | { kind: 'target'; options: InkTarget[] }
  | { kind: 'task'; result?: InkResult; target: InkTarget; by: string; status: 'queued' | 'withdrawn' | 'running' | 'done' | 'pending' | 'attention' }
  | { kind: 'picture'; url: string }
  | { kind: 'books'; url: string; askTitle?: boolean; options: Array<{ id: string; title: string; public: boolean; current?: string }> }
  | { kind: 'applied'; novelId: string; title: string; url: string }
  | { kind: 'note'; scope: InkScope; label: string; value: string; noteId: string }
  | { kind: 'reminder'; repeat?: InkRepeat; agreementId: string; due: string; zone: string; text: string }
  | { kind: 'watch'; agreementId: string; text: string }
  | { kind: 'limit'; upgrade: boolean; availableAt?: string }
  | { kind: 'studio-limit'; resetsAt?: string; expiresAt?: string; next: ('confirm-card' | 'usage' | 'upgrade' | 'packs' | 'wait')[] }
  | { kind: 'recheck'; request?: string }

export type InkForm = { source: string; id: string; kind: 'draw' | 'remind'; submitted?: boolean }
export type InkLink = { label?: string } & (
  | { kind: 'post'; postId: string; commentId?: string; title: string }
  | { kind: 'message'; conversationId?: string; messageId?: string; title: string }
  | { kind: 'notification'; notificationId?: string; source: 'personal' | 'announcement'; title: string }
  | { kind: 'book'; novelId: string; title: string }
  | { kind: 'session'; novelId: string; sessionId: string; title: string }
  | { kind: 'chapter'; novelId: string; chapterId: string; title: string }
  | { kind: 'settings'; novelId?: string; page: 'personalization' | 'security' | 'usage' | 'cards' | 'subscription' | 'styles' | 'skills' | 'memory' | 'model' | 'model-assignments' | 'appearance' | 'permissions' | 'archive' | 'profile' | 'companion' | 'packs' }
)
export type InkReply = { text: string; plain?: true; messagesChanged?: true; links?: InkLink[]; deviceReady?: true; memoryChanged?: true; creditsChanged?: true; settingsChanged?: 'profile' | 'preferences' | 'both' | 'library'; delivery?: 'not-sent' | 'unanswered'; retryAttempt?: string; absent?: true; failure?: 'unavailable' | 'refused' | 'unknown' | 'stale' | 'quota'; reaction?: string; component?: InkComponent; form?: InkForm }
export type InkTurn = {
  drawing?: InkDirection
  stamp?: string
  id: string; at: string; message?: string; reply: InkReply; acknowledgement?: string
  image?: string
  attachmentNames?: string[]
  pending?: boolean
  withdrawing?: true
  replyTo?: InkSource
  resultOf?: string
  answeredBy?: string
  activity?: InkActivity
  reactions?: Partial<Record<InkSource['side'], InkTag>>
}
export type InkView = {
  agreements?: { id: string; kind: 'watch' | 'remind'; repeat?: InkRepeat; text: string; due?: number; zone?: string }[]
  history?: { before?: string }
  inbox: InkInbox
  coverQuestionId?: string
  unread?: { key: string; sequence: number }[]
  profile: InkProfile | null
  quietOnce?: { start: number; end: number }
  silence: InkSilence
  version: number
  epoch: number
  turns: InkTurn[]
}
