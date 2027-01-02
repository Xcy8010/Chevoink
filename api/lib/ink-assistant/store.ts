import { contactCleanup } from './contact-policy.js'
import type { InkStudioChange } from '../live-configuration.js'
import type { InkRunTrace, InkTraceStep } from '../../../shared/contracts/admin-ink.js'
import { countDuplicate } from './trace-store.js'
import type { Dependency } from './catalog-access.js'
import type { LibraryQuery } from './catalog-query.js'
import { inJournal } from './read-scope.js'
import type { ImageQuestion } from '../../../shared/ink-image-request.js'
import type { Prisma, PrismaClient } from '@prisma/client'
import { readUpload, validPreview } from './private-art.js'
import { gallery, type Choice, type Gallery, type Picture, type PictureProof } from './pictures.js'
import { snapshot } from './inbox.js'
import type { InkInbox, InkReply, InkRepeat, InkSource, InkProfile, InkScope, InkSilence, InkTarget, InkTurn } from '../../../shared/contracts/ink-assistant.js'
import { emptyBudget, recoveryAt, reservations, type Funding, type Metering, type Tariff } from './allowance.js'

export type Note = {
  id: string; scope: InkScope; label: string; value: string; updated: number
  origin?: string
  preference?: 'communication'
  basis?: { chapterId: string; savedAt: number; source?: string }
}
export type Agreement = { anchor?: string } & (
  | { id: string; kind: 'remind'; retryAt?: number; letter?: { digest: string; revision: number }; repeat?: InkRepeat; latestDelivery?: string; due: number; zone: string; text: string; novelId?: string }
  | { id: string; kind: 'watch'; text: string; novelId: string; follow?: Follow; milestone?: { metric: 'chapters' | 'words'; threshold: number; next: number } }
)
export type Follow = { runId: string; sessionId: string; next: number; interval: number; waitingKey?: string }
export type Observation = { sources?: string[]; evidenceKey?: string; received?: number; chapterId: string; novelId: string; savedAt: number; digest: string; length?: number; watchIds?: string[] }
export type ReactionOffer = { target: InkSource; revision: number; at: number; version: number; received: number; latest?: string }
export type Account = Funding & {
  work?: import('./parallel-tools.js').ParallelGroup[]
  missions?: import('./mission-tools.js').MissionPointer[]
  adoptedAt?: number
  // Only admitted author turns advance this cursor. Progress, notices and late
  // replies cannot grant an older instruction a second chance to dispatch.
  latestAuthorTurn?: string
  customInstructions?: string
  customInstructionsRevision?: number
  customInstructionsPrevious?: { text: string; revision: number; origin?: string }
  syncReceipt?: { request: string; epoch: number; version: number; until: number; profile?: string; memory?: string }
  platform: Funding
  dreams?: import('./dream.js').DreamState
  observedAt?: number
  observedEvidence?: string[]
  letterDrafts?: { id: string; deadline: number }[]
  contact?: import('./contact-policy.js').ContactPreference
  observationBacklog?: NonNullable<Account['queuedObservation']>[]
  queuedObservation?: { id: string; lease?: string; next: number; revision: number; signal: import('./attention.js').ChapterSignal }
  pendingInsight?: { received: number; id: string; next: number; expires: number; revision: number; observationsAfter?: number }
  observationsAfter?: number
  bookAttention?: { novelId: string; muted: boolean; since: number }[]
  feedbackAt?: number
  activeDevice?: { request: string; deadline: number }
  lastSetting?: { id: string; at: number; device: true; session?: string; change?: import('./device-tools.js').DeviceChange } | { id: string; at: number; account: import('./account-settings.js').UndoSettings }
  reactionOffer?: ReactionOffer
  // Last unanswered reminder question. Background notifications must not
  // turn the answer into an unrelated, immediately billable instruction.
  reminderQuestionId?: string
  // The latest author-facing choice is the only one that can publish a cover.
  // Automatic notices may arrive before its answer, including on other devices.
  pictureGrants?: import('./picture-permission.js').PictureGrant[]
  coverQuestionId?: string
  inbox?: Pick<InkInbox, 'received' | 'seen'> & { lastDelivery?: { sequence: number; at: string; id: string; side: 'ack' | 'ink' } }
  drawing?: PictureProof & { request: string; preparing?: true; replacement?: string; direction?: import('../../../shared/contracts/ink-assistant.js').InkDirection }
  quietOnce?: { start: number; end: number }
  silence: InkSilence
  epoch: number
  version: number
  // Optimistic UI edits include reminders. Model context is revoked only by
  // persona, memory and conversation changes, not unrelated scheduling.
  memoryRevision?: number
  // A new fact preserves unrelated dialogue. Revocation closes only the
  // affected scope, including older turns that carried it as a dependency.
  recallFloor?: { personal: number; works: { novelId: string; since: number }[] }
  profile: InkProfile | null
  assistantMemoryDisabled?: boolean
  notes: Note[]
  agreements: Agreement[]
  // Platform analysis never locks a private conversation, even after a lost receipt.
}
export function emptyAccount(): Account {
  return { epoch: 0, version: 0, profile: null, notes: [], agreements: [], budget: emptyBudget(), silence: null, platform: { budget: emptyBudget() } }
}
export type Delivery = { contextRefs?: import('../../../shared/contracts/context-refs.js').ContextRef[]; queueId: string; target: InkTarget; prompt: string; sender: string; mode: 'delegate' | 'search' | 'cover'
  initializeTitle?: string
  attachments?: import('./writing-attachments.js').BoundWritingAttachment[]
  protocol?: 1; initialize?: true; execution?: 'plan' | 'review'
  query?: string; targetRunId?: string; newSession?: true; resume?: import('./resume.js').ResumePoint }
