import type { Prisma } from '@prisma/client'
import type { AgentModelSelection } from '../../../shared/contracts/agent-model-assignments.js'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import { DataAccessError } from '../prisma.js'
import { authorChoices, describeChoice, option, type Choice } from './author-model-catalog.js'
import { efforts, type AuthorModelOffer, type AuthorModelRequest, type ModelCommand } from './author-model-request.js'
import { changed, modelTarget, saveSetting, settings, subject, type ModelContext } from './author-model-state.js'
import { stamp } from './craft-plan.js'

export { type AuthorModelOffer, type AuthorModelRequest } from './author-model-request.js'
type Receipt = { reply: InkReply; novelId?: string; book?: { novelId: string; title: string }; offer?: AuthorModelOffer; inspected?: true
  error?: 'conflict' | 'unavailable'; choice?: 'cancelled' | 'unchanged' }
type State = Awaited<ReturnType<typeof settings>>
type Selection = AgentModelSelection | null
const unavailable = (text: string): Receipt => ({ reply: { text } })
const key = (selection?: Selection) => selection ? [selection.modelTier, selection.customModelId, selection.reasoningEffort].join('/') : ''
const normalize = (label: string) => label.trim().normalize('NFKC').toLowerCase()
const usage = '切换本身不产生用量。实际用量会随思考强度和任务内容变化。'

function current(choices: Choice[], state: State) {
  const fallback = choices.find(item => item.enabledByDefault) ?? choices.find(item => item.selection.modelTier !== 'custom')
  const row = state.effective ? option(choices, state.effective) : fallback
  const effort = state.effective?.reasoningEffort ?? row?.preferred
  if (row && effort && row.supported.includes(effort)) return { row, effort, label: describeChoice(row, effort) }
  return { label: state.effective ? '原选择已不可用' : '未单独设置' }
}

function inspect(choices: Choice[], state: State, command: ModelCommand, title: string) {
  const page = command.page ?? 1
  const start = (page - 1) * 8
  const rows = choices.slice(start, start + 8)
  const heading = title + '为' + current(choices, state).label + '。'
  if (!choices.length) return heading + '暂时没有可选的写作模型。'
  if (!rows.length) return heading + '可用清单没有这一页。'
  return [heading, '可选模型共 ' + choices.length + ' 个，第 ' + page + '/' + Math.ceil(choices.length / 8) + ' 页。',
    ...rows.map((row, index) => String(start + index + 1) + '. ' + describeChoice(row)), usage].join('\n')
}

function select(choices: Choice[], state: State, command: ModelCommand): Selection | string {
  if (command.clear) return null
  const active = current(choices, state)
  const matches = command.label ? choices.filter(item => normalize(item.label) === normalize(command.label!) &&
    (command.custom === undefined || command.custom === (item.selection.modelTier === 'custom'))) : active.row ? [active.row] : []
  if (matches.length > 1) return '存在多个同名选项，请明确指定内置或自定义模型，或先在工作台核对名称。'
  const row = matches[0]
  if (!row) return '当前没有匹配的可用模型，请先查看写作模型清单。'
  const effort = command.effort ?? row.preferred
  if (!row.supported.includes(effort)) return '「' + row.label + '」支持的思考强度为' +
    row.supported.map(item => efforts[item]).join('、') + '。没有自动替换档位。'
  return { ...row.selection, reasoningEffort: effort }
}

function fingerprint(choices: Choice[], state: State, next: Selection, ask: boolean) {
  // Store only the digest in the approval card. A change in the current
  // assignment, a price, a model revision or a session title invalidates it.
  // A separate change in the book defaults cannot stale an explicit window
  // override. Inherited choices are still pinned by the effective selection.
  return stamp([ask, state.revision, state.windowTitle,
    key(state.stored), key(state.effective), current(choices, state).row, key(next), option(choices, next)])
}

