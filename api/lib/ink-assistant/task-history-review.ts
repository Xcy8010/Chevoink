import { z } from 'zod'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { AGENT_FILE_EXTENSIONS } from '../../../shared/contracts/agent-attachments.js'
import { digest, sourceKey } from './catalog-access.js'
import type { LibraryQuery } from './catalog-query.js'
import type { Decisions } from './direct-review.js'
import type { TaskHistory } from './task-history-query.js'
import type { ToolContext } from './tool-contract.js'
import type { RecordEntry } from './store.js'

export const documentReviewHint =
  'ink_find 仅核对本人现在明确要求读取某个写作会话附件正文。列清单、数量、名称、格式、提及和引述均不批准。' +
  'args 必须为 {purpose:"attachment_body",file:完整文件名含后缀,current:"session"} 或以 session:会话原名 代替 current，' +
  '指定作品另填 book:作品原名 或 current:"book"。只摘原话中的名称。明确要求读上页某号附件正文时仅给 {purpose:"attachment_body",item:序号}。'

const label = z.string().min(1).max(160)
export function documentName(name: string) {
  const dot = name.lastIndexOf('.')
  return dot > 0 && AGENT_FILE_EXTENSIONS.some(ext => ext === name.slice(dot + 1).toLowerCase())
}
const scope = z.union([
  z.strictObject({ purpose: z.literal('attachment_body'), file: label, current: z.literal('session') }),
  z.strictObject({ purpose: z.literal('attachment_body'), file: label, session: label, book: label.optional(),
    current: z.literal('book').optional() }),
  z.strictObject({ purpose: z.literal('attachment_body'), item: z.int().positive() }),
])

// Bind a single bridge invocation, never a persisted query. The catalog may
// resolve a title to an ID, but cannot select a different title or current ID.
export type DocumentOffer = {
  key: string; page: number; version: import('./task-history-file.js').DocumentVersion; detail: string
}
export type HistoryOffer = {
  kind: 'historyDocument'; owner: string; origin: string; fingerprint: string; query: LibraryQuery; document: DocumentOffer
}
type Read = Pick<LibraryQuery, 'title' | 'session' | 'novelId' | 'keyword' | 'page'> & {
  confirmed?: DocumentOffer; owner: string; book?: string; item?: number; pin?: string
}
const pending = new WeakMap<TaskHistory, Read>()

function listProof(ctx: ToolContext, row: RecordEntry, query: LibraryQuery, issued: number) {
  return digest([ctx.owner, row.turn.id, row.fingerprint, row.epoch, row.version, issued,
    ctx.action.novelId, ctx.action.sessionId, query.novelId, query.session, query.title, query.titles, query.keyword,
    query.taskHistory?.pins?.map(p => [p.index, p.key, p.option])])
}

export function bindFileList(ctx: ToolContext, query: LibraryQuery) {
  const history = query.taskHistory
  if (!history?.attachmentText || !history.pins?.length || !history.pins.every(p => p.option)) return
  history.fileList = { issued: ctx.now, proof: listProof(ctx, ctx.entry, query, ctx.now) }
}

async function chosenFile(ctx: ToolContext, prior: RecordEntry | undefined, query: LibraryQuery) {
  const old = prior?.historyQuery
  const { pins, fileList } = old?.taskHistory ?? {}
  if (!prior || !old || !fileList || !pins?.length || !old.session || !old.novelId ||
      prior.answeredBy || prior.turn.reply.delivery || prior.actionConsumedBy || prior.outcome === 'cancelled' ||
      prior.tools?.steps.some(s => s.state === 'unknown') || prior.turn.id !== ctx.prior?.turn.id ||
      ctx.action.replyTo || ctx.action.contextRefs?.length || ctx.action.document || ctx.action.image || ctx.action.attachments ||
      !(Date.parse(prior.turn.at) <= fileList.issued && fileList.issued <= ctx.now && ctx.now - fileList.issued <= 300000) ||
      fileList.proof !== listProof(ctx, prior, old, fileList.issued)) return false
  const [previous, latest] = await ctx.tx.recent(2)
  if (latest?.turn.id !== ctx.entry.turn.id || previous?.turn.id !== prior.turn.id) return false
  // Only the unique, visible order of the issued page is selectable. Never
  // infer selection from a model's preferred ordering or a different list.
  const reply = prior.turn.reply.text
  let end = 0
  for (const pin of pins) {
    if (!pin.option) return false
    const start = reply.indexOf(pin.option)
    if (start < end || reply.lastIndexOf(pin.option) !== start) return false
    end = start + pin.option.length
  }
  const selected = pins.find(p => p.index === query.taskHistory?.item)
  return !!selected && !!prior.dependencies?.some(ref => 'asset' in ref && ref.asset === 'task-history' &&
    !ref.document && ref.thread === old.session && ref.novelId === old.novelId && digest(sourceKey(ref)) === selected.key)
}

