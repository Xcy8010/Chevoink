import { contextRefsSchema, validContextRefs } from './context-refs.js'
import type { DeviceGrant, DeviceOffer } from '../ink-device-plan.js'
import { z } from 'zod'
import { startAgentLoopRunSchema } from './schemas.js'
import { MAX_AGENT_FILE_COUNT, MAX_AGENT_IMAGE_COUNT } from './agent-attachments.js'
import { inkLookIds } from '../ink-profile-look.js'
import { inkDeviceState } from '../ink-device-settings.js'
import type { InkActivity } from '../ink-activity.js'
import { publicWebQuestionSchema } from './public-web-research.js'

// This input belongs to the private assistant. Actor, price, plan, approval
// capabilities, model selection and system content never come from a client.
const ref = z.string().min(1).max(64).regex(/^[\w-]+$/u)
const copy = (max: number) => z.string().trim().min(1).max(max).refine(text => !text.includes('\0'))
export const inkLocale = z.string().max(35).regex(/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i)
export const INK_CUSTOM_INSTRUCTIONS_MAX = 4000
const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const direction = z.strictObject({ root: z.uuid(), rank: version })
export type InkDirection = z.infer<typeof direction>
const profile = { name: copy(24), look: z.enum(inkLookIds) }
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
export const inkApplied = z.strictObject({
  epoch: version, version, ticket: z.uuid(), surface: z.enum(['profile', 'memory']),
})
export type InkApplied = z.infer<typeof inkApplied>
export const inkReceived = z.strictObject({
  epoch: version, version, items: z.array(z.strictObject({ id: z.uuid(), ticket: z.uuid() })).min(1).max(16),
})
export type InkReceived = z.infer<typeof inkReceived>
export type InkInbox = { epoch: number; received: number; seen: number }
export type InkDeliveryNotice = { sequence: number; at: string; kind: 'ack' | 'message' | 'reminder' | 'result' | 'attention'; body?: string }
export const inkReaction = z.strictObject({ epoch: version, target: source, revision: version, emoji: emoji.nullable() })
export type InkReaction = z.infer<typeof inkReaction>
export type InkTag = { revision: number; emoji: string | null; question?: string }
// One bounded raster per slot. Clients cannot choose a URL or a stored asset ID.
const raster = z.string().max(2_400_000).regex(/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/u)
const attachment = z.strictObject({ data: raster, reference: raster.optional(), revise: z.boolean() })
  .refine(v => !v.reference || v.revise)
const situation = z.strictObject({
  mode: z.enum(['full', 'window']).optional(),
  page: z.enum(['studio', 'editor', 'settings', 'assistant', 'community', 'reading', 'account', 'other']),
  entry: z.enum(['pet', 'sidebar', 'studio', 'chat']),
  previous: z.enum(['studio', 'editor', 'settings', 'community', 'reading', 'account', 'other']).optional(),
  setting: z.string().regex(/^[a-z0-9-]{1,50}$/u).optional(),
  chapter: z.strictObject({ id: ref, savedAt: version.optional(), start: version.optional(), end: version.optional() }).optional(),
  recent: z.strictObject({ novelId: ref, sessionId: ref.optional(), at: version }).optional(),
})
export type InkSituation = z.infer<typeof situation>
export const inkMilestone = z.strictObject({
  metric: z.enum(['chapters', 'words']), threshold: z.number().int().positive().max(1_000_000_000),
})

