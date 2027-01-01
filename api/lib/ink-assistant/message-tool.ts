import { z } from 'zod'
import { containsCredential } from './disclosure.js'
import { inkTool } from './tool-contract.js'

import type { Draft, ToolCall } from './model.js'

// The model chooses the deliverable. Nothing in the user's prose routes a
// request, grants authority or supplies the writer with a replacement task.
const formats = ['table', 'outline', 'text', 'plot'] as const
export type Composition = { format: typeof formats[number]; constraints?: string[]; more?: { call: string; texts: string[] } }
const thought = z.string().trim().min(1)
const messages = z.union([thought, z.array(thought).min(1).max(8)])
const waitForReply = { type: 'boolean', description: '末条请用户选择、补充或确认时填 true，等回复再做。引用、设问、自问自答不填。' }
const opening = z.strictObject({
  format: z.enum(formats).optional(), opening: messages, constraints: z.array(z.string()).optional(), waitForReply: z.boolean().optional(),
})
const comparison = opening.pick({ opening: true, waitForReply: true }).transform(input => ({
  format: 'table' as const, ...input, constraints: undefined,
}))
export const beginLongAnswer = {
  type: 'function' as const, function: {
    name: 'begin_long_answer',
    description: '仅聊天长答、示例或试写。作品内任务由自己用对应工具完成。单独调用，先简短接话，随后按原题和材料自己接着写。需要用户回答先用 assistant_message_send 提问并等待。即时答、只要结果、需先查工具时不用。',
    parameters: { type: 'object', additionalProperties: false, required: ['format', 'opening'],
      properties: { waitForReply, format: { type: 'string', enum: ['outline', 'text', 'plot'], description: '聊天示例中，outline 按已有设定写大纲，plot 需先原创谜底或复杂因果再写故事大纲，可分阶段构思。text 其他长答。核对制表用 compare_materials。' },
        opening: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', minLength: 1 },
          description: '给对方的简短开场，每项是你独立发的一条。先说要办的事。有另一点值得说就另发，别把材料、流程和结论塞进来。不为分条而加话。' },
        constraints: { type: 'array', items: { type: 'string' }, description: '容易遗漏的硬条件，可直接摘录用户本条的原词，包括范围、频率、否定。无需复述给用户，不填方案。' } } },
  },
}

// Same call and validator. For a ready draft the existing text default
// lets the model hand off just its opening, without planning the whole edit.
const { opening: start, format, constraints } = beginLongAnswer.function.parameters.properties
export const beginWithDraft = {
  type: 'function' as const, function: {
    name: beginLongAnswer.function.name,
    description: '在聊天中改写用户提供的长稿，只填 opening 接话即可，原稿和本条要求会自动交给你接着写。作品内任务由自己用对应工具完成。闲聊、立即可答或只要成稿直接答。',
    parameters: { type: 'object', additionalProperties: false, required: ['opening'],
      properties: { opening: start, waitForReply, format, constraints } },
  },
}

export const compareMaterials = {
  type: 'function' as const, function: {
    name: 'compare_materials',
    description: '把用户已写在消息里或附上的多份材料按原文对照制表。自动带入原题、引文和附件。简短接话，可以另提一处值得核对的细节，别先断定谁有问题。随后继续核查，按原题给引文、表格或时间线。单独调用，不另开长答。只要结果时直接交表。',
    parameters: { type: 'object', additionalProperties: false, required: ['opening'],
      properties: { opening: beginLongAnswer.function.parameters.properties.opening, waitForReply } },
  },
}

// Only available inside the author's selected plot handoff. A public
// outline and private working material are disjoint envelopes. Neither
// can grant permission to run a Studio action.
export const storyPremise = {
  type: 'function' as const, function: {
    name: 'use_story_premise',
    description: '构思多幕故事时，先写末幕。用 actCount 和 finale 交给下一步配齐前文。若全稿已齐，可改用 actCount 和 outline。只有私下暂存设定才单填 premise 和可选 clue。三种方式互斥。不传思考过程。',
    parameters: { type: 'object', additionalProperties: false,
      properties: {
        actCount: { type: 'integer', minimum: 1, description: '本次要交的总幕数，遵守作者指定的数量。' },
        finale: { type: 'string', minLength: 1, description: '可直接交付的末幕，含幕名和人物行动。按原题在现场揭晓、验证，其他幕下一步再写。' },
        outline: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 },
          description: '成稿，按阅读顺序每幕一项，含幕名和具体剧情。交齐所有幕和原题要求，按指定位置揭晓或验证。' },
        premise: { type: 'string', minLength: 1, description: '仅待扩写时留一段原创设定，写清事因、结果与如何验证。' },
        clue: { type: 'string', minLength: 1, description: '仅搭配 premise，留一处揭晓前可以观察到的线索。' },
      } },
  },
}
const sectionList = z.array(thought).min(1)
export const storyMaterial = z.union([
  z.strictObject({ actCount: z.number().int().min(2), finale: thought }),
  z.strictObject({ actCount: z.number().int().positive(), outline: sectionList })
    .refine(({ actCount, outline }) => outline.length === actCount),
  z.strictObject({ premise: thought, clue: thought.optional() }),
  z.strictObject({ leadIn: sectionList }),
])

