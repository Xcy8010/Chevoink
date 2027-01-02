import { recallScore } from '../../api/lib/ink-assistant/archive.js'
import { contactCleanup } from '../../api/lib/ink-assistant/contact-policy.js'
import { randomUUID } from 'node:crypto'
import { vi } from 'vitest'
import type { CreditAccountSummary } from '../../shared/contracts/credits.js'
import type { InkAction, InkTarget } from '../../shared/contracts/ink-assistant.js'
import type { Pictures, Gallery } from '../../api/lib/ink-assistant/pictures.js'
import type { Plan, Tariff } from '../../api/lib/ink-assistant/allowance.js'
import { emptyAccount, type Charge, type ControlJournal, type InkStore, type HistoryReader, type Journal, type RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { taskPage, type LibraryPage } from '../../api/lib/ink-assistant/library.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import type { CreditDecision, Status, StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import type { Draft, InkModel, ModelReceipt } from '../../api/lib/ink-assistant/model.js'

// No connection, secrets, Prisma client, provider SDK or real queue.
// Deliberately reorder objects on every write, as JSONB is free to do.
function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_, v) => !v || typeof v !== 'object' || Array.isArray(v) ? v
    : Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))))
}
const seed = () => ({ assets: new Map<string, Buffer[]>(), account: emptyAccount(), entries: new Map<string, RecordEntry>(), charges: [] as Charge[], issued: new Set<string>() })
export class TestStore implements InkStore {
  control<T>(owner: string, run: (tx: ControlJournal) => Promise<T>) {
    return this.locked(owner, async tx => {
      const notes = tx.account.notes
      Reflect.deleteProperty(tx.account, 'notes')
      try { return await run(tx) } finally { tx.account.notes = notes }
    })
  }
  history<T>(owner: string, run: (tx: HistoryReader) => Promise<T>) {
    // The production history reader uses a repeatable-read snapshot, not
    // the writer's account lock. Only committed turns can reach other tabs.
    const snapshot = new TestStore()
    snapshot.rows.set(owner, this.read(owner))
    return snapshot.locked(owner, run)
  }
  async inbox(owner: string) {
    const { epoch, inbox } = this.read(owner).account
    return { epoch, received: inbox?.received ?? 0, seen: inbox?.seen ?? 0 }
  }
  private rows = new Map<string, ReturnType<typeof seed>>()
  private tail = Promise.resolve()
  failures = 0
  gallery = {
    books: vi.fn<Gallery['books']>(async () => [{ id: 'book', title: '雾港来信', previous: 'old-cover', revision: 'version', public: true }]),
    assign: vi.fn<Gallery['assign']>(async () => 'set'),
  }
  read(owner = 'a') { return structuredClone(this.rows.get(owner) ?? seed()) }
  async due(now: number, limit: number) {
    return [...this.rows].filter(([owner, r]) => r.account.work?.some(g => g.state === 'running' && g.due <= now) || r.account.missions?.some(m => m.next <= now) || r.account.letterDrafts?.some(d => d.deadline <= now) ||
      (r.account.contact?.days.length && contactCleanup(r.account.contact, owner) <= now) ||
      (r.account.dreams?.next && r.account.dreams.next <= now) || (r.account.queuedObservation && r.account.queuedObservation.next <= now) || (r.account.pendingInsight && r.account.pendingInsight.next <= now) || r.account.agreements.some(a => a.kind === 'remind' ? (a.retryAt ?? a.due) <= now : a.follow && a.follow.next <= now || a.milestone && a.milestone.next <= now))
      .slice(0, limit).map(([owner]) => owner)
  }
  async locked<T>(owner: string, run: (tx: Journal) => Promise<T>): Promise<T> {
    const previous = this.tail
    let unlock!: () => void
    this.tail = new Promise<void>(done => { unlock = done })
    await previous
    try {
      const row = this.read(owner)
      const result = await run({
        account: row.account, gallery: this.gallery,
        issued: async id => row.issued.has(id),
        tracking: async id => [...row.entries.values()].some(e => e.phase !== 'done' &&
          e.delivery?.mode === 'delegate' && !e.delivery.targetRunId && e.delivery.queueId === id),
        issue: async (id, operation, existingTurn) => {
          if (existingTurn && operation && row.issued.has(id)) return
          if (row.issued.has(id)) throw Error('fixture-duplicate-attempt')
          row.issued.add(id)
        },
        entries: async ids => structuredClone([...row.entries.values()].filter(e => ids.includes(e.turn.id) && !e.hidden)),
        entry: async id => structuredClone(row.entries.get(id) ?? null),
        upload: async path => row.assets.get(path.split('/').at(-1)!)?.[0],
        attach: async (id, image, ref) => { row.assets.set(id, ref ? [image, ref] : [image]) },
        save: async (entry, position) => {
          if (position === 'resend') row.entries.delete(entry.turn.id)
          if (entry.observation && !entry.hidden && row.entries.get(entry.turn.id)?.hidden) row.entries.delete(entry.turn.id)
          row.entries.set(entry.turn.id, json(entry))
        },
        latestVisibleId: async () => [...row.entries].reverse().find(([, e]) => !e.hidden)?.[0],
        canMovePreview: async origin => {
          const visible = [...row.entries].filter(([, e]) => !e.hidden).slice(-101)
          const index = visible.findIndex(([id]) => id === origin)
          return index >= 0 && visible.slice(index + 1).every(([, e]) =>
            e.chatBubbles && !e.turn.reply.component && !e.tools && !e.accountContext)
        },
        recent: async (limit, before) => {
          const all = [...row.entries.values()].filter(e => !e.hidden)
          const count = before ? Math.max(0, all.findIndex(e => e.turn.id === before)) : all.length
          return structuredClone(all.slice(0, count).slice(-limit))
        },
        taskRows: async (now, current) => {
          const visible = [...row.entries.values()].reverse().filter(e => !e.hidden && e.turn.id !== current)
          const latest = visible[0]?.turn.id
          function rank(e: RecordEntry) {
            const card = e.turn.reply.component
            if (e.phase === 'done' && e.version === row.account.version && !e.actionConsumedBy &&
                (card?.kind === 'action' || card?.kind === 'books' || (e.answeredBy ?? e.turn.id) === latest) &&
                Math.max(e.actionOffer?.deadline ?? 0, e.studioOffer?.deadline ?? 0, e.authorModelOffer?.deadline ?? 0,
                  e.craftOffer?.deadline ?? 0, e.profileAvatarOffer?.deadline ?? 0, e.communitySendOffer?.deadline ?? 0,
                  !e.offer?.usedBy && e.offer ? e.offer.deadline : 0,
                  e.turn.id === row.account.coverQuestionId && e.choice && !e.choice.used ? e.choice.deadline : 0) > now) return 0
            if (e.phase === 'unknown') return 2
            if (e.phase === 'pending' && (e.chatRetry || e.chatBubbles)) return 3
            if (e.phase !== 'done' || card?.kind === 'task' && ['queued', 'pending', 'running'].includes(card.status)) return 1
            return !row.account.assistantMemoryDisabled && (e.picture || e.delivery || e.pause || e.redemption) ? 4 : 5
          }
          return structuredClone(visible
            .filter(e => e.epoch === row.account.epoch && e.version <= row.account.version &&
              Date.parse(e.turn.at) <= now && (!e.turn.resultOf || e.authorModelOffer || e.profileAvatarOffer || e.communitySendOffer) &&
              (!e.pendingDevice || e.turn.id === row.account.activeDevice?.request && e.pendingDevice.deadline > now) && rank(e) < 5)
            .sort((a, b) => rank(a) - rank(b)).slice(0, 41))
        },
        recall: async ({ epoch, scope, floor, ...search }) => structuredClone([...row.entries.values()].filter(e =>
          !e.hidden && e.epoch === epoch && e.phase === 'done' && e.context && !e.accountContext && !e.noArchive &&
          e.scope === scope && (e.memoryRevision ?? e.version) >= floor)
          .map(e => ({ e, score: recallScore(search, e.turn.message, e.turn.reply.text) }))
          .filter(({ score }) => score > 0).sort((a, b) => a.score - b.score).slice(-10).map(({ e }) => e)),
        erase: async () => { row.assets.clear(); row.entries.clear() },
        charge: async item => {
          if (this.failures > 0) { this.failures--; throw Error('fixture-ledger') }
          if (row.charges.some(c => c.request === item.request || c.receipt === item.receipt)) throw Error('fixture-duplicate')
          row.charges.push(item)
        },
      })
      row.account = json(row.account)
      this.rows.set(owner, row)
      return structuredClone(result)
    } finally { unlock() }
  }
}

