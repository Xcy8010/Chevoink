import type { Prisma } from '@prisma/client'
import { patchAgentPersonalizationSchema, type AgentPersonalizationSettings } from '../../../shared/contracts/agent-personalization.js'
import { getAgentPersonalization, patchAgentPersonalization } from '../agent/personalization.js'
import { DataAccessError } from '../prisma.js'
import { patchMyPublicProfileData } from '../public-profile.js'
import { type Request, choices, labels, preferenceKeys, privateValue } from './account-settings-request.js'
import { accountRestriction, type AccountResult } from './account-context.js'

export type UndoSettings = { before: Pick<Request, 'preferences' | 'profile'>; after: Pick<Request, 'preferences' | 'profile'> }
const refused = (reason: string): AccountResult => ({ facts: { 结果: '未修改', 原因: reason } })
const display = (value: string | null) => !value ? '未设置' : privateValue(value) ? '包含隐私信息，已省略' : value

function preferencesForAnswer(settings: AgentPersonalizationSettings, request: Request) {
  const fields: Record<string, string> = {}
  for (const key of preferenceKeys) {
    if (Array.isArray(request.fields) && !request.fields.includes(key)) continue
    if (request.field && request.field !== key || request.preferences && request.preferences[key] === undefined) continue
    if (key === 'customInstructions') fields[labels[key]] = display(settings[key])
    else {
      const values: Record<string, string> = choices[key]
      fields[labels[key]] = values[settings[key]]
    }
  }
  return fields
}

// The caller owns the journal transaction and its idempotency receipt. Use it
// for every write so a stale revision rolls back a combined request in full.
export async function applyAccountSettings(db: Prisma.TransactionClient, owner: string, request: Request, after?: UndoSettings['after']): Promise<AccountResult> {
  const wantsPreferences = request.read === 'preferences' || !!request.preferences
  const wantsProfile = request.read === 'profile' || request.previewProfile || !!request.profile
  const readTools: string[] = []
  if (wantsProfile) readTools.push('account_profile')
  if (wantsPreferences) readTools.push('account_preferences_get')
  const required = request.preferences ? [...readTools, 'account_preferences_update'] : readTools
  // Inspect permissions before retrieving the actual preferences. Keep the
  // snapshot check too in case a first rule appeared after an empty read.
  const restriction = await accountRestriction(db, owner, required)
  if (restriction) return refused(restriction)
  const preferences = wantsPreferences ? await getAgentPersonalization(owner, db) : undefined
  if (preferences?.rules.some(rule => required.includes(rule.toolName) && rule.permission !== 'allow')) {
    return refused('当前账号的操作权限要求本人到设置中查看或修改。')
  }
  const profile = await db.user.findUnique({
    where: { id: owner }, select: {
      bannedAt: true, updatedAt: true,
      nickname: (request.read === 'profile' && request.field === 'nickname') || request.profile?.nickname !== undefined,
      bio: (request.read === 'profile' && request.field === 'bio') || request.profile?.bio !== undefined,
    },
  })
  if (!profile || profile.bannedAt) return refused('当前账号不可用。')
  if (request.previewProfile) return { facts: {}, readTools, profileVersion: profile.updatedAt.toISOString() }
  if (request.expectedProfileVersion && profile.updatedAt.toISOString() !== request.expectedProfileVersion) {
    return { ...refused('公开资料已更新，请重新预览。'), profileCommit: 'failed' }
  }
  if (after && (after.profile?.nickname !== undefined && after.profile.nickname !== profile.nickname ||
      after.profile?.bio !== undefined && after.profile.bio !== (profile.bio ?? '') ||
      preferenceKeys.some(key => after.preferences?.[key] !== undefined && after.preferences[key] !== preferences?.settings[key]))) {
    return refused('这些设置后来又改过，已保留最新版本。')
  }
  const facts: Record<string, unknown> = {}
  if (request.read) {
    if (preferences) facts.创作区个性化 = preferencesForAnswer(preferences.settings, request)
    if (wantsProfile) {
      if (request.field === 'nickname') facts.公开昵称 = display(profile.nickname)
      if (request.field === 'bio') facts.个人简介 = display(profile.bio)
    }
    return { facts, readTools }
  }
  const edits = preferenceKeys.filter(key => request.preferences?.[key] !== undefined &&
    request.preferences[key] !== preferences?.settings[key])
  const patch = edits.length ? patchAgentPersonalizationSchema.parse({
    ...Object.fromEntries(edits.map(key => [key, request.preferences![key]])), expectedRevision: preferences!.revision,
  }) : undefined
  const { nickname, bio } = request.profile ?? {}
  const changes = {
    ...(nickname !== undefined && nickname !== profile.nickname && { nickname }),
    ...(bio !== undefined && bio !== (profile.bio ?? '') && { bio }),
  }
  const editing = Object.keys(changes).length > 0
  if (editing) {
    try {
      const saved = await patchMyPublicProfileData(db, owner, changes, profile.updatedAt)
      if (request.expectedProfileVersion || after) {
        const stored = await db.user.findUnique({ where: { id: owner }, select: {
          nickname: saved.nickname !== undefined, bio: saved.bio !== undefined, bannedAt: true,
        } })
        if (!stored || stored.bannedAt || saved.nickname !== undefined && stored.nickname !== saved.nickname ||
            saved.bio !== undefined && stored.bio !== saved.bio) throw new Error('公开资料回读与写入不一致')
      }
      if (saved.nickname !== undefined) facts.公开昵称 = display(saved.nickname)
      if (saved.bio !== undefined) facts.个人简介 = display(saved.bio)
    } catch (error) {
      // Neither conflict has written anything at this point.
      if (error instanceof DataAccessError && ['AUTH_ACCOUNT_EXISTS', 'PROFILE_CONFLICT'].includes(error.code)) {
        return { ...refused(error.message), readTools, ...(request.expectedProfileVersion && { profileCommit: 'failed' as const }) }
      }
      throw error
    }
  }
  if (patch) {
    const saved = await patchAgentPersonalization(owner, patch, db)
    readTools.push('account_preferences_update')
    facts.创作区个性化 = preferencesForAnswer(saved.settings, request)
  }
  if (!editing && !patch) return { facts: { 结果: '已经是指定的值，未重复修改。' }, readTools,
    ...(request.expectedProfileVersion && request.profile && { profileCommit: 'unchanged' as const }) }
  facts.结果 = after ? '已撤销刚才的修改' : '已保存'
  // Keep only the affected fields in the owner's current record. Neither
  // the preimage nor the compare value goes to the model or the client.
  const previous = (values: NonNullable<Request['preferences']>) =>
    Object.fromEntries(edits.map(key => [key, values[key]]))
  const before = {
    ...(editing && { profile: {
      ...(changes.nickname !== undefined && { nickname: profile.nickname }),
      ...(changes.bio !== undefined && { bio: profile.bio ?? '' }),
    } }),
    ...(patch && { preferences: previous(preferences!.settings) }),
  }
  const undo = !after && !Object.values({ ...before.profile, ...before.preferences }).some(value => typeof value === 'string' && privateValue(value))
    ? { before, after: { ...(editing && { profile: changes }), ...(patch && { preferences: previous(request.preferences!) }) } } : undefined
  return { facts, changed: editing && patch ? 'both' : editing ? 'profile' : 'preferences', readTools, ...(undo && { undo }) }
}
