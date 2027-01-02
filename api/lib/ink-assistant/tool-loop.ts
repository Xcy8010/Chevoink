import { createHash } from 'node:crypto'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { confirmedIdentity, usageLines } from './visible-receipt.js'
import { addressValue, finalFacts, liveChanges, taskRead, type AddressProof, type ReplyFacts, type ReplyProjection } from './reply-facts.js'
import { assignment, conflictsWithName, exceedsTaskHistory, liveResume, matchesReschedule, matchesSave, memoryStatus, resumeNotice } from './reply-claims.js'
import { reviewDraft, evidenceFor, matchesRequest, priorNameReference, validReview, type Review, type Evidence } from './identity-review.js'
import { checkMemoryEffects, closedResult, currentMemoryState, recordMemoryEffect, stillClosed, withdrawMemory, type MemoryTurn } from './memory-state.js'
import { suppliedText } from './personal-common.js'
import { workbenchTools } from './workbench-tools.js'
import { creativeTools } from './creative-tools.js'
import { parallelTools } from './parallel-tools.js'
import { missionTools } from './mission-tools.js'
import { proseTools } from './prose-tools.js'
import { settingTools } from './setting-tools.js'
import { fileTools } from './file-tools.js'
import { planTools } from './plan-tools.js'
import { agreementOrder, authorizedOperation, changesData, directContext, directTools, eligibleReminderQuestion } from './direct-review.js'
import { ianaZone } from './schedule-clock.js'
import { activityFacts, liveDiscussion, recentActivity, undoFacts, type DiscussionBinding } from './context-facts.js'
import { queryReadTools } from './read-policy.js'
import { disclosureScope, metadataOnly, withoutWorkspace } from './reading.js'
import { deviceTools, type DeviceCall } from './device-tools.js'
import { actionTools } from './action-tools.js'
import { z } from 'zod'
import type { InkReply, InkBookEffect, InkProfile } from '../../../shared/contracts/ink-assistant.js'
import type { OpenAIToolDefinition } from '../ai-service.js'
import { containsCredential } from './disclosure.js'
import { bindRemoval, directCommunicationPreference, identityTools } from './identity-tools.js'
import { needsDocumentReview, queryFor, read, replayableSearch, search } from './lookup-tools.js'
import { inkLookIds, inkLookLabel, inkLookNames, type InkLook } from '../../../shared/ink-profile-look.js'
import { compositionContext, designStory, resolveStory, fit, fitRevision, fitCompactChat, type Draft, type Message, type ToolCall } from './model.js'
import { personalTools } from './personal-tools.js'
import { studioDiscovery, studioLookup } from './studio-tools.js'
import { inkTool, permitsProjection, type ChatInput, type InkTool, type ToolContext, type ToolResult } from './tool-contract.js'
import type { RecordEntry } from './store.js'
import { bindSync, memoryRead, stepError, toolSubject } from './run-trace.js'
import { publicSearch, webContinuation } from './public-question.js'
import { assistantMessage } from './message-tool.js'
import { sourceFor } from './dialogue.js'
import { normalizeAgentFinalText } from '../../../shared/agent-activity-title.js'
import { titleOffer, workAction } from './activity-title.js'
import { privateReceipt } from './history.js'
import { recallable } from './archive.js'
import { communicationContext, compact } from './memory-context.js'
import { customInstructionsStamp, hasCustomRule } from './custom-instructions.js'
import { visibleNotes } from './memory.js'
import { sendConversationalMessage } from './inbox.js'
import { dialogueCopy, publicModelAnswer } from './conversation-copy.js'
import { hasInkEmojiAsset, safeModelEmojiText } from './emoji-copy.js'
import { inkPresentation } from '../../../shared/ink-markup.js'

export type ToolRuntime = {
  tariff?: import('./allowance.js').Tariff
  contentFollowUp?: boolean
  creative?: import('./creative-tools.js').CreativeWindow
  workbenchWindow?: import('./workbench-tools.js').WorkbenchWindow
  proseWindow?: import('./prose-tools.js').ProseWindow
  settingWindow?: import('./setting-tools.js').SettingWindow
  planWindow?: import('./plan-tools.js').PlanWindow
  isolatedText?: true
  story?: { format: 'outline' | 'plot' | 'revision'; owner: string; turn: string; epoch: number; previous: string[]; body: Message[]; ending?: { actCount: number; finale: string } }
  messagesComplete?: true
  quoteTargets?: string[]
  active?: string[]
  discussion?: DiscussionBinding
  discussionUnresolved?: true
  discussionWithdrawn?: true
  memory?: MemoryTurn
  personalLabels?: { version: number; labels: string[] }
  projection?: ReplyProjection
  addressProof?: AddressProof
  introducing?: boolean
  review?: Review
  evidence?: Evidence
  device?: DeviceCall
  deviceBound?: true
  deviceTarget?: string
  privateOnly?: true
  publicSearchAvailable?: boolean
  action: ChatInput
  version: number
  prior?: string
  pendingQuestion?: string
  originals?: import('./store.js').Delivery['attachments']
  loaded?: string[]
  writes?: Map<string, { result: ToolResult; version: number }>
  latestWrite?: Map<string, string>
  protectedFamilies?: Set<string>
  targets?: Map<string, number>
  observations?: Map<string, string>
  repeats?: number
}

export const toolRegistry: InkTool[] = [...identityTools, ...personalTools, ...actionTools, ...deviceTools, assistantMessage, ...planTools, ...proseTools, ...settingTools, ...fileTools, ...workbenchTools, ...missionTools, ...creativeTools, ...parallelTools]
const byName = new Map(toolRegistry.map(tool => [tool.definition.function.name, tool]))
const contentWrites = new Set(['workbench_save', 'changeset_preview', 'plan_save', 'prose_save', 'setting_save'])
const contentReads = new Set(['project_search', 'workbench_read', 'plan_read', 'prose_read', 'setting_read'])
const letterName = 'assistant_letter_prepare'
const groups = [...new Set(toolRegistry.map(t => t.group))]
const core = ['assistant_profile_get', 'assistant_profile_update', 'assistant_look_update', 'user_address_preference_update']
const taskModes = { watch: 'write', pause: 'confirm', resume: 'confirm', supplement: 'confirm' }
const publicName = publicSearch.function.name
const searchGroup = '网站检索'
function capability(name: string, ctx: ToolContext) {
  if (name === publicName) return [name, 'read', '直接联网，无需作品或会话。按上下文拟 query，已接话时省略 opening。', '仅小墨额度']
  if (name === 'web_search') return [name, 'confirm', '仅作者明确委派写作助手检索时使用，需指定创作会话。', '确认后可能消耗创作额度']
  if (name === 'assistant_contact_policy') return [name, 'confirm', '明确暂停全账号主动建议可用 paused 和 apply=true 直接生效；恢复联系和学习时段需确认。', '按聊天计量']
  if (name === 'image_prepare') return [name, 'confirm', '普通插图不填intent或cover。书封新画或修改用generate，改上一张用previous。仅新画且明确换上用generate_apply。只讨论不调用。', '核实目标、费用与授权后可直接生图，不预告确认卡。']
  if (name === 'cover_preview') return [name, 'confirm', '本轮明确应用指定图片时用 apply=true，核实作品、图片、版本与权限后可直接设置。', '不重新生图']
  if (name === 'style_study') return [name, 'confirm', '核验私人文笔和学习模型',
    '预览按聊天计量。确认学习后，平台模型可能消耗创作额度，自定义模型按服务商计费。', '不保证可撤销']
  if (name === 'mission_start' || name === 'mission_control') return [name, 'confirm',
    ctx.studio.missions?.enabled() ? '必须本人确认，限指定作品与会话' : '目标执行暂未开放',
    '写作计创作区额度，审稿另计小墨额度', '可暂停或取消，不撤销已保存内容']
  if (name === 'studio_task_manage') return [name, taskModes, '核验本人指令和会话权限',
    '按小墨聊天计量。watch、pause 不派发；resume、supplement 确认后可能消耗创作额度。', '不保证可撤销']
  const kind = byName.get(name)?.kind ?? (name === 'ink_find' ? 'read' : 'confirm')
  const studioCost = ['ink_studio', 'studio_delegate', 'image_prepare', 'novel_initialize', 'studio_target_choose'].includes(name)
  const access = name === 'assistant_memory_find' || name === 'assistant_memory_save'
    ? ctx.tx.account.assistantMemoryDisabled ? '长期记忆已关闭' : '按范围核验'
    : name === 'device_settings_cancel' && !ctx.runtime?.deviceTarget ? '无本机可撤回操作'
    : name === 'device_settings_apply' && !ctx.action.deviceCheck ? '本轮无设备授权' : '调用时核验'
  const undo = name === 'writing_preferences_update' ? '十分钟内按版本撤销' :
    name === 'device_settings_apply' ? '按设备回执复核撤销' : '不保证可撤销'
  return [name, kind, access, studioCost ? '确认后可能消耗创作额度' : '按聊天计量', ...(kind === 'read' ? [] : [undo])]
}

const catalog = inkTool('ink_tools', '目录',
  '封面默认排版查 platform_help 的 writing，补充画面用 image_prepare 的 cover.design。只加载工具，不会执行。空参数列目录，names 传英文工具名，groups 传中文组名。下轮直接调用已加载的函数，勿重复加载。read 查询、write 直接写入、confirm 按工具核实授权；明确生成或应用且权限与费用许可已满足可直接做。' +
  '仅明确托管时用 mission_start，单次委派仍用原工具。伙伴记忆是你自己的长期记忆，勿与作品卡片混用。正文、剧情记忆、导入导出由你亲自按下列工具名加载办理。创作偏好、创作区全局记忆仅供另一位写作助手使用。区分用户让谁记住、给谁改设置。' +
  groups.map(group => group + ' ' + toolRegistry.filter(t => t.group === group).map(t => t.definition.function.name).join(' ')).join('；'),
  z.strictObject({ groups: z.array(z.enum(['创作', ...groups])).max(3).optional(), names: z.array(z.string().max(64)).max(8).optional() }),
  'read', (ctx, input) => {
    const { runtime } = ctx
    // Direct search has its own metered continuation. Discover it without
    // putting a second executor in the ordinary studio action registry.
    const direct = runtime?.publicSearchAvailable
    const selected = toolRegistry.filter(tool => {
      const name = tool.definition.function.name
      if (direct && name === 'web_search') return input.names?.includes(name)
      return input.groups?.includes(tool.group) || input.names?.includes(name)
    })
    const names = [...new Set([...(input.names ?? []).filter(n => byName.has(n)), ...selected.map(t => t.definition.function.name)])]
    for (const name of ['ink_find', 'ink_studio']) if (input.names?.includes(name) || input.groups?.includes('创作')) names.push(name)
    if (direct && (input.groups?.includes(searchGroup) || input.names?.includes(publicName) || names.includes('web_search'))) names.unshift(publicName)
    const missing = input.names?.filter(name => !names.includes(name)) ?? []
    if (missing.length && !names.length) return { status: 'failed', data: { error: 'unknown_tool', missing,
      groups: [...groups, '创作'], notice: '这些名称没有注册，不能执行，不要重复猜同一名称。已有目录可直接使用。按需加载 prose_read 正文、setting_read 作品记忆、plan_read 计划、novel_import 导入、novel_export 导出，只有用户明确指定委派才交办；没有对应能力时如实说明或询问。' } }
    if (runtime && names.length) runtime.loaded = [...new Set([...names, ...(runtime.loaded ?? [])])].filter(n => n !== publicName).slice(0, 16)
    return { data: names.length ? { executed: false, ...(missing.length && { missing }), loaded: names.slice(0, 16).map(n => capability(n, ctx)),
      ...(names.length > 16 && { loadByName: names.slice(16) }) } :
      [...(direct ? [[searchGroup, publicName, 'read']] : []),
        ...toolRegistry.filter(t => t.definition.function.name !== 'mission_start' || !ctx.studio.missions || ctx.studio.missions.enabled()).map(t => [t.group, t.definition.function.name, t.definition.function.name === 'studio_task_manage' ? taskModes : t.kind]),
        ['创作', 'ink_find', 'read'], ['创作', 'ink_studio', 'confirm']] }
  })

export function knownDiscovery(call: ToolCall) {
  if (call.function.name !== 'ink_tools') return false
  try {
    const args = JSON.parse(call.function.arguments)
    return Object.keys(args).every(k => k === 'names' || k === 'groups') &&
      (args.names ?? []).every((name: string) => byName.has(name) || name === publicName || name === 'ink_find' || name === 'ink_studio') &&
      (args.groups ?? []).every((group: string) => groups.includes(group) || group === '创作')
  } catch { return false }
}

export function nativeTools(loaded: string[] = [], privateOnly = false): OpenAIToolDefinition[] {
  if (privateOnly) return identityTools.filter(t => core.includes(t.definition.function.name)).map(t => t.definition)
  return [assistantMessage.definition, catalog.definition, search, studioDiscovery, ...[...new Set([...core, 'assistant_custom_instructions_update', 'account_profile_update', 'account_books_count', 'novel_rename', 'plan_read', 'prose_read', 'novel_blank_create', 'studio_delegate', ...loaded])].flatMap(name => {
    const tool = byName.get(name)
    return tool && tool !== assistantMessage ? [tool.definition] : []
  })]
}

function combine(a: InkReply | undefined, b: InkReply): InkReply {
  const links = [...(a?.links ?? []), ...(b.links ?? [])]
  return { ...a, ...b, text: [a?.text, b.text].filter(Boolean).join('\n\n'),
    ...(links.length && { links }), ...(a?.component && { component: a.component }) }
}

