import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { AgentPersonalizationMemory } from '../../../shared/contracts/agent-personalization.js'
import { DataAccessError } from '../prisma.js'
import {
  clearPersonalizationMemories, createPersonalizationMemory, deletePersonalizationMemory, getAgentPersonalization,
  listPersonalizationMemories, patchAgentPersonalization, readPersonalizationRules,
  restorePersonalizationMemory, updatePersonalizationMemory,
} from '../agent/personalization.js'
import { privateGlobalText, type GlobalMemoryRequest, type GlobalMemoryState, type MemoryCommand,
  type MemorySelection } from './global-memory-request.js'
import { localTime } from './usage-insights.js'

export { globalMemoryDecision, type GlobalMemoryRequest, type GlobalMemoryState } from './global-memory-request.js'
export type MemoryAccess = { version: number; epoch: number; approved: boolean }
export type GlobalMemoryResult = { text: string; access?: MemoryAccess; state?: GlobalMemoryState; confirm?: { id: string; label: string }; changed?: boolean; enabled?: boolean
  choice?: 'unchanged' | 'cancelled'; error?: 'denied' | 'unavailable' | 'conflict' }
type Result = GlobalMemoryResult
type Db = Prisma.TransactionClient
type Proposal = NonNullable<GlobalMemoryState['pending']>
type Snapshot = Awaited<ReturnType<typeof listPersonalizationMemories>>
type Item = Extract<MemoryCommand, { action: 'item' }>
const lifetime = 5 * 60_000
const pageSize = 6
const stale = '这次确认已过期或全局记忆有变化，请重新查看后再操作。'
const denied = '创作区当前的权限设置不允许这项操作。'
const hidden = '这条记忆含有隐私信息，请在创作区个性化设置中本人处理。'
const verbs = { pin: '固定', unpin: '取消固定', edit: '修改', delete: '永久删除', restore: '恢复' }

function propose(owner: string, command: MemoryCommand, at: number, label: string, text: string,
  data: Pick<Proposal, 'phase' | 'version' | 'epoch'>): Result {
  const id = randomUUID()
  return { text, confirm: { id, label }, state: { owner, pending: { id, label, command, at, ...data } } }
}

function permissions(command: MemoryCommand) {
  switch (command.action) {
    case 'status': return { read: 'account_preferences_get' }
    case 'toggle': return { read: 'account_preferences_get', write: 'account_preferences_update' }
    case 'save': return { write: 'account_memory_save' }
    case 'clear': return { read: 'account_memory_list', write: 'account_memory_clear' }
    case 'item': return { read: 'account_memory_list', write: command.change.kind === 'delete' ? 'account_memory_delete'
      : command.change.kind === 'restore' ? 'account_memory_restore' : 'account_memory_update' }
    default: return { read: 'account_memory_list' }
  }
}

function matches(snapshot: Snapshot, selection: MemorySelection) {
  const rows = selection.archived ? snapshot.archived : snapshot.memories
  const word = selection.keyword?.toLowerCase()
  return word ? rows.filter(row => !privateGlobalText(row.text) && row.text.toLowerCase().includes(word)) : rows
}

function listing(owner: string, snapshot: Snapshot, selection: MemorySelection, change?: Item['change']): Result {
  const all = matches(snapshot, selection)
  const start = (selection.page - 1) * pageSize
  const rows = all.slice(start, start + pageSize)
  const source = selection.archived ? '创作区全局记忆的「最近整理」' : '创作区已保存的全局记忆'
  const refs = rows.map(({ id, revision }) => ({ id, revision }))
  const state: GlobalMemoryState = { owner, list: { ...selection, refs, version: snapshot.revision, change } }
  if (!rows.length) return { text: start ? '这一页没有更多全局记忆。' : source + '里没有匹配的条目。', state }
  const lines = rows.map((row, index) => {
    const date = row.recoveryUntil ? '（可恢复至 ' + localTime(new Date(row.recoveryUntil)) + '）' : ''
    const text = privateGlobalText(row.text) ? '〔已隐藏隐私内容〕' : row.text.replace(/[\r\n]+/gu, ' ')
    return (index + 1) + '. ' + (row.pinned ? '〔已固定〕' : '') + text + date
  })
  return { text: [source + '共 ' + all.length + ' 条。', ...lines,
    ...(all.length > pageSize ? ['第 ' + selection.page + ' 页，共 ' + Math.ceil(all.length / pageSize) + ' 页。'] : []),
    ...(change ? ['请按本页序号选择要' + verbs[change.kind] + '的条目。'] : [])].join('\n'), state }
}

