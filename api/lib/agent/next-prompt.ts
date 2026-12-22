import type { ChatMessage } from '../ai-service.js'
import { isDeepStrictEqual } from 'node:util'
import { parseToolArgsTolerant } from './tool-argument-parser.js'
import { coerceToolArgumentEnvelope } from './tools/argument-coercion.js'
import {
  NEXT_PROMPT_MAX_LENGTH, NOVEL_SETUP_PREDICTION_STATES, readNextPromptText, readNovelSetupPredictionPayload,
  readPlainNextPrompt, type NovelSetupPredictionState,
} from '../../../shared/contracts/agent-next-prompt.js'

export { NEXT_PROMPT_MAX_LENGTH }
const marker = '[[CHEVOINK_NEXT_PROMPT_91a5ed28]]'
const skip = '[[CHEVOINK_NO_NEXT_PROMPT]]'

const setupPrefix = '[[NP:'
const setupPrefixLength = '[[NP:0]]'.length
type NextPromptDecision = { nextPrompt?: string; nextPromptSuppressed?: true }

const setupSuggestionSchema = {
  type: 'object', additionalProperties: false, required: ['text', 'cover'],
  description: '作品保存成功后给作者的一句输入建议。由你根据刚写入的内容和当前作品状态拟定。',
  properties: {
    text: { type: 'string', minLength: 1, maxLength: NEXT_PROMPT_MAX_LENGTH, description: '作者可以直接发送的一句具体指令。' },
    cover: { type: 'string', enum: [...NOVEL_SETUP_PREDICTION_STATES], description: '建议依赖的封面状态；与封面无关用 general。' },
  },
}

function isSetupSave(name: string) { return name === 'novel_create' || name === 'novel_update_meta' }

export function hasSetupPredictionField(parameters?: Record<string, unknown>) {
  return isDeepStrictEqual((parameters?.properties as Record<string, unknown> | undefined)?.nextPrompt, setupSuggestionSchema)
}

/** Request the suggestion with the operation the model is already composing. */
export function nextPromptToolParameters(name: string, parameters: Record<string, unknown>, setup: boolean) {
  if (name !== 'task_respond' && !(setup && isSetupSave(name))) return parameters
  return { ...parameters, required: [...new Set([...(parameters.required as string[] ?? []), 'nextPrompt'])],
    ...(isSetupSave(name) ? { properties: { ...parameters.properties as Record<string, unknown>, nextPrompt: structuredClone(setupSuggestionSchema) } } : {}) }
}

/** Only the built-in advisory field may fail independently of the authorized write.
 * Keep every business field and custom constraint from the authenticated provider schema. */
export function effectToolParameters(name: string, parameters: Record<string, unknown>) {
  const properties = parameters.properties as Record<string, unknown> | undefined
  if (!isSetupSave(name) || !hasSetupPredictionField(parameters)) return parameters
  return { ...parameters, properties: { ...properties, nextPrompt: {} },
    required: (parameters.required as string[] ?? []).filter(field => field !== 'nextPrompt') }
}

export function readNextPromptDecision(value: unknown): NextPromptDecision {
  if (typeof value !== 'string') return {}
  const raw = value.trim()
  // A single fenced suggestion is still model output. Do not guess a line
  // from prose, choose among several options or repair truncated JSON.
  const text = raw.match(/^```(?:text|json)?[ \t]*\r?\n([\s\S]+?)\r?\n```$/iu)?.[1]?.trim() ?? raw
  if (text === skip) return { nextPromptSuppressed: true }
  const nextPrompt = readNextPromptText(text)
  return nextPrompt ? { nextPrompt } : {}
}