export async function authorizeDocument(ctx: ToolContext, query: LibraryQuery, grants?: Decisions, prior?: RecordEntry) {
  const history = query.taskHistory
  const { entry, action, tx } = ctx
  if (!history?.attachmentText || history.view !== 'attachments' || !query.keyword || !documentName(query.keyword) ||
      entry.hidden || entry.outcome === 'cancelled' || entry.tools?.steps.some(s => s.state === 'unknown') ||
      entry.epoch !== tx.account.epoch || entry.version !== tx.account.version || entry.turn.message !== action.text) return false
  const matches = grants?.items.filter(g => g.decision.name === 'ink_find')
  if (matches?.length !== 1) return false
  const { decision, scope: checked } = matches[0]
  if (decision.source !== action.text || decision.authority !== 'speaker' || decision.speech !== 'decision' ||
      decision.effective !== 'now' || checked.version !== tx.account.version) return false
  const parsed = scope.safeParse(decision.args)
  if (!parsed.success) return false
  const input = parsed.data
  const { masked, quoted } = maskAuthorQuotations(action.text)
  if (!/[\p{L}\p{N}]/u.test(masked)) return false
  if ('item' in input) {
    if (quoted.length || input.item !== history.item || checked.prior !== prior?.turn.id ||
        !await chosenFile(ctx, prior, query)) return false
  } else {
    const session = 'session' in input ? input.session : undefined
    const book = 'book' in input ? input.book : undefined
    const labels = [input.file, session, book].filter((v): v is string => !!v)
    if (history.item || input.file !== query.keyword || session !== query.title || book !== query.titles?.[0] ||
        !/[\p{L}\p{N}]/u.test(labels.reduce((s, label) => s.split(label).join(''), masked)) ||
        (input.current && (!action.novelId || query.novelId !== action.novelId || book)) ||
        input.current === 'session' && (!action.sessionId || action.sessionId !== query.session) ||
        !input.current && !book && query.novelId && !query.session ||
        labels.some(value => !action.text.includes(value)) ||
        quoted.some(q => !q.closed || q.kind === 'code' ||
          !labels.includes(action.text.slice(q.contentStart, q.contentEnd).trim()))) return false
  }
  pending.set(history, { owner: ctx.owner, book: query.titles?.[0], title: query.title, page: query.page,
    session: query.session, novelId: query.novelId, keyword: query.keyword, item: history.item,
    pin: history.pins?.find(p => p.index === history.item)?.key })
  return true
}

export function grantConfirmedDocument(owner: string, query: LibraryQuery, confirmed: DocumentOffer) {
  const history = query.taskHistory
  if (!history?.attachmentText || !query.novelId || !query.session || query.page !== confirmed.page) return
  pending.set(history, { owner, confirmed, book: query.titles?.[0], title: query.title, page: query.page,
    session: query.session, novelId: query.novelId, keyword: query.keyword, item: history.item,
    pin: history.pins?.find(p => p.index === history.item)?.key })
}

export function consumeDocument(owner: string, query: LibraryQuery) {
  const history = query.taskHistory!
  const ticket = pending.get(history)
  pending.delete(history)
  return !!ticket && ticket.owner === owner && history.view === 'attachments' && !!query.session && !!query.novelId &&
    query.keyword === ticket.keyword && query.title === ticket.title && query.titles?.[0] === ticket.book &&
    (!ticket.session || ticket.session === query.session) && (!ticket.novelId || ticket.novelId === query.novelId) &&
    query.page === ticket.page && history.item === ticket.item &&
    (!history.item || !!ticket.pin && history.pins?.find(p => p.index === history.item)?.key === ticket.pin) && ticket
}