export type CardOffer = { requested?: true; cardId: string; cycle: string; deadline: number; usedBy?: string }
export type RecordEntry = {
  trace?: InkRunTrace
  clientTicket?: string
  turn: InkTurn
  contextRefs?: import('../../../shared/contracts/context-refs.js').ContextRef[]
  ackSequence?: number
  replySequence?: number
  answeredBy?: string
  approvalId?: string
  approvalKey?: string
  scope?: string
  epoch: number
  version: number
  fingerprint: string
  // Private retry inputs are never part of the public turn or its projection.
  // Persist effects and receipt metadata under the original owner and turn.
  // Provider messages, model arguments and raw private results are transient.
  tools?: {
    // Zero-based indices into this entry's steps. No notebook identifiers,
    // labels, values or model arguments belong in the durable receipt.
    memoryState?: { version: number; enabled: boolean; closed: boolean; removed: number[]; superseded: number[] }
    steps: (InkTraceStep & { name: string; state: 'ok' | 'pending' | 'failed' | 'unknown'; at: number; target?: number
      emptyBookMemory?: true; profileFields?: ('name' | 'look')[]; reading?: 'title' | 'selection' | 'excerpt' })[]
    additional?: import('./action-tools.js').ActionOffer[]
    cards?: InkReply[]
    presentation?: InkReply
    /** A real private book receipt may supplement a missing model answer.
     * Required narration remains independent of these two direct successes. */
    bookNarration?: { complete: string; required: string }
    private?: true
    committed?: true
  }
  preparedLetter?: string
  missionControl?: { goalId: string; novelId: string; sessionId: string; operation: 'pause' | 'resume' | 'cancel' }
  parallel?: import('./parallel-tools.js').ParallelBinding
  workStage?: 'running' | 'paused' | 'cancelled' | 'done' | 'waiting' | 'blocked' | 'reviewing'
  missionReview?: import('./mission-tools.js').MissionReview
  actionOffer?: import('./action-tools.js').ActionOffer
  actionSource?: string
  actionConsumedBy?: string
  confirmedAction?: { source: string; instruction: string }
  pause?: { runId: string; target: InkTarget }
  chatRetry?: import('./chat-retry.js').ChatRetry
  originalCoverQuestion?: string
  deviceClaim?: string
  deviceCancellation?: { session: string; at: number }
  pendingDevice?: import('./device-tools.js').PendingDevice
  resumeOffer?: { target: InkTarget; point: import('./resume.js').ResumePoint }
  privateBalance?: true
  overview?: import('./studio-overview.js').StudioOverviewState
  destinations?: import('../../../shared/contracts/ink-assistant.js').InkLink[]
  craftOffer?: import('./craft.js').CraftOffer
  profileAvatarOffer?: import('./profile-avatar.js').ProfileAvatarOffer
  createdBook?: true
  askingBookTitle?: true
  confirmBookTitle?: string
  confirmBookGenre?: string
  offerCreatedAt?: number
  communitySources?: import('./community-read.js').CommunityRef[]
  communityRead?: import('./community-read.js').CommunityReadState
  communityPrivate?: true
  communitySendOffer?: import('./community-send.js').CommunitySendOffer
  referenceSources?: { source: string; refs: NonNullable<RecordEntry['contextRefs']> }[]
  inheritedMemory?: import('./global-memory.js').MemoryAccess[]
  globalMemoryPrivate?: true
  memoryAccess?: import('./global-memory.js').MemoryAccess
  globalMemory?: import('./global-memory.js').GlobalMemoryState
  authorModelOffer?: import('./author-model.js').AuthorModelOffer
  phase: 'done' | 'pending' | 'unknown' | 'queued' | 'cancel-pending'
  context?: boolean
  noArchive?: boolean
  privateReceipt?: true
  hidden?: boolean
  dream?: import('./dream.js').DreamJob
  observation?: Observation
  milestoneEvidence?: { agreement: string; metric: 'chapters' | 'words'; threshold: number; measured: number; measuredAt: number }
  deferredInsight?: { quote: string; note: string; watch?: number }
  feedback?: ReactionOffer
  coverMessageOf?: string
  passage?: { novelId: string; title: string; chapterTitle?: string; chapterId: string; savedAt: number }
  dependencies?: Dependency[]
  inquiry?: import('./account-context.js').Inquiry
  settingsChanged?: 'profile' | 'preferences' | 'both'
  accountContext?: boolean
  readTools?: string[]
  library?: LibraryQuery
  // Independent of the latest ordinary catalog page. Null retires the
  // binding on withdrawal without reopening a different history scope.
  historyQuery?: LibraryQuery | null
  bookReference?: { novelId: string; title: string; genre?: string }
  // The original discussion receipt, never a selection, title or permission.
  discussionSource?: { id: string; proof: string }
  // All-or-nothing lookup evidence. Empty means a list could not be verified.
  bookCandidates?: { lookups: number; books: { novelId: string; title: string; chapterDigest?: string }[] }
  sessionReference?: { novelId: string; sessionId: string }
  outcome?: 'done' | 'cancelled'
  followUp?: boolean
  workTitle?: string
  work?: 'composing' | 'materials' | 'outline' | 'reading' | 'checking' | 'writing' | 'organizing' | 'comparing' | 'books' | 'tasks' | 'preferences' | 'recalling' | 'information' | 'confirming'
  offeredHelp?: boolean
  chatBubbles?: true
  sentMessages?: true
  /** Pending turn only. Exact visible payload digest to its committed child ID. */
  sentMessageIds?: Record<string, string>
  modelMessageOf?: string
  /** A delivered question, distinct from the eventual answer. */
  replyQuestionId?: string
  contentSaved?: { novelId: string; chapterId?: string }
  proseReceipt?: { novelId: string; title: string; chapterId: string; orderIndex: number; revision: number
    savedAt: number; intent: import('./prose-storage.js').InkProseDraft['intent'] }
  planSaved?: { novelId: string }
  asked?: boolean
  imageQuestion?: ImageQuestion
  // Server-issued, single-turn clarification. Never projected to the client
  // or inferred from the content of an assistant/model message.
  agreementZone?: string
  agreementOrder?: string
  privateQuestion?: { kind: 'name' } | {
    kind: 'time'; zone: string; text: string; day: string; askedAt: number
    // Missing deviceZone is a legacy question. Null is a reported unknown.
    deviceZone?: string | null; explicitZone?: string; repeat?: InkRepeat; localTime?: string
    // A single narrowed question can inherit the original subject/expiry.
    original?: { id: string; binding: string; askedAt: number }
  }
    | { kind: 'subject'; zone: string; due: number; repeat?: InkRepeat }
    | import('./schedule.js').ScheduleQuestion
  recurringId?: string
  notification?: 'agreed' | 'attention' | 'result'
  watchId?: string
  completedRun?: string
  picture?: Picture
  waitingForPicture?: { parent: string; source?: string; offerId?: string; plan: import('./allowance.js').Plan }
  choice?: Choice
  offer?: CardOffer
  redemption?: CardOffer
  targetQuestion?: ({ kind: 'search'; query: string } | { kind: 'delegate'; text: string; resume?: true; inspectOnly?: true; execution?: 'plan' | 'review' }) & { novelId?: string }
  withdrawing?: string
  accepted?: string
  outputLimit?: 'length' | 'max_output_tokens'
  verifiedReward?: true
  memoryRevision?: number
  resumeReceipt?: { runId: string; pauseEventId: string; queueId: string }
  approvedOrder?: string
  studioFocus?: { novelId?: string; sessionId?: string }
  studioOffer?: import('./studio-tools.js').StudioOffer
  targetFrom?: string
  delivery?: Delivery
}
export type Charge = { request: string; receipt: string; price: number; card: Tariff; usage: Metering; at: number; gatewayId?: string; refundedQuota?: number
  turnId?: string; pool?: 'paid' | 'free' | 'proactive'
  disputed?: { receipt: string; usage: Metering; receivedAt: number } }