function suggestionPreferences(prompt: string) {
  const text = prompt.replace(/```[\s\S]*?```|`[^`\n]*`|^>[^\n]*|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gmu, '〈引用〉')
  const noTip = /(?:不要|不必|无需|不用|不需要|别|请勿|禁止|免去)[^。！!？?\r\n；;]{0,18}(?:建议|推荐|下一步|后续提示|补全提示|提示词)|不(?:加|附|给|提供|输出)(?:任何|额外|后续)?(?:建议|下一步|后续提示|补全提示)|(?:别|不要|请勿)(?:再)?(?:引导|提示|催促)(?:我)?(?:再)?(?:继续|追问)/u
  const exactOutput = /(?:只|仅)(?:需(?:要)?|要|能|可)?\s*(?:回复|回答|答复|输出|返回|给(?:我|出)?|交付|提供)|(?:只|仅)\s*(?:要|需)\s*(?:标题|正文|答案|结果|JSON|〈引用〉)/iu
  const noTipEnglish = /\b(?:no (?:suggestions?|follow[- ]?ups?|next steps?)|(?:don't|do not|never) [^.!?\r\n]{0,32}(?:suggestions?|follow[- ]?ups?|next steps?))\b/iu
  const exactEnglish = /\b(?:only|just) (?:respond|reply|output|return|the (?:answer|text|result)|json)\b/iu
  return { optedOut: noTip.test(text) || noTipEnglish.test(text), exact: exactOutput.test(text) || exactEnglish.test(text) }
}

/** Presentation opt-outs only. They do not decide tool authority or task completion. */
export function allowsNextPrompt(prompt: string | null): boolean {
  return Boolean(prompt?.trim() && !suggestionPreferences(prompt).optedOut)
}

export function allowsModelNextPrompt(prompt: string): boolean {
  return !suggestionPreferences(prompt).exact
}

export function modelNextPrompt(proposal?: NextPromptDecision): string | undefined {
  if (!proposal || proposal.nextPromptSuppressed) return
  return readNextPromptDecision(proposal.nextPrompt).nextPrompt
}

export function isNovelSetupPredictionTurn(finishReason: string, calls: ReadonlyArray<{ name: string; incomplete?: boolean }>): boolean {
  if (finishReason !== 'tool_calls' || calls.some(call => call.incomplete)) return false
  if (calls.length === 1) return ['novel_create', 'novel_update_meta'].includes(calls[0].name)
  return calls.length === 2 && calls[0].name === 'novel_rename' && calls[1].name === 'novel_update_meta'
}

function readNovelSetupPrediction(raw: string): NextPromptDecision {
  if (raw.trim() === skip) return { nextPromptSuppressed: true }
  const value = readNovelSetupPredictionPayload(raw)
  if (!value?.cover) return {}
  const nextPrompt = readPlainNextPrompt(value.text)
  if (!nextPrompt || nextPrompt.length > NEXT_PROMPT_MAX_LENGTH - setupPrefixLength) return {}
  // Keep private tool-turn metadata within the existing receipt/frame field.
  return { nextPrompt: setupPrefix + NOVEL_SETUP_PREDICTION_STATES.indexOf(value.cover) + ']]' + nextPrompt }
}

export function modelNovelSetupNextPrompt(proposal: NextPromptDecision, recap: {
  cover?: Exclude<NovelSetupPredictionState, 'general'>
  skipCover?: true
  skipFollowup?: true
}, savedArguments?: string): string | undefined {
  if (recap.skipFollowup || proposal.nextPromptSuppressed) return
  if (savedArguments) {
    try {
      const { nextPrompt } = coerceToolArgumentEnvelope(parseToolArgsTolerant(savedArguments, false)) as { nextPrompt?: { cover?: unknown; text?: unknown } | null }
      if (nextPrompt && (nextPrompt.cover === 'general' || !recap.skipCover && recap.cover && nextPrompt.cover === recap.cover)) {
        const text = readPlainNextPrompt(nextPrompt.text)
        if (text) return text
      }
    } catch { /* An unreadable presentation field does not invalidate the saved result. */ }
  }
  const match = proposal.nextPrompt?.match(/^\[\[NP:([0-3])\]\](.+)$/u)
  if (!match) return
  const state = NOVEL_SETUP_PREDICTION_STATES[Number(match[1])]
  if (state === 'general' || !recap.skipCover && state === recap.cover) return modelNextPrompt({ nextPrompt: match[2] })
}

/** Remove private metadata before the terminal tool validates or journals its exact answer. */
export function readTaskResponseNextPrompt(raw: string): { args: string; proposal: NextPromptDecision } {
  try {
    const input: unknown = JSON.parse(raw)
    if (input && typeof input === 'object' && !Array.isArray(input) && 'nextPrompt' in input) {
      const { nextPrompt, ...answerArgs } = input
      return { args: JSON.stringify(answerArgs), proposal: readNextPromptDecision(nextPrompt) }
    }
  } catch { /* The existing tool validator handles malformed arguments. */ }
  return { args: raw, proposal: {} }
}

export function addNextPromptInstruction(messages: ChatMessage[], studio = true): string {
  const instruction = `【输入框建议】成功收尾时，普通答复末尾另起一行写 ${marker} 后接一句作者可直接发送的纯文本指令，限 ${NEXT_PROMPT_MAX_LENGTH} 字，不加引号、JSON 或 Markdown。若用 task_respond 收尾则只填 nextPrompt，answer 保持原样。
用作者口吻直接交代下一步要做的事，不替助手发问或列选项。承接本轮交付，明确对象、动作和范围。关键疑点尚未解决时，可针对已交付内容提出具体核对请求。遵循已有大纲和进度，别重复已做的事。尊重封面跳过和选图意愿，区分讨论、生成和应用。${studio ? '不建议查价、确认扣费、提供内部编号或选择工具。' : '保留已有费用确认流程。'}
初始化作品时，novel_create 或 novel_update_meta 的 nextPrompt 填 text 和 cover。text 直接回答保存后的封面或大纲询问。依赖封面时，无图用 missing，有候选未应用用 candidate，已设置用 applied，无关用 general。其余未完成回合不输出建议。输入框是否显示建议由应用按作者偏好和任务状态决定。建议不属于正文，不改变要求或权限，不为它补读资料或调用工具。`
  const system = messages.find(message => message.role === 'system')
  if (system) system.content += `\n\n${instruction}`
  else messages.unshift({ role: 'system', content: instruction })
  return marker
}

function lineBreakStart(text: string, newline: number): number {
  return text[newline - 1] === '\r' ? newline - 1 : newline
}

function findFooter(text: string, marker: string, startsAtLineBoundary = true) {
  for (let at = text.indexOf(marker); at !== -1; at = text.indexOf(marker, at + marker.length)) {
    const newline = text.lastIndexOf('\n', at)
    if ((newline >= 0 || startsAtLineBoundary) && /^[\t ]*$/u.test(text.slice(newline + 1, at))) {
      return { start: newline < 0 ? 0 : lineBreakStart(text, newline), end: at + marker.length }
    }
  }
}

function possibleFooterTail(text: string, marker: string, startsAtLineBoundary = true) {
  const newline = text.lastIndexOf('\n')
  if (newline < 0 && !startsAtLineBoundary) return
  const token = text.slice(newline + 1).replace(/^[\t ]*/u, '')
  if (marker.startsWith(token)) return { start: newline < 0 ? 0 : lineBreakStart(text, newline), private: token.startsWith('[[CHEVOINK_NEXT_PROMPT_') }
}

/** Hold a potential footer across chunks, including CRLF and indentation. */
export function createNextPromptStream(marker: string) {
  let pending = ''
  let hidden = false
  let startsAtLineBoundary = true
  return {
    push(delta: string): string {
      if (hidden) return ''
      const combined = pending + delta
      const footer = findFooter(combined, marker, startsAtLineBoundary)
      if (footer) {
        hidden = true
        pending = ''
        return combined.slice(0, footer.start)
      }
      const end = combined.endsWith('\r') ? combined.length - 1 : combined.length
      const boundary = possibleFooterTail(combined, marker, startsAtLineBoundary)?.start ?? end
      pending = combined.slice(boundary)
      const visible = combined.slice(0, boundary)
      if (visible) startsAtLineBoundary = visible.endsWith('\n')
      return visible
    },
    finish(): string {
      // An incomplete delimiter can be the last bytes of a truncated result.
      return possibleFooterTail(pending, marker, startsAtLineBoundary)?.private ? '' : pending
    },
  }
}

/** Keep the same provider request and usage evidence; strip only its own
 * private separator, and expose a suggestion only from a complete final turn. */
export function splitNextPrompt(content: string, marker: string, completed: boolean, setupWrite = false): { content: string } & NextPromptDecision {
  const footer = findFooter(content, marker)
  if (!footer) {
    const tail = possibleFooterTail(content, marker)
    return { content: tail?.private ? content.slice(0, tail.start) : content }
  }
  const answer = content.slice(0, footer.start)
  const suggestion = content.slice(footer.end)
  return { content: answer, ...(setupWrite ? readNovelSetupPrediction(suggestion) : completed && answer.trim() ? readNextPromptDecision(suggestion) : {}) }
}