// This checks model output only. A pending preview, unknown result or
// denied operation is never evidence that the assistant made a change.
function claimsEffect(text: string) {
  const copy = text.normalize('NFKC').replace(/[\s*_]/gu, '')
  if (/^(?:如果|假如|假设|倘若|要是|若是|例如|比如|是否|一旦)|[?？]$/u.test(copy)) return false
  // An indirect question about the author's revisions is not a claim
  // that the assistant changed the manuscript.
  if (/^(?:我)?(?:还|也|挺)?想(?:听听|知道|看看).{0,30}被改成了什么样[。！!]?$/u.test(copy)) return false
  if (/完成了[^，。！？]{1,30}/u.test(copy) && !receiptSubjects.some(([pattern]) => pattern.test(copy)) && !/任务|操作|请求|修改|设置|更新|提交|生成|写入|保存/u.test(copy)) return false
  if (/^(?:他|她|它|他们|她们|那人|主人公|主角|故事里|小说中|文中|“|「|《)/u.test(copy)) return false
  if (/^(?:暂时|还|并|我)?(?:没有|没能|无法|未能|尚未|不能|还没)/u.test(copy)) return false
  if (/(?:已|刚|帮你|为您|给你).{0,24}(?:调[大高低小宽窄松紧亮暗]|放大|缩小|切换|增[大加]|减[少小]|加宽|放宽|放松|生效)|(?:调[大高低小宽窄松紧亮暗]|切换|生效|调节好)了/u.test(copy)) {
    return receiptSubjects.some(([pattern]) => pattern.test(copy))
  }
  return /(?:已经?|刚刚|刚才|成功|都给你|帮你).{0,15}(?:改成|改为|改回|更改|设为|换成|修改|更名|改好|调好|调整|撤销|恢复|准备好|设置|打开|关闭|执行|保存|添加|新建|创建|提交|交办|生成|派发|发送|发出|发布|完成|更新|记下|记住|删除|取消)|(?:改好|改完|改名|办好|设置好|搞定|完成|保存好|发好|弄好|成功|记住|改成|改为|提交|发出|更改|安排好)了|\b(?:done|completed|saved|updated|sent)\b/iu.test(copy)
}

// A comma or dash can separate a narrated verb from its subject. Only
// resolve that omission inside one sentence with a third-person antecedent.
// Never use this for a tool result, a request, or a change to a user setting.
function narratedEffect(parts: string[], clauses: string[], index: number) {
  const thirdPerson = /^(?:他|她|它|主人公|主角|故事里|小说中|文中)/u
  const clause = clauses[index]
  const explanation = !index && thirdPerson.test(clauses[1] ?? '') &&
    /^[\p{Script=Han}]{2,8}(?:因此|由此|就此|至此)完成了$/u.test(clause)
  if (!explanation && !clauses.slice(0, index).some(c => thirdPerson.test(c))) return false
  const memory = /^(?:但|却|也|反而|还|又|仍然|只)记住了[\p{Script=Han}]{2,}/u.test(clause)
  const passive = /^被改成了[\p{Script=Han}]{2,}/u.test(clause)
  const conclusion = index < clauses.length - 1 && /^[\p{Script=Han}]{2,8}(?:就|便|才)已经完成$/u.test(clause)
  // A character's quoted readiness describes a scene. Do not exclude
  // arbitrary quotes or accept an assertion made alongside the quotation.
  const aside = /^(?:才|就|会)?有[“「][^“”「」\n]*准备好了[”」]的[\p{Script=Han}]+[。.!！]?$/u.test(parts[index].trim())
  if (!memory && !passive && !conclusion && !aside && !explanation) return false
  const verb = memory ? '记住了' : passive ? '被改成了' : aside ? '准备好了' : explanation ? '完成了' : '已经完成'
  if (claimsEffect(clause.replace(verb, ''))) return false
  const sentence = clauses.join('，')
  if (/小墨|系统|任务|操作|请求|指令|代办|处理|修改|设置|更新|提交|生成|写入|保存|删除|发送|发布|取消|执行|付费|扣费|转账|上传|下载|导出|创建|应用|记忆|设定|偏好|称呼|昵称|标题|名字/u.test(sentence)) return false
  if (/(?:我|你|您)/u.test(aside ? clauses.filter((_, i) => i !== index).join('') : sentence)) return false
  const subject = memory ? sentence.replace(/(?:但|却|也|反而|还|又|仍然|只)记住了/gu, '') : sentence
  return !receiptSubjects.some(([pattern]) => pattern.test(subject))
}

// A table can define an expression from the author's own source.
// For the effect check only, obscure the cited label to the left of "=".
// The definition on the right and every neighbouring claim remain checked.
function quotedDefinition(part: string, quotes: string[]) {
  return part.replace(/(^|\|)[ \t]*(?:「([^」|\r\n]+)」|“([^”|\r\n]+)”|"([^"|\r\n]+)")(?=[ \t]*[=＝])/gu,
    (raw, prefix: string, a?: string, b?: string, c?: string) => {
      const label = (a ?? b ?? c ?? '').trim()
      return label.length > 1 && quotes.some(source => source.includes(label)) ? prefix : raw
    })
}

// Only inspect generated claims. These checks never authorize an action
// or choose a tool. A successful write is evidence only for its own subject.
const receiptSubjects: [RegExp, string[]][] = [
  [/重置卡|用卡/u, ['reset_card_preview']],
  [/公开(?:资料|昵称|头像)|账号(?:昵称|头像|名字)|个人简介/u, ['account_profile_update', 'account_avatar_preview']],
  [/(?:你|您|用户)的?(?:名字|昵称|显示名|姓名)|(?:你|您)在墨域中的?显示名/u, ['account_profile_update']],
  [/我的(?:名字|显示名)|我自己(?:的名字)?|伙伴名|助理昵称|小墨(?:的名字|改名)/u, ['assistant_profile_update']],
  [/形象|墨滴|小鱼/u, ['assistant_look_update']],
  [/对你的称呼|私人称呼/u, ['user_address_preference_update']],
  [/记住|记下/u, ['assistant_memory_save', 'user_address_preference_update', 'assistant_custom_instructions_update']],
  [/自定义说明|长期设定|(?:你的|您的)说明/u, ['assistant_custom_instructions_update', 'assistant_memory_save']],
  [/提醒|闹钟/u, ['reminder_create', 'reminder_reschedule', 'agreement_cancel']],
  [/字号|行距|字体|主题|全屏|撤销设置/u, ['device_settings_apply']],
  [/封面|插图|图片|图像|画图/u, ['image_prepare', 'cover_preview']],
  [/私信|评论|帖子|回复给/u, ['community_send_preview']],
  [/小说|作品|书名|章节|正文|会话|角色名|交办|创作任务/u, ['plan_read', 'plan_save', 'prose_read', 'prose_save', 'setting_read', 'setting_save', 'novel_import', 'novel_export', 'ink_studio', 'studio_delegate', 'novel_blank_create', 'novel_rename', 'novel_initialize']],
  [/长期记忆|记忆开关/u, ['assistant_memory_toggle', 'assistant_memory_save', 'assistant_memory_forget']],
]
const subjects: Record<string, string> = {
  device_settings_apply: '设备设置',
  assistant_profile_update: '伙伴名字和形象', assistant_look_update: '伙伴形象', user_address_preference_update: '私人称呼',
  assistant_memory_toggle: '小墨记忆开关', assistant_memory_save: '小墨记忆', assistant_memory_forget: '删除记忆',
  assistant_custom_instructions_update: '自定义说明',
  account_profile_update: '公开资料', account_avatar_preview: '头像预览', community_send_preview: '发送预览',
  ink_studio: '创作会话', ink_find: '作品与历史查询', account_usage_get: '创作额度查询',
  reset_card_preview: '重置卡使用预览', assistant_usage_get: '小墨额度查询', account_profile_get: '公开资料查询',
  studio_progress: '进度与归档查询', assistant_profile_get: '伙伴资料查询', ink_tools: '加载工具目录',
  reminder_create: '提醒', reminder_reschedule: '更改提醒', agreement_cancel: '取消约定', book_watch: '作品关注',
}
const states = { ok: '已生效', pending: '等待确认', unknown: '结果待核对', failed: '未完成' }

function pendingConfirmations(entry: RecordEntry, now: number) {
  const pending = new Set<string>()
  const card = entry.tools?.presentation?.component
  const actions = [...(entry.tools?.additional ?? []), ...(card?.kind === 'action' && entry.actionOffer ? [entry.actionOffer] : [])]
  for (const [index, step] of (entry.tools?.steps ?? []).entries()) {
    if (step.state !== 'pending') continue
    const name = step.name
    if (actions.some(action => action.traceIndex === index && action.deadline > now)) pending.add(name)
    else if (name === 'ink_studio' && entry.studioOffer && entry.studioOffer.deadline > now) pending.add(name)
    else if (name === 'reset_card_preview' && card?.kind === 'studio-limit' && card.next.includes('confirm-card') &&
        entry.offer?.requested && !entry.offer.usedBy && entry.offer.deadline > now) pending.add(name)
    else if (name === 'cover_preview' && card?.kind === 'books' && entry.choice?.books.length === 1 &&
        !entry.choice.used && entry.choice.deadline > now) pending.add(name)
    else if (name === 'novel_blank_create' && card?.kind === 'draftBook' && entry.confirmBookTitle &&
        now - Date.parse(entry.turn.at) <= 300000) pending.add(name)
    else if (card?.kind === 'global-memory' && name.startsWith('writing_memory_')) {
      const proposal = entry.globalMemory?.pending
      if (proposal?.id === card.id && proposal.at <= now && now - proposal.at < 300000) pending.add(name)
    } else {
      const offer = name === 'community_send_preview' && card?.kind === 'communitySend' ? entry.communitySendOffer :
        name === 'account_avatar_preview' && card?.kind === 'profileAvatar' ? entry.profileAvatarOffer :
        byName.get(name)?.group === '写作模型' && card?.kind === 'authorModel' ? entry.authorModelOffer :
        byName.get(name)?.group === '文笔技能' && card?.kind === 'craft' ? entry.craftOffer : undefined
      if (offer && offer.turnId === entry.turn.id && offer.deadline > now) pending.add(name)
    }
  }
  return pending
}

