import type { ControlJournal } from './store.js'
import { decideDevice } from './device-control.js'
import { finishTrace } from './run-trace.js'
import type { Message } from './model.js'
import { z } from 'zod'
import { deviceGrantLifetime, devicePlan, type DevicePlan } from '../../../shared/ink-device-plan.js'
import type { InkDeviceState, InkDeviceField } from '../../../shared/ink-device-settings.js'
import { displayFields, modeFields } from '../../../shared/ink-device-settings-undo.js'
import type { Plan, Tariff } from './allowance.js'
import type { Account } from './store.js'
import type { AddressProof, ReplyProjection } from './reply-facts.js'
import { inkTool, type ChatInput, type InkTool } from './tool-contract.js'

export type DeviceCall = { plan: DevicePlan; call: string }
export type PendingDevice = DeviceCall & {
  ticket: string; issuedAt?: number; deadline: number; before: InkDeviceState; tariff: Tariff; subscription: Plan; last?: string
  session?: string; nonce?: string; claimedAt?: number
}
export type DeviceChange = { fields: InkDeviceField[]; before?: DevicePlan['patch']; after?: DevicePlan['patch'] }

const failure = (error: string) => ({ status: 'failed' as const, data: { error } })
export function recentSetting(last: Account['lastSetting'], now: number) {
  return last && last.at <= now && now - last.at < 600000 ? last : undefined
}

type DeviceHistory = Pick<Account, 'lastSetting' | 'activeDevice' | 'reminderQuestionId' | 'coverQuestionId'>

// The patch may include unchanged values. Only the fields that actually
// changed have a preimage and can be offered for undo. A window revision
// can only be checked by the original mounted host.
export function deviceUndo(account: DeviceHistory, action: ChatInput, now: number, session?: string) {
  const last = recentSetting(account.lastSetting, now)
  const state = action.device
  if (!action.deviceCheck || !state || !last || !('device' in last) || !last.change ||
      state.undoOf !== last.id || last.session !== session || account.activeDevice || account.reminderQuestionId || account.coverQuestionId) return
  const { fields, before, after } = last.change
  const keys = displayFields.filter(k => fields.includes(k))
  const checkWindow = modeFields.filter(k => fields.includes(k))
  if (!fields.length || keys.length + checkWindow.length !== fields.length ||
      (checkWindow.length && fields.length !== 1) ||
      keys.some(k => !before || !after || before[k] === undefined || after[k] === undefined || before[k] === after[k])) return
  const conflict = keys.filter(k => state[k] !== after?.[k])
  return { undo: keys.filter(k => !conflict.includes(k)), conflict, checkWindow }
}