async function itemAction(db: Db, owner: string, command: Item, snapshot: Snapshot, now: number,
  approved?: Proposal): Promise<Result> {
  if (command.version !== undefined && command.version !== snapshot.revision) return { error: 'conflict', text: stale }
  const rows = matches(snapshot, command.selection)
  const { change, target, ordinal } = command
  const row = target ? rows.find(item => item.id === target.id && item.revision === target.revision)
    : ordinal ? rows[ordinal - 1] : rows.length === 1 && command.selection.keyword ? rows[0] : undefined
  if (!row) {
    if (target || approved) return { error: 'conflict', text: stale }
    return listing(owner, snapshot, command.selection, change)
  }
  if (privateGlobalText(row.text)) return { error: 'denied', text: hidden }
  if (change.kind !== 'delete' && (change.kind === 'restore') !== !!row.recoveryUntil) {
    return { error: 'conflict', text: '只能恢复「最近整理」里仍可恢复的记忆。其他修改请先选择有效条目。' }
  }
  if (change.kind === 'pin' && row.pinned || change.kind === 'unpin' && !row.pinned || change.kind === 'edit' && row.text === change.text) {
    return { choice: 'unchanged', text: '这条全局记忆已是你指定的内容或状态。' }
  }
  if (!approved) {
    const pinned = { ...command, target: { id: row.id, revision: row.revision }, version: snapshot.revision }
    const detail = change.kind === 'edit' ? '改为「' + change.text + '」' : change.kind === 'delete' ? '删除后无法恢复。' : ''
    return propose(owner, pinned, now, '确认' + verbs[change.kind] + '这条全局记忆',
      '准备' + verbs[change.kind] + '创作区全局记忆「' + row.text + '」。' + detail,
      { phase: 'change', version: snapshot.revision, epoch: snapshot.memoryEpoch })
  }
  if (!target || approved.epoch !== snapshot.memoryEpoch || approved.version !== snapshot.revision) return { error: 'conflict', text: stale }
  await applyItem(db, owner, row, change)
  return { text: '已' + verbs[change.kind] + '这条创作区全局记忆。', changed: true }
}

async function applyItem(db: Db, owner: string, row: AgentPersonalizationMemory, change: Item['change']) {
  if (change.kind === 'restore') return restorePersonalizationMemory(owner, row.id, row.revision, db)
  if (change.kind === 'delete') return deletePersonalizationMemory(owner, row.id, row.revision, db)
  return updatePersonalizationMemory(owner, row.id, { expectedRevision: row.revision,
    ...(change.kind === 'edit' ? { text: change.text } : { pinned: change.kind === 'pin' }) }, db)
}

// Management is a direct first-person settings operation. Never pass memory
// contents to a generation tool, infer consent from history, or elevate a rule.
async function execute(db: Db, owner: string, request: GlobalMemoryRequest, now: number): Promise<Result> {
  const { decision } = request
  const command = decision?.proposal.command ?? request.command
  const { hasAgentPersonalizationCapability } = await import('../app-releases.js')
  if (!await hasAgentPersonalizationCapability(owner, db)) return { error: 'unavailable', text: '这个版本尚未开放创作区个性化设置。' }
  const { read, write } = permissions(command)
  const approval = decision?.proposal
  const approved = approval?.phase === 'change' ? approval : undefined
  const mayWrite = approved || command.action === 'save' || command.action === 'toggle' && command.enabled
  const rules = await readPersonalizationRules(owner, db, mayWrite ? 'update' : 'share')
  const rule = (tool?: string) => rules.find(r => r.toolName === tool)?.permission
  if (rule(read) === 'deny' || rule(write) === 'deny') return { error: 'denied', text: denied }
  if (!approval && rule(read) === 'ask') {
    return propose(owner, command, now, '确认查看全局记忆', '创作区权限要求本人确认后才能读取本次操作涉及的全局记忆或开关。', { phase: 'read' })
  }
  if (command.action === 'toggle' || command.action === 'status' || command.action === 'save') {
    const { settings, revision } = await getAgentPersonalization(owner, db)
    const enabled = settings.memoryEnabled
    if (approved && approved.version !== revision) return { error: 'conflict', text: stale }
    if (command.action === 'status' || command.action === 'toggle' && enabled === command.enabled) {
      return { text: '创作区全局记忆当前已' + (enabled ? '开启。' : '关闭。'), enabled }
    }
    if (command.action === 'save' && !enabled) return { error: 'denied', text: '创作区全局记忆已关闭，这条没有保存。' }
    let epoch: number | undefined
    if (command.action === 'save' || command.enabled) {
      // A model call can straddle deletion or a disable/re-enable cycle in
      // Studio. Compare the original server turn, never tool or button time.
      // readPersonalizationRules holds the same profile lock as the writer.
      const fence = await db.agentPersonalization.findUnique({ where: { userId: owner },
        select: { memoryEpoch: true, memoryEpochChangedAt: true } })
      if (!fence || !Number.isFinite(command.requestedAt) ||
          fence.memoryEpochChangedAt && command.requestedAt <= fence.memoryEpochChangedAt.getTime() ||
          approved && fence.memoryEpoch !== approved.epoch) return { error: 'conflict', text: stale }
      epoch = fence.memoryEpoch
    }
    if (command.action === 'save') {
      if (!approved && rule(write) === 'ask') {
        return propose(owner, command, now, '确认保存全局记忆', '要把「' + command.text + '」保存到创作区全局记忆吗？',
          { phase: 'change', version: revision, epoch })
      }
      // Use the manual settings primitive. It cannot evict an unrelated
      // memory or replace a conflicting preference by inference.
      await createPersonalizationMemory(owner, command.text, db, command.pinned)
      return { text: '已保存到创作区全局记忆。', changed: true }
    }
    if (!approved && (!command.enabled || rule(write) === 'ask')) {
      return propose(owner, command, now, command.enabled ? '确认开启全局记忆' : '确认关闭全局记忆',
        command.enabled ? '要开启创作区全局记忆吗？' : '要关闭创作区全局记忆吗？已保存的条目会保留。',
        { phase: 'change', version: revision, epoch })
    }
    await patchAgentPersonalization(owner, { expectedRevision: revision, memoryEnabled: command.enabled }, db)
    return { text: '已' + (command.enabled ? '开启' : '关闭') + '创作区全局记忆。', changed: true }
  }
  const snapshot = await listPersonalizationMemories(owner, db)
  if (command.action === 'list' || command.action === 'item') {
    const result = command.action === 'list' ? listing(owner, snapshot, command.selection) :
      await itemAction(db, owner, command, snapshot, now, approved)
    if (result.state) result.access = { version: snapshot.revision, epoch: snapshot.memoryEpoch,
      approved: approval?.phase === 'read' && rule(read) === 'ask' }
    return result
  }
  if (command.action !== 'clear') return { error: 'conflict', text: stale }
  if (!approved) {
    if (!snapshot.memories.length && !snapshot.archived.length) return { choice: 'unchanged', text: '创作区没有可清空的全局记忆。' }
    return propose(owner, command, now, '确认清空全部全局记忆',
      '将永久清空创作区全局记忆，包括 ' + snapshot.memories.length + ' 条有效记忆和「最近整理」中 ' +
      snapshot.archived.length + ' 条可恢复记忆。清空后无法恢复，不影响小墨的聊天记忆。',
      { phase: 'change', version: snapshot.revision, epoch: snapshot.memoryEpoch })
  }
  if (approved.version !== snapshot.revision || approved.epoch !== snapshot.memoryEpoch) return { error: 'conflict', text: stale }
  await clearPersonalizationMemories(owner, snapshot.revision, db)
  return { text: '已清空创作区的全部全局记忆。', changed: true }
}

