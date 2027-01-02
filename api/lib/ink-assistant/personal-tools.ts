import { attentionTool } from './book-attention.js'
import { z } from 'zod'
import { previewProfile, rememberChange } from './account-profile-offer.js'
import { AGENT_PERSONALIZATION_LIMITS, agentPersonalizationDegreeSchema as degree,
  agentPersonalizationStyleSchema as style } from '../../../shared/contracts/agent-personalization.js'
import type { AccountIntent } from './account-context.js'
import { preferenceKeys, privateValue } from './account-settings-request.js'
import { linksForAccount } from './guide.js'
import { readableSource } from './history.js'
import { failed, liveOffer, page, previous, receipt, supplied } from './personal-common.js'
import { communityTools } from './personal-community.js'
import { writingTools } from './personal-writing.js'
import { inkTool, type InkTool, type ToolContext, type ToolResult } from './tool-contract.js'

async function account(ctx: ToolContext, request: AccountIntent): Promise<ToolResult> {
  const { owner, entry, tx, studio, now } = ctx
  entry.accountContext = entry.noArchive = true
  const denied = await studio.access(owner)
  if (denied) return receipt(denied)
  const { facts, readTools, changed, undo } = await studio.account(owner, request, now)
  if (readTools?.length) entry.readTools = [...new Set([...(entry.readTools ?? []), ...readTools])]
  const inquiry = 'sections' in request ? request : undefined
  // Legacy retries can replay only one inquiry. Native turns use the union
  // of readTools above and never restore a partial multi-query projection.
  if (inquiry && !entry.chatRetry?.native) entry.inquiry = inquiry
  if (changed) {
    entry.settingsChanged = entry.settingsChanged && entry.settingsChanged !== changed ? 'both' : changed
    rememberChange(tx.account, entry.turn.id, now, undo)
  }
  const links = linksForAccount(inquiry, changed)
  const reply = { text: '', links, settingsChanged: entry.settingsChanged }
  const unavailable = !Object.keys(facts).length || !!facts.原因 || !readTools?.length && !!facts.未读取的部分
  // Previous values and personal instructions stay inside the journal. Only
  // enum preferences, the public profile and authorized usage projections
  // can be passed back as evidence for a natural answer.
  const preferences = facts.创作区个性化
  if (preferences && typeof preferences === 'object' && '回答偏好' in preferences) {
    const { 回答偏好, ...publicSettings } = preferences
    const message = changed ? String(facts.结果) : '写作助手的回答偏好'
    return receipt({ ...reply, text: message + ' · ' + String(回答偏好) }, !unavailable,
      { ...facts, 创作区个性化: publicSettings, privateInstructions: true })
  }
  return { data: facts, reply, status: unavailable ? 'failed' : 'ok' }
}

async function avatar(ctx: ToolContext): Promise<ToolResult> {
  const { studio, owner, now, action, entry, tx, upload } = ctx
  if (!studio.profileAvatar) return failed('当前版本没有开放头像预览')
  if (upload && action.replyTo) return failed('同时有上传和引用，需指定一张图片')
  const denied = await studio.access(owner)
  if (denied) return receipt(denied)
  const source = action.replyTo ? await tx.entry(action.replyTo.turnId) : !upload ? await previous(ctx) : undefined
  if (!upload && (!source || source.epoch !== tx.account.epoch || source.hidden || source.phase !== 'done' ||
      action.replyTo && !await readableSource(studio, owner, source))) return failed('需要可用的上传图片或直接引用')
  entry.accountContext = entry.noArchive = true
  const preview = await studio.profileAvatar(owner, { kind: 'preview', turnId: entry.turn.id,
    ...(upload ? { upload } : { source: source ?? undefined, side: action.replyTo?.side }) }, now)
  entry.readTools = [...new Set([...(entry.readTools ?? []), 'account_profile'])]
  entry.profileAvatarOffer = preview.offer
  return receipt(preview.reply, false, {}, preview.reply.component?.kind === 'profileAvatar' && liveOffer(ctx, preview.offer))
}