export async function runAuthorModel(tx: Prisma.TransactionClient, owner: string, request: AuthorModelRequest,
  context: ModelContext): Promise<Receipt> {
  const prior = 'offer' in request ? request.offer : undefined
  if (prior && (prior.version !== 1 || prior.owner !== owner || prior.deadline <= context.now ||
    prior.deadline > context.now + 600_000)) return { ...unavailable(changed), error: 'conflict' }
  if (request.kind === 'cancel') return { ...unavailable('已取消这次确认，模型设置保持不变。'), choice: 'cancelled' }
  const command = 'offer' in request ? request.offer.command : request
  const resolved = await modelTarget(tx, owner, command, context, prior)
  if (typeof resolved === 'string') return { ...unavailable(resolved), error: 'unavailable' }
  const { target, ask } = resolved
  const { novelId, title, scope } = target
  const topic = subject(target, command)
  const receipt = (text: string, offer?: AuthorModelOffer, label?: string): Receipt => ({
    ...(novelId && title ? { novelId, book: { novelId, title } } : {}),
    ...(offer ? { offer } : {}),
    reply: { text, ...(label ? { component: { kind: 'authorModel', label,
      ...(offer?.stage !== 'undo' ? { cancellable: true as const } : {}) } } : {}) },
  })
  const card = { version: 1 as const, owner, command, ...target, turnId: context.turnId, deadline: context.now + 600_000 }
  if (ask && !prior) return receipt('确认查看' + topic + '和可用模型吗？本次只读。',
    { ...card, stage: 'read' }, '确认查看')
  const choices = await authorChoices(tx, owner, context.now)
  const state = await settings(tx, owner, target, command)
  if (command.kind === 'inspect') return { ...receipt(inspect(choices, state, command, topic)), inspected: true }
  const pending = prior?.stage === 'apply' || prior?.stage === 'undo'
  const next = pending ? prior.to : select(choices, state, command)
  const conflict = (): Receipt => ({ ...receipt(changed), error: 'conflict' })
  if (typeof next === 'string') return { ...receipt(next), error: 'unavailable' }
  if (next === undefined) return conflict()
  const selected = option(choices, next)
  if (next && (!selected || next.reasoningEffort && !selected.supported.includes(next.reasoningEffort))) return conflict()
  const digest = fingerprint(choices, state, next, ask)
  const to = selected ? describeChoice(selected, next?.reasoningEffort ?? selected.preferred) : '跟随上级或平台默认设置'
  if (!pending) {
    if (key(next) === key(state.stored)) return { ...receipt(topic + '已是该设置。没有修改。'), choice: 'unchanged' }
    const impact = scope === 'session' ? '只影响该会话后续的新请求。' : scope === 'global'
      ? '影响所有继承该设置的作品，保留作品和会话的独立选择。' : '只影响本书，保留会话的独立选择。'
    return receipt(topic + '将从' + current(choices, state).label + '改为' + to + '。' +
      impact + '已开始的任务保持原配置。' + usage,
    { ...card, stage: 'apply', to: next, revision: state.revision, stamp: digest },
    scope === 'global' ? '确认修改全局默认' : scope === 'session' ? '确认修改当前会话' : '确认修改本书默认')
  }
  if (prior.stamp !== digest || prior.revision !== state.revision) return conflict()
  let saved: State
  try {
    saved = await saveSetting(tx, owner, target, command, state.revision, next)
  } catch (error) {
    if (error instanceof DataAccessError && ['MODEL_ASSIGNMENT_CONFLICT', 'WINDOW_CONFIGURATION_CONFLICT'].includes(error.code)) {
      return conflict()
    }
    throw error
  }
  if (saved.revision !== state.revision + 1 || key(saved.stored) !== key(next)) {
    throw new DataAccessError(409, 'MODEL_ASSIGNMENT_CONFLICT', changed)
  }
  const result = topic + '已' + (prior.stage === 'undo' ? '恢复为' : '改为') + to + '。原有任务不变。'
  const committed = prior.stage === 'undo' ? receipt(result) : receipt(result,
    { ...card, stage: 'undo', revision: saved.revision, to: state.stored,
      stamp: fingerprint(choices, saved, state.stored, ask) }, '撤销本次修改')
  committed.reply.settingsChanged = 'library'
  return committed
}
