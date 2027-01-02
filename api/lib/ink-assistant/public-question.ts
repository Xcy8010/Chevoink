import { asksAboutWorkCost, refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'
import { publicWebQuestionSchema } from '../../../shared/contracts/public-web-research.js'
import type { InkAction } from '../../../shared/contracts/ink-assistant.js'
import { containsCredential } from './disclosure.js'
import type { Draft, ModelReceipt } from './model.js'
import type { Tariff } from './allowance.js'
import { assistantMessage } from './message-tool.js'
import { dialogueCopy } from './conversation-copy.js'
import { env } from '../../config/env.js'

export function publicQuestion(action: Extract<InkAction, { kind: 'chat' }>) {
  if (action.replyTo || action.image || action.document || action.attachments || action.localOriginals ||
    action.buttonReply || action.drawing || action.deviceReceipt || action.deviceCheck || action.coverQuestionId ||
    action.contextRefs?.some(r => r.kind !== 'web')) return
  const text = action.text.trim()
  if (asksAboutWorkCost(text) || refusesSpending(text) || workOnHold(text)) return
  if (/写作助手|写作代理|agent|委派|托管|别查|不要|不许|禁止|无需|不用|别搜|别联网|不联网|举例|假如|例如|复述|翻译|写句|模仿|润色|描写|写一|写个|我喜欢|我讨厌|不想|别去|先别|没有|不需要|创作会话|交给|代查|发给|发送|转发|帮我写|写进|修改|然后|提醒我/iu.test(text)) return
  const explicit = action.contextRefs?.find(r => r.kind === 'web')
  const query = explicit ? action.text.slice(explicit.start, explicit.end).trim() : text
  if (!publicWebQuestionSchema.safeParse(query).success || containsCredential(query) ||
    /私稿|私信|私聊|我的|我家|账户|账号|额度|密码|邮箱|密钥|手机|地址|附件|草稿|这本|上文|前文|作品|章节|正文|大纲|角色卡|记忆|会话|聊天|对话|联系人|定位|身份证|电话|订单|银行卡|https?:|[@\p{Cc}\p{Cf}]|\d{7}/iu.test(query)) return
  if (explicit) return query
  const command = query.replace(/^(?:小墨[，, ]*)?(?:麻烦|请)?(?:你)?(?:帮我|给我|替我)?/u, '')
  if (/[“”《》「」"：:；;]/u.test(command)) return
  if (/^(?:联网|上网|网上|全网|在网上)(?:帮我)?(?:查|搜|检索|核实|看看)|^(?:搜索|搜一下|搜搜|搜下).{2,}|^(?:查一下|查查|查下|查).{1,80}(?:官网|新闻|天气|气温|气象|降雨|预报|最新消息|比赛结果|公开报道|实时行情|官方公告)/u.test(command) ||
      /^(?:查|看|问)?(?:一下)?[\p{Script=Han} ]{1,16}(?:天气|气温|下雨)(?:预报|怎么样|如何|多少度|吗|呢|么)?[?？。！!]*$/u.test(command)) return query
}

function searchLimit(t: Tariff) {
  return 32768 * Math.max(t.input, t.shortWrite, t.hourWrite, t.read) + 650 * t.output
}
export function webOpening(query: string, tariff: Tariff, available: number, name: string): Draft | null {
  const ceiling = 4096 * Math.max(tariff.input, tariff.shortWrite, tariff.hourWrite, tariff.read) + 160 * tariff.output
  if (env.webSearchProvider === 'disabled') return null
  if (/只要结果|直接给结果|不用接话/u.test(query)) {
    return webContinuation({ tariff, ceiling, maxOutput: 650, publicWeb: { query, stage: 'opening' },
      messages: [{ role: 'system', content: '直接回答公开问题。' }, { role: 'user', content: query }] }, available)
  }
  if (available < ceiling + searchLimit(tariff)) return null
  return { tariff, ceiling, maxOutput: 160, publicWeb: { query, stage: 'opening' },
    messages: [{ role: 'system', content: '你是' + name + '。马上会为用户联网查询。只说一句简短自然的接话，点出要查的具体事项，不给结论、不提工具、不提问、不复述指令。' },
      { role: 'user', content: query }] }
}

export function openingSpeech(draft: Draft, receipt: ModelReceipt) {
  const text = dialogueCopy(receipt.answer.trim())
  if (!text || text.length > 100 || receipt.outputLimit || /[\r\n?？]|查到|查了|搜到|无法|不能|抱歉|需要你|https?:/iu.test(text) || containsCredential(text)) return
  draft.tools = [assistantMessage.definition]
  receipt.answer = ''
  receipt.calls = [{ type: 'function', id: 'public_opening', function: {
    name: assistantMessage.definition.function.name, arguments: JSON.stringify({ text, compose: true }),
  } }]
}

export function webContinuation(draft: Draft, available: number): Draft | null {
  const ceiling = searchLimit(draft.tariff)
  if (ceiling > available || !draft.publicWeb) return null
  return { tariff: draft.tariff, ceiling, maxOutput: 650, messages: draft.messages,
    publicWeb: { query: draft.publicWeb.query, stage: 'search' } }
}