// Ordinary outlines have exactly one writing call. Return ready-to-read
// prose in composition order, without adding a second premise purchase.
export const completeOutline = {
  type: 'function' as const, function: {
    name: storyPremise.function.name,
    description: '在这一次交齐多幕大纲。先写最后一幕，再写前面的各幕。直接填写给读者看的成稿，显示时末幕会排到最后。不传推理。',
    parameters: { type: 'object', additionalProperties: false, required: ['actCount', 'finale', 'leadIn'],
      properties: {
        actCount: storyPremise.function.parameters.properties.actCount,
        finale: { type: 'string', minLength: 1, description: '可直接阅读的末幕，含幕名和具体剧情。依原题让角色揭晓或验证。' },
        leadIn: { type: 'array', items: { type: 'string', minLength: 1 },
          description: '末幕以外所有幕，每幕一项，按阅读顺序写。用人物行动铺线索，依原题保留悬念，不能重复末幕。' },
      } },
  },
}

export const completeMaterial = z.strictObject({
  actCount: z.number().int().positive(), finale: thought, leadIn: z.array(thought),
}).refine(({ actCount, leadIn }) => leadIn.length + 1 === actCount)

// Private to the second pass over a complete draft. Both fields contain
// final prose, never a plan or a request to buy another writing turn.
export const completeRevision = {
  type: 'function' as const, function: {
    name: storyPremise.function.name,
    description: '改写已有长文时，先从指定稿中选定这次收尾所依据的段落，写末段，再依照原文写前文。两个字段一次交齐，读者会看到前文和末段组成的一篇完整文章。无需段号或说明。',
    parameters: { type: 'object', additionalProperties: false, required: ['finale', 'leadIn'],
      properties: {
        finale: { type: 'string', minLength: 1, description: '最后一段正文。保住原稿的事实边界，倒叙就落在原有的较早场景。不用新动作、对话或推测收尾，落在原文已有的画面上。' },
        leadIn: { type: 'string', minLength: 1, description: '按要求的叙述顺序写末段之前的全部正文，换顺序时逐段贴合原文，别编时间差、因果、对白或承诺。到末段前就停，不重发开场、末段或要求。' },
      } },
  },
}
export const revisionMaterial = z.strictObject({ finale: thought, leadIn: thought })

// The only structured return from the last call is public prose. A
// separate schema keeps a second premise from starting another purchase.
export const storyLeadIn = {
  type: 'function' as const, function: {
    name: 'use_story_premise',
    description: '交付末幕之前的各幕成稿。按阅读顺序填写 leadIn，末幕已有原稿，会自动排在最后。',
    parameters: { type: 'object', additionalProperties: false, required: ['leadIn'],
      properties: {
        leadIn: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 },
          description: '每幕一项，含幕名、人物行动、线索与转折。不要重复末幕或附加工作说明。' },
      } },
  },
}

export function openingCalls(draft: Draft, calls: ToolCall[]): { draft: Draft; calls: ToolCall[] } {
  const call = calls.find(c => c.function.name === beginLongAnswer.function.name || c.function.name === compareMaterials.function.name)
  if (!call) return { draft, calls }
  const name = call.function.name
  if (!draft.tools?.some(t => t.function.name === name) || draft.runtime?.review || draft.runtime?.privateOnly ||
      draft.messages.some(m => m.tool_calls?.length)) return { draft, calls }
  try {
    const schema = name === compareMaterials.function.name ? comparison : opening
    const parsed = schema.safeParse(JSON.parse(call.function.arguments))
    if (!parsed.success || containsCredential(call.function.arguments) || calls.length !== 1 && !parsed.data.waitForReply) return { draft, calls }
    // Only highlight literal spans of the live author message. No generated
    // summary can replace it or confer a permission. These are never speech.
    const [first, ...more] = typeof parsed.data.opening === 'string' ? [parsed.data.opening] : parsed.data.opening
    const author = draft.runtime?.action.text
    const constraints = [...new Set(parsed.data.constraints?.map(s => s.trim()).filter(s => s && author?.includes(s)))]
    const mode = parsed.data.waitForReply ? { waitForReply: true } : { compose: true }
    return {
      draft: { ...draft, composition: { format: parsed.data.format ?? 'text',
        ...(more.length && { more: { call: call.id, texts: more } }), ...(constraints.length && { constraints }) } },
      calls: calls.map(c => c === call ? { ...call, function: { name: 'assistant_message_send',
        arguments: JSON.stringify({ text: first, ...mode }) } } : c),
    }
  } catch { /* Keep malformed input on the normal rejected-tool path. */ }
  return { draft, calls }
}