export function deviceDeadline(account: DeviceHistory, action: ChatInput, plan: DevicePlan, issuedAt: number, session?: string) {
  const deadline = issuedAt + deviceGrantLifetime
  if (!plan.undo) return deadline
  const status = deviceUndo(account, action, issuedAt, session)
  const field = plan.undo.field
  if (!status || (field ? ![...status.undo, ...status.checkWindow].includes(field) : status.conflict.length)) return
  return Math.min(deadline, account.lastSetting!.at + 600000)
}
function display(snapshot: InkDeviceState) {
  return Object.fromEntries(displayFields.filter(key => snapshot[key] !== undefined).map(key => [key, snapshot[key]]))
}
export const deviceTools: InkTool[] = [
  inkTool('device_settings_cancel', '设备设置',
    '仅按本人当前要求撤回本次对话中这台设备尚未领取的设置或撤销申请。已交付时先核对设备回执，不能声称已阻止。与撤销已完成的修改、取消确认卡或创作任务不同。',
    z.strictObject({}), 'write', async ({ owner, runtime, tx, entry, studio, deviceDispatch }) => {
      const request = runtime?.deviceTarget
      if (!deviceDispatch || !request) return failure('no_pending_device')
      const result = await decideDevice(tx, owner, deviceDispatch.origin, { kind: 'cancel', request, epoch: entry.epoch },
        studio, deviceDispatch.now)
      if (result.state === 'delivered') return { status: 'unknown', data: { delivered: true, cancelled: false,
        reason: '设备已领取，尚未核实执行结果，不得重发。' } }
      if (result.state !== 'cancelled') return failure('no_pending_device')
      return { data: { cancelled: true, delivered: false } }
    }),
  inkTool('device_settings_get', '设备设置', '读发起设备的主题、正文字体、字号、行距、宽度、动画、自动追踪、全屏及可撤销字段，调整相对值前先读。', z.strictObject({}), 'read', ({ action, tx, now, deviceDispatch }) => {
    const state = action.device
    if (!action.deviceCheck || !state) return failure('device_snapshot_unavailable')
    return { data: { ...display(state), ...deviceUndo(tx.account, action, now, deviceDispatch?.origin.session) } }
  }),
  inkTool('device_settings_apply', '设备设置',
    '请原设备执行一项设置操作并回报。patch 只填明确要改的显示项。modes 可查工作模式(work=Studio,ide=Editor)或创作模式(stable平衡,balanced严谨,bold大胆)，省略value为查询，修改每次限一项。undo撤销最近一次设备修改。三选一。先完成其他查询，再调用此工具，本次设备回执后直接回复。收到核验结果前不能确认成功。',
    devicePlan, 'write', ({ action, tx, now, runtime, prior, deviceDispatch }, plan) => {
      const before = action.device
      if (runtime?.deviceBound && !deviceDispatch?.origin.supportsClaim) return failure('refresh_device_client')
      const { reminderQuestionId, coverQuestionId } = tx.account
      if (!action.deviceCheck || !before || prior?.privateQuestion?.kind === 'subject' || reminderQuestionId || coverQuestionId || runtime?.device || tx.account.activeDevice) return failure('device_unavailable')
      if (plan.patch?.fullscreenEnabled !== undefined && before.fullscreenEnabled === undefined) return failure('no_fullscreen_preference')
      if (plan.undo) {
        const status = deviceUndo(tx.account, action, now, deviceDispatch?.origin.session)
        const field = plan.undo.field
        if (!status) return failure('missing_original')
        if (status.conflict.some(k => !field || field === k)) return failure('display_conflict')
        if (field && ![...status.undo, ...status.checkWindow].includes(field)) return failure('missing_original')
      }
      return { status: 'pending', data: { waiting: 'device' }, device: plan }
    }),
]

// Compare only the selected fields. An unrelated local edit neither becomes
// part of this receipt nor gets reverted when the user undoes the operation.
export function verifyDevice(pending: PendingDevice, state: InkDeviceState, account: Account, request: string, now: number) {
  const { before, plan: { patch, modes, undo } } = pending
  const last = account.lastSetting
  const conflict = failure('unverified_device_result')
  if (state.undoOf !== before.undoOf || last?.id !== pending.last || now >= pending.deadline ||
      pending.issuedAt !== undefined && now < pending.issuedAt) return conflict
  const window = state.window
  if (window && 'issue' in window) {
    if (window.issue === 'unverified' && (undo || modes?.some(m => m.value))) {
      return { status: 'unknown' as const, data: { error: 'unverified', reason: '设备修改结果未核实，不得重复执行或声称成败。' } }
    }
    return failure(window.issue)
  }
  if (state.outcome && state.outcome.status !== 'undone') return failure(state.outcome.status)
  if (undo) {
    if (!last || !('device' in last) || last.session !== pending.session || last.id !== state.undoOf || !recentSetting(last, now) ||
      !last.change || state.modified || !state.outcome) return conflict
    const fields = last.change.fields.filter(field => !undo.field || field === undo.field)
    const reported = state.outcome.fields
    const restore = last.change.before
    if (!fields.length || fields.length !== reported.length || fields.some(k => !reported.includes(k))) return conflict
    if (restore ? !!window || displayFields.some(k => fields.includes(k) && state[k] !== restore[k])
      : !window || Object.keys(window).length !== 1 || !(fields[0] in window)) return conflict
    delete account.lastSetting
    return { status: 'ok' as const, data: { restored: fields, values: window ?? display(state) } }
  }
  if (state.outcome) return conflict
  let change: DeviceChange | undefined
  if (patch) {
    if (window || displayFields.some(k => k in patch && state[k] !== patch[k])) return conflict
    const fields = displayFields.filter(k => k in patch && state[k] !== before[k])
    if (!!fields.length !== !!state.modified) return conflict
    if (fields.length) change = { fields, before: Object.fromEntries(fields.map(k => [k, before[k]])),
      after: Object.fromEntries(fields.map(k => [k, state[k]])) }
  } else if (modes) {
    if (!window || Object.keys(window).length !== modes.length || modes.some(m => !(m.field in window) ||
      m.value && Reflect.get(window, m.field) !== m.value)) return conflict
    if (state.modified && !modes[0].value) return conflict
    if (state.modified) change = { fields: [modes[0].field] }
  } else return conflict
  if (change) account.lastSetting = { id: request, at: now, device: true, change, ...(pending.session && { session: pending.session }) }
  return { status: 'ok' as const, data: { values: display(state), window, modified: change?.fields ?? [] } }
}