const settings = z.strictObject({
  style: style.optional(), warmth: degree.optional(), enthusiasm: degree.optional(),
  detail: degree.optional(), emoji: degree.optional(), format: degree.optional(),
  customInstructions: z.string().max(AGENT_PERSONALIZATION_LIMITS.customInstructions).optional(),
})

export const personalTools: InkTool[] = [
  inkTool('account_profile_get', '账号资料', '查询当前用户的公开资料及注册日期。只选本次需要的字段。', z.strictObject({
    fields: z.array(z.enum(['nickname', 'bio', 'createdAt'])).min(1).max(3),
  }), 'read', (ctx, { fields }) => account(ctx, { sections: ['profile'], profileFields: fields, page: 1 })),
  inkTool('account_profile_update', '账号资料', '预览用户对所有人公开的账号昵称或简介，须本人点卡确认后才修改，只填要求更改的字段，可按要求拟稿。助理名、私人称呼和角色名不在此处。清空简介用 clearBio=true，改昵称时空 bio 不代表清空。', z.strictObject({
    nickname: z.string().min(1).max(30).optional(), bio: z.string().max(200).optional(), clearBio: z.boolean().optional(),
  }), 'confirm', previewProfile),
  inkTool('account_avatar_preview', '账号资料', '仅预览用户公开头像，取本轮上传、明确引用或最近一张图。需本人点击确认才公开，不修改小墨形象。', z.strictObject({}), 'confirm', avatar),
  inkTool('account_usage_get', '账号用量', '只读，可组合。创作区套餐和到期(plan)、套餐剩余百分比、奖励Credits和北京时间重置点(credits)、用量(usage)、历史周期(periods)、重置卡可用总张数及分组到期(cards)、记录(resets)。仅奖励可报绝对额度。库存不代表符合用卡条件或已用卡。小墨聊天额度另查。', z.strictObject({
    sections: z.array(z.enum(['plan', 'credits', 'usage', 'periods', 'cards', 'resets'])).min(1).max(6),
    usageRanges: z.array(z.enum(['今天', '昨天', '本周', '上周', '本月', '上月', '近7天', '近30天'])).min(1).max(8).optional(),
    usageBy: z.array(z.enum(['book', 'task', 'day', 'week', 'month'])).min(1).max(5).optional(),
    latestUse: z.literal(true).optional(), page,
  }), 'read', (ctx, args) => {
    if ((args.usageRanges || args.usageBy) && !args.sections.includes('usage') ||
        args.latestUse && !args.sections.includes('resets')) return failed('用量筛选需指定 usage，最近用卡需指定 resets')
    return account(ctx, { ...args, page: args.page ?? 1 })
  }),
  inkTool('writing_preferences_get', '创作偏好', '查询创作区写作助手的个性化设置，未指定字段时查询全部。', z.strictObject({
    fields: z.array(z.enum(preferenceKeys)).min(1).max(preferenceKeys.length).optional(),
  }), 'read', (ctx, { fields }) => account(ctx, { sections: [], preferenceFields: fields ?? 'all', page: 1 })),
  inkTool('writing_preferences_update', '创作偏好', '直接保存写作助手的长期风格、亲切度、热情、详略、表情、标题列表或自定义回答偏好原文，仅传要改的字段。不改变小墨聊天方式或本机显示。', settings, 'write', (ctx, preferences) => {
    const text = preferences.customInstructions
    if (!Object.keys(preferences).length || text && (!supplied(ctx, text) || privateValue(text))) return failed('需要有效设置或本轮提供的完整偏好原文')
    return account(ctx, { settings: { preferences } })
  }),
  inkTool('account_settings_undo', '创作偏好', '撤销十分钟内最近一次可恢复的公开资料或写作偏好修改，若已另行编辑则保留新值。设备设置和写作模型另行操作。', z.strictObject({}), 'write', ctx => {
    const last = ctx.tx.account.lastSetting
    if (!last || !('account' in last) || last.at > ctx.now || ctx.now - last.at > 600000) return failed('没有可撤销的最近账号修改')
    return account(ctx, { undo: last.account })
  }),
  ...writingTools, ...communityTools, attentionTool,
]