export const origin = Date.parse('2026-12-18T10:30:00+08:00')
export const iso = (offset: number) => new Date(origin + offset).toISOString()
export const tariff: Tariff = { id: 'fixture', model: 'fixture-text', routeRevision: 'pinned:1', input: 20, output: 100, read: 2, shortWrite: 25, hourWrite: 40 }
export const target: InkTarget = { sessionId: 'thread', novelId: 'book', novelTitle: '雾港来信', title: '灯塔下的信' }
export const address = { sessionId: target.sessionId, novelId: target.novelId }
export const command = (action: InkAction, epoch = 0, id: string = randomUUID()) => ({ id, action, epoch })
export const receipt = (answer = '可以让信封边缘留下一圈淡淡的盐痕。'): ModelReceipt =>
  ({ receipt: randomUUID(), usage: { input: 10, output: 5, read: 0, shortWrite: 0, hourWrite: 0 }, answer })
export function credit(): CreditAccountSummary {
  return {
    plan: 'plus', publicBetaEnabled: false, publicBetaRevision: 0, planLabel: 'Plus',
    usedPercent: 100, bonusRemaining: 0, resetTimeZone: 'UTC+8', globallyPaused: false, suspended: false, models: [],
    formalMembership: { spendable: false, walletExhausted: true, bonusRemaining: 0, remainingPercent: 0,
      periodStartedAt: iso(-3600000), subscriptionEndsAt: iso(12000000), resetsAt: iso(3600000), awaitingFirstUse: false },
    resetCards: { nextCardId: 'fixture-card', nextExpiresAt: iso(900000), availableCount: 1, expiryGroups: [],
      availableCards: [{ id: 'fixture-card', expiresAt: iso(900000) }], agentEnabled: true },
  }
}