const action = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('adopt'), ...profile }),
  z.strictObject({ kind: z.literal('profile'), ...profile, version }),
  z.strictObject({ kind: z.literal('chat'), buttonReply: z.literal(true).optional(), contextRefs: contextRefsSchema.optional(), text: z.string().trim().max(4000).refine(t => !t.includes('\0')), situation: situation.optional(), surface: z.enum(['web', 'narrow', 'android', 'windows']).optional(), drawing: direction.optional(), deviceReceipt: z.uuid().optional(), deviceCheck: z.literal(true).optional(), device: inkDeviceState.optional(), novelId: ref.optional(), replyTo: source.optional(), image: attachment.optional(),
    attachments: startAgentLoopRunSchema.shape.attachments.unwrap().min(1).optional(),
    localOriginals: z.number().int().positive().max(MAX_AGENT_FILE_COUNT + MAX_AGENT_IMAGE_COUNT).optional(),
    coverQuestionId: z.uuid().optional(), document: z.strictObject({ name: copy(128), text: copy(4000) }).optional(),
    sessionId: ref.optional(), zone: copy(64).optional(), locale: inkLocale.optional() }),
  z.strictObject({ kind: z.literal('remember'), noteId: z.uuid().optional(), scope, label: copy(48), value: copy(640), version }),
  z.strictObject({ kind: z.literal('assistantMemory'), enabled: z.boolean(), version }),
  z.strictObject({ kind: z.literal('customInstructions'), text: z.string().trim().max(INK_CUSTOM_INSTRUCTIONS_MAX).refine(text => !text.includes('\0')), version }),
  z.strictObject({ kind: z.literal('customInstructionsRestore'), version }),
  z.strictObject({ kind: z.literal('forget'), noteId: z.uuid(), manage: z.literal(true).optional(), version }),
  // A direct author instruction or an explicit selection, never an LLM tool.
  z.strictObject({ kind: z.literal('delegate'), novelId: ref, sessionId: ref, text: copy(4000) }),
  z.strictObject({ kind: z.literal('search'), novelId: ref, sessionId: ref, query: publicWebQuestionSchema.refine(text => !text.includes('\0')) }),
  z.strictObject({ kind: z.literal('draw'), prompt: copy(1800), shape: z.enum(['wide', 'square', 'tall', 'jacket']).default('square') }),
  z.strictObject({ kind: z.literal('choose-book'), imageId: z.uuid(), applyBound: z.literal(true).optional(), filter: copy(100).optional() }),
  z.strictObject({ kind: z.literal('apply-cover'), offerId: z.uuid(), novelId: ref, confirm: z.literal('设为作品封面') }),
  z.strictObject({ kind: z.literal('cover'), novelId: ref, sessionId: ref, brief: copy(1400) }),
  z.strictObject({ kind: z.literal('profileAvatarConfirm'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('profileAvatarCancel'), offerId: z.uuid() }),
  z.strictObject({ kind: z.literal('draftBook'), offerId: z.uuid(), accept: z.boolean() }),
  z.strictObject({ kind: z.literal('revokePictureGrant'), grantId: z.uuid() }),
  z.strictObject({ kind: z.literal('actionConfirm'), offerId: z.uuid(), remember: z.literal(true).optional(),
    attachments: startAgentLoopRunSchema.shape.attachments.unwrap().min(1).optional() }),
  z.strictObject({ kind: z.literal('actionCancel'), offerId: z.uuid() }),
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
  z.strictObject({ kind: z.literal('watch'), novelId: ref, text: copy(160), milestone: inkMilestone.optional() }),
  z.strictObject({ kind: z.literal('reschedule'), repeat: repeat.optional(), agreementId: z.uuid(), due: z.iso.datetime({ offset: true }), zone: copy(64), version }),
  z.strictObject({ kind: z.literal('cancel'), agreementId: z.uuid(), version }),
  z.strictObject({ kind: z.literal('silence'), silence, version,
    once: z.strictObject({ start: z.number().int().nonnegative(), end: z.number().int().positive() })
      .refine(({ start, end }) => start < end && end - start <= 36 * 60 * 60 * 1000).optional(),
  }),
  z.strictObject({ kind: z.literal('reset'), confirm: z.literal('确认重置'), agreements: z.enum(['keep', 'cancel']), keepIds: z.array(z.uuid()).optional(), version }),
])

