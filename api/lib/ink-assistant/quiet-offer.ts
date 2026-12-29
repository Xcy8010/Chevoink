import { isDeepStrictEqual } from 'node:util'
import type { InkAction } from '../../../shared/contracts/ink-assistant.js'
import { offer } from './action-tools.js'
import { ianaZone } from './schedule-clock.js'
import { settings } from './memory.js'
import { failed } from './personal-common.js'
import type { Account } from './store.js'
import type { ToolContext, ToolResult } from './tool-contract.js'

type State = Pick<Account, 'silence' | 'quietOnce'>
export type QuietOffer = {
  kind: 'quiet'; owner: string; origin: string; before: State; after: State; zone: string
  daily: boolean; once: boolean
}
const state = ({ silence, quietOnce }: State): State => ({ silence, ...(quietOnce && { quietOnce }) })
function detail(change: QuietOffer) {
  const { silence, quietOnce } = change.after
  const clock = (m: number) => [Math.floor(m / 60), m % 60].map(v => String(v).padStart(2, '0')).join(':')
  const time = new Intl.DateTimeFormat('zh-CN', { timeZone: change.zone, year: 'numeric', month: 'numeric',
    day: 'numeric', hour: 'numeric', minute: 'numeric', timeZoneName: 'shortOffset' })
  return '确认前未更改。此账号全部设备的小墨通知，静音时只留在聊天里。' +
    '每日：' + (!change.daily ? '不变' : !silence ? '恢复跟随设备' :
      clock(silence.start) + ' 至 ' + (silence.end < silence.start ? '次日' : '') + clock(silence.end) + ' ' + silence.zone) +
    '。临时：' + (!change.once ? '不变' : !quietOnce ? '取消' :
      time.format(quietOnce.start) + ' 至 ' + time.format(quietOnce.end) + ' ' + change.zone)
}

export function proposeQuiet(ctx: ToolContext, action: Extract<InkAction, { kind: 'silence' }>,
  target: 'daily' | 'once' | 'all'): ToolResult {
  const { account } = ctx.tx
  const { entry, owner } = ctx
  const prior = [entry.actionOffer, ...entry.tools?.additional ?? []].find(o => o?.action.kind === 'quiet')
  const existing = prior?.action.kind === 'quiet' ? prior.action : undefined
  const daily = target !== 'once', once = target !== 'daily'
  if (existing && (daily && existing.daily || once && existing.once)) return failed('已有待确认的同类免打扰设置')
  const clone = { ...account }
  const result = settings(clone, action, ctx.now, target)
  if (clone.version === account.version) return failed(result?.text ?? '未保存')
  if (isDeepStrictEqual(state(clone), state(account))) return { unchanged: true, data: { unchanged: true, target } }
  const change: QuietOffer = existing ?? { kind: 'quiet', owner, origin: entry.turn.id, zone: ianaZone(ctx.action.zone) ?? 'UTC',
    before: state(account), after: state(account), daily: false, once: false }
  if (daily) change.after.silence = clone.silence
  if (once) {
    if (clone.quietOnce) change.after.quietOnce = clone.quietOnce
    else delete change.after.quietOnce
  }
  change.once ||= once
  change.daily ||= daily
  const copy = detail(change)
  if (!prior) return offer(ctx, change, '更改小墨免打扰', copy)
  prior.detail = copy
  const card = entry.tools?.presentation?.component
  if (prior === entry.actionOffer && card?.kind === 'action') card.detail = copy
  return { status: 'pending', data: { awaitingUser: true, executed: false, target } }
}

export function commitQuiet(account: Account, change: QuietOffer, copy: string, now: number) {
  if (!isDeepStrictEqual(state(account), change.before) || detail(change) !== copy ||
      change.once && change.after.quietOnce && change.after.quietOnce.end <= now) return false
  account.silence = change.after.silence
  if (change.after.quietOnce) account.quietOnce = change.after.quietOnce
  else delete account.quietOnce
  account.version++
  return true
}