export type Recall = { epoch: number; scope?: string; floor: number; terms: string[]; exact?: string; minimumMatches?: number }
export interface Journal {
  account: Account
  gallery: Gallery
  entry(id: string): Promise<RecordEntry | null>
  entries(ids: string[]): Promise<RecordEntry[]>
  tracking(queueId: string): Promise<boolean>
  issued(id: string): Promise<boolean>
  issue(id: string, operation?: string, existingTurn?: true): Promise<void>
  upload?(path: string): Promise<Buffer | undefined>
  attach?(id: string, image: Buffer, secondary?: Buffer): Promise<void>
  save(entry: RecordEntry, position?: 'resend'): Promise<void>
  latestVisibleId(): Promise<string | undefined>
  canMovePreview(origin: string): Promise<boolean>
  recent(limit: number, before?: string): Promise<RecordEntry[]>
  taskRows(now: number, current?: string): Promise<RecordEntry[]>
  recall(query: Recall): Promise<RecordEntry[]>
  erase(): Promise<void>
  notify?(turnId: string): Promise<void>
  studioChanged?(change: InkStudioChange): void
  avatarFiles?(files: import('./profile-avatar.js').AvatarFiles): void
  charge(receipt: Charge): Promise<void>
}
// Mailbox and receipt operations cannot read, replace or clear notes.
export type ControlAccount = Omit<Account, 'notes'>
export type ControlJournal = Omit<Journal, 'account'> & { account: ControlAccount }
export type HistoryReader = Pick<Journal, 'entries' | 'recent' | 'latestVisibleId'> & {
  account: Pick<Account, 'epoch' | 'version' | 'inbox' | 'profile' | 'agreements' | 'silence' | 'quietOnce' | 'coverQuestionId' | 'pictureGrants' | 'assistantMemoryDisabled' | 'drawing' | 'syncReceipt'> & {
    work?: { epoch: number; created: number; state: string; review?: string | boolean; items: { request?: string | boolean; result?: string | boolean }[] }[]
  }
}

