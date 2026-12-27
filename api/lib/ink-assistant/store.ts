import { inJournal } from './read-scope.js'
import type { ImageQuestion } from '../../../shared/ink-image-request.js'
import type { PrismaClient } from '@prisma/client'
import { gallery, type Choice, type Gallery, type Picture, type PictureProof } from './pictures.js'
import { snapshot } from './inbox.js'
import type { InkInbox, InkProfile, InkScope, InkSilence, InkTarget, InkTurn } from '../../../shared/contracts/ink-assistant.js'
import { emptyBudget, type Budget, type Metering, type Tariff } from './allowance.js'

export type Note = { id: string; scope: InkScope; label: string; value: string; updated: number }
export type Agreement = { anchor?: string } & (
  | { id: string; kind: 'remind'; due: number; zone: string; text: string; novelId?: string }
  | { id: string; kind: 'watch'; text: string; novelId: string }
)
export type Observation = { chapterId: string; novelId: string; savedAt: number; digest: string; length?: number }
export type Funding = {
  budget: Budget
  proof?: { request: string; receipt: string; usage: Metering; receivedAt: number; refundedQuota?: number }
}
export type Account = Funding & {
  platform: Funding
  observedAt?: number
  observationsAfter?: number
  feedbackAt?: number
  // Last unanswered reminder question. Background notifications must not
  // turn the answer into an unrelated, immediately billable instruction.
  reminderQuestionId?: string
  // The latest author-facing choice is the only one that can publish a cover.
  // Automatic notices may arrive before its answer, including on other devices.
  coverQuestionId?: string
  inbox?: Pick<InkInbox, 'received' | 'seen'>
  drawing?: PictureProof & { request: string }
  silence: InkSilence
  epoch: number
  version: number
  // Optimistic UI edits include reminders. Model context is revoked only by
  // persona, memory and conversation changes, not unrelated scheduling.
  memoryRevision?: number
  profile: InkProfile | null
  notes: Note[]
  agreements: Agreement[]
  // Platform analysis never locks a private conversation, even after a lost receipt.
}
export function emptyAccount(): Account {
  return { epoch: 0, version: 0, profile: null, notes: [], agreements: [], budget: emptyBudget(), silence: null, platform: { budget: emptyBudget() } }
}
export type Delivery = { queueId: string; target: InkTarget; prompt: string; sender: string; mode: 'delegate' | 'search' | 'cover'; query?: string }
export type CardOffer = { cardId: string; cycle: string; deadline: number; usedBy?: string }
export type RecordEntry = {
  turn: InkTurn
  ackSequence?: number
  replySequence?: number
  answeredBy?: string
  approvalId?: string
  approvalKey?: string
  scope?: string
  epoch: number
  version: number
  fingerprint: string
  phase: 'done' | 'pending' | 'unknown' | 'queued' | 'cancel-pending'
  context?: boolean
  hidden?: boolean
  observation?: Observation
  passage?: { novelId: string; title: string; chapterId: string; savedAt: number }
  dependencies?: Array<{ novelId: string; sessionId: string } | { novelId: string; chapterId: string; savedAt: number }>
  outcome?: 'done' | 'cancelled'
  followUp?: boolean
  work?: 'reading' | 'checking' | 'writing' | 'organizing' | 'comparing'
  asked?: boolean
  imageQuestion?: ImageQuestion
  // Server-issued, single-turn clarification. Never projected to the client
  // or inferred from the content of an assistant/model message.
  privateQuestion?: { kind: 'name' } | { kind: 'time'; zone: string; text: string; day: string; askedAt: number }
    | { kind: 'subject'; zone: string; due: number }
  notification?: 'agreed' | 'attention'
  picture?: Picture
  choice?: Choice
  offer?: CardOffer
  redemption?: CardOffer
  targetQuestion?: { kind: 'search'; query: string } | { kind: 'delegate'; text: string }
  withdrawing?: string
  accepted?: string
  memoryRevision?: number
  approvedOrder?: string
  targetFrom?: string
  delivery?: Delivery
}
export type Charge = { request: string; receipt: string; price: number; card: Tariff; usage: Metering; at: number; gatewayId?: string; refundedQuota?: number
  disputed?: { receipt: string; usage: Metering; receivedAt: number } }