// One metadata read per history batch. Never re-read a deleted memory in
// order to decide whether the original snapshot can still be shown.
export async function memoryAccess(db: Db, owner: string) {
  const { hasAgentPersonalizationCapability } = await import('../app-releases.js')
  if (!await hasAgentPersonalizationCapability(owner, db)) return
  const rules = await readPersonalizationRules(owner, db, 'share')
  const policy = rules.find(rule => rule.toolName === 'account_memory_list')?.permission
  if (policy === 'deny') return
  const current = await db.agentPersonalization.findUnique({ where: { userId: owner },
    select: { memoryRevision: true, memoryEpoch: true } })
  return { version: current?.memoryRevision ?? 0, epoch: current?.memoryEpoch ?? 0, ask: policy === 'ask' }
}

export async function globalMemoryAction(db: Db, owner: string, request: GlobalMemoryRequest, now = Date.now()): Promise<Result> {
  const { decision } = request
  const command = decision?.proposal.command ?? request.command
  if (!owner || request.owner !== undefined && request.owner !== owner) return { error: 'conflict', text: stale }
  if (decision) {
    if (!decision.accept) return { choice: 'cancelled', text: '已取消。' }
    if (now < decision.proposal.at || now - decision.proposal.at >= lifetime) return { error: 'conflict', text: stale }
  }
  if (command.action === 'invalid') return { text: {
    sensitive: hidden, target: '请先查看全局记忆，再按本页序号选定一条。',
    format: '请指定一条创作区全局记忆。', scope: '请明确范围。可以逐条删除，或确认清空创作区的全部全局记忆。',
  }[command.reason] }
  try { return await execute(db, owner, request, now) }
  catch (error) {
    if (!(error instanceof DataAccessError)) throw error
    if (error.code === 'PERSONALIZATION_MEMORY_RECOVERABLE') return { error: 'conflict', text: '这条记忆还在「最近整理」中，可以直接恢复。' }
    if (error.code === 'PERSONALIZATION_MEMORY_FULL') return { error: 'unavailable', text: '全局记忆已满，请先腾出位置。' }
    if (error.code === 'PERSONALIZATION_MEMORY_CONFLICT') return { error: 'conflict', text: '目标内容已经存在，请重新查看全局记忆。' }
    if (error.code.startsWith('PERSONALIZATION_')) return { error: 'conflict', text: stale }
    throw error
  }
}
