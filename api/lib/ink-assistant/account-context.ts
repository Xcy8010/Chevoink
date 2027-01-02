import type { Prisma } from '@prisma/client'
import { catalogTools, readRules, type ShelfRead } from './read-policy.js'
import { accountSections, readAccountInsights, type AccountSection, type InsightFilter } from './account-insights.js'
import type { PreferenceRead, Request } from './account-settings-request.js'

export type Inquiry = InsightFilter & { sections: AccountSection[]; page: number; preferenceFields?: PreferenceRead }
export type AccountIntent = Inquiry | { undo: import('./account-settings.js').UndoSettings } | { settings: Request }
export type AccountResult = { facts: Record<string, unknown>; profileVersion?: string; changed?: 'profile' | 'preferences' | 'both'
  profileCommit?: 'failed' | 'unchanged'; readTools?: string[]; undo?: import('./account-settings.js').UndoSettings }

const needed: Record<AccountSection, string> = {
  profile: 'account_profile', plan: 'account_credits', credits: 'account_credits', usage: 'account_credit_history',
  periods: 'account_credit_history', cards: 'account_credits', resets: 'account_credit_history',
}
const supported = new Set([...Object.values(needed), ...catalogTools, 'web_search', 'novel_export', 'novel_import', 'account_preferences_get', 'account_preferences_update', 'account_memory_list'])
const restricted = '当前账号的操作权限要求本人到设置中查看或修改。'

// The journal stores only capabilities used by the original projection.
// A later check never loads the profile/settings values or repeats a write.
export async function accountRestriction(db: Prisma.TransactionClient, owner: string, tools: string[]) {
  if (!tools.length) return
  if (!owner || tools.some(name => !supported.has(name))) return restricted
  const { readPersonalizationRules } = await import('../agent/personalization.js')
  const rules = await readPersonalizationRules(owner, db, 'share')
  if (rules.some(rule => tools.includes(rule.toolName) && rule.permission !== 'allow')) return restricted
  if (!tools.some(tool => tool === 'account_preferences_get' || tool === 'account_preferences_update' || tool === 'account_memory_list')) return
  const { hasAgentPersonalizationCapability, hasStudioPhoneVerificationCapability } = await import('../app-releases.js')
  if (!await hasAgentPersonalizationCapability(owner, db)) return '这个版本还不能使用创作区个性化设置。'
  if (!await hasStudioPhoneVerificationCapability(owner, db)) {
    const { assertStudioAccountAccess } = await import('../account-access.js')
    const { DataAccessError } = await import('../prisma.js')
    try { await assertStudioAccountAccess(owner, undefined, db) }
    catch (error) {
      if (error instanceof DataAccessError && error.code === 'AUTH_PHONE_VERIFICATION_REQUIRED') return error.message
      throw error
    }
  }
}

export async function accountToolsAllowed(db: Prisma.TransactionClient, owner: string, tools: string[],
  approvedShelf?: ShelfRead): Promise<boolean> {
  if (approvedShelf) {
    if (!owner || tools.length !== 1 || approvedShelf !== tools[0] ||
        approvedShelf !== 'skill_catalog' && approvedShelf !== 'style_profile_get') return false
    return (await readRules(db, owner)).get(approvedShelf) !== 'deny'
  }
  return await accountRestriction(db, owner, tools) === undefined
}

export async function accountResult(db: Prisma.TransactionClient, owner: string, intent: AccountIntent, now: number): Promise<AccountResult> {
  if ('undo' in intent) {
    const { applyAccountSettings } = await import('./account-settings.js')
    return applyAccountSettings(db, owner, intent.undo.before, intent.undo.after)
  }
  if ('settings' in intent) {
    const { applyAccountSettings } = await import('./account-settings.js')
    return applyAccountSettings(db, owner, intent.settings)
  }
  if (!owner || !Number.isSafeInteger(intent.page) || intent.page < 1 || intent.page > 99999) return { facts: {} }
  const { readPersonalizationRules } = await import('../agent/personalization.js')
  const rules = await readPersonalizationRules(owner, db, 'share')
  const requested = accountSections.filter(section => intent.sections.includes(section))
  const allowed = requested.filter(key => !rules.some(rule => rule.toolName === needed[key] && rule.permission !== 'allow'))
  const used = new Set<string>()
  const facts = await readAccountInsights(db, owner, allowed, intent.page, now, section => used.add(needed[section]), intent)
  if (allowed.length !== requested.length) facts.未读取的部分 = '当前操作权限需要本人到设置里查看。'
  if (intent.preferenceFields && intent.page === 1) {
    const { applyAccountSettings } = await import('./account-settings.js')
    const preferences = await applyAccountSettings(db, owner, { read: 'preferences', fields: intent.preferenceFields })
    if (preferences.facts.创作区个性化) {
      facts.创作区个性化 = preferences.facts.创作区个性化
      used.add('account_preferences_get')
    } else facts.未读取的部分 = preferences.facts.原因 ?? restricted
  }
  return { facts, ...(used.size && { readTools: [...used] }) }
}