export interface Journal {
  account: Account
  gallery: Gallery
  entry(id: string): Promise<RecordEntry | null>
  issued(id: string): Promise<boolean>
  issue(id: string, operation?: string): Promise<void>
  attach?(id: string, image: Buffer, secondary?: Buffer): Promise<void>
  save(entry: RecordEntry): Promise<void>
  recent(limit: number, before?: string): Promise<RecordEntry[]>
  erase(): Promise<void>
  notify?(turnId: string): Promise<void>
  charge(receipt: Charge): Promise<void>
}
export interface InkStore {
  inbox(owner: string): Promise<InkInbox>
  locked<T>(owner: string, run: (tx: Journal) => Promise<T>): Promise<T>
  due(now: number, limit: number): Promise<string[]>
}

// Only database work inside the owner transaction. Provider traffic and
// queue submission happen outside it. Query parameters are never interpolated
// into identifiers. A rollback discards the turn and its debit together.
export function postgresInkStore(db: PrismaClient, committed?: (owner: string) => void): InkStore {
  return {
    async inbox(owner) {
      const [row] = await db.$queryRaw<Pick<Account, 'epoch' | 'inbox'>[]>`
        SELECT (data->>'epoch')::int AS epoch, data->'inbox' AS inbox
        FROM ink_assistant_accounts WHERE owner = ${owner}
      `
      return snapshot(row)
    },
    async due(now, limit) {
      const rows = await db.$queryRaw<{ owner: string }[]>`
        SELECT owner FROM ink_assistant_accounts WHERE due_at <= ${new Date(now)}
        ORDER BY due_at, owner LIMIT ${Math.min(100, Math.max(1, limit))}
      `
      return rows.map(row => row.owner)
    },
    locked: (owner, run) => db.$transaction(async tx => {
      await tx.$executeRaw`
        INSERT INTO ink_assistant_accounts (owner, data) VALUES (${owner}, ${JSON.stringify(emptyAccount())}::jsonb)
        ON CONFLICT (owner) DO NOTHING
      `
      const [row] = await tx.$queryRaw<{ data: Account }[]>`
        SELECT data FROM ink_assistant_accounts WHERE owner = ${owner} FOR UPDATE
      `
      const account = row.data
      const original = JSON.stringify(account)
      const identity = JSON.stringify([account.profile, account.inbox, account.epoch, account.version])
      let changed = false
      const value = await inJournal(db, tx, () => run({
        account,
        gallery: gallery(tx, owner),
        async issued(id) {
          const [row] = await tx.$queryRaw<{ used: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM ink_assistant_issued WHERE owner = ${owner} AND request_id = ${id}::uuid) AS used
          `
          return row.used
        },
        async issue(id, operation) {
          await tx.$executeRaw`
            INSERT INTO ink_assistant_issued (owner, request_id) VALUES (${owner}, ${id}::uuid)
          `
          if (operation) await tx.$executeRaw`
            INSERT INTO ink_assistant_drawings (owner, request_id, operation_id)
            VALUES (${owner}, ${id}::uuid, ${operation})
          `
        },
        async entry(id) {
          const [item] = await tx.$queryRaw<{ data: RecordEntry }[]>`
            SELECT data FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${id}::uuid
          `
          return item?.data ?? null
        },
        async attach(id, image, secondary) {
          const changed = await tx.$executeRaw`
            UPDATE ink_assistant_turns SET attachment = ${image}, secondary = ${secondary ?? null}
            WHERE owner = ${owner} AND id = ${id}::uuid AND attachment IS NULL
          `
          if (changed !== 1) throw Error('Missing conversation attachment owner')
        },
        async save(entry) {
          // A pending observation has no visible position. Move it to the
          // delivery end just once, preserving its original id for deduplication.
          if (entry.observation && !entry.hidden && entry.replySequence) {
            await tx.$executeRaw`
              UPDATE ink_assistant_turns SET seq = DEFAULT
              WHERE owner = ${owner} AND id = ${entry.turn.id}::uuid AND data->>'hidden' = 'true'
            `
          }
          const watch = entry.phase !== 'done' && (entry.delivery || entry.withdrawing || entry.redemption || entry.picture)
          const recheck = watch ? new Date(Date.now() + 15_000) : null
          const count = await tx.$executeRaw`
            INSERT INTO ink_assistant_turns (owner, id, data, recheck_at)
            VALUES (${owner}, ${entry.turn.id}::uuid, ${JSON.stringify(entry)}::jsonb, ${recheck}::timestamptz)
            ON CONFLICT (owner, id) DO UPDATE SET data = EXCLUDED.data, recheck_at = EXCLUDED.recheck_at,
              checks = CASE WHEN ink_assistant_turns.data->>'phase' = EXCLUDED.data->>'phase'
                THEN ink_assistant_turns.checks ELSE 0 END
            WHERE ink_assistant_turns.data IS DISTINCT FROM EXCLUDED.data
          `
          if (count && !entry.hidden) changed = true
        },
        async recent(limit, before) {
          const list = await tx.$queryRaw<{ data: RecordEntry }[]>`
            SELECT data FROM ink_assistant_turns WHERE owner = ${owner}
              AND data->>'hidden' IS DISTINCT FROM 'true'
              AND (${before ?? null}::uuid IS NULL OR seq < (
                SELECT seq FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${before ?? null}::uuid
              ))
            ORDER BY seq DESC LIMIT ${Math.min(60, Math.max(1, limit))}
          `
          return list.reverse().map(item => item.data)
        },
        async erase() {
          // An approved cover survives reset. Unused bytes are removed, and
          // late settlement can retain proof but never repopulate the chat.
          await tx.$executeRaw`
            UPDATE ink_assistant_drawings SET dismissed = true,
              pixels = CASE WHEN applied THEN pixels ELSE NULL END
            WHERE owner = ${owner} AND NOT dismissed
          `
          await tx.$executeRaw`DELETE FROM ink_assistant_turns WHERE owner = ${owner}`
        },
        async notify(turnId) {
          await tx.$executeRaw`
            INSERT INTO ink_assistant_notices (owner, device, turn_id, is_push, ready_at)
            SELECT owner, device, ${turnId}::uuid, secret IS NOT NULL,
              now() + CASE WHEN secret IS NULL THEN interval '0 seconds' ELSE interval '5 seconds' END
            FROM ink_assistant_devices WHERE owner = ${owner}
            ON CONFLICT DO NOTHING
          `
        },
        async charge(entry) {
          await tx.$executeRaw`
            INSERT INTO ink_assistant_charges (owner, request_id, receipt, data)
            VALUES (${owner}, ${entry.request}::uuid, ${entry.receipt}, ${JSON.stringify(entry)}::jsonb)
          `
        },
      }))
      const updated = JSON.stringify(account)
      if (original !== updated) {
        const due = account.agreements.filter(item => item.kind === 'remind').map(item => item.due)
        const next = due.length ? new Date(Math.min(...due)) : null
        const checks = [account, account.platform].flatMap(fund => {
          if (fund.proof) return [Date.now() + 15000]
          const hold = fund.budget.hold
          if (hold?.phase === 'unresolved') return hold.gateway?.next ? [hold.gateway.next] : []
          return hold ? [(hold.dispatchedAt ?? hold.started) + 121000] : []
        })
        if (account.drawing) checks.push(Date.now() + 125000)
        const review = checks.length ? new Date(Math.min(...checks)) : null
        await tx.$executeRaw`
          UPDATE ink_assistant_accounts SET data = ${updated}::jsonb, due_at = ${next}, review_at = ${review}
          WHERE owner = ${owner}
        `
      }
      return { value, notify: changed || identity !== JSON.stringify([account.profile, account.inbox, account.epoch, account.version]) }
    }).then(({ value, notify }) => {
      // Never advertise a rolled-back turn or turn a committed operation
      // into a retry when a subscriber disconnects.
      if (notify && committed) {
        try { committed(owner) } catch { /* reconnect reads the journal */ }
      }
      return value
    }),
  }
}