export function fixture() {
  const store = new TestStore()
  const state = {
    now: origin, plan: 'plus' as Plan | null, allowed: true, limit: null as CreditDecision | null,
    tariff: { ...tariff } as Tariff | null, status: 'queued' as Status,
  }
  const tasks = vi.fn<StudioBridge['tasks']>(async () => state.allowed ? [{ target, status: '等你确认' }] : [])
  const studio = {
    accountAllowed: vi.fn<StudioBridge['accountAllowed']>(async () => true),
    account: vi.fn<StudioBridge['account']>(async () => ({ facts: {} })),
    plan: vi.fn(async () => state.plan),
    access: vi.fn<StudioBridge['access']>(async () => null),
    readable: vi.fn<StudioBridge['readable']>(async owner => {
      const ok = state.allowed && owner === 'a'
      return {
        books: new Set(ok ? ['book'] : []),
        sessions: new Map(ok ? [['thread', 'book']] : []),
        chapters: new Map(ok ? [['chapter-2', { novelId: 'book', savedAt: origin }]] : []),
      }
    }),
    booksNamed: vi.fn<StudioBridge['booksNamed']>(async (owner, title) =>
      state.allowed && owner === 'a' && title === target.novelTitle ? [target.novelId] : []),
    lookup: vi.fn<StudioBridge['lookup']>(async () => state.allowed ? [target] : []),
    hasBook: vi.fn<StudioBridge['hasBook']>(async (owner, novelId) => owner === 'a' && state.allowed && novelId === 'book'),
    newTarget: vi.fn<StudioBridge['newTarget']>(async (owner, novelId, title) =>
      owner === 'a' && state.allowed && novelId === target.novelId ? { ...target, title, sessionId: randomUUID() } : null),
    taskState: vi.fn<StudioBridge['taskState']>(async owner => owner === 'a' && state.allowed
      ? { target, runId: 'live', state: state.status === 'done' ? 'done' : 'live' } : null),
    liveRun: vi.fn<StudioBridge['liveRun']>(async owner => owner === 'a' && state.allowed && state.status === 'running' ? 'live' : null),
    target: vi.fn<StudioBridge['target']>(async (owner, novelId, id) =>
      owner === 'a' && state.allowed && novelId === target.novelId && id === target.sessionId ? target : null),
    assertBackgroundAllowed: vi.fn<StudioBridge['assertBackgroundAllowed']>(async () => {}),
    progress: vi.fn<StudioBridge['progress']>(async () => null),
    chapterCurrent: vi.fn<StudioBridge['chapterCurrent']>(async () => state.allowed),
    chapter: vi.fn<StudioBridge['chapter']>(async () => state.allowed ? { title: '第二章', text: '旧灯塔已经停用十年了。圆窗却亮着一束灯光。' } : null),
    tasks,
    library: vi.fn<StudioBridge['library']>(async (owner, query) => {
      const page: LibraryPage = { facts: {}, novelId: query.novelId, dependencies: [] }
      if (query.tasks) {
        const rows = await tasks(owner, query)
        taskPage(page, query, rows.length, rows)
      }
      return page
    }),
    excerpt: vi.fn<StudioBridge['excerpt']>(async () => ({ novelId: 'book', novelTitle: '雾港来信', chapterId: 'chapter-2', savedAt: origin, text: '《雾港来信》第一章，邮戳上是明天。' })),
    result: vi.fn<StudioBridge['result']>(async () => null),
    inspect: vi.fn<StudioBridge['inspect']>(async () => state.status),
    send: vi.fn<StudioBridge['send']>(async () => state.status),
    withdraw: vi.fn<StudioBridge['withdraw']>(async () => 'withdrawn'),
    check: vi.fn<StudioBridge['check']>(async () => state.limit),
    redeem: vi.fn<StudioBridge['redeem']>(async () => 'used'),
    used: vi.fn<StudioBridge['used']>(async () => false),
  } satisfies StudioBridge
  const post = vi.fn<NonNullable<Awaited<ReturnType<InkModel['prepare']>>>>(async () => receipt())
  const review = vi.fn<NonNullable<Awaited<ReturnType<InkModel['prepare']>>>>(async () => receipt(''))
  const model = {
    current: vi.fn(async () => state.tariff),
    recover: vi.fn<NonNullable<InkModel['recover']>>(async () => null),
    prepare: vi.fn<InkModel['prepare']>(async (draft: Draft) => draft.tools?.[0]?.function.name === 'report_identity_requests' ? review : post),
  } satisfies InkModel
  // Script the independent model separately. Unscripted verification fails closed.
  function identity(values: { assistant_name?: string; user_address?: string; assistant_look?: string }) {
    review.mockImplementationOnce(async () => {
      const source = model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
      const changes = Object.entries(values).map(([target, value]) => ({ target, value, source,
        speech: 'decision', effective: 'now', authority: 'speaker',
        subject: target === 'user_address' ? 'author_private' : 'companion' }))
      return { ...receipt(''), calls: [{ type: 'function', id: randomUUID(), function: {
        name: 'report_identity_requests', arguments: JSON.stringify({ changes }),
      } }] }
    })
  }
  const pictures = {
    draw: vi.fn<Pictures['draw']>(async () => ({ state: 'ready', asset: { id: '792e0db4-0129-4680-904b-89c3be9d16ba', url: '/api/ink-assistant/pictures/792e0db4-0129-4680-904b-89c3be9d16ba' } })),
    inspect: vi.fn<Pictures['inspect']>(async () => ({ state: 'pending' })),
  }
  const policy = { trial: 5_000_000, proactive: 200_000 }
  const boot = () => createInkService({ store, model, studio, pictures, policy, now: () => state.now })
  const service = boot()
  const act = (action: InkAction, epoch = 0, owner = 'a') => service.execute(owner, command(action, epoch))
  const say = (text: string, novelId?: string) => act({ kind: 'chat', text, novelId, zone: 'Asia/Shanghai' })
  const adopt = (owner = 'a') => act({ kind: 'adopt', name: '小墨', look: 'ink' }, 0, owner)
  const view = (owner = 'a') => service.view(owner)
  return { store, state, studio, post, review, identity, pictures, model, policy, service, act, say, adopt, view, boot }
}