const quickReply = z.string().trim().min(1).max(80).refine(text => !/[\p{Cc}\p{Cf}]/u.test(text))
const compositionHelp = '聊天长分析、示例或试写要继续成稿，可单发 text 并选 compose=true。写入作品用 plan_read、prose_read、setting_read 及对应保存工具。'
export const assistantMessage = inkTool('assistant_message_send', '对话',
  '向本人发独立消息。查阅、统计、附件、检索、委派、绘图等需要等待时，可在批首先回应需求，再同批用工具。简短接话，另有具体想法可同批另发，别把开场说成长篇。跟着用户指定的细节走，有自己的判断就自然说。新画、改图和换封面按原意分清，生成不等于应用；未交办不说已交办。只补新事实或阻塞，改口接新目标。能立即办完或只要结果免开场。' + compositionHelp +
  '只表态别调工具，直接答一个图库表情贴原气泡，如默契👌、小进展🎉。有话就接细节，正文夹表情是行内。明确要独立表情包才用消息单发。嫌像客服就接回具体话头，说错“你们”改称呼，别揽没犯的错。真生气不玩梗，想安静就收住。' +
  '有调用时普通正文不可见。进展不填 finish，整轮交付完才在纯消息末条填 finish=true；已发不复读。长文、代码、表格、编号不拆。引用用真实 replyToTurnId。问用户时末条填 waitForReply=true，停止其他调用。quickReplies 也会等待，仅发文字，不授权。每项只写用户能直接回答的短句，不加编号、括号旁注或重复说明。',
  z.strictObject({
    waitForReply: z.boolean().optional().describe(waitForReply.description),
    compose: z.boolean().optional().describe('先接住需求，再继续长答。此时不填 finish 或 quickReplies。'),
    text: z.string().trim().min(1), finish: z.boolean().optional().describe('仅整项已交付才填 true。不能和 compose 同为 true。'),
    replyToTurnId: z.uuid().optional(), quickReplies: z.array(quickReply).min(1).max(8)
    .refine(items => new Set(items).size === items.length).optional() })
    .refine(m => !m.compose || !m.finish), 'read',
  () => ({ status: 'failed', data: { error: 'receipt_required' } }), raw => {
    // Some providers serialize a missing optional list as []. No choices
    // are displayed or granted. Nonempty lists still use the full schema.
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('quickReplies' in raw) ||
        !Array.isArray(raw.quickReplies) || raw.quickReplies.length) return raw
    const copy = { ...raw }
    Reflect.deleteProperty(copy, 'quickReplies')
    return copy
  })

// Keep every option and its original server-side validator. UUID format
// already conveys the constraint, so omit Zod's duplicate regex on the wire.
const { properties } = assistantMessage.definition.function.parameters
// One advertised handoff per request. A compact or older caller may
// still use the original compose flag, validated by the same journal.
const initial = assistantMessage.definition.function
export const firstMessage = { type: 'function' as const, function: { ...initial,
  description: initial.description!.replace(compositionHelp, '长分析、材料核对和聊天示例已经发过开场时，不再重复发。'),
  parameters: { ...initial.parameters, properties: Object.fromEntries(
    Object.entries(properties as object).filter(([name]) => name !== 'compose')
      .map(([name, field]) => [name, name === 'finish' ? { type: 'boolean' } : field])) },
} }
export const shortMessage = { type: 'function' as const, function: { ...assistantMessage.definition.function,
  description: '批首接限制或细节，新画≠改图≠换封面。表态或只要结果免开场。长答compose。进展不填 finish。提问waitForReply=true。',
  parameters: { ...assistantMessage.definition.function.parameters,
    properties: { ...properties as object, waitForReply: { type: 'boolean' }, compose: { type: 'boolean' }, finish: { type: 'boolean' }, replyToTurnId: { type: 'string', format: 'uuid' } } },
} }