export const inkCommand = z.strictObject({ id: z.uuid(), epoch: version, action, formId: z.uuid().optional() })
  .refine(({ action: a }) => a.kind !== 'chat' || !a.contextRefs || !!a.text && validContextRefs(a.text, a.contextRefs))
  .refine(({ action: a }) => a.kind !== 'chat' || !!a.text ||
    (!!a.document || !!a.image && !a.image.revise && !a.image.reference) &&
    !(a.drawing || a.replyTo || a.coverQuestionId || a.attachments || a.device || a.deviceCheck || a.deviceReceipt))
  .refine(({ action: a }) => a.kind !== 'chat' || !a.buttonReply ||
    a.replyTo?.side === 'ink' && !!a.text && !(a.image || a.document || a.contextRefs || a.coverQuestionId))
  .refine(c => c.action.kind !== 'chat' || !(c.action.image && c.action.document))
  .refine(({ action: a, formId }) => a.kind !== 'chat' || !a.localOriginals ||
    !!a.text && !(formId || a.attachments || a.replyTo || a.drawing || a.device || a.deviceCheck || a.deviceReceipt ||
      a.coverQuestionId || a.image?.revise || a.image?.reference) && (!(a.image || a.document) || a.localOriginals === 1))
  .refine(({ action: a }) => a.kind !== 'chat' || !a.attachments ||
    !(a.replyTo || a.drawing || a.deviceCheck || a.coverQuestionId) &&
    (!a.document || a.attachments.length === 1 && a.attachments[0].kind === 'file' && a.document.name === a.attachments[0].name) &&
    (!a.image || a.attachments.length === 1 && a.attachments[0].kind === 'image'))
  .refine(({ action: a }) => a.kind !== 'chat' || (!a.deviceReceipt && !a.deviceCheck && !a.device) ||
    !!a.device && !a.attachments && !a.replyTo && !a.image && !a.document && !a.coverQuestionId &&
    (a.deviceReceipt ? !a.deviceCheck : !!a.deviceCheck && !a.device.modified && !a.device.outcome && !a.device.window))
  .refine(c => !c.formId || c.action.kind === 'draw' || c.action.kind === 'remind')
export type InkCommand = z.infer<typeof inkCommand>
export type InkAction = InkCommand['action']
export type InkScope = z.infer<typeof scope>
export type InkMemory = {
  id: string; scope: InkScope; label: string; value: string; updated: number
  workTitle?: string; origin?: string; stale?: true; preference?: 'communication'; preferenceActive?: boolean
}
export type InkMemories = { epoch: number; version: number; items: InkMemory[]; before?: string; memoryTicket?: string; customInstructions?: string; customInstructionsUndo?: { text: string; available: boolean } }
export type InkProfile = Pick<Extract<InkAction, { kind: 'profile' }>, 'name' | 'look'>
export type InkTarget = { sessionId: string; title: string; novelId: string; novelTitle: string }
export type InkResult = { summary?: string; sources?: { title: string; url: string }[]; covers?: string[] }
export type InkComponent =
  | { kind: 'greeting'; name?: string }
  | { kind: 'studio'; label: string }
  | { kind: 'action'; label: string; remember?: string; detail: string; localOriginals?: number; originalsTurnId?: string }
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
  | { kind: 'picture'; url: string; coverClosed?: true; applied?: { novelId: string; title: string }; revokeGrant?: string }
  | { kind: 'books'; url: string; askTitle?: boolean; options: Array<{ id: string; title: string; public: boolean; current?: string }> }
  | { kind: 'applied'; novelId: string; title: string; url: string }
  | { kind: 'note'; scope: InkScope; label: string; value: string; noteId: string }
  | { kind: 'reminder'; repeat?: InkRepeat; agreementId: string; due: string; zone: string; text: string }
  | { kind: 'watch'; agreementId: string; text: string }
  | { kind: 'limit'; upgrade: boolean; availableAt?: string }
  | { kind: 'studio-limit'; resetsAt?: string; expiresAt?: string; next: ('confirm-card' | 'usage' | 'upgrade' | 'packs' | 'wait')[] }
  | { kind: 'recheck'; request?: string }