function historyQueries(tx: Prisma.TransactionClient, owner: string, reading = false): Omit<HistoryReader, 'account'> {
  // Before coverClosed existed an unbound image could outlive its separate
  // application receipt. Consult only this owner's flags, never image bytes
  // or the destination book. Do not modify the journal's writable records.
  async function historyCards(rows: RecordEntry[]) {
    if (!reading) return rows
    const pictures = rows.flatMap(row => {
      const card = row.turn.reply.component
      if (card?.kind !== 'picture' || card.applied || card.coverClosed) return []
      const id = card.url.slice(card.url.lastIndexOf('/') + 1)
      return validPreview({ id, url: card.url }) ? [{ id, card }] : []
    })
    if (pictures.length) {
      const applied = await tx.$queryRaw<{ id: string }[]>`
        SELECT asset_id AS id FROM ink_assistant_drawings
        WHERE owner = ${owner} AND applied AND asset_id = ANY(${pictures.map(p => p.id)}::uuid[])
      `
      const ids = new Set(applied.map(row => row.id))
      for (const { id, card } of pictures) if (ids.has(id)) card.coverClosed = true
    }
    return rows
  }

  return {
    async latestVisibleId() {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM ink_assistant_turns
        WHERE owner = ${owner} AND data->>'hidden' IS DISTINCT FROM 'true'
        ORDER BY seq DESC LIMIT 1
      `
      return row?.id
    },
    async entries(ids) {
      if (!ids.length) return []
      const rows = await tx.$queryRaw<{ data: RecordEntry }[]>`
        SELECT data FROM ink_assistant_turns WHERE owner = ${owner}
          AND id = ANY(${ids}::uuid[]) AND data->>'hidden' IS DISTINCT FROM 'true'
        ORDER BY seq
      `
      return historyCards(rows.map(row => row.data))
    },
    async recent(limit, before) {
      const list = await tx.$queryRaw<{ data: RecordEntry }[]>`
        SELECT data FROM ink_assistant_turns WHERE owner = ${owner}
          AND data->>'hidden' IS DISTINCT FROM 'true'
          AND (${before ?? null}::uuid IS NULL OR seq < (
            SELECT seq FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${before ?? null}::uuid
          ))
        ORDER BY seq DESC LIMIT ${Math.min(101, Math.max(1, limit))}
      `
      return historyCards(list.reverse().map(item => item.data))
    },
  }
}

export interface InkStore {
  duplicate?(owner: string, request: string, epoch: number): Promise<void>
  control<T>(owner: string, run: (tx: ControlJournal) => Promise<T>): Promise<T>
  history<T>(owner: string, run: (tx: HistoryReader) => Promise<T>): Promise<T>
  inbox(owner: string): Promise<InkInbox>
  locked<T>(owner: string, run: (tx: Journal) => Promise<T>): Promise<T>
  due(now: number, limit: number): Promise<string[]>
}

// Only database work inside the owner transaction. Provider traffic and
// queue submission happen outside it. Query parameters are never interpolated
// into identifiers. A rollback discards the turn and its debit together.
export function postgresInkStore(db: PrismaClient, committed?: (owner: string) => void,
  workspaceCommitted?: (owner: string, change: InkStudioChange) => void): InkStore {
  function transaction<T>(owner: string, run: (tx: Journal) => Promise<T>, notebook: boolean) {
    let avatar: import('./profile-avatar.js').AvatarFiles | undefined
    async function finishAvatar(committed: boolean) {
      if (!avatar) return
      try { await (await import('./profile-avatar.js')).finalizeAvatar(db, avatar, committed) }
      catch { /* a cleanup failure must never roll back or repeat a public profile update */ }
    }
    return db.$transaction(async tx => {
      await tx.$executeRaw`
        INSERT INTO ink_assistant_accounts (owner, data) VALUES (${owner}, ${JSON.stringify(emptyAccount())}::jsonb)
        ON CONFLICT (owner) DO NOTHING
      `
      const [row] = await tx.$queryRaw<{ data: Account; bytes: number }[]>`
        SELECT CASE WHEN ${notebook} THEN data ELSE data - 'notes' END AS data, pg_column_size(data) AS bytes
        FROM ink_assistant_accounts WHERE owner = ${owner} FOR UPDATE
      `
      const account = row.data
      const original = JSON.stringify(account)
      const identity = JSON.stringify([account.profile, account.inbox, account.epoch, account.version])
      let changed = false
      const updates = new Map<string, InkStudioChange>()
      const value = await inJournal(db, tx, () => run({
        account,
        gallery: gallery(tx, owner),
        avatarFiles(files) { avatar = files },
        studioChanged(change) {
          const key = JSON.stringify([change.novelId, change.sessionId])
          updates.set(key, { ...updates.get(key), ...change })
        },
        async tracking(queueId) {
          const [row] = await tx.$queryRaw<{ active: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM ink_assistant_turns WHERE owner = ${owner} AND recheck_at IS NOT NULL
              AND data#>>'{delivery,mode}' = 'delegate' AND data#>>'{delivery,queueId}' = ${queueId}
              AND data#>>'{delivery,targetRunId}' IS NULL) AS active
          `
          return row.active
        },
        async issued(id) {
          const [row] = await tx.$queryRaw<{ used: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM ink_assistant_issued WHERE owner = ${owner} AND request_id = ${id}::uuid) AS used
          `
          return row.used
        },
        async issue(id, operation, existingTurn) {
          if (!existingTurn) await tx.$executeRaw`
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
        ...historyQueries(tx, owner),
        async canMovePreview(origin) {
          // The original 101-visible-turn window includes the origin.
          // Only the ordering and intervening card/operation flags matter.
          const [row] = await tx.$queryRaw<{ allowed: boolean }[]>`
            WITH anchor AS (
              SELECT seq FROM ink_assistant_turns
              WHERE owner = ${owner} AND id = ${origin}::uuid AND data->>'hidden' IS DISTINCT FROM 'true'
            ), later AS (
              SELECT data->>'chatBubbles' IS NOT DISTINCT FROM 'true'
                AND data#>>'{turn,reply,component}' IS NULL AND data->>'tools' IS NULL
                AND data->>'accountContext' IS DISTINCT FROM 'true' AS ordinary
              FROM ink_assistant_turns
              WHERE owner = ${owner} AND seq > (SELECT seq FROM anchor) AND data->>'hidden' IS DISTINCT FROM 'true'
              ORDER BY seq DESC LIMIT 101
            )
            SELECT EXISTS (SELECT 1 FROM anchor) AND count(*) <= 100
              AND coalesce(bool_and(ordinary), true) AS allowed FROM later
          `
          return row.allowed
        },
        upload: path => readUpload(tx, owner, path),
        async attach(id, image, secondary) {
          const changed = await tx.$executeRaw`
            UPDATE ink_assistant_turns SET attachment = ${image}, secondary = ${secondary ?? null}
            WHERE owner = ${owner} AND id = ${id}::uuid AND attachment IS NULL
          `
          if (changed !== 1) throw Error('Missing conversation attachment owner')
        },
        async save(entry, position) {
          if (position === 'resend') {
            // seq is GENERATED ALWAYS. Reposition exactly the consumed
            // failure; retain the same row, attachments and foreign keys.
            const moved = await tx.$executeRaw`
              UPDATE ink_assistant_turns SET data = ${JSON.stringify(entry)}::jsonb, seq = DEFAULT, checks = 0
              WHERE owner = ${owner} AND id = ${entry.turn.id}::uuid
                AND data->>'phase' = 'done' AND data#>>'{turn,reply,delivery}' = 'not-sent'
            `
            if (moved !== 1) throw Error('Missing failed assistant message')
            changed = true
            return
          }
          // A pending observation has no visible position. Move it to the
          // delivery end just once, preserving its original id for deduplication.
          if (entry.observation && !entry.hidden && entry.replySequence) {
            await tx.$executeRaw`
              UPDATE ink_assistant_turns SET seq = DEFAULT
              WHERE owner = ${owner} AND id = ${entry.turn.id}::uuid AND data->>'hidden' = 'true'
            `
          }
          const watch = entry.phase !== 'done' && (entry.delivery || entry.withdrawing || entry.redemption || entry.picture || entry.pause)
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
        // Select work before limiting, so ordinary chat cannot bury a
        // pending receipt. Keep this read separate from ledger reconciliation.
        async taskRows(now, current) {
          // Rank live cards before bounded paging. A late action/studio
          // mirror has no independent lifecycle. Moved private previews do.
          const rows = await tx.$queryRaw<{ data: RecordEntry }[]>`
            SELECT data FROM (
              SELECT data, seq, CASE
                WHEN data->>'phase' = 'done' AND data->>'version' = ${String(account.version)}
                  AND data->>'actionConsumedBy' IS NULL AND (
                    data#>>'{turn,reply,component,kind}' IN ('action','books') OR
                    COALESCE(data->>'answeredBy', id::text) = (
                      SELECT id::text FROM ink_assistant_turns WHERE owner = ${owner}
                        AND data->>'hidden' IS DISTINCT FROM 'true' AND id IS DISTINCT FROM ${current ?? null}::uuid
                      ORDER BY seq DESC LIMIT 1
                    )) AND (
                    (data#>>'{actionOffer,deadline}')::bigint > ${now}
                    OR (data#>>'{studioOffer,deadline}')::bigint > ${now}
                    OR (data#>>'{authorModelOffer,deadline}')::bigint > ${now}
                    OR (data#>>'{craftOffer,deadline}')::bigint > ${now}
                    OR (data#>>'{profileAvatarOffer,deadline}')::bigint > ${now}
                    OR (data#>>'{communitySendOffer,deadline}')::bigint > ${now}
                    OR (data#>>'{offer,usedBy}' IS NULL AND (data#>>'{offer,deadline}')::bigint > ${now})
                    OR (id = ${account.coverQuestionId ?? null}::uuid AND data#>>'{choice,used}' IS DISTINCT FROM 'true'
                        AND (data#>>'{choice,deadline}')::bigint > ${now})) THEN 0
                WHEN data->>'phase' = 'unknown' THEN 2
                WHEN data->>'phase' = 'pending' AND data ?| ARRAY['chatRetry','chatBubbles'] THEN 3
                WHEN data->>'phase' IN ('queued','pending','cancel-pending') OR
                  (data#>>'{turn,reply,component,kind}' = 'task' AND
                   data#>>'{turn,reply,component,status}' IN ('queued','pending','running')) THEN 1
                WHEN ${!account.assistantMemoryDisabled} AND data ?| ARRAY['picture','delivery','pause','redemption'] THEN 4
              END AS priority
              FROM ink_assistant_turns
              WHERE owner = ${owner} AND id IS DISTINCT FROM ${current ?? null}::uuid AND data->>'epoch' = ${String(account.epoch)}
                AND data->>'hidden' IS DISTINCT FROM 'true' AND (data->>'version')::bigint <= ${account.version}
                AND data#>>'{turn,at}' <= ${new Date(now).toISOString()}
                AND (data#>>'{turn,resultOf}' IS NULL OR data ?| ARRAY['authorModelOffer','profileAvatarOffer','communitySendOffer'])
                AND (NOT data ? 'pendingDevice' OR id = ${account.activeDevice?.request ?? null}::uuid
                  AND (data#>>'{pendingDevice,deadline}')::bigint > ${now})
            ) ranked WHERE priority IS NOT NULL ORDER BY priority, seq DESC
            LIMIT 41
          `
          return rows.map(row => row.data)
        },
        async recall({ epoch, scope, floor, terms, exact, minimumMatches }) {
          if (!terms.length) return []
          // Search only at the author's request or on a deliberate history
          // lookup. Literal substrings (including % and _) and an owner-scoped
          // sequence index keep the ordinary send / paging path independent.
          // Rank *before* limiting: an exact old statement can otherwise
          // disappear behind many recent matches for just one common word.
          const list = await tx.$queryRaw<{ data: RecordEntry }[]>`
            SELECT data FROM ink_assistant_turns
            CROSS JOIN LATERAL (
              SELECT sum(hit.weight * CASE WHEN q.phrase = ${exact ?? null}::text THEN 8 ELSE 1 END) AS score,
                count(*) FILTER (WHERE hit.weight > 0 AND q.phrase IS DISTINCT FROM ${exact ?? null}::text) AS matches,
                bool_or(hit.weight > 0 AND q.phrase = ${exact ?? null}::text) AS exact_match
              FROM unnest(${terms}::text[]) AS q(phrase)
              CROSS JOIN LATERAL (SELECT CASE
                WHEN strpos(lower(data#>>'{turn,message}'), q.phrase) > 0 THEN 3
                WHEN strpos(lower(data#>>'{turn,reply,text}'), q.phrase) > 0 THEN 1
                ELSE 0 END AS weight) hit
            ) relevance
            WHERE owner = ${owner} AND data->>'phase' = 'done' AND data->>'context' = 'true'
              AND data->>'hidden' IS DISTINCT FROM 'true' AND data->>'accountContext' IS DISTINCT FROM 'true'
              AND data->>'noArchive' IS DISTINCT FROM 'true'
              AND data->>'scope' IS NOT DISTINCT FROM ${scope ?? null}::text
              AND (data->>'epoch')::int = ${epoch}
              AND COALESCE(data->>'memoryRevision',data->>'version')::int >= ${floor}
              AND relevance.score > 0
                AND (relevance.exact_match OR relevance.matches >= ${minimumMatches ?? 1})
            ORDER BY relevance.score DESC, seq DESC LIMIT 10
          `
          return list.reverse().map(row => row.data)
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
        const due = account.agreements.flatMap(item => item.kind === 'remind' ? [item.retryAt ?? item.due] : item.follow ? [item.follow.next] : item.milestone ? [item.milestone.next] : [])
        if (account.work) due.push(...account.work.filter(w => w.state === 'running').map(w => w.due))
        if (account.missions) due.push(...account.missions.map(m => m.next))
        if (account.letterDrafts) due.push(...account.letterDrafts.map(d => d.deadline))
        if (account.contact?.days.length) due.push(contactCleanup(account.contact, owner))
        if (account.dreams?.next) due.push(account.dreams.next)
        if (account.queuedObservation) due.push(account.queuedObservation.next)
        else if (account.observationBacklog?.length) due.push(account.observationBacklog[0].next)
        if (account.pendingInsight) due.push(account.pendingInsight.next)
        const next = due.length ? new Date(Math.min(...due)) : null
        const checks = [account, account.platform].flatMap(reservations).flatMap(({ slot, hold }) => {
          if (slot.proof) return [Date.now() + 15000]
          if (hold.phase === 'unresolved') return hold.gateway?.next ? [hold.gateway.next] : []
          return [recoveryAt(hold) + 1000]
        })
        if (account.activeDevice) checks.push(account.activeDevice.deadline)
        if (account.drawing) checks.push(Date.now() + 125000)
        const review = checks.length ? new Date(Math.min(...checks)) : null
        // Avoid repeatedly running the slow TOAST compressor for large
        // notebooks on a receipt write. Only opt in where this server offers
        // LZ4, for this transaction. Existing rows and small accounts stay as-is.
        if (row.bytes >= 128 * 1024) {
          await tx.$queryRaw`
            SELECT set_config('default_toast_compression', 'lz4', true)
            FROM pg_settings WHERE name = 'default_toast_compression'
              AND context = 'user' AND setting <> 'lz4' AND 'lz4' = ANY(enumvals)
          `
        }
        await tx.$executeRaw`
          UPDATE ink_assistant_accounts SET data = ${updated}::jsonb ||
            CASE WHEN ${notebook} THEN '{}'::jsonb ELSE jsonb_build_object('notes', data->'notes') END,
            due_at = ${next}, review_at = ${review}
          WHERE owner = ${owner}
        `
      }
      return { value, updates, notify: changed || identity !== JSON.stringify([account.profile, account.inbox, account.epoch, account.version]) }
    }).then(async ({ value, notify, updates }) => {
      await finishAvatar(true)
      if (workspaceCommitted) {
        for (const update of updates.values()) {
          try { workspaceCommitted(owner, update) } catch { /* a disconnected viewer reconciles on focus */ }
        }
      }
      // Never advertise a rolled-back turn or turn a committed operation
      // into a retry when a subscriber disconnects.
      if (notify && committed) {
        try { committed(owner) } catch { /* reconnect reads the journal */ }
      }
      return value
    }, async error => {
      await finishAvatar(false)
      throw error
    })
  }
  return {
    // Read the last committed cursor, mailbox and permissions in a single
    // MVCC snapshot. A subsequent slow tool can already hold the owner lock.
    // Decompose the JSON once in Postgres. No transfer or reserialization
    // of the long-term notebook, reservations or outstanding receipts.
    history: (owner, run) => db.$transaction(async tx => {
      const [row] = await tx.$queryRaw<HistoryReader['account'][]>`
        SELECT meta.*, (SELECT jsonb_agg(jsonb_build_object(
          'epoch', g->'epoch', 'created', g->'created', 'state', g->'state', 'review', g ? 'review',
          'items', (SELECT jsonb_agg(jsonb_build_object('request', i ? 'request', 'result', i ? 'result'))
            FROM jsonb_array_elements(g->'items') AS i)))
          FROM jsonb_array_elements(a.data->'work') AS g) AS work
        FROM ink_assistant_accounts AS a
        CROSS JOIN LATERAL jsonb_to_record(a.data) AS meta(
          epoch int, version int, inbox jsonb, profile jsonb, agreements jsonb, "syncReceipt" jsonb,
          silence jsonb, "quietOnce" jsonb, "coverQuestionId" text, "pictureGrants" jsonb, "assistantMemoryDisabled" boolean, drawing jsonb
        )
        WHERE a.owner = ${owner}
      `
      return inJournal(db, tx, () => run({ account: row ?? emptyAccount(), ...historyQueries(tx, owner, true) }))
    }, { isolationLevel: 'RepeatableRead' }),
    duplicate: (owner, request, epoch) => countDuplicate(db, owner, request, epoch),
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
    locked: (owner, run) => transaction(owner, run, true),
    control: (owner, run) => transaction(owner, run, false),
  }
}
