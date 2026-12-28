import type { Prisma } from '@prisma/client'
import { catalogTools, readRules, type ShelfRead } from './read-policy.js'
import { usageBy } from './usage-insights.js'
import { pageRequest } from './catalog-query.js'
import { accountInquiry, accountSections, insightFilter, readAccountInsights, usageRanges, type AccountSection, type InsightFilter } from './account-insights.js'
import { accountSettingsRequest, preferenceKeys, type PreferenceRead } from './account-settings-request.js'
import { withoutWorkspace } from './reading.js'
import { privateAttachment, refusesSpending } from '../../../shared/ink-work-intent.js'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'

export type Inquiry = InsightFilter & { sections: AccountSection[]; page: number; preferenceFields?: PreferenceRead }
export type AccountIntent = Inquiry | { undo: import('./account-settings.js').UndoSettings } | { settings: NonNullable<ReturnType<typeof accountSettingsRequest>> }
export type AccountResult = { facts: Record<string, unknown>; changed?: 'profile' | 'preferences' | 'both'; readTools?: string[]; undo?: import('./account-settings.js').UndoSettings }

const needed: Record<AccountSection, string> = {
  profile: 'account_profile', plan: 'account_credits', credits: 'account_credits', usage: 'account_credit_history',
  periods: 'account_credit_history', cards: 'account_credits', resets: 'account_credit_history',
}
const supported = new Set([...Object.values(needed), ...catalogTools, 'account_preferences_get', 'account_preferences_update', 'account_memory_list'])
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

// Only compose independently recognized reads. Never treat the literal value
// of a profile edit, a quote or the second half of a veto as a new command.
function combinedRead(text: string): AccountIntent | undefined {
  if (/[“”「」『』"'‘’《》\x60\r\n]|假如|假设|如果|示例|比如|不要|禁止|别查|别读|改成|改为|设置为|清空|删除|引用|转述/u.test(text)) return
  const parts = text.normalize('NFKC').split(/[,、;]|以及|及|和(?!语气|列表)|与(?!列表)/u)
  if (parts.length < 2) return
  const sections = new Set<AccountSection>()
  const fields = new Set<typeof preferenceKeys[number]>()
  let all = false
  for (const part of parts) {
    const request = accountSettingsRequest(part)
    if (request?.read === 'preferences') {
      if (!request.field) all = true
      else for (const key of preferenceKeys) if (key === request.field) fields.add(key)
      continue
    }
    if (request && !request.read) return
    const selected = accountInquiry(part)
    if (!selected.length) return
    for (const section of selected) sections.add(section)
  }
  if (!all && !fields.size) return
  const preferenceFields = all ? 'all' : [...fields]
  if (!sections.size) return { settings: { read: 'preferences', fields: preferenceFields } }
  const requested = accountSections.filter(section => sections.has(section))
  return { sections: requested, page: 1, preferenceFields, ...insightFilter(text, requested) }
}

// In particular, "叫我" is a personal way of addressing the author. An
// account write needs the actual profile or setting, in this author's words.
export function accountIntent(text: string, previous?: Inquiry): AccountIntent | undefined {
  if (!text || refusesSpending(text) || withoutWorkspace(text)) return
  const settings = accountSettingsRequest(text)
  if (privateAttachment(settings ? maskAuthorQuotations(text).masked : text)) return
  if (previous && pageRequest(text)) {
    const page = /第(\d+)页/u.exec(text)
    return { sections: previous.sections, ...(previous.usageRanges && { usageRanges: previous.usageRanges }),
      ...(previous.usageBy && { usageBy: previous.usageBy }), ...(previous.preferenceFields && { preferenceFields: previous.preferenceFields }),
      ...(previous.latestUse && { latestUse: previous.latestUse }), ...(previous.profileFields && { profileFields: previous.profileFields }),
      page: page ? Number(page[1]) :
      Math.min(99999, Math.max(1, previous.page + (/[上前]一?页/u.test(text) ? -1 : 1))) }
  }
  if (settings) return { settings }
  const combined = combinedRead(text)
  if (combined) return combined
  const sections = accountInquiry(text)
  if (sections.length) return { sections, page: 1, ...insightFilter(text, sections) }
  if (previous?.sections.includes('usage')) {
    const ranges = usageRanges(text, true)
    const groups = usageBy(text)
    if (ranges.length || groups.length && /^(?:那|再|换成|改成|请|帮我|这次|看看|查一下|按|分)/u.test(text.trim())) {
      return { sections: ['usage'], page: 1,
        usageRanges: ranges.length ? ranges : previous.usageRanges, usageBy: groups.length ? groups : previous.usageBy }
    }
  }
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