export async function expireDevice(tx: ControlJournal, now: number) {
  const ref = tx.account.activeDevice
  if (!ref || ref.deadline > now) return
  const entry = await tx.entry(ref.request)
  delete tx.account.activeDevice
  if (!entry?.pendingDevice || entry.phase !== 'pending') return
  const unclaimed = !!entry.pendingDevice.session && !!entry.pendingDevice.nonce && entry.pendingDevice.claimedAt === undefined
  delete entry.pendingDevice
  delete entry.deviceClaim
  const step = entry.tools?.steps.find(item => item.name === 'device_settings_apply' && item.state === 'pending')
  if (step) {
    step.state = unclaimed ? 'failed' : 'unknown'
    step.error = 'timeout'
  }
  entry.phase = 'done'
  entry.turn.reply = unclaimed ? { status: true, text: '等待设备响应超时，这项设置没有改动。', settingsChanged: entry.settingsChanged }
    : { text: '', delivery: 'unanswered', failure: 'unknown', settingsChanged: entry.settingsChanged }
  if (entry.trace) {
    entry.trace.error = 'timeout'
    entry.trace.replySource = 'system'
  }
  finishTrace(entry, now)
  await tx.save(entry)
}

// Keep the one-shot settlement evidence separate from provider-visible
// receipts. No prompt, command, full runtime or private cards are retained.
type DeviceEvidence = { projection?: ReplyProjection; addressProof?: AddressProof }
export class DeviceResults {
  private receipts = new Map<string, DeviceEvidence & { owner: string; deadline: number; facts: string[] }>()
  keep(owner: string, pending: PendingDevice, messages: Message[], evidence: DeviceEvidence) {
    const facts: string[] = []
    const names = new Map(messages.flatMap(m => m.tool_calls?.map(c => [c.id, c.function.name] as const) ?? []))
    let bytes = 0
    for (const message of messages) {
      if (message.role !== 'tool' || !message.tool_call_id || message.tool_call_id === pending.call) continue
      const name = names.get(message.tool_call_id)
      if (!name || name === 'ink_tools') continue
      const value = name + ' ' + message.content
      bytes += Buffer.byteLength(value)
      if (bytes > 12000) break
      facts.push(value)
    }
    const p = evidence.projection
    const projection = p?.sync && p.owner === owner ? { owner, turn: p.turn, version: p.version, epoch: p.epoch,
      beforeName: p.beforeName, sync: p.sync } : undefined
    if (!facts.length && !projection) return
    if (this.receipts.size >= 128) this.receipts.delete(this.receipts.keys().next().value!)
    this.receipts.set(pending.ticket, { owner, deadline: pending.deadline, facts, projection,
      addressProof: projection && evidence.addressProof })
    const { ticket } = pending
    setTimeout(() => this.receipts.delete(ticket), deviceGrantLifetime).unref()
  }
  take(owner: string, ticket: string, now: number) {
    const result = this.receipts.get(ticket)
    if (!result || result.owner !== owner || result.deadline <= now) return
    this.receipts.delete(ticket)
    return result
  }
}
