import { createHash } from 'node:crypto'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { offer, type ActionOffer } from './action-tools.js'
import { privateValue, restrictsDisclosure, type Profile } from './account-settings-request.js'
import type { UndoSettings } from './account-settings.js'
import { failed, receipt } from './personal-common.js'
import type { PrivateContext } from './private-actions.js'
import type { Account, RecordEntry } from './store.js'
import type { ToolContext, ToolResult } from './tool-contract.js'

export type ProfileOffer = { kind: 'publicProfile'; owner: string; origin: string; source: string; revision: string; profile: Profile; clearBio?: true }
const label = '修改账号公开资料'
const describe = ({ nickname, bio }: Profile) => [
  '确认后所有人可见。',
  nickname && '公开昵称为「' + nickname + '」',
  bio === '' ? '清空个人简介' : bio && '个人简介为「' + bio + '」',
].filter(Boolean).join(' ')

function valid(text: string, profile: Profile) {
  const intent = maskAuthorQuotations(text).masked.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '')
  return !restrictsDisclosure(intent) && (profile.nickname !== undefined || profile.bio !== undefined) &&
    (profile.nickname === undefined || profile.nickname.length > 0 && profile.nickname.length <= 30 &&
      !/[，,。、；;：:！!]/u.test(profile.nickname)) && (profile.bio === undefined || profile.bio.length <= 200) &&
    Object.values(profile).every(value => value === '' || !/[\p{Cc}\p{Cf}]/u.test(value) &&
      !privateValue(value))
}

// Keep the first preimage and the last compare value for each field. A
// confirmed card may be the second half of the original preference change.
export function rememberChange(account: Account, id: string, at: number, undo?: UndoSettings) {
  if (!undo) {
    delete account.lastSetting
    return
  }
  const last = account.lastSetting
  if (last?.id === id && 'account' in last) {
    const merge = (a: UndoSettings['before'], b: UndoSettings['before']) => ({
      ...((a.profile || b.profile) && { profile: { ...a.profile, ...b.profile } }),
      ...((a.preferences || b.preferences) && { preferences: { ...a.preferences, ...b.preferences } }),
    })
    undo = { before: merge(undo.before, last.account.before), after: merge(last.account.after, undo.after) }
    at = last.at
  }
  account.lastSetting = { id, at, account: undo }
}

export async function previewProfile(ctx: ToolContext, { clearBio, nickname, bio }: Profile & { clearBio?: boolean }): Promise<ToolResult> {
  if (clearBio && bio) return failed('不能同时填写新简介和清空简介。')
  // Older callers clear the bio by sending this field alone. An empty
  // default alongside a nickname is never a second edit.
  const clear = clearBio ?? (nickname === undefined && bio === '')
  const profile: Profile = { ...(nickname !== undefined && { nickname }),
    ...(clear ? { bio: '' } : bio ? { bio } : {}) }
  if (!valid(ctx.action.text, profile)) return failed('请核对公开资料的内容和可见范围')
  const { studio, owner, entry, now } = ctx
  const denial = await studio.access(owner)
  if (denial) return receipt(denial)
  const snapshot = await studio.account(owner, { settings: { previewProfile: true } }, now)
  if (!snapshot.profileVersion) return failed(String(snapshot.facts.原因 ?? '无法核对公开资料版本'))
  entry.accountContext = true
  entry.readTools = [...new Set([...(entry.readTools ?? []), 'account_profile'])]
  const preview = offer(ctx, { kind: 'publicProfile', owner, origin: entry.turn.id, source: createHash('sha256').update(ctx.action.text).digest('hex'), revision: snapshot.profileVersion, profile,
    ...(clear && { clearBio: true }) },
    label, describe(profile))
  return { ...preview, data: { ...preview.data as Record<string, unknown>, fields: Object.keys(profile), clearBio: clear } }
}

export async function confirmPublicProfile(ctx: PrivateContext, action: ProfileOffer, origin: RecordEntry,
  card: ActionOffer) {
  const { studio, owner, tx, entry, now } = ctx
  if (owner !== action.owner || origin.turn.id !== action.origin || origin.phase !== 'done' ||
      action.profile.nickname !== undefined && action.profile.bio === '' && !action.clearBio ||
      action.clearBio && action.profile.bio !== '' ||
      action.source !== createHash('sha256').update(origin.turn.message ?? '').digest('hex') ||
      !action.revision || !valid(origin.turn.message ?? '', action.profile) ||
      card.label !== label || card.detail !== describe(action.profile) ||
      !await studio.accountAllowed(owner, ['account_profile'])) return
  const result = await studio.account(owner, { settings: { profile: action.profile, expectedProfileVersion: action.revision } }, now)
  entry.accountContext = true
  entry.readTools = result.readTools
  if (result.changed !== 'profile') return { commit: result.profileCommit,
    reply: { text: String(result.facts.原因 ?? result.facts.结果 ?? '未修改公开资料。'), plain: true as const } }
  // The versioned write re-reads the changed fields in this transaction.
  // A private preimage may suppress undo without suppressing that evidence.
  rememberChange(tx.account, origin.turn.id, now, result.undo)
  return { commit: 'ok' as const, reply: { text: '账号公开资料已保存。', plain: true as const, settingsChanged: result.changed } }
}
