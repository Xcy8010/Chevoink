import { z } from 'zod'
import type { InkActivity } from '../ink-activity.js'
import { publicWebQuestionSchema } from './public-web-research.js'

// This input belongs to the private assistant. Actor, price, plan, approval
// capabilities, model selection and system content never come from a client.
const ref = z.string().min(1).max(64).regex(/^[\w-]+$/u)
const copy = (max: number) => z.string().trim().min(1).max(max).refine(text => !text.includes('\0'))
const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const profile = { name: copy(24), look: z.enum(['ink', 'fish']) }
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
  z.strictObject({ kind: z.literal('chat'), text: copy(4000), novelId: ref.optional(), replyTo: source.optional(), image: attachment.optional(),
    coverQuestionId: z.uuid().optional(), document: z.strictObject({ name: copy(128), text: copy(4000) }).optional(),
    sessionId: ref.optional(), zone: copy(64).optional() }),
  z.strictObject({ kind: z.literal('remember'), scope, label: copy(48), value: copy(640), version }),
  z.strictObject({ kind: z.literal('forget'), noteId: z.uuid(), version }),
  // A direct author instruction or an explicit selection, never an LLM tool.
  z.strictObject({ kind: z.literal('delegate'), novelId: ref, sessionId: ref, text: copy(4000) }),
  z.strictObject({ kind: z.literal('search'), novelId: ref, sessionId: ref, query: publicWebQuestionSchema.refine(text => !text.includes('\0')) }),
  z.strictObject({ kind: z.literal('draw'), prompt: copy(1800), shape: z.enum(['wide', 'square', 'tall', 'jacket']).default('square') }),
  z.strictObject({ kind: z.literal('choose-book'), imageId: z.uuid(), filter: copy(100).optional() }),
  z.strictObject({ kind: z.literal('apply-cover'), offerId: z.uuid(), novelId: ref, confirm: z.literal('设为作品封面') }),
  z.strictObject({ kind: z.literal('cover'), novelId: ref, sessionId: ref, brief: copy(1400) }),
  z.strictObject({ kind: z.literal('redeem'), offerId: z.uuid(), confirm: z.literal('确认使用一张重置卡') }),
  z.strictObject({ kind: z.literal('withdraw'), deliveryId: z.uuid() }),
  z.strictObject({ kind: z.literal('remind'), text: copy(160), due: z.iso.datetime({ offset: true }), zone: copy(64), novelId: ref.optional() }),
  z.strictObject({ kind: z.literal('watch'), novelId: ref, text: copy(160) }),
  z.strictObject({ kind: z.literal('reschedule'), agreementId: z.uuid(), due: z.iso.datetime({ offset: true }), zone: copy(64), version }),
  z.strictObject({ kind: z.literal('cancel'), agreementId: z.uuid(), version }),
  z.strictObject({ kind: z.literal('silence'), silence, version }),
  z.strictObject({ kind: z.literal('reset'), confirm: z.literal('确认重置'), agreements: z.enum(['keep', 'cancel']), version }),
])

export const inkCommand = z.strictObject({ id: z.uuid(), epoch: version, action, formId: z.uuid().optional() })
  .refine(c => c.action.kind !== 'chat' || !(c.action.image && c.action.document))
  .refine(c => !c.formId || c.action.kind === 'draw' || c.action.kind === 'remind')
export type InkCommand = z.infer<typeof inkCommand>
export type InkAction = InkCommand['action']
export type InkScope = z.infer<typeof scope>
export type InkProfile = Pick<Extract<InkAction, { kind: 'profile' }>, 'name' | 'look'>
export type InkTarget = { sessionId: string; title: string; novelId: string; novelTitle: string }
export type InkResult = { summary?: string; sources?: { title: string; url: string }[]; covers?: string[] }
export type InkComponent =
  | { kind: 'greeting' }
  | { kind: 'surface'; markup: string }
  | { kind: 'session'; sessionId: string; novelId: string }
  | { kind: 'passage'; novelId: string; chapterId: string; title: string; quote: string }
  | { kind: 'target'; options: InkTarget[] }
  | { kind: 'task'; result?: InkResult; target: InkTarget; by: string; status: 'queued' | 'withdrawn' | 'running' | 'done' | 'pending' | 'attention' }
  | { kind: 'picture'; url: string }
  | { kind: 'books'; url: string; askTitle?: boolean; options: Array<{ id: string; title: string; public: boolean; current?: string }> }
  | { kind: 'applied'; novelId: string; title: string; url: string }
  | { kind: 'note'; scope: InkScope; label: string; value: string; noteId: string }
  | { kind: 'reminder'; agreementId: string; due: string; zone: string; text: string }
  | { kind: 'watch'; agreementId: string; text: string }
  | { kind: 'limit'; upgrade: boolean; availableAt?: string }
  | { kind: 'studio-limit'; resetsAt?: string; expiresAt?: string; next: ('confirm-card' | 'usage' | 'upgrade' | 'packs' | 'wait')[] }
  | { kind: 'recheck'; request?: string }

export type InkForm = { source: string; id: string; kind: 'draw' | 'remind'; submitted?: boolean }
export type InkReply = { text: string; reaction?: string; component?: InkComponent; form?: InkForm }
export type InkTurn = {
  id: string; at: string; message?: string; reply: InkReply; acknowledgement?: string
  image?: string
  pending?: boolean
  replyTo?: InkSource
  resultOf?: string
  answeredBy?: string
  activity?: InkActivity
  reactions?: Partial<Record<InkSource['side'], InkTag>>
}
export type InkView = {
  inbox: InkInbox
  coverQuestionId?: string
  unread?: { key: string; sequence: number }[]
  profile: InkProfile | null
  silence: InkSilence
  version: number
  epoch: number
  turns: InkTurn[]
}