export type InkForm = { source: string; id: string; kind: 'draw' | 'remind'; submitted?: boolean }
export type InkFileLink = { kind: 'workFile'; novelId: string; title: string; turnId: string } & (
  | { operation: 'import' }
  | { operation: 'export'; chapterId?: string; chapterIds?: string[]; chapterTitle?: string; includeChapters?: false; includePlans?: true; includeMemories?: true }
)
export type InkLink = { label?: string; below?: true } & (
  | { kind: 'post'; postId: string; commentId?: string; title: string }
  | { kind: 'message'; conversationId?: string; messageId?: string; title: string }
  | { kind: 'notification'; notificationId?: string; source: 'personal' | 'announcement'; title: string }
  | { kind: 'book'; novelId: string; title: string }
  | { kind: 'session'; novelId: string; sessionId: string; title: string }
  | InkFileLink
  | { kind: 'memory'; novelId: string; memoryId: string; title: string; sessionId?: string }
  | { kind: 'plan'; novelId: string; planId: string; title: string; sessionId?: string }
  | { kind: 'chapter'; novelId: string; chapterId: string; title: string; sessionId?: string }
  | { kind: 'settings'; novelId?: string; page: 'personalization' | 'security' | 'usage' | 'cards' | 'subscription' | 'styles' | 'skills' | 'memory' | 'model' | 'model-assignments' | 'appearance' | 'permissions' | 'archive' | 'profile' | 'companion' | 'packs' | 'work-memory' | 'cover' | 'meta' | 'export' | 'import-history' | 'invite' }
)
export type InkBookEffect = { kind: 'created' | 'renamed'; novelId: string; title: string; genre?: string }
export type InkReply = { text: string; contentSaved?: { novelId: string; chapterId?: string }; planSaved?: { novelId: string }; resetEpoch?: number; status?: true; statusText?: string; cardTermsLength?: number; sticker?: true; bookEffects?: InkBookEffect[]; quickReplies?: string[]; plain?: true; messagesChanged?: true; links?: InkLink[]; deviceReady?: true; devicePlan?: DeviceGrant; deviceOffer?: DeviceOffer; memoryChanged?: true; creditsChanged?: true; settingsChanged?: 'profile' | 'preferences' | 'both' | 'library'; delivery?: 'not-sent' | 'unanswered'; retryAttempt?: string; absent?: true; failure?: 'unavailable' | 'refused' | 'unknown' | 'stale' | 'quota'; reaction?: string; component?: InkComponent; form?: InkForm }
export type InkTurn = {
  contextLabels?: { kind: import('./context-refs.js').ContextRef['kind']; offset: number; name: string }[]
  drawing?: InkDirection
  stamp?: string
  id: string; at: string; message?: string; reply: InkReply; acknowledgement?: string
  /** Server instants. A resend retains the original admission time and request id. */
  modelHandedAt?: string; modelReadAt?: string; ackAt?: string; replyAt?: string; resentAt?: string
  image?: string
  attachmentNames?: string[]
  pending?: boolean
  withdrawing?: true
  /** Original button represents this input in the transcript. Never a grant. */
  buttonReply?: true
  replyTo?: InkSource
  resultOf?: string
  /** Independent model delivery; its originating user turn, when visible on this page. */
  modelMessageOf?: string
  answeredBy?: string
  activity?: InkActivity
  reactions?: Partial<Record<InkSource['side'], InkTag>>
}
export type InkView = {
  /** Current head only. Background work never represents a pending chat or receipt. */
  working?: 'planning' | 'checking' | 'assembling'
  /** Head page only. Null when the latest outgoing message cannot be established. */
  latestUserTurnId?: string | null
  profileTicket?: string
  deliveries?: InkReceived['items']
  pendingReplacement?: { turnId: string; offerId: string }
  cancellableDevice?: string
  assistantMemoryDisabled?: boolean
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