export function verifiedReply(entry: RecordEntry, text: string, identity?: InkProfile,
  address?: string, now = Date.now(), books?: number, facts?: ReplyFacts): InkReply {
  const profileFields = new Set<'name' | 'look'>()
  const results = new Map<string, keyof typeof states>()
  const steps = entry.tools?.steps ?? []
  const memory = facts?.memory
  const memoryWrites = steps.some(s => ['assistant_memory_toggle', 'assistant_memory_forget', 'assistant_memory_save'].includes(s.name))
  const withdrawn = memoryWrites && (!memory?.enabled || !!memory.removed.length || !!memory.superseded.length)
  const resume = liveResume(entry, now)
  const rescheduled = steps.some(s => s.name === 'reminder_reschedule')
  const attemptedWrite = steps.some(s => !s.readOnly)
  for (const [index, step] of steps.entries()) {
    if (step.name === assistantMessage.definition.function.name) continue
    const tool = byName.get(step.name)
    // A correction to one scalar field supersedes a prior failed value.
    // Multi-object commands retain distinct outcomes for every target.
    const key = step.name + ':' + (step.name === 'user_address_preference_update' ? 0 : step.target ?? 0)
    if (results.get(key) === 'unknown') continue
    if (step.state === 'ok' && !step.readOnly && (core.includes(step.name) || step.name.startsWith('assistant_memory_'))) {
      const personal = step.name === 'user_address_preference_update' || step.name.startsWith('assistant_memory_')
      if (personal && memory?.superseded.includes(index)) continue
      const live = personal ? facts?.live?.notes.includes(index) : facts?.live?.fields.some(item => item.index === index)
      if (step.commit !== 'ok' || !live || personal && !memory ||
          step.name === 'assistant_memory_forget' && !memory?.removed.includes(index) ||
          step.name === 'assistant_memory_save' && !memory?.enabled ||
          step.name === 'user_address_preference_update' && !address) {
        results.set(key, 'unknown')
        continue
      }
    }
    if (step.name === 'reminder_reschedule' && step.state === 'ok' && !facts?.reminder) {
      results.set(key, 'unknown')
      continue
    }
    if (step.state === 'ok') for (const field of step.profileFields ?? []) profileFields.add(field)
    if (tool?.kind === 'write' && !step.readOnly || step.state !== 'ok') results.set(key, step.state)
    else if (results.get(key) !== 'ok') results.delete(key)
  }
  const succeeded = new Set([...results].filter(([, state]) => state === 'ok').map(([id]) => id.split(':')[0]))
  const unresolvedTools = new Set([...results].filter(([, state]) => state !== 'ok').map(([id]) => id.split(':')[0]))
  const unresolved = unresolvedTools.size > 0
  const paired = succeeded.has('assistant_profile_update') && profileFields.has('name') &&
    succeeded.has('user_address_preference_update')
  const pending = pendingConfirmations(entry, now)
  const tracking = steps.some(step => step.name === 'studio_task_manage' && step.source === 'model' &&
    step.state === 'ok' && (step.commit === 'ok' || step.readOnly))
  const history = steps.filter(step => step.name === 'ink_find' && step.subject === 'memory')
  const historyFailed = history.some(step => results.has('ink_find:' + (step.target ?? 0)))
  const historyPartial = historyFailed && history.some(step => step.state === 'ok')
  const taskReads = facts?.taskReads ?? []
  const taskTargets = new Set(taskReads.map(({ index }) => steps[index].target))
  const hasTaskHistory = !!taskReads.length || entry.historyQuery !== undefined || !!entry.library?.taskHistory
  const taskPage = taskReads.some(r => r.page)
  const taskGap = taskReads.some(r => !r.page && (steps[r.index].state === 'ok' || results.has('ink_find:' + steps[r.index].target)))
  const pendingEmpty = taskReads.some(r => r.pendingEmpty)
  const taskLimit = !taskPage ? '创作任务历史 · 未核实' : taskGap ?
    '创作任务历史 · 仅部分记录已核实' : '创作任务历史 · 仅限所选范围'
  let correctedTaskHistory = false
  const privateProgress = entry.tools?.private && entry.tools.steps.some(step => step.name === 'studio_progress')
  const normalize = (value: string) => value.normalize('NFKC').replace(/[\s*「」“”『』_]/gu, '')
  // Match formatted look labels (including “小启 · Qivi”) with the same
  // whitespace handling as the clause. Nickname comparisons stay case-sensitive.
  const matchesLook = (look: InkLook, value: string) => inkLookNames(look)
    .some(label => normalize(label).toLowerCase() === value.toLowerCase())
  const sentences = text.split(/(?<=[。！？!?\n；;])/u)
  let incorrectCount = false
  let savedBody = false
  let correctedMemory = false
  let disputedRemoval = false
  let correctedReminder = false
  let correctedName = false
  const speechOnly = !attemptedWrite && !unresolved &&
    steps.every(step => step.name === assistantMessage.definition.function.name)
  const source = speechOnly && /[=＝]/u.test(text) ? entry.turn?.message : undefined
  const quotes = source
    ? maskAuthorQuotations(source).quoted.filter(q => q.closed && q.kind === 'quotation')
      .map(q => source.slice(q.contentStart, q.contentEnd)) : []
  const safe = sentences.filter((sentence, position) => {
    const copy = normalize(sentence)
    if (!copy) return true
    if (attemptedWrite && /\bcommit["']?[:=]["']?(?:ok|unknown|unchanged|superseded|failed)\b/iu.test(copy)) {
      if (memoryWrites) correctedMemory = true
      return false
    }
    // A spending proposal has not reached the writing queue. Reject only
    // unsupported delivery claims, never infer a request from model copy.
    if (pending.has('studio_delegate') && !entry.delivery &&
        /^(?:我|这项任务|任务)?(?:已经|已|刚刚|刚).{0,24}(?:交给|转交|派给|发给|交办|提交给)(?:了)?(?:妙笔|写作助手|创作助手)/u.test(copy)) return false
    if (resumeNotice(sentence, resume)) return true
    if (hasTaskHistory && exceedsTaskHistory(copy, pendingEmpty)) {
      correctedTaskHistory = true
      return false
    }
    if (resume && /(?:已|正在|开始).{0,8}(?:续写|继续执行|恢复执行|继续运行)|(?:没有|不存在|没找到).{0,6}(?:任务|检查点)|(?:正文|章节).{0,8}(?:未改|没改|没有修改)/u.test(copy)) return false
    if (rescheduled && /提醒|改期|改到|调到|调整到|改好了|\d{1,2}[:点]\d/u.test(copy)) {
      if (matchesReschedule(sentence, facts?.reminder, now)) return true
      correctedReminder = true
      return false
    }
    if (memoryWrites) {
      if (memoryStatus(sentence, facts, succeeded.has('assistant_memory_toggle'))) return true
      if (succeeded.has('assistant_memory_save') && !unresolved && matchesSave(sentence, facts?.saved)) {
        savedBody = true
        return true
      }
      const correction = /(?:替换|覆盖|更正|纠正|改正)/u.test(copy)
      if (correction && savedBody && facts?.saved?.replaced &&
          /^(?:之前|原来|先前|记错|记反|的|那条|旧|记录|记忆|已经|已|被|我|把)+(?:替换|覆盖|更正|纠正|改正)(?:掉|好)?了[。!！]?$/u.test(copy)) return true
      const unsupported = correction || /重开|开启|打开|启用|关闭|关掉|删除|删掉|忘记|移除|清空|记住|记下|保存|改好|写入|生效|commit|记忆/iu.test(copy)
      if (unsupported || withdrawn && !(books !== undefined && /^(?:你|的|全库|共有|一共|目前|有)*\d+(?:本|部)(?:书|作品|小说)[。!！]?$/u.test(copy))) {
        correctedMemory = true
        if (/删|清空|移除|忘记/u.test(copy)) disputedRemoval = true
        return false
      }
    }
    if (!memoryWrites && /(?:已|刚|成功).{0,12}(?:开启|打开|关掉|关闭|删除|清空|重开|保存).{0,6}(?:小墨|长期)?记忆/u.test(copy)) return false
    if (books !== undefined && /全库|共有|一共|作品总数|^\d+本作品/u.test(copy) &&
        [...copy.matchAll(/(\d+)(?:本|部)(?:书|作品|小说|(?=[。!！]?$))/gu)].some(match => Number(match[1]) !== books)) {
      incorrectCount = true
      return false
    }
    // In a mixed identity receipt, a pronoun cannot prove which of the
    // two committed values is assigned to whom. Keep independent prose.
    if (paired && /(?:这么|这样|同样|这个名字|一样).{0,4}(?:叫你|称呼你)|(?:叫你|称呼你).{0,4}(?:这个名字|一样)/u.test(copy)) return false
    // Validate only claims about this response's UI and private results.
    // A question requesting clarification is not itself a confirmation card.
    const confirmation = /(?:点(?:击)?|按(?:下)?|勾选)(?:下方|这里|按钮|卡片|一下)?确认|(?:你|您)?确认(?:一下|后|了)?(?:就|才|即可|便).{0,6}(?:生效|修改|改名|提交)|(?:发起|给你发|弹出)改名预览|确认卡|卡上有|已发.{0,5}预览/u.test(copy)
    if (entry.tools?.steps.length && confirmation && !/^(?:他|她|文中|小说中|“|「|《)/u.test(sentence.trim()) &&
        (!pending.size || receiptSubjects.some(([pattern, names]) => pattern.test(copy) && !names.some(n => pending.has(n))))) return false
    if (historyFailed && /(?:翻了|查了|搜了|查过|历史|记录|对话).{0,25}(?:没有|没找到|没查到|没搜到|为空)|(?:没有|没找到|没查到).{0,10}(?:对话|历史|记录)|(?:我就|我会)直接(?:动手|执行|修改)|(?:都|全部|所有|全).{0,10}(?:搜|查|翻|检索|看)(?:过|完|了)|(?:搜|查|翻|检索|看)完|从未|从没|没写过|没有记录/u.test(copy)) return false
    if (privateProgress && /(?:清单|列表|进度|任务).{0,8}(?:为空|是空的|没有记录|一条也没有)|(?:需要|先过|通过|等待).{0,6}隐私确认/u.test(copy)) return false
    if (/^(?:如果|假如|假设|倘若|要是|若是|例如|比如|是否|一旦|“|「|《)|[?？]$/u.test(sentence.trim())) return true
    if (tracking && /^(?:我|已经|已|帮你|为你|开始|设置|了)*(?:跟踪|任务完成提醒|完成通知)(?:这个任务|该任务|这项任务|了|啦|哦)*[。!！]?$/u.test(copy)) return true
    if (/我(?:将|会|要)(?:继续|重新)(?:搜索|查找|查询|尝试|生成|执行|处理|接手)|我正在(?:帮你|为您)?(?:查找|搜索|生成|执行|处理)/u.test(copy) &&
        !entry.tools?.presentation?.component && !entry.delivery) return false
    if (/(?:你|您)(?:私下)?(?:称呼我|叫我)(?:为|作)?/u.test(copy) && succeeded.has('user_address_preference_update') &&
        (!identity || !copy.includes(normalize(identity.name))) && !/(?:称呼我|叫我)小墨/u.test(copy)) return false
    if (/(?:作为|是)(?:你的|您的|用户的)?私人称呼|(?:以后|今后|将|会)(?:直接)?(?:叫你|称呼你)/u.test(copy) &&
        !succeeded.has('user_address_preference_update') && succeeded.has('assistant_profile_update')) return false
    const parts = sentence.split(/[,，]|(?<=了)[:：]|[—–]{1,2}/u)
    const clauses = parts.map(normalize)
    const assignments = parts.map(part => assignment(part, identity?.name, address, facts?.beforeName))
    for (const [index, clause] of clauses.entries()) {
      const field = assignments[index]
      // A first-person narrator can introduce themselves inside a story.
      // Only exempt the bare name in an embedded locative introduction.
      // Every other clause, including any claim of a change, is still checked.
      const narrator = index === 0 && !attemptedWrite && !unresolved && sentences.length > 1 &&
        (position === 0 || sentences[position - 1].endsWith('\n')) &&
        /^我叫[\p{Script=Han}·]{2,12}[，,]在[\p{Script=Han}]{3,28}[。！]/u.test(sentence.trim()) &&
        !/小墨|墨域|助手|助理|用户|昵称|名字|名称|改名|设置|称呼|你|您|现在叫|以后叫|机器人|模型|AI/iu.test(sentence)
      if (!narrator && conflictsWithName(parts[index], identity?.name)) {
        correctedName = true
        return false
      }
      if (field === false && (succeeded.size || unresolved)) return false
      if (field && succeeded.has(field) && !unresolvedTools.has(field)) continue
      if (field && (claimsEffect(clause) || field === 'assistant_profile_update' && /改成|改为|改回|换成|更名为/u.test(clause))) return false
      if (succeeded.has('assistant_profile_update') && /(?:我|我的(?:名字|显示名)).{0,6}(?:没有|没能|未能|无法|还没|不能)(?:改|换)|(?:改名|修改名字)(?:失败|未成功)/u.test(clause)) return false
      const addressClaim = /^(?:我|以后|从此|今后|就|会|私下|直接)*(?:叫你|称呼你)(?:为)?([^。！？!；;]+?)(?:了|啦|哦|呀|呢)?[。！？!；;]*$/u.exec(clause)
      if (addressClaim && (succeeded.size || unresolved) &&
          (!succeeded.has('user_address_preference_update') || !address || addressClaim[1] !== normalize(address))) return false
      // Verify short appearance receipts only against a live appearance write.
      // A matching nickname or another successful tool is insufficient.
      const lookReceipt = /^(?:我|我的形象|形象)?(?:已经?|刚刚)?(?:切换[为成到]|换[为成上]|穿上)了?(.+?)(?:的形象)?(?:啦|了|哦|呀|呢)?[。!！；;]*$/u.exec(clause)?.[1]
      const reportedLook = lookReceipt && inkLookIds.find(id => matchesLook(id, lookReceipt))
      if (reportedLook) {
        if (!profileFields.has('look') || !succeeded.has('assistant_look_update') ||
            unresolvedTools.has('assistant_look_update') || identity?.look !== reportedLook) return false
        continue
      }
      if (!claimsEffect(clause)) continue
      if (quotes.length && !claimsEffect(normalize(quotedDefinition(parts[index], quotes)))) continue
      if (speechOnly && narratedEffect(parts, clauses, index)) continue
      // An elliptical acknowledgement may refer to its adjacent assertion.
      // Bind the entire pair to one committed field, never a substring or a
      // generic success elsewhere in the turn.
      if (!unresolved && succeeded.size && /^(?:我|这)?(两件事|两项|都)?(?:都|已|已经)?(?:改好|改完|设置好|办好|弄好)了[。！？!；;]*$/u.test(clause)) {
        const plural = /两|都/u.test(clause)
        const adjacent = [assignments.slice(index + 1, index + 1 + succeeded.size),
          assignments.slice(Math.max(0, index - succeeded.size), index)]
        if (succeeded.size === (plural ? 2 : 1) && adjacent.some(group => new Set(group).size === succeeded.size &&
            group.every(name => name && succeeded.has(name)))) continue
      }
      const matches = receiptSubjects.filter(([pattern]) => pattern.test(clause))
      if (!succeeded.size || matches.some(([, names]) => !names.some(name => succeeded.has(name)))) return false
      if (matches.some(([, names]) => names.some(name => unresolvedTools.has(name)))) return false
      if (matches.some(([, names]) => names.includes('assistant_profile_update') || names.includes('assistant_look_update'))) {
        const name = /名字|昵称|改名|伙伴名/u.test(clause)
        const look = /形象|墨滴|小鱼/u.test(clause)
        if (name && !profileFields.has('name') || look && !profileFields.has('look')) return false
        const value = /(?:改成|改为|换成|更名为)(?:了)?([^。！？!；;]+?)(?:了|啦|哦|呀|呢)?[。！？!；;]*$/u.exec(clause)?.[1]
        if (value && name && (!identity || value !== normalize(identity.name))) return false
        if (value && look && (!identity || !matchesLook(identity.look, value))) return false
      }
      if (!matches.length) {
        // A short acknowledgement can refer to verified saved work without
        // repeating the book, chapter number or a particular success phrase.
        if (!unresolved && (entry.contentSaved || entry.planSaved) &&
            [...succeeded].some(name => contentWrites.has(name)) &&
            [...succeeded].every(name => contentWrites.has(name) || name === 'novel_blank_create')) continue
        const value = /^(?:我|已|已经|刚刚)*(?:改成|改为|改回|换成|更名为)(?:了)?([^。！？!；;]+?)(?:了|啦|哦|呀|呢)?[。！？!；;]*$/u.exec(clause)?.[1]
        const committedName = profileFields.has('name') && succeeded.has('assistant_profile_update') && identity?.name && value === normalize(identity.name)
        const committedLook = profileFields.has('look') && succeeded.has('assistant_look_update') && identity && value && matchesLook(identity.look, value)
        if (unresolved || !committedName && !committedLook) return false
      }
    }
    return true
  })
  if (safe.length === sentences.length) return { text }
  const identityLines = paired && address && identity && !unresolved ? confirmedIdentity(identity.name, address) : []
  const reported = new Set<string>(safe.flatMap(sentence => sentence.split(/[,，]|(?<=了)[:：]|[—–]{1,2}/u)
    .map(part => assignment(part, identity?.name, address, facts?.beforeName)).flatMap(field => field ? [field] : [])))
  const lines = [...results].flatMap(([key, state]) => {
    const [name, target] = key.split(':')
    if (state === 'ok' && reported.has(name) && !paired) return []
    if (name === 'assistant_memory_toggle' && correctedMemory && memory && state !== 'unknown') {
      if (safe.some(s => memoryStatus(s, facts, succeeded.has(name)) && /关闭|关掉|开启|打开|启用/u.test(s))) return []
      return [memory.enabled ? '小墨记忆 · 已开启' : '小墨记忆 · 已关闭']
    }
    if (name === 'assistant_memory_forget' && state === 'ok') {
      if (safe.some(s => memoryStatus(s, facts, succeeded.has('assistant_memory_toggle')) && /删|移除|忘记/u.test(s))) return []
      return memory?.removed.length ? ['记忆 · 已删除 ' + memory.removed.length + ' 条'] : ['删除记忆 · 结果待核对']
    }
    if (name === 'assistant_memory_save' && state === 'ok' && facts?.saved && !unresolved) {
      return savedBody ? [] : [facts.saved.replaced ? '记忆 · 已更正' : '记忆 · 已新增']
    }
    if (name === 'reminder_reschedule' && state === 'ok' && correctedReminder && facts?.reminder) {
      return ['提醒 · 已改期']
    }
    if (identityLines.length && (name === 'assistant_profile_update' || name === 'user_address_preference_update')) return []
    const fields = name === 'assistant_profile_update' && state === 'ok' ? profileFields : undefined
    const label = fields?.size === 1 && fields.has('look') ? '伙伴形象' :
      name === 'assistant_profile_update' && state !== 'ok' ? '伙伴名字' : subjects[name] ?? byName.get(name)?.group
    const source = steps.find(s => s.name === name && s.state === state && (s.target ?? 0) === Number(target))
    if (name === 'ink_find' && historyFailed && source?.subject === 'memory' && state === 'failed') {
      return [historyPartial ? '历史对话 · 仅部分记录已核实' : '历史对话 · 未核实']
    }
    if (state === 'failed' && (name === 'ink_find' || name === 'ink_studio')) {
      if (name === 'ink_find' && taskTargets.has(Number(target)) && source?.error !== 'denied') return [taskLimit]
      return [source?.error === 'denied' ? '资料查询 · 未获准' : '资料查询 · 未完成']
    }
    // Keep a private card's own explanation. It is not proof of approval.
    if (!label || state === 'pending' && (pending.has(name) || entry.tools?.presentation?.component?.kind === 'target' ||
        entry.tools?.private && entry.tools.presentation?.text)) return []
    if (state === 'pending') return [label + ' · 暂无有效确认']
    if (name === 'user_address_preference_update' && state === 'ok') {
      if (!address) return ['私人称呼 · 未核实']
      if (!unresolved && results.size === 1) return confirmedIdentity(undefined, address)
    }
    if (name === 'assistant_profile_update' && fields?.has('name') && identity && results.size === 1) return confirmedIdentity(identity.name)
    if (name === 'assistant_look_update' && state === 'ok' && identity && results.size === 1) return ['伙伴形象 · ' + inkLookLabel(identity.look)]
    const scoped = [...results.keys()].filter(id => id.startsWith(name + ':')).length > 1
    const detail = fields?.size === 1 && fields.has('name') ? '（仅名字）' + (identity?.name ?? '') : ''
    return [label + (scoped && !fields ? ' ' + target : '') + ' · ' + states[state] + detail]
  })
  if (correctedTaskHistory) lines.push(taskLimit)
  if (correctedName && identity && !reported.has('assistant_profile_update') && !succeeded.has('assistant_profile_update') &&
      !unresolvedTools.has('assistant_profile_update')) lines.push(...confirmedIdentity(identity.name))
  if (correctedMemory && memory && ![...results.keys()].some(k => k.startsWith('assistant_memory_toggle:')) &&
      (withdrawn || steps.some(s => s.name === 'assistant_memory_toggle'))) {
    lines.push(memory.enabled ? '小墨记忆 · 已开启' : '小墨记忆 · 已关闭')
  }
  if (disputedRemoval && !memory?.removed.length && !steps.some(s => s.name === 'assistant_memory_forget')) {
    lines.push('删除记忆 · 无回执')
  }
  const prose = safe.join('').trim()
  const statusText = [...identityLines, incorrectCount && '全库作品 ' + books + ' 本',
    ...new Set(lines)].filter(Boolean).join('\n')
  if (prose) return { text: prose, ...(statusText && { statusText }) }
  if (statusText) return { text: statusText, status: true }
  return entry.tools?.presentation?.component || entry.tools?.presentation?.text ? { text: '' } : { text: '操作结果 · 无成功回执', status: true }
}

export function verifiedResponse(...args: Parameters<typeof verifiedReply>) {
  const reply = verifiedReply(...args)
  return [reply.text, reply.statusText].filter(Boolean).join('\n')
}

// A tool's visible receipt belongs to its effect. Do not present it as
// words chosen by the model, including when the model also sent prose.
function withReceipt(generated: InkReply, effects: InkReply): InkReply {
  const combined = combine(generated, effects)
  // Keep the ledger intact for reconciliation. Only the tool's explicit
  // confirmation copy may accompany its interactive card in the transcript.
  if (effects.component && (generated.status || generated.statusText)) {
    combined.cardTermsLength = [effects.statusText, effects.text].filter(Boolean).join('\n\n').length
  }
  const statusText = [generated.statusText, generated.status && generated.text, effects.statusText, effects.text]
    .filter(Boolean).join('\n\n')
  if (!statusText) return combined
  if (generated.text && !generated.status) {
    delete combined.status
    return { ...combined, text: generated.text, statusText }
  }
  delete combined.statusText
  return { ...combined, text: statusText, status: true }
}

export function presentTools(entry: RecordEntry, generated: InkReply, transportFailure = false): InkReply {
  const effects = entry.tools?.presentation
  // A sealed offer carries only the server's receipt. Never merge prose,
  // suggestions or reactions from the model that wrote the letter.
  if (entry.actionOffer?.action.kind === 'letter') return effects ? withReceipt({ text: '' }, effects) : { text: '', delivery: 'unanswered' }
  if (!effects) return generated
  if (transportFailure) return { ...generated,
    ...(effects.memoryChanged && { memoryChanged: true }),
    ...(effects.links?.some(link => link.kind === 'plan' || link.kind === 'chapter' || link.kind === 'memory') &&
      { links: effects.links.filter(link => link.kind === 'plan' || link.kind === 'chapter' || link.kind === 'memory') }),
    ...(!entry.tools?.private && effects.component?.kind === 'action' && entry.actionOffer && { component: effects.component }),
  }
  if (generated.delivery && (effects.text || effects.component || effects.links?.length)) return withReceipt({ text: '' }, effects)
  const narration = entry.tools?.bookNarration
  // Only committed direct book metadata receipts are supplemental. Preserve
  // actual effects and every other notice, not an inferred match between words
  // in the assistant response and the canonical receipt.
  if (generated.text.trim() && narration && narration.complete === effects.text && effects.bookEffects?.length &&
      !entry.tools?.steps.some(step => step.state !== 'ok')) {
    const links = effects.links?.map(link => {
      const book = link.kind === 'book' && effects.bookEffects?.find(effect => effect.novelId === link.novelId && effect.title === link.title)
      return book && book.genre ? { ...link, label: (link.label ?? '打开《' + book.title + '》') + ' · ' + book.genre } : link
    })
    return withReceipt(generated, { ...effects, text: narration.required, links })
  }
  return withReceipt(generated, effects)
}

function operationKey(name: string, args: unknown) {
  const key = JSON.stringify([name, args], (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v)
  return name === letterName ? createHash('sha256').update(key).digest('hex') : key
}

const invalid = (error: string): ToolResult => ({ status: 'failed', data: { error } })
async function run(ctx: ToolContext, call: ToolCall, allowed: Set<string>, permitted: boolean, more?: string[]): Promise<ToolResult & { reused?: true }> {
  const { name, arguments: args } = call.function
  const { tx, studio, owner, entry, now, runtime } = ctx
  if (!allowed.has(name)) return invalid('tool_not_loaded')
  if (containsCredential(args)) return invalid('private_arguments')
  if (!permitted) return invalid('private_scope')
  let raw: unknown
  try { raw = JSON.parse(args) } catch { return invalid('invalid_json') }
  if (name === assistantMessage.definition.function.name) {
    if (!ctx.receiptRequest || !runtime || runtime.privateOnly || !entry.chatBubbles || entry.hidden ||
        tx.account.latestAuthorTurn && tx.account.latestAuthorTurn !== entry.turn.id ||
        entry.phase !== 'pending' || entry.epoch !== tx.account.epoch || entry.version !== tx.account.version ||
        disclosureScope(runtime.action.text) !== 'normal' && !(runtime.isolatedText && entry.noArchive)) return invalid('receipt_required')
    const input = assistantMessage.normalize(raw) as { text: string; replyToTurnId?: string; quickReplies?: string[] } | undefined
    if (!input || input.quickReplies?.some(containsCredential)) return invalid('invalid_arguments')
    let quoted: RecordEntry | undefined
    if (input.replyToTurnId) {
      const id = input.replyToTurnId
      if (!runtime.quoteTargets?.includes(id)) return invalid('quote_not_available')
      const source = await sourceFor(tx, studio, owner, { turnId: id, side: 'user' })
      if (!source?.row.turn.message || source.row.scope !== entry.scope || privateReceipt(source.row) || source.row.noArchive ||
          source.row.accountContext || source.row.communityPrivate ||
          (id !== entry.turn.id && !recallable(tx.account, source.row, entry.scope))) return invalid('quote_not_available')
      quoted = source.row
    }
    const projection = runtime.projection?.owner === owner && runtime.projection.turn === entry.turn.id &&
      runtime.projection.epoch === entry.epoch && runtime.projection.version === tx.account.version ? runtime.projection : undefined
    const facts = finalFacts(entry, tx.account, now, projection)
    const address = runtime.addressProof
    const verifiedAddress = facts.memory?.enabled && address?.owner === owner && address.turn === entry.turn.id &&
      address.epoch === entry.epoch && address.version === tx.account.version &&
      address.ticket === tx.account.syncReceipt?.memory && facts.live?.notes.includes(address.index) ? address.value : undefined
    // The model, never punctuation or a timer, supplies each complete
    // message. Check every part before journaling any of this one action.
    const texts: string[] = []
    for (const rawText of [input.text, ...(more ?? [])]) {
      if (containsCredential(rawText)) return invalid('invalid_arguments')
      // A misplaced heading must not become speech or name a task from
      // its arguments. The remaining body still passes every fact check.
      const candidate = inkPresentation(dialogueCopy(normalizeAgentFinalText(rawText))).text
      if (!candidate.trim()) return invalid('invalid_arguments')
      const verified = verifiedResponse(entry, candidate, tx.account.profile ?? undefined, verifiedAddress, now, projection?.books, facts)
      if (verified !== candidate || publicModelAnswer(runtime.action.text, candidate, tx.account.profile?.name,
          ctx.prior?.turn.message?.slice(-200)) !== candidate) return invalid('unverified_message')
      texts.push(safeModelEmojiText(candidate))
    }
    // Each visible choice is just future user-authored chat text, not an
    // operation grant. Apply the same private-content boundary as the message.
    const choices = input.quickReplies
    if (choices?.some(label => publicModelAnswer(runtime.action.text, label, tx.account.profile?.name,
        ctx.prior?.turn.message?.slice(-200)) !== label ||
        verifiedResponse(entry, label, tx.account.profile ?? undefined, verifiedAddress, now, projection?.books, facts) !== label)) {
      return invalid('unverified_message')
    }
    const visibleChoices = choices && [...new Set(choices.map(safeModelEmojiText))].filter(label => label.length <= 80)
    const ids = new Set<string>()
    for (const [index, text] of texts.entries()) {
      // Preserve the original call key for legacy messages. Extra parts
      // have stable sub-keys within this one receipt, never new purchases.
      const key = index ? JSON.stringify([call.id, index]) : call.id
      ids.add(await sendConversationalMessage(tx, entry, ctx.receiptRequest, key, {
        text, ...(hasInkEmojiAsset(text) && { sticker: true }), ...(visibleChoices?.length && { quickReplies: visibleChoices }),
      }, now, quoted))
    }
    const [messageId, ...additionalIds] = ids
    return { data: { delivered: true, messageId, ...(additionalIds.length && { additionalIds }) } }
  }
  if (name === 'ink_find') {
    if (raw && typeof raw === 'object' && 'area' in raw && raw.area === 'history' &&
        (stillClosed(ctx) || entry.tools?.steps.some(step => step.state === 'unknown'))) {
      return { status: 'failed', data: { error: 'access_denied', 提示: '本轮不能检索对话内容，不能推断有无记录。' } }
    }
    const previous = entry.actionOffer
    const data = await read(tx, studio, owner, entry, call, ctx, validReview(ctx)?.direct)
    const pending = entry.actionOffer
    if (pending && pending !== previous && pending.action.kind === 'historyDocument') {
      if (previous || entry.studioOffer || entry.tools?.presentation?.component) {
        ;(entry.tools!.additional ??= []).push(pending)
        entry.actionOffer = previous
        return { data, status: 'pending' }
      }
      return { data, status: 'pending', reply: { text: '', component: {
        kind: 'action', label: pending.label, detail: pending.detail,
      } } }
    }
    return { data, status: data && typeof data === 'object' && '提示' in data ? 'failed' : 'ok' }
  }
  if (name === 'ink_studio') {
    if (entry.tools?.presentation?.component) return invalid('pending_confirmation')
    // studioConfirm carries only the offer ID. It cannot bind local files.
    if (ctx.action.localOriginals && raw && typeof raw === 'object' && 'action' in raw && raw.action === 'prepare') {
      return { status: 'failed', data: { error: 'incompatible_context', executed: false,
        提示: '导入本机原件用 novel_import。prepare 仅交办文字。只有明确要求转交原件才用 studio_delegate，由本人确认上传。' } }
    }
    const data = await studioLookup(studio, owner, entry, raw, tx.account.profile!.name, now)
    return { data, status: '提示' in data ? 'failed' : '状态' in data ? 'pending' : 'ok' }
  }
  const tool = name === 'ink_tools' ? catalog : byName.get(name)
  if (!tool || !runtime) return invalid('tool_unavailable')
  // A single journal entry owns one preview and one snapshot per private
  // family. Replacing a snapshot would orphan its original access checks.
  // Usage projections are independently authorized and only append links
  // and read guards. They never overwrite a card or a snapshot.
  if (runtime.protectedFamilies?.has(tool.group) && name !== 'account_usage_get' ||
      (entry.studioOffer || entry.tools?.presentation?.component) && personalTools.includes(tool) &&
        !['账号资料', '账号用量', '创作偏好'].includes(tool.group)) {
    return { status: 'failed', data: { error: 'protected_receipt_pending', executed: false,
      reason: '本条消息需保留原回执或确认卡，不能覆盖。新查询请另发消息。不是权限变化或清单为空，不要要求额外隐私确认。' } }
  }
  if (tool.group === '伙伴记忆' || name === 'user_address_preference_update') {
    if (entry.tools?.steps.some(step => step.state === 'unknown')) return invalid('reconcile_original_first')
    if (entry.epoch !== tx.account.epoch || entry.version !== tx.account.version || runtime.version !== tx.account.version) return invalid('version_changed')
    if (stillClosed(ctx) && !['assistant_memory_forget', 'assistant_memory_toggle'].includes(name)) return closedResult(ctx)
  }
  if (tool.kind === 'read') {
    const result = await tool.run(ctx, raw)
    if (name === 'assistant_agreements' && !result.status && result.data && typeof result.data === 'object' &&
        'items' in result.data && Array.isArray(result.data.items)) {
      entry.agreementOrder = agreementOrder(result.data.items, tx.account.agreements)
      entry.agreementZone = ianaZone(ctx.action.zone)
    }
    return result
  }
  if (entry.tools?.steps.some(step => step.state === 'unknown')) return invalid('reconcile_original_first')
  const additional = !!(entry.studioOffer || entry.tools?.presentation?.component)
  const independent = ['account_profile_update', 'studio_delegate', 'web_search', 'image_prepare', 'novel_initialize', 'studio_task_manage', 'studio_withdraw'].includes(name)
  if (additional && !independent && (tool.kind === 'confirm' || name === 'novel_blank_create')) return invalid('pending_confirmation')
  if (tx.account.version !== runtime.version) return invalid('version_changed')
  const writes = runtime.writes ??= new Map()
  const normalized = tool.normalize(raw)
  if (normalized === undefined) return tool.run(ctx, raw)
  const key = operationKey(name, normalized)
  const latest = runtime.latestWrite ??= new Map()
  // Read the switch under the current account lock, even for an identical
  // argument. Cached writes must never reopen a withdrawn grant.
  const cached = name === 'assistant_memory_toggle' ? undefined : writes.get(key)
  if (cached) {
    const { result, version } = cached
    if (name === 'assistant_memory_forget' && version === tx.account.version && !result.status) {
      return { data: { removed: false, alreadyRemoved: true }, reused: true, unchanged: true }
    }
    if (version === tx.account.version && latest.get(tool.group) === key || result.status === 'pending' || result.status === 'unknown') {
      return { ...result, reply: undefined, reused: true }
    }
    // Only a local, validated scalar assignment can be safely reapplied.
    // Never replay an expired receipt for an external or non-idempotent write.
    if (name !== 'assistant_profile_update' && name !== 'user_address_preference_update') return invalid('receipt_version_changed')
  }
  const direct = changesData(name, normalized)
  const approved = direct ? await authorizedOperation(ctx, tool, normalized, raw, validReview(ctx)?.direct) : undefined
  if (direct && !approved) {
    return { status: 'failed', data: { error: 'access_denied', executed: false,
      reason: '没有核实当前本人要求的操作、对象或参数，未执行。保留用户的限制，缺少必要信息时只询问缺项。' } }
  }
  const previous = entry.actionOffer
  const timing = approved?.grant.decision.basis
  const executed = await tool.run(timing ? { ...ctx, timing } : ctx, approved ? approved.input : raw)
  if (approved && (!executed.status || executed.status === 'ok')) approved.grant.state = 'succeeded'
  if (additional && entry.actionOffer && entry.actionOffer !== previous) {
    ;(entry.tools!.additional ??= []).push(entry.actionOffer)
    entry.actionOffer = previous
    delete executed.reply
  } else if (additional && executed.reply?.component) {
    ;(entry.tools!.cards ??= []).push(executed.reply)
    delete executed.reply
  }
  if (!executed.unchanged && executed.status !== 'failed') {
    // A service-owned setting may change without bumping the companion's
    // version. Its earlier successful receipt is no longer current.
    if (!executed.status || executed.status === 'ok') latest.set(tool.group, key)
    writes.set(key, { result: executed, version: tx.account.version })
    entry.tools!.committed = true
    runtime.version = entry.version = tx.account.version
  }
  return executed
}

function workFor(name: string, raw: string, state: string): RecordEntry['work'] {
  if (state === 'failed' || state === 'unknown' || state === 'pending') return 'confirming'
  if (name === 'ink_tools') return
  if (name === 'ink_find') {
    const area = JSON.parse(raw)?.area
    if (area === 'books') return 'books'
    if (area === 'chapters') return 'reading'
    if (area === 'history') return 'recalling'
    if (area === 'task_history' || area === 'sessions') return 'tasks'
    return 'information'
  }
  if (name === 'chapter_read') return 'reading'
  if (name === 'assistant_tasks' || name === 'studio_progress' || name === 'studio_task_status' || name === 'studio_task_manage') return 'tasks'
  if (name === 'workspace_context' || name === 'account_books_count') return 'books'
  if (name === 'assistant_memory_find') return 'recalling'
  const tool = byName.get(name)
  if (tool?.kind === 'write') return 'confirming'
  if (tool?.source === 'personal' || tool?.group === '设备设置') return 'preferences'
  return 'information'
}

// A withdrawn book reference cannot justify a workspace operation or
// re-export an earlier lookup through the provider's call/result pairs.
// Discovery and independently checked current identity fields need no book.
function independentOfDiscussion(call: ToolCall, text: string) {
  if (knownDiscovery(call)) return true
  const { name, arguments: raw } = call.function
  if (!core.includes(name)) return false
  let args: unknown
  try { args = byName.get(name)?.normalize(JSON.parse(raw)) } catch { return false }
  if (!args || typeof args !== 'object') return false
  return !('name' in args) || typeof args.name === 'string' &&
    (name === 'assistant_profile_update' && args.name === '小墨' || suppliedText(text, args.name))
}

type ToolBase = Omit<ToolContext, 'action' | 'prior' | 'runtime' | 'upload'>

// A choice or clarification hands the conversation back to the author.
// Quoted dialogue and rhetorical questions need no special text parsing.
function replyQuestion(calls: ToolCall[]) {
  return calls.find(call => {
    if (call.function.name !== assistantMessage.definition.function.name) return false
    try {
      const args = assistantMessage.normalize(JSON.parse(call.function.arguments))
      return !!args && typeof args === 'object' &&
        ('waitForReply' in args && args.waitForReply === true || 'quickReplies' in args && Array.isArray(args.quickReplies))
    } catch { return false } // Invalid JSON still gets the normal failed receipt.
  })
}

// Only an independent prefix can speak before the rest of a receipt.
// Never peel a message out of a sealed letter (even a malformed one),
// an identity review, a private projection or a batch with ambiguous IDs.
function independentBatch(draft: Draft, calls: ToolCall[]) {
  const runtime = draft.runtime
  const name = assistantMessage.definition.function.name
  if (!runtime?.action.text || runtime.review || runtime.privateOnly || runtime.discussionWithdrawn ||
      calls.length > 8 || !calls.some(c => c.function.name !== name) || replyQuestion(calls) ||
      draft.messages.filter(m => m.tool_calls?.length).length >= (runtime.contentFollowUp ? 16 : 8) || disclosureScope(runtime.action.text) !== 'normal') return false
  const allowed = new Set(draft.tools?.map(t => t.function.name))
  const ids = new Set(draft.messages.flatMap(m => m.tool_calls?.map(c => c.id) ?? []))
  for (const call of calls) {
    if (!allowed.has(call.function.name) || call.function.name === letterName ||
        containsCredential(call.function.arguments) || ids.has(call.id)) return false
    ids.add(call.id)
  }
  return true
}

export function hasLeadingMessage(draft: Draft, calls: ToolCall[]) {
  return calls[0]?.function.name === assistantMessage.definition.function.name && independentBatch(draft, calls)
}

// Show only the first independently checkable read. A later call may depend
// on earlier results, an approval, a restricted projection or a review.
const stageableReads = new Set(['account_books_count', 'chapter_read', 'assistant_tasks', 'assistant_memory_find', 'ink_find'])

function startingRead(calls: ToolCall[]) {
  const reads = calls.filter(c => c.function.name !== assistantMessage.definition.function.name)
  return reads.length === 1 && stageableReads.has(reads[0].function.name) ? reads[0] : undefined
}

// Stage only unambiguous reads. Execution still revalidates the live rights,
// target and arguments after this transaction, including on reconnect.
async function admittedRead(ctx: ToolContext, call: ToolCall) {
  const { studio, owner, action, entry } = ctx
  const { name, arguments: raw } = call.function
  if (entry.tools?.steps.some(s => s.state === 'unknown')) return
  let args
  try { args = JSON.parse(raw || '{}') } catch { return }
  let required: string[] = []
  if (name === 'ink_find') {
    if (!replayableSearch(call) || args.area === 'task_history' || args.choice || args.view || args.item) return
    if (args.area === 'history') {
      if (stillClosed(ctx) || args.book || args.session || args.current || args.titleOnly || !(args.keyword?.length >= 2)) return
    } else {
      const query = queryFor(args, undefined, action)
      if (!query || query.novelId && !await studio.hasBook(owner, query.novelId)) return
      required = queryReadTools(query)
    }
  } else {
    const tool = byName.get(name)
    if (tool?.kind !== 'read' || !tool.normalize(args)) return
    if (name === 'account_books_count') required = ['account_novels']
    if (name === 'assistant_memory_find' && (stillClosed(ctx) || args.book)) return
    if (name === 'chapter_read') {
      if (withoutWorkspace(action.text) || args.selection || args.book && args.current ||
          args.current && (!action.novelId || !await studio.hasBook(owner, action.novelId))) return
      required = [args.titleOnly || metadataOnly(action.text) ? 'chapter_list_summaries' : 'chapter_read']
      if (!args.current) required.push('account_novels')
    }
  }
  if (required.length && !await studio.accountAllowed(owner, required)) return
  return workFor(name, raw, 'ok')
}

type ForegroundStage = 'message' | 'read'

// A reply based solely on the current conversation does not depend on
// permission to do a subsequent lookup. Commit it before even admitting
// that read. The real tool still checks permission again on execution.
export function foregroundStages(draft: Draft, calls: ToolCall[]): ForegroundStage[] {
  if (!independentBatch(draft, calls)) return []
  const stages: ForegroundStage[] = []
  if (calls[0]?.function.name === assistantMessage.definition.function.name) stages.push('message')
  if (startingRead(calls)) stages.push('read')
  return stages
}

// Each stage revalidates its own live context and the entire batch.
// No sibling tool runs here. The ordinary journal still records each call
// under the same receipt and recovers an already delivered message by ID.
export async function publishForeground(stage: ForegroundStage, base: ToolBase, draft: Draft, calls: ToolCall[]) {
  const { runtime } = draft
  const { entry, tx, studio, owner, now } = base
  if (!runtime || !foregroundStages(draft, calls).includes(stage) || runtime.version !== tx.account.version ||
      entry.tools?.private || entry.actionOffer?.action.kind === 'letter' ||
      runtime.memory && (runtime.memory.owner !== owner || runtime.memory.epoch !== entry.epoch || runtime.memory.turn !== entry.turn.id) ||
      runtime.deviceBound && (!base.deviceDispatch || base.deviceDispatch.owner !== owner ||
        base.deviceDispatch.epoch !== entry.epoch || base.deviceDispatch.turn !== entry.turn.id) ||
      runtime.discussion && !await liveDiscussion(tx, studio, owner, runtime.discussion, now)) return
  const latest = await tx.latestVisibleId()
  if (latest && latest !== entry.turn.id && (await tx.entry(latest))?.modelMessageOf !== entry.turn.id) return
  const prior = runtime.prior && !entry.tools?.memoryState?.closed ? await tx.entry(runtime.prior) : undefined
  const ctx: ToolContext = { ...base, runtime, action: runtime.action, prior: prior ?? undefined }
  if (stage === 'message') {
    const allowed = new Set([assistantMessage.definition.function.name])
    for (const call of calls) {
      if (!allowed.has(call.function.name)) break
      const result = await run(ctx, call, allowed, true)
      if (result.status === 'failed') break
    }
    if (entry.sentMessages) await tx.save(entry)
    return
  }
  const call = startingRead(calls)
  const work = call && !entry.privateReceipt && !entry.accountContext && tx.account.latestAuthorTurn === entry.turn.id
    ? await admittedRead(ctx, call) : undefined
  const title = work && workAction(entry, work, draft.activityTitle)
  if (work && (entry.work !== work || entry.workTitle !== title)) {
    entry.work = work
    entry.workTitle = title
    await tx.save(entry)
  }
}

// Every call is made under the original owner lock and a settled provider
// receipt. The next request can leave only after the transaction commits.
export async function continueTools(base: ToolBase,
  draft: Draft, calls: ToolCall[], available: number): Promise<Draft | null> {
  const { entry, tx, now } = base
  if (entry.actionOffer?.action.kind === 'letter') return null
  const review = draft.runtime?.review
  if (review) {
    if (!review.draft.runtime || review.owner !== base.owner || review.epoch !== tx.account.epoch ||
        review.epoch !== entry.epoch || review.turn !== entry.turn.id ||
        review.scope && review.scope.version !== tx.account.version) return null
    review.draft.runtime.evidence = evidenceFor(review, calls)
    // Settlement reads this draft's runtime after execution (notably the
    // device grant). Restore the original runtime on both references.
    draft.runtime = review.draft.runtime
    draft = review.draft
    calls = review.calls
  }
  const { runtime } = draft
  const round = draft.messages.filter(m => m.tool_calls?.length).length + 1
  if (!runtime?.action.text || round > (runtime.contentFollowUp ? 16 : 8) || !calls.length || calls.length > 8) return null
  runtime.tariff = draft.tariff
  if (runtime.deviceBound && (!base.deviceDispatch || base.deviceDispatch.owner !== base.owner ||
      base.deviceDispatch.epoch !== entry.epoch || base.deviceDispatch.turn !== entry.turn.id)) return null
  const scope = disclosureScope(runtime.action.text)
  if (scope !== 'normal' && runtime.discussion) return null
  const isolatedText = scope === 'none' && runtime.isolatedText && entry.noArchive && entry.chatBubbles &&
    !entry.accountContext && !entry.scope && !runtime.prior && !runtime.privateOnly && !runtime.review &&
    !draft.image && !runtime.originals && !runtime.quoteTargets && !entry.dependencies && !entry.contextRefs
  // This also runs after restoring a nested review's original draft. A
  // provider can have been in flight when the source changed or expired.
  if (runtime.discussion && !await liveDiscussion(tx, base.studio, base.owner, runtime.discussion, now)) {
    runtime.discussionWithdrawn = true
    if (runtime.prior === runtime.discussion.id) delete runtime.prior
    delete runtime.discussion
  }
  if (runtime.discussionWithdrawn && ![...draft.messages.flatMap(m => m.tool_calls ?? []), ...calls]
    .every(call => independentOfDiscussion(call, runtime.action.text))) return null
  if (runtime.story) {
    const { format, owner, turn, epoch, previous, body, ending } = runtime.story
    delete runtime.story
    const call = calls[0]
    if (calls.length !== 1 || previous.includes(call.id) || draft.tools?.length !== 1 ||
        draft.tools[0].function.name !== call.function.name || owner !== base.owner || entry.epoch !== epoch ||
        epoch !== tx.account.epoch || turn !== entry.turn.id || tx.account.latestAuthorTurn !== turn ||
        entry.hidden || entry.phase !== 'pending' || runtime.privateOnly || runtime.discussionWithdrawn || scope !== 'normal' && !isolatedText) return null
    const next = resolveStory(body, call, draft.tariff, available, draft.studioFigures, format, ending)
    if (next && 'text' in next) {
      entry.accepted = next.text
      return null
    }
    if (next?.ending) {
      entry.work = 'outline'
      entry.workTitle = workAction(entry, entry.work, draft.activityTitle)
      runtime.story = { format, owner, turn, epoch, previous: [...previous, call.id], body, ending: next.ending }
    }
    return next && { ...next.draft, runtime, studioFigures: draft.studioFigures }
  }
  const ids = new Set(draft.messages.flatMap(m => m.tool_calls?.map(c => c.id) ?? []))
  for (const call of calls) {
    if (ids.has(call.id)) return null
    ids.add(call.id)
  }
  const allowed = new Set(draft.tools?.map(t => t.function.name))
  // A completed stream can omit all argument deltas for a zero-field
  // read. Canonicalize only that case, including the call echoed back.
  calls = calls.map(call => {
    const { name, arguments: raw } = call.function
    if (raw !== '' || !allowed.has(name)) return call
    const tool = byName.get(name)
    if (tool?.kind !== 'read') return call
    const { properties, additionalProperties } = tool.definition.function.parameters
    return additionalProperties === false && properties && typeof properties === 'object' && !Object.keys(properties).length
      ? { ...call, function: { name, arguments: '{}' } } : call
  })
  // Inspect the whole batch before even the first message can be published.
  // Siblings can echo the draft through arbitrary fields, including choices.
  // Keep their failed ledger steps, but never forward this batch for review,
  // device execution or another chat completion, even on malformed input.
  const letters = calls.filter(call => call.function.name === letterName)
  const sealed = letters.length > 0
  const messageName = assistantMessage.definition.function.name
  const question = !sealed && allowed.has(messageName) && replyQuestion(calls)
  // A settled response can still deliver its messages after exhausting
  // the balance. Waiting excludes every operation in the same batch.
  if (!available && !question && !calls.every(c => c.function.name === messageName)) return null
  const messages: Message[] = sealed ? [] : structuredClone([...draft.messages, { role: 'assistant', content: '', tool_calls: calls }])
  if (runtime.memory && (runtime.memory.owner !== base.owner || runtime.memory.epoch !== tx.account.epoch ||
      runtime.memory.epoch !== entry.epoch || runtime.memory.turn !== entry.turn.id)) return null
  const prior = scope === 'normal' && runtime.prior && !entry.tools?.memoryState?.closed ? await tx.entry(runtime.prior) : undefined
  runtime.publicSearchAvailable = allowed.has(publicName) && !runtime.privateOnly && !runtime.review && !entry.noArchive
  const ctx: ToolContext = { ...base, runtime, action: runtime.action, prior: prior ?? undefined, upload: draft.image }
  // Never drop a model proposal from the ledger. Only eligible calls can
  // resolve prior objects, trigger a reviewer or reach an executor.
  // The calls are parallel proposals, so an operation even before the
  // question cannot depend on its answer. Keep only the message prefix
  // through that question. A sealed batch retains its own privacy rules.
  const candidates = sealed ? (letters.length === 1 ? letters : []) : question
    ? calls.slice(0, calls.indexOf(question) + 1).filter(c => c.function.name === messageName) : calls
  const permitted = scope === 'normal' ? candidates : candidates.filter(({ function: { name, arguments: raw } }) => {
    const tool = name === 'ink_tools' ? catalog : byName.get(name)
    let args: unknown
    try { args = tool?.normalize(JSON.parse(raw)) } catch { return false }
    // A projected message must stand on its own and use only the
    // current turn. Mixed batches, historical quotes and choices stay
    // ineligible; the public classification cannot override this limit.
    if (name === assistantMessage.definition.function.name) {
      return !!isolatedText && calls.length === 1 && !draft.messages.some(m => m.tool_calls?.length || m.role === 'tool') &&
        !!args && typeof args === 'object' && !('replyToTurnId' in args) && !('quickReplies' in args)
    }
    return permitsProjection(scope, name, tool?.source ?? 'workspace', args)
  })
  if (!sealed && scope !== 'normal') {
    const current = messages.at(-1)!.tool_calls!
    for (const [index, call] of calls.entries()) if (!permitted.includes(call)) current[index].function.arguments = '{}'
  }
  const documentRules = new Set<string>()
  for (const call of permitted) if (call.function.name === 'assistant_custom_instructions_update' && allowed.has(call.function.name)) {
    try {
      const value = JSON.parse(call.function.arguments)
      if (typeof value.value === 'string' && value.value && value.source === runtime.action.text) documentRules.add(value.value)
    } catch { /* Invalid proposed input will receive its own tool receipt. */ }
  }
  const duplicatePreference = (name: string, input: unknown) => name === 'assistant_memory_save' && !!input && typeof input === 'object' &&
    'preference' in input && input.preference === 'communication' && 'value' in input && typeof input.value === 'string' && documentRules.has(input.value)
  const memoryBatch = permitted.flatMap(({ function: { name, arguments: raw } }) => {
    if (!allowed.has(name) || containsCredential(raw) ||
        byName.get(name)?.group !== '伙伴记忆' && name !== 'user_address_preference_update') return []
    try {
      const args = byName.get(name)!.normalize(JSON.parse(raw))
      return args && typeof args === 'object' && !duplicatePreference(name, args) ? [{ name, args }] : []
    } catch { return [] }
  })
  let checkMemory = false
  if (memoryBatch.length && entry.version === tx.account.version && entry.epoch === tx.account.epoch &&
      runtime.version === tx.account.version && !entry.tools?.steps.some(s => s.state === 'unknown')) {
    const memory: MemoryTurn = runtime.memory ??= { owner: base.owner, epoch: entry.epoch, turn: entry.turn.id,
      closing: !!entry.tools?.memoryState?.closed, effects: new Map() }
    checkMemory = memoryBatch.some(({ name, args }) => {
      if (name === 'assistant_memory_toggle' && 'enabled' in args) {
        return !memory.closing && args.enabled !== !tx.account.assistantMemoryDisabled
      }
      if (stillClosed(ctx)) return false
      if (name === 'assistant_memory_forget') return Object.keys(args).length === 1 &&
        (!('id' in args) || tx.account.notes.some(n => n.id === args.id))
      return name === 'assistant_memory_save' && 'label' in args && args.label !== '称呼' &&
        'value' in args && typeof args.value === 'string' && suppliedText(runtime.action.text, args.value) && !directCommunicationPreference(ctx, args)
    })
    if (runtime.evidence && memoryBatch.some(({ name, args }) => name === 'assistant_memory_forget' ||
        'enabled' in args && args.enabled === false)) {
      if (scope === 'normal') await bindRemoval(ctx)
      if (memoryBatch.some(({ args }) => 'enabled' in args && args.enabled === false) &&
          matchesRequest(ctx, 'memory_consent', 'disable')) memory.closing = true
    }
  }
  if (!review && runtime.version === tx.account.version && !entry.tools?.steps.some(s => s.state === 'unknown')) {
    const direct = directTools(ctx, permitted, allowed, byName)
    const document = scope === 'normal' && allowed.has('ink_find') &&
      !runtime.evidence?.direct?.checked.includes('ink_find') && permitted.some(needsDocumentReview)
    let nameReference: Awaited<ReturnType<typeof priorNameReference>>
    if (!runtime.evidence && scope === 'normal') for (const { function: { name, arguments: raw } } of permitted) {
      if (name !== 'assistant_profile_update' || !allowed.has(name) || containsCredential(raw)) continue
      let args: unknown
      try { args = byName.get(name)?.normalize(JSON.parse(raw)) } catch { continue }
      if (!args || typeof args !== 'object' || !('name' in args) || typeof args.name !== 'string' ||
          args.name === tx.account.profile?.name || args.name === '小墨' || 'source' in args && args.source !== undefined || suppliedText(runtime.action.text, args.name)) continue
      nameReference = await priorNameReference(ctx, args.name)
      if (nameReference) break
    }
    const identity = !runtime.evidence && (checkMemory || !!nameReference || permitted.some(({ function: { name, arguments: raw } }) => {
        if (!allowed.has(name) || !core.includes(name) || containsCredential(raw)) return false
        let args: unknown
        try { args = byName.get(name)?.normalize(JSON.parse(raw)) } catch { return false }
        if (!args || typeof args !== 'object') return false
        // Source-bearing companion-only writes are judged by the calling model.
        // Old clients/mocks without that source retain the independent review.
        if ((name === 'assistant_profile_update' || name === 'assistant_look_update') && 'source' in args && args.source !== undefined) return false
        if ('look' in args) return args.look !== tx.account.profile?.look
        if (!('name' in args) || typeof args.name !== 'string') return false
        if (name === 'assistant_profile_update') return args.name !== tx.account.profile?.name &&
          (args.name === '小墨' || suppliedText(runtime.action.text, args.name))
        return !stillClosed(ctx) &&
          suppliedText(runtime.action.text, args.name) && !tx.account.notes.some(n => n.scope.kind === 'personal' && n.label === '称呼' && n.value === args.name)
      }))
    if (identity || (direct.length || document) && (!runtime.evidence || validReview(ctx))) {
      const check = reviewDraft(ctx, draft, calls, available, direct.length || document ? await directContext(ctx, direct, document) : undefined, nameReference)
      if (check) return check
    }
  }
  const ledger = entry.tools ??= { steps: [] }
  const sourceVersion = tx.account.version
  const priorChanges = runtime.version === sourceVersion && runtime.projection?.owner === base.owner
    ? liveChanges(entry, tx.account, now, runtime.projection) : undefined
  const priorAddress = runtime.addressProof
  const inheritedAddress = priorAddress && priorAddress.owner === base.owner && priorAddress.turn === entry.turn.id &&
    priorAddress.epoch === entry.epoch && priorAddress.version === sourceVersion &&
    priorAddress.ticket === tx.account.syncReceipt?.memory && priorChanges?.notes.includes(priorAddress.index) &&
    addressValue(tx.account, entry, runtime.memory, priorAddress.index) === priorAddress.value ? priorAddress : undefined
  let figures = draft.studioFigures
  let unresolvedSearch = false
  // A single label cannot identify one of several different operations.
  const title = !runtime.privateOnly && !runtime.discussionWithdrawn && !sealed &&
    calls.filter(c => c.function.name !== assistantMessage.definition.function.name).length <= 1
    ? draft.activityTitle : undefined
  const reads = new Map<string, ToolResult>()
  const writes: { call: string; step: typeof ledger.steps[number]; surface: 'profile' | 'memory'; matches: () => boolean }[] = []
  const observations = new Map<string, string>()
  let changedAt: string | undefined
  for (const call of calls) {
    const name = call.function.name
    const key = call.function.arguments
    const revision = tx.account.memoryRevision ?? tx.account.version
    const priorVersion = tx.account.version
    const eligible = permitted.includes(call)
    const previousNotes = eligible && name === 'assistant_memory_save' && !stillClosed(ctx) ? new Set(tx.account.notes.map(n => n.id)) : undefined
    const beforeHistory = entry.historyQuery
    const beforeOffer = entry.actionOffer
    const beforeStudio = entry.studioOffer
    const cached = name === 'ink_find' && reads.has(key)
    const started = performance.now()
    let redundant = false
    if (eligible && allowed.has(name) && name === 'assistant_memory_save') {
      try { redundant = duplicatePreference(name, byName.get(name)?.normalize(JSON.parse(key))) } catch { /* Executor reports invalid input. */ }
    }
    // Parallel calls cannot consume a revision returned by their own batch.
    const parallelContent = contentWrites.has(name) && calls.some(c => c !== call &&
      (contentWrites.has(c.function.name) || contentReads.has(c.function.name)))
    const blocked = (sealed || question) && !eligible
    const more = draft.composition?.more
    const result: ToolResult & { reused?: true } = blocked ? invalid('incompatible_context') :
      parallelContent ? { status: 'failed', data: { executed: false, reason: '先读完返回的版本，按顺序逐份单独保存。' } } :
      redundant ? { unchanged: true as const, data: { changed: false, reason: '本轮同一长期设定由说明工具维护，以该工具回执为准。' } } :
      cached ? { ...reads.get(key)!, reused: true } : await run(ctx, call, allowed, eligible, more?.call === call.id ? more.texts : undefined)
    const durationMs = Math.round(performance.now() - started)
    // A previously successful view or ordinal may no longer be eligible.
    if (beforeHistory !== entry.historyQuery) reads.clear()
    if (name === 'ink_find') reads.set(key, result)
    else reads.clear()
    if (revision !== (tx.account.memoryRevision ?? tx.account.version) ||
        eligible && name === 'assistant_memory_forget' && result.status === 'failed') changedAt = call.id
    if (result.device && !runtime.device) runtime.device = { plan: result.device, call: call.id }
    const status = result.status ?? 'ok'
    if (name === 'web_search' && calls.length === 1 && status === 'failed') {
      unresolvedSearch = !allowed.has(name) || (!!result.data && typeof result.data === 'object' &&
        'directAvailable' in result.data && result.data.directAvailable === true)
    }
    if (name !== assistantMessage.definition.function.name && !blocked) {
      const work = workFor(name, call.function.arguments, status)
      if (work) entry.work = work
      entry.workTitle = work && status === 'ok' ? workAction(entry, work, title) : undefined
      if (title && entry.actionOffer && entry.actionOffer !== beforeOffer && status === 'pending') {
        titleOffer(entry, entry.actionOffer, title)
      }
      if (title && entry.studioOffer && entry.studioOffer !== beforeStudio && status === 'pending') {
        entry.studioOffer.workTitle = workAction(entry, 'assigning', title)
      }
    }
    const targets = runtime.targets ??= new Map()
    let targetKey = name
    let input: unknown
    try {
      const args = blocked ? {} : JSON.parse(call.function.arguments)
      input = byName.get(name)?.normalize(args) ?? args
      targetKey = operationKey(name, input)
    } catch { /* Invalid JSON already has a failed tool receipt. */ }
    if (!targets.has(targetKey)) targets.set(targetKey, targets.size + 1)
    if (!result.reused) {
      const tool = byName.get(name)
      const safeName = allowed.has(name) && (tool || ['ink_find', 'ink_studio', 'ink_tools'].includes(name)) ? name : 'unavailable'
      const history = safeName === 'ink_find' && input && typeof input === 'object' && 'area' in input && input.area === 'history'
      const step: typeof ledger.steps[number] = { name: safeName, state: status, at: now, target: targets.get(targetKey),
        durationMs, source: 'model', subject: history ? 'memory' : toolSubject(safeName, input),
        error: history && status === 'failed' && result.data && typeof result.data === 'object' &&
          !('error' in result.data) ? 'invalid' : stepError(status, result.data),
        readOnly: safeName === 'unavailable' ? undefined : result.unchanged || tool?.kind === 'read' || name === 'ink_find' || name === 'ink_tools' ||
          name === 'ink_studio' && status === 'ok',
        ...(result.profileFields && { profileFields: result.profileFields }) }
      // Classify the authorized projection actually returned. The model's
      // arguments may have been narrowed (e.g. title-only disclosure).
      if (safeName === 'assistant_memory_find' && status === 'ok' && input && typeof input === 'object' &&
          'book' in input && typeof input.book === 'string' && input.book.trim() &&
          Array.isArray(result.data) && result.data.length === 0) step.emptyBookMemory = true
      if (safeName === 'chapter_read' && status === 'ok' && result.data && typeof result.data === 'object') {
        const data = result.data
        if ('selection' in data && typeof data.selection === 'string' && data.selection.length) step.reading = 'selection'
        else if ('text' in data && typeof data.text === 'string' && data.text.length) step.reading = 'excerpt'
        else if ('chapterTitle' in data && typeof data.chapterTitle === 'string') step.reading = 'title'
      }
      if (safeName === 'studio_task_manage' && status === 'ok' &&
          result.data && typeof result.data === 'object' && 'tracking' in result.data && result.data.tracking === true) {
        if (tx.account.version > priorVersion) step.commit = 'ok'
        else step.readOnly = true
      }
      ledger.steps.push(step)
      if (safeName === 'ink_find' && input && typeof input === 'object' && 'area' in input && input.area === 'task_history') {
        const projection = runtime.projection ??= { turn: entry.turn.id, owner: base.owner, epoch: entry.epoch, version: tx.account.version }
        ;(projection.taskReads ??= []).push(taskRead(ledger.steps.length - 1, status === 'ok' ? result.data : undefined))
      }
      if (name === 'assistant_memory_find' && status === 'ok') memoryRead(entry, durationMs)
      const changed = tx.account.version > priorVersion && status === 'ok'
      if (changed && name === 'assistant_custom_instructions_update') step.commit = 'ok'
      if (changed && (previousNotes || result.profileFields || result.reply?.memoryChanged || runtime.projection)) {
        // Never carry an earlier account read into a later revision. A
        // following read in this batch must use its own post-write version.
        const prior = runtime.projection?.version === priorVersion ? runtime.projection : undefined
        runtime.projection = { turn: entry.turn.id, owner: base.owner, epoch: entry.epoch, version: tx.account.version,
          ...(prior?.beforeName && { beforeName: prior.beforeName }), ...(prior?.savedNote && { savedNote: prior.savedNote }),
          ...(prior?.taskReads && { taskReads: prior.taskReads }) }
        if (name === 'assistant_profile_update' && result.data && typeof result.data === 'object' &&
            'before' in result.data && typeof result.data.before === 'string') runtime.projection.beforeName = result.data.before
        if (previousNotes && runtime.memory?.pendingId) {
          const saved = tx.account.notes.find(n => n.id === runtime.memory?.pendingId && n.origin === entry.turn.id)
          if (saved) runtime.projection.savedNote = { index: ledger.steps.length - 1, replaced: previousNotes.has(saved.id),
            personal: saved.scope.kind === 'personal', value: saved.value }
        }
      }
      if (changed && result.profileFields?.length && (name === 'assistant_profile_update' || name === 'assistant_look_update')) {
        const profile = tx.account.profile
        const fields = result.profileFields
        writes.push({ call: call.id, step, surface: 'profile', matches: () => !!profile && fields.every(f => tx.account.profile?.[f] === profile[f]) })
      }
      if (['assistant_memory_save', 'assistant_memory_forget', 'assistant_memory_toggle', 'user_address_preference_update'].includes(name)) {
        if (runtime.memory) recordMemoryEffect(runtime.memory, ledger, tx.account, changed && !!result.reply?.memoryChanged)
        if (changed && result.reply?.memoryChanged && runtime.memory) {
          const index = ledger.steps.length - 1
          ;(runtime.memory.commits ??= new Map()).set(call.id, index)
          writes.push({ call: call.id, step, surface: 'memory', matches: () =>
            !!runtime.memory?.effects.has(index) && !entry.tools?.memoryState?.superseded.includes(index) })
        } else if (entry.trace && status === 'failed') entry.trace.memoryWrite ??= 'failed'
      }
    }
    if (result.private) {
      ledger.private = true
      entry.noArchive = true
      const group = byName.get(name)?.group
      if (group) (runtime.protectedFamilies ??= new Set()).add(group)
    }
    if (result.reply) {
      const reply = result.reply
      const saved = entry.bookReference
      const kind = name === 'novel_blank_create' && entry.createdBook ? 'created'
        : name === 'novel_rename' ? 'renamed' : undefined
      const book = status === 'ok' && kind && saved && reply.settingsChanged === 'library' &&
        !changesData(name, input) && reply.links?.some(link => link.kind === 'book' && link.novelId === saved.novelId && link.title === saved.title)
        ? { kind, ...saved } satisfies InkBookEffect : undefined
      // An unrecognized requested genre is a partial result, not redundant success.
      const supplemental = book && !(name === 'novel_blank_create' && input && typeof input === 'object' &&
        'genre' in input && typeof input.genre === 'string' && !book.genre)
      const previousText = ledger.presentation?.text ?? ''
      let narration = ledger.bookNarration
      if (narration && narration.complete !== previousText) {
        // Some independent projection rewrote the aggregate. Preserve it
        // completely rather than attempting to recover its textual parts.
        delete ledger.bookNarration
        narration = undefined
      }
      if (supplemental && !narration) narration = { complete: previousText, required: previousText }
      const projected = book ? { ...reply, bookEffects: [...ledger.presentation?.bookEffects ?? [], book] } : reply
      ledger.presentation = combine(ledger.presentation, projected)
      if (narration) {
        if (!supplemental) narration.required = [narration.required, reply.text].filter(Boolean).join('\n\n')
        narration.complete = ledger.presentation.text
        ledger.bookNarration = narration
      }
    }
    if (status === 'ok' && result.data && typeof result.data === 'object' && !result.private &&
        (name === 'account_usage_get' || name === 'account_books_count')) {
      const projection = runtime.projection ??= { turn: entry.turn.id, owner: base.owner, epoch: entry.epoch, version: tx.account.version }
      if (name === 'account_usage_get' && entry.readTools?.includes('account_credits')) {
        projection.usage = usageLines({ ...figures, ...result.data })
      }
      if (name === 'account_books_count' && '全库作品总数' in result.data) {
        const count = result.data.全库作品总数
        if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) projection.books = count
      }
    }
    if ((name === 'account_usage_get' || name === 'assistant_usage_get') && result.data && typeof result.data === 'object') {
      figures = { ...figures, ...result.data }
    }
    const disposition = name === 'studio_delegate' && status === 'pending' ? '尚未交办或入队。只说明还缺什么，不得声称已交给写作助手。' :
      name === 'ink_tools' ? '仅查询工具目录，未执行业务操作。' :
        status === 'failed' && core.includes(name) ? '本次身份操作失败，没有生成确认卡。不得声称点击即可生效。' :
          status === 'failed' && name === 'reset_card_preview' ? '仅使用重置卡的预览失败，未用卡。已有查询结果仍有效。' : undefined
    let content = JSON.stringify({ status, data: result.data, ...(disposition && { disposition }),
      ...(result.unchanged && { commit: 'unchanged' }) })
    if (containsCredential(content) || Buffer.byteLength(content) > 12000) {
      content = JSON.stringify({ status, details: '结果未展示，请缩小查询范围或使用受保护的站内回执。' })
    } else if (name === 'ink_find' && status === 'ok' && result.data && typeof result.data === 'object' &&
        '助理原文' in result.data && typeof result.data.助理原文 === 'string' && result.data.助理原文.length > 430) {
      // A scoped history read can return the same draft verbatim. Retain the
      // full tool receipt and restore the compact historical copy only then.
      const original = result.data.助理原文
      const previous = messages.find(m => m.role === 'assistant' && !m.tool_calls && m.content === original)
      if (previous) previous.content = '[回复摘录]' + compact(original, 424)
    }
    // Only compare successive observations after performing the reads.
    // New matching records or actual writes are progress even on identical calls.
    const shape = status === 'failed' || result.private || name === 'ink_tools' ? name :
      name === assistantMessage.definition.function.name && result.data && typeof result.data === 'object' &&
        'messageId' in result.data ? name + ':' + result.data.messageId : targetKey
    observations.set(shape, createHash('sha256').update(content).update(String(tx.account.version)).digest('hex'))
    messages.push({ role: 'tool', tool_call_id: call.id, content })
  }
  if (sealed) {
    if (!entry.preparedLetter) {
      ledger.presentation = combine(ledger.presentation, { text: '定时信件 · 准备失败，未安排投递', status: true })
    }
    return null
  }
  if (question) {
    const { data } = JSON.parse(messages.at(calls.indexOf(question) - calls.length)!.content)
    if (data?.delivered) {
      entry.replyQuestionId = data.additionalIds?.at(-1) ?? data.messageId
      runtime.messagesComplete = true
      return null
    }
  }
  // Refresh the identity after a write. The next provider call is made
  // only after the new profile and this round's receipt are committed.
  // The journal and the verified final account state share one transaction.
  // A preview, no-op or an overwritten value never receives a commit flag.
  if (entry.version === tx.account.version && entry.epoch === tx.account.epoch) {
    if (runtime.memory) checkMemoryEffects(runtime.memory, ledger, tx.account)
    const fields = priorChanges?.fields.filter(({ field, value }) => tx.account.profile?.[field] === value) ?? []
    const notes = priorChanges?.notes.filter(index => {
      if (!runtime.memory?.effects.has(index) || ledger.memoryState?.superseded.includes(index)) return false
      return ledger.steps[index].name !== 'user_address_preference_update' ||
        inheritedAddress?.index === index && addressValue(tx.account, entry, runtime.memory, index) === inheritedAddress.value
    }) ?? []
    const until = fields.length || notes.length ? priorChanges?.until : undefined
    for (const { call, step, surface, matches } of writes) if (matches()) {
      const receipt = messages.find(m => m.tool_call_id === call)!
      receipt.content = JSON.stringify({ ...JSON.parse(receipt.content), commit: 'ok' })
      step.commit = 'ok'
      const index = ledger.steps.indexOf(step)
      if (surface === 'memory') notes.push(index)
      else if (tx.account.profile) {
        for (const field of step.profileFields ?? []) fields.push({ index, field, value: tx.account.profile[field] })
      }
    }
    // Never refresh a receipt on a read, rejection, retry or a different
    // writer's revision. A surviving field gets a new version-bound ticket,
    // without adding time to the original receipt.
    if (tx.account.version > sourceVersion && runtime.version === entry.version && runtime.projection) {
      if (fields.length) bindSync(tx.account, entry, 'profile', now, until)
      if (notes.length || ledger.steps.some(step => step.name === 'assistant_custom_instructions_update' && step.commit === 'ok'))
        bindSync(tx.account, entry, 'memory', now, until)
      const ticket = tx.account.syncReceipt
      delete runtime.addressProof
      if (ticket?.request === entry.turn.id && ticket.epoch === entry.epoch && ticket.version === entry.version) {
        runtime.projection.sync = { until: ticket.until, profile: ticket.profile, memory: ticket.memory, fields, notes }
        const index = notes.find(i => ledger.steps[i].name === 'user_address_preference_update')
        if (index !== undefined && ticket.memory) {
          const value = addressValue(tx.account, entry, runtime.memory, index)
          if (value) runtime.addressProof = { owner: base.owner, turn: entry.turn.id, epoch: entry.epoch,
            version: entry.version, ticket: ticket.memory, index, value }
        }
      }
    }
  }
  if (runtime.projection?.savedNote && (!ledger.memoryState?.enabled ||
      ledger.memoryState.superseded.includes(runtime.projection.savedNote.index))) delete runtime.projection.savedNote
  if (runtime.addressProof && (runtime.addressProof.version !== tx.account.version ||
      runtime.addressProof.ticket !== tx.account.syncReceipt?.memory ||
      addressValue(tx.account, entry, runtime.memory, runtime.addressProof.index) !== runtime.addressProof.value)) {
    delete runtime.addressProof
  }
  const profile = tx.account.profile
  if (profile && messages[1]?.content.startsWith('参考资料\n')) {
    const facts = JSON.parse(messages[1].content.slice('参考资料\n'.length))
    facts.助理昵称 = profile.name
    if (facts.说明版本 !== undefined && scope === 'normal') {
      facts.自定义说明 = tx.account.customInstructions || undefined
      facts.说明版本 = customInstructionsStamp(tx.account)
    }
    // Keep only the trusted current visual fact, never the legacy persona field.
    if (facts.助理形象 !== undefined) facts.助理形象 = inkLookLabel(profile.look)
    delete facts.形象
    // A successful independent setting may advance the account revision.
    // Retire the hint, not the committed operation or its acknowledgement.
    if (runtime.discussionWithdrawn || runtime.discussion &&
        (changedAt || tx.account.assistantMemoryDisabled || sourceVersion !== tx.account.version)) {
      if (facts.墨域资料) {
        delete facts.墨域资料.最近明确讨论
        delete facts.墨域资料.最近引用
      }
      if (runtime.prior === runtime.discussion?.id) delete runtime.prior
      delete runtime.discussion
    }
    if (changedAt || tx.account.assistantMemoryDisabled) {
      const memoryCopies = [...(facts.memory ?? []), ...(facts.长期设定 ?? []).map(([label, value]: string[]) => ['长期设定', label, value])]
      const containsCopy = withdrawMemory(messages, ledger, runtime.memory, !!tx.account.assistantMemoryDisabled, changedAt, memoryCopies)
      if (containsCopy(entry.library)) delete entry.library
      if (entry.historyQuery && containsCopy(entry.historyQuery)) entry.historyQuery = null
      delete facts.memory
      delete facts.长期设定
      delete facts.作者称呼
      delete facts.还在处理的消息
      if (runtime.quoteTargets) {
        runtime.quoteTargets = runtime.quoteTargets.filter(id => id === entry.turn.id)
        facts.可引用用户消息 = facts.可引用用户消息?.filter((target: { id: string }) => runtime.quoteTargets!.includes(target.id))
      }
      delete facts.quote
      delete facts.reference
      delete facts.本轮已保存
      if (facts.墨域资料?.本轮只读引用) {
        facts.墨域资料.本轮只读引用 = facts.墨域资料.本轮只读引用.filter((r: { kind: string }) => r.kind !== 'memory')
      }
      if (facts.墨域资料) {
        delete facts.墨域资料.最近明确讨论
        delete facts.墨域资料.最近引用
        delete facts.墨域资料.待补提醒
        delete facts.墨域资料.未决请求
        delete facts.墨域资料.本机最近更改
        facts.墨域资料.长期记忆开启 = !tx.account.assistantMemoryDisabled
      }
      if (scope === 'normal' && !tx.account.assistantMemoryDisabled && !ledger.steps.some(s => s.name === 'assistant_memory_toggle' && s.commit === 'ok')) {
        facts.作者称呼 = tx.account.notes.find(n => n.scope.kind === 'personal' && n.label === '称呼')?.value
        const communication = communicationContext(visibleNotes(tx.account.notes)).filter(([, value]) => !hasCustomRule(tx.account.customInstructions, value))
        if (!entry.accountContext && communication.length) facts.长期设定 = communication
      }
    }
    const context = facts.墨域资料
    if (context?.待补提醒 && !await eligibleReminderQuestion(ctx, runtime.pendingQuestion, entry.turn.id)) delete context.待补提醒
    if (context?.本机最近更改) context.本机最近更改 = undoFacts(tx.account, runtime.action, now, base.deviceDispatch?.origin.session)
    if (context?.本机待领取设置 && (!runtime.deviceTarget || runtime.deviceTarget !== tx.account.activeDevice?.request ||
        tx.account.assistantMemoryDisabled || tx.account.activeDevice.deadline <= now)) delete context.本机待领取设置
    if (context?.图像待回执 && !tx.account.drawing) delete context.图像待回执
    if (context?.未决请求) {
      const rows = runtime.active?.length ? await tx.entries(runtime.active) : []
      const active = await recentActivity(tx.account, base.studio, base.owner, rows, now, entry.scope)
      context.未决请求 = activityFacts(active)
      delete facts.还在处理的消息
    }
    delete facts.本轮记忆核验
    const state = currentMemoryState(entry, tx.account)
    if (state && runtime.memory &&
        ledger.steps.some(s => s.name === 'assistant_memory_toggle' || s.name === 'assistant_memory_forget')) {
      facts.本轮记忆核验 = { 长期记忆开启: state.enabled, 本轮禁止重新开启: state.closed,
        ...(scope === 'normal' && { 已核实删除数: state.removed.length }) }
      const toggles = new Set(messages.flatMap(m => m.tool_calls?.filter(c => c.function.name === 'assistant_memory_toggle')
        .map(c => c.id) ?? []))
      for (const message of messages) if (message.tool_call_id && toggles.has(message.tool_call_id)) {
        const result = JSON.parse(message.content)
        if (result.status !== 'ok' || !result.data) continue
        if (result.data.enabled !== state.enabled) result.commit = 'superseded'
        if (state.removed.length) delete result.data.deletion
        message.content = JSON.stringify(result)
      }
    }
    messages[1] = { role: 'user', content: '参考资料\n' + JSON.stringify(facts) }
  }
  // Reordered batches and alternating identical refusals are not progress.
  // Keep only the latest observation per target, within this turn.
  const previous = runtime.observations ??= new Map()
  const progress = [...observations].some(([key, value]) => previous.get(key) !== value)
  runtime.repeats = progress ? 0 : (runtime.repeats ?? 0) + 1
  for (const [key, value] of observations) previous.set(key, value)
  if (runtime.repeats) {
    const last = messages.at(-1)!
    last.content = JSON.stringify({ ...JSON.parse(last.content), notice: '重复请求没有新结果。请换用不同方法或说明尚未完成的部分。' })
  }
  // A complete original order plus its single, actionable price card
  // already explains the hand-off. Avoid a paid paraphrase of that card.
  // Keep the next round for mixed tasks, partial orders and any failures.
  if (entry.workStage === 'running' && ledger.steps.some(s => s.name === 'ink_parallel' && s.state === 'ok')) {
    if (ledger.presentation?.component?.kind === 'passage') delete ledger.presentation.component
    return null
  }
  const offer = entry.actionOffer?.action
  if (offer?.kind === 'mission' && ledger.presentation?.component?.kind === 'action' &&
      !ledger.additional?.length && !ledger.cards?.length && !entry.studioOffer &&
      ledger.steps.at(-1)?.state === 'pending') return null
  const completeOrder = offer?.kind === 'submit' && offer.delivery.mode === 'delegate'
    ? offer.delivery.prompt === entry.turn.message : offer?.kind === 'draw' && !offer.purchase && !offer.direction &&
      offer.draw.prompt === entry.turn.message
  if (completeOrder && entry.sentMessages && !entry.studioOffer && !ledger.additional?.length && !ledger.cards?.length &&
      ledger.presentation?.component?.kind === 'action' && ledger.steps.filter(s => s.state === 'pending').length === 1 &&
      ledger.steps.every(s => s.state === 'pending' ? ['studio_delegate', 'image_prepare'].includes(s.name) :
        s.state === 'ok' && ['assistant_message_send', 'ink_tools', 'workspace_context'].includes(s.name))) {
    // An earlier, separate progress message may just be about finding a
    // session. Only the exact message paired with this order can carry its link.
    if (offer?.kind === 'draw') {
      runtime.messagesComplete = true
      return null
    }
    if (calls.length === 2 && calls[0].function.name === 'assistant_message_send' &&
        calls[1].function.name === 'studio_delegate' && entry.actionOffer) {
      const id = JSON.parse(messages.at(-2)!.content).data?.messageId
      const speech = typeof id === 'string' && Object.values(entry.sentMessageIds ?? {}).includes(id) && await tx.entry(id)
      if (speech && speech.modelMessageOf === entry.turn.id && !speech.hidden && speech.epoch === entry.epoch &&
          speech.turn.reply.text.trim() && !speech.turn.reply.sticker && !speech.turn.reply.status) {
        entry.actionOffer.speechId = id
        runtime.messagesComplete = true
        return null
      }
    }
  }
  // Only an explicitly final, wholly delivered batch can finish without
  // another provider call. Never strand an action, failure or open question.
  if (calls.every(c => c.function.name === assistantMessage.definition.function.name) &&
      messages.slice(-calls.length).every(m => JSON.parse(m.content).data?.delivered) &&
      JSON.parse(calls.at(-1)!.function.arguments).finish === true) {
    runtime.messagesComplete = true
    return null
  }
  if (!available) return null
  // The model can explicitly hand an already scoped, purely textual
  // deliverable to the next turn. A mixed or rejected batch cannot opt out
  // of discovery, review or normal tool reconciliation.
  const compose = calls.length === 1 && calls[0].function.name === assistantMessage.definition.function.name &&
    JSON.parse(messages.at(-1)!.content).data?.delivered === true &&
    JSON.parse(calls[0].function.arguments).compose === true
  if (draft.publicWeb) {
    if (!compose || draft.publicWeb.stage !== 'opening') return null
    entry.work = 'reading'
    return webContinuation(draft, available)
  }
  if (compose) {
    const format = draft.composition?.format
    entry.work = format === 'plot' || format === 'outline' ? 'outline' : format === 'table' ? 'materials' : 'composing'
    entry.workTitle = workAction(entry, entry.work, title)
  }
  let context = messages
  if (compose && draft.composition) {
    const { messageId, additionalIds = [] } = JSON.parse(messages.at(-1)!.content).data
    const opening: string[] = []
    for (const id of [messageId, ...additionalIds]) {
      const speech = typeof id === 'string' && Object.values(entry.sentMessageIds ?? {}).includes(id) && await tx.entry(id)
      if (!speech || speech.hidden || speech.modelMessageOf !== entry.turn.id || speech.epoch !== entry.epoch ||
          speech.turn.reply.status || !speech.turn.reply.text) return null
      opening.push(speech.turn.reply.text)
    }
    context = compositionContext(messages, draft.composition, opening.length === 1 ? opening[0] : opening)
    const { format } = draft.composition
    if ((format === 'plot' || format === 'outline') && context !== messages && !draft.image && (scope === 'normal' || isolatedText) &&
        !runtime.privateOnly && !runtime.discussionWithdrawn && tx.account.latestAuthorTurn === entry.turn.id) {
      const design = designStory(context, draft.tariff, available, format)
      if (design) {
        runtime.story = { format, owner: base.owner, turn: entry.turn.id, epoch: entry.epoch, previous: [calls[0].id], body: context }
        return { ...design, runtime, studioFigures: figures }
      }
    }
  }
  // A successful save can be followed by another read/write pair, e.g.
  // chapter → character → timeline. Extra rounds can only access manuscript
  // tools, never extend a general chat, start a job or bypass a confirmation.
  if (!runtime.review && !runtime.privateOnly && !runtime.discussion && scope === 'normal' &&
      !entry.actionOffer && !entry.studioOffer && ledger.steps.some(s => s.state === 'ok' && contentWrites.has(s.name))) {
    runtime.contentFollowUp = true
  }
  const availableTools = !compose && round < (runtime.contentFollowUp ? 16 : 8) && runtime.repeats < 2
    ? nativeTools(runtime.loaded, runtime.privateOnly) : undefined
  // Keep discovery and speech recoverable, including a rejected studio
  // lookup. Never carry private tool output into a public search.
  const safeContinuation = unresolvedSearch || calls.every(call => ['ink_tools', 'assistant_message_send'].includes(call.function.name))
  if (runtime.publicSearchAvailable && !ledger.private && !entry.noArchive && safeContinuation) availableTools?.unshift(publicSearch)
  const tools = round < 8 ? availableTools : availableTools?.filter(({ function: { name } }) =>
    name === 'ink_tools' || name === 'assistant_message_send' || contentReads.has(name) || contentWrites.has(name))
  if (compose && context !== messages && !draft.image && draft.composition?.format === 'text') {
    const eligible = (scope === 'normal' || isolatedText) && !runtime.privateOnly && !runtime.discussionWithdrawn &&
      tx.account.latestAuthorTurn === entry.turn.id
    const revision = fitRevision(context, draft.tariff, available, !!eligible)
    if (revision?.tools) {
      runtime.story = { format: 'revision', owner: base.owner, turn: entry.turn.id, epoch: entry.epoch, previous: [calls[0].id], body: context }
    }
    return revision && { ...revision, runtime, studioFigures: figures }
  }
  const next = fit(context, draft.tariff, available, draft.image, tools, compose ? 'compose' : undefined) ??
    (tools && !runtime.privateOnly ? fitCompactChat(messages, draft.tariff, available, draft.image,
      tools.filter(t => t.function.name === publicName || runtime.loaded?.includes(t.function.name))) : null)
  return next && { ...next, runtime, studioFigures: figures }
}
