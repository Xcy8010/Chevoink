import type { AgentMessagePart, AgentUIMessage } from './contracts/index.js'
import { containsAgentProtocolArtifact, mapAgentVisibleProse, normalizeAgentCitationLinks, stripAgentProtocolArtifacts, stripSerializedAgentToolCalls, serializedAgentToolContext } from './agent-output.js'
import { getAgentToolPresentation, hasAgentToolPresentation } from './agent-tool-presentation.js'
import { publicAgentProgressPart, normalizeAgentProgressText } from './agent-progress.js'
import { createAgentActivityTextStream, normalizeAgentFinalText } from './agent-activity-title.js'
import { fromMarkdown } from 'mdast-util-from-markdown'

const parameterLabels: Record<string, string> = {
  compilationId: '编译任务', sceneTaskId: '场景任务', chapterId: '目标章节',
  sessionId: '任务窗口', novelId: '作品', runId: '当前任务', taskId: '当前任务',
  reportId: '检查报告', findingId: '检查意见', changeSetId: '作品变更',
}
const operationalCue = /^\s*(?:(?:现在|接下来|正在|已经|然后|我(?:将|会|先|需要|已)?|我们(?:将|会|先|需要|已)?)\s*)*(?:调用|工具参数|调用参数|参数|编译|校验|重新发起|落库|协议|执行|提交|读取|写入|进入|拿到|正文完成|正文已完成)|^\s*(?:I|We) (?:will|need to)\b|^\s*(?:call|invoke|arguments|function)\b/i
const protocolAssignment = /^\s*(?:[a-z][\w]*Id|arguments|toolName|function_call|tool_call)\s*[=:：]/
const protocolJson = /[[{]\s*"(?:tool|name|arguments|chapterId|compilationId|model|reasoningEffort|thinkingEnabled|provider|apiKey)"\s*:/
const opaqueId = /\b(?:c[a-z0-9]{20,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/gi
const authorObjectField = 'planId|chapterId|artifactId|compilationId|sceneTaskId|reportId|findingId|changeSetId|sessionId|taskId|runId|novelId'
const authorObjectValue = 'c[a-z0-9]{20,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const authorMetadataStart = new RegExp(`\\b(?:${authorObjectField}|contentHash|planHash)\\s*[=：:]|\\bcontent@`, 'i')
const authorObjectAssignment = new RegExp(`[ \\t]*\\b(${authorObjectField})\\s*[=：:]\\s*(?:${authorObjectValue})\\b`, 'gi')
const titleMetadata = new RegExp(`(《[^《》\\r\\n]+》)[ \\t]*[（(](?:${authorObjectField})\\s*[=：:]\\s*(?:${authorObjectValue})(?:[，,、]\\s*(?:revision|rev)\\s*[=:：]?\\s*\\d+)?[）)]`, 'gi')
const sourceOffsets = /[ \t]*\bcontent@\d+(?:\s*[、,，]\s*@\d+)*(?:\s*[,，、]?\s*\brev\s*\d+)?/gi
const scopeFailureLabels: Record<string, string> = {
  AUTHOR_CHAPTER_SCOPE: '章节修改范围不匹配',
  AUTHOR_SELECTION_STALE: '所选正文已经变化',
  STORY_TASK_TARGET_MISMATCH: '章节目标不匹配',
}

// A complete sentence made only of ordinary prose cannot contain protocol
// names, assignments, URL syntax or fenced payloads. Its classification stays
// valid even if the same paragraph later continues with a tool parameter.
const plainSentencePrefix = /^[\p{Script=Han}\p{Nd} \t，、；《》「」『』“”‘’（）｜·—…。！？]*[。！？]/u


// Some OpenAI-compatible streams return tool-format deliberation as ordinary
// content. These lines describe serializing the call, not doing the task.
const toolNarrationStarts = [
  "I'll output:", "I will output:", "Then the function call", "But note: the </function>",
  "Let me write the response now", "I'll make sure the tool call is valid",
  "Let me draft the tool call parameters mentally", "No, the system expects the exact format",
  "I'll follow: first line <activity-title>",
].map(text => text.toLowerCase())
const toolTemplateOpening = '... but with parameters.'
function isToolTemplateDraft(text: string): boolean {
  return /^\s*\.\.\. but with parameters\.\s+I'll output:\s+[` ]*<activity-title>/iu.test(text)
}
const activityProtocolLine = /^[ \t]{0,3}(?:<activity-title>[^<>\r\n]*(?:<\/activity-title>)?|<\/activity-title>)[ \t]*$/iu
const parameterNarrationLine = /^[ \t]*(?:[-*+] +)?(?:planKind|title|content|arguments|toolName|function_call)[ \t]*:/u
const toolFormatNarration = /\b(?:function call|tool call|parameters|platform|system expects)\b/iu

function isToolNarrationLine(line: string): boolean {
  const trimmed = line.trimStart()
  const lower = trimmed.toLowerCase()
  return toolNarrationStarts.some(prefix => lower.startsWith(prefix))
    || trimmed.includes('<activity-title>') && toolFormatNarration.test(trimmed)
}

function stripLeakedToolNarration(text: string): string {
  if (!/<\/?activity-title|function call|tool call|<\/function>|I'll output:|I will output:|let me write the response now|system expects/iu.test(text)) return text
  // An explicitly quoted tag or standalone literal is still a valid answer.
  const keepStandalone = activityProtocolLine.test(text.trimEnd())
  let inParameters = false
  let seenProtocol = false
  return mapAgentVisibleProse(text, prose => prose.replace(/^[^\r\n]*\r?(?:\n|$)/gm, line => {
    const value = line.trimEnd()
    if (!value) { inParameters = false; return line }
    if (isToolNarrationLine(value)) {
      inParameters = /parameters mentally\s*:?\s*$/iu.test(value)
      seenProtocol = true
      return ''
    }
    if (inParameters && parameterNarrationLine.test(value)) return ''
    inParameters = false
    if (!keepStandalone && activityProtocolLine.test(value)) { seenProtocol = true; return '' }
    if (seenProtocol && /^[ \t]*(?:then|but wait|if not)\b/iu.test(value) && toolFormatNarration.test(value)) return ''
    return line
  }))
}

function isOperational(text: string): boolean {
  // Markdown list/heading syntax is structure, not part of the statement.
  // Quoted blocks remain author/source quotations and are never normalized.
  text = text.trimStart().replace(/^(?:(?:[-*+] |\d+[.)、] |#{1,6} )\s*)+/, '')
  if (text.startsWith('>')) return false
  if (operationalCue.test(text) || protocolAssignment.test(text)) return true
  // Status explanations can start with the result ("Both edits were rejected")
  // rather than "I will call". Recognize actual registered protocol names,
  // never arbitrary identifier-shaped words in a manuscript.
  if (/失败|拒绝|权限|授权|工具|无法|未能|rejected|denied|permission|failed|unavailable/iu.test(text)
    && (Object.keys(scopeFailureLabels).some(code => text.includes(code))
      || [...text.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)].some(match => hasAgentToolPresentation(match[0])))) return true
  const first = /^\s*([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/.exec(text)?.[1]
  return Boolean(first && hasAgentToolPresentation(first))
}

/** Generated parameter blocks use the same positive operational boundary as
 * prose. Manuscript code, examples and user quotations stay byte-for-byte. */
function removeOperationalCode(text: string): string {
  if (!/[`~]/.test(text) && !/^(?: {4}|\t)/m.test(text)) return text
  type Node = { type: string; value?: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: Node[] }
  const stack: Node[] = [fromMarkdown(text)]
  const ranges: Array<{ start: number; end: number; replacement?: string }> = []
  while (stack.length) {
    const node = stack.pop()!
    if (node.type === 'code' || node.type === 'inlineCode') {
      const start = node.position?.start.offset, end = node.position?.end.offset
      if (start === undefined || end === undefined) continue
      const introduction = text.slice(0, start).split(/\n\s*\n/).map(part => part.trim()).filter(Boolean).at(-1) ?? ''
      const payload = node.value ?? ''
      if (node.type === 'inlineCode' && hasAgentToolPresentation(payload.trim())
        && /工具|权限|授权|失败|拒绝|未能|没能|cannot|failed|denied|rejected/iu.test(introduction)
        && !/示例|例子|引用|原文|作者|小说|对话|example|quote/i.test(introduction)) {
        ranges.push({ start, end, replacement: getAgentToolPresentation(payload.trim()).label })
        continue
      }
      if (isOperational(introduction) && !/示例|例子|引用|原文|作者|小说|对话|example|quote/i.test(introduction)
        && (/^\s*[[{]/.test(payload) || /\b(?:\w+Id|arguments|toolName|reasoningEffort|thinkingEnabled)\b/.test(payload)
          || hasAgentToolPresentation(payload.trim()))) ranges.push({ start, end })
    } else if (node.children) stack.push(...node.children)
  }
  ranges.sort((a, b) => b.start - a.start)
  for (const range of ranges) text = text.slice(0, range.start) + (range.replacement ?? '') + text.slice(range.end)
  return text
}

/** Presentation only: never model context, manuscript storage or an execution
 * decision. Identifier shape alone cannot classify author prose as protocol. */
function authorQuoteRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = []
  for (const match of text.matchAll(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"\n]*"/g)) {
    const boundary = text.lastIndexOf('\n\n', match.index)
    const paragraphStart = boundary < 0 ? 0 : boundary + 2
    const paragraphEnd = text.indexOf('\n\n', match.index)
    const paragraph = text.slice(paragraphStart, paragraphEnd < 0 ? text.length : paragraphEnd)
    if (/^\s*[[{]/.test(paragraph) && protocolJson.test(paragraph)) continue
    const prefix = text.slice(0, match.index).split(/\n\s*\n/).at(-1) ?? ''
    // A value in a positively operational parameter assignment is protocol,
    // not an author quotation. All genuine complete quote spans are protected
    // before paragraph classification, including multiline dialogue.
    if (isOperational(prefix) && /\b\w+\s*[=:：]\s*$/.test(prefix)) continue
    ranges.push({ start: match.index, end: match.index + match[0].length })
  }
  return ranges
}

const defaultStudio = typeof window !== 'undefined' || typeof process === 'undefined'
  || process.env.APP_ENV !== 'production' && process.env.NODE_ENV !== 'production'
/** Only a server-formatted prefix on assistant prose. Never apply to user input or tool arguments. */
export function stripAssistantHistoryTime(text: string): string {
  return text.replace(/^(?:\s*\[服务端历史发言时间[：:]\s*\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z(?:\s*[（(]UTC[）)])?| GMT(?:[+-]\d{2}:\d{2})?)\s*\]\s*)+/u, '')
}

export function projectAgentAuthorText(text: string, studio = defaultStudio, precedingParagraph = ''): string {
  text = stripSerializedAgentToolCalls(stripAssistantHistoryTime(text), precedingParagraph)
  if (/^[\s。]+$/u.test(text)) return ''
  if (studio && isToolTemplateDraft(text)) return ''
  if (studio) text = stripLeakedToolNarration(text)
  const protocolClean = containsAgentProtocolArtifact(text)
    && (isOperational(text) || /<\s*[|｜]\s*[|｜]\s*DSML/i.test(text) || /^\s*<(?:invoke|tool[_-]?call|function[_-]?call|\s*[|｜]\s*[|｜]\s*DSML)/im.test(text))
    ? stripAgentProtocolArtifacts(text) : text
  if (/^[\s。]+$/u.test(protocolClean)) return ''
  const clean = removeOperationalCode(protocolClean)
  return normalizeAgentCitationLinks(mapAgentVisibleProse(clean, prose => prose
    .split(/(\n\s*\n)/).map(paragraph => {
      if (!isOperational(paragraph)) {
        if (protocolJson.test(paragraph) && /^\s*[[{]/.test(paragraph)) return ''
        return paragraph.replace(sourceOffsets, '').replace(titleMetadata, '$1')
          .replace(/(?:[，,、][ \t]*|[ \t]*)\b(?:contentHash|planHash)\s*[=：:]\s*[0-9a-f]{64}\b/gi, '')
          .replace(authorObjectAssignment, (_, field: string) => {
          switch (field.toLowerCase()) {
            case 'planid': return '该计划'
            case 'chapterid': return '该章节'
            default: return '对应记录'
          }
        })
      }
      // Parameter clauses are operational input, even after translation. Hold
      // unsafe progress and rely on actual tool stages; never infer success.
      if (/\b[A-Za-z]\w*\s*[=:：]|(?:编译任务|编译编号|目标章节|章节编号|场景任务|任务窗口|任务编号)\s*[=＝:：]/.test(paragraph)
        || protocolJson.test(paragraph)) return plainSentencePrefix.exec(paragraph)?.[0] ?? ''
      let visible = paragraph.replace(opaqueId, '')
        .replace(/\b(?:AUTHOR_CHAPTER_SCOPE|AUTHOR_SELECTION_STALE|STORY_TASK_TARGET_MISMATCH)\b/g, name => scopeFailureLabels[name])
        .replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, name =>
          hasAgentToolPresentation(name) ? getAgentToolPresentation(name).label
            : /调用|工具|协议|\bcall\b/i.test(paragraph) ? '推进创作' : name)
        .replace(/\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+\b/g, name => parameterLabels[name] ?? name)
      visible = visible.replace(/Story\s*Compiler/gi, '剧情编译').replace(/Chapter\s*Bridge/gi, '章节衔接')
        .replace(/Scene\s*Task/gi, '场景任务').replace(/Story\s*Charter/gi, '创作设定')
      return visible
    }).join(''), authorQuoteRanges(clean)))
}

/** Publish ordinary prose immediately. Ambiguous operation prefixes, quotations
 * and structured payloads retain their paragraph context until classified. */
export function createAgentAuthorTextStream(options?: { filterLegacyActivityHeader?: boolean; studio?: boolean }) {
  const studio = options?.studio ?? defaultStudio
  // Replayed events from older APIs may still carry a split header.
  const activityText = options?.filterLegacyActivityHeader ? createAgentActivityTextStream() : undefined
  let pending = ''
  let published = 0
  let precedingParagraph = ''
  function ordinaryIncrement(): string {
    if (/^[\s。]+$/u.test(pending)) return ''
    const start = pending.trimStart().replace(/^(?:(?:[-*+] |\d+[.)、] |#{1,6} )\s*)+/, '')
    const introductions = ['现在', '接下来', '正在', '已经', '然后', '我', '我们', '调用', '工具参数', '调用参数', '参数', '编译', '校验', '重新发起', '落库', '协议', '执行', '提交', '读取', '写入', '进入', '拿到', '正文完成', '正文已完成']
    const remainder = start.replace(/^(?:(?:现在|接下来|正在|已经|然后|我(?:将|会|先|需要|已)?|我们(?:将|会|先|需要|已)?)\s*)+/, '')
    const lower = start.toLowerCase()
    if ('[服务端历史发言时间'.startsWith(start) || start.startsWith('[服务端历史发言时间')) return ''
    if (studio && toolTemplateOpening.startsWith(lower) || studio && lower.startsWith(toolTemplateOpening) && !pending.includes('\n')) return ''
    if (!remainder || introductions.some(prefix => prefix.startsWith(remainder)) || isOperational(pending)
      || studio && (toolNarrationStarts.some(prefix => prefix.startsWith(lower)) || isToolNarrationLine(start))
      || /^(?:I|We)\b/.test(start) || /[`~<>[\]{}"“”「」『』‘’\n]/.test(pending)) {
      const plain = plainSentencePrefix.exec(pending)?.[0] ?? ''
      const increment = plain.slice(published)
      published += increment.length
      return increment
    }
    // A trailing ASCII token may still become a tool name or identifier.
    const metadata = pending.search(authorMetadataStart)
    const stable = (metadata < 0 ? pending : pending.slice(0, metadata)).replace(/[A-Za-z0-9_]+$/, '').trimEnd()
    const visible = projectAgentAuthorText(stable, studio, precedingParagraph)
    const increment = visible.slice(published)
    published = visible.length
    return increment
  }
  return {
    push(delta: string): string {
      pending += activityText ? activityText.push(delta) : delta
      if (!published && pending.trimStart().startsWith('[服务端历史发言时间')) {
        const prose = stripAssistantHistoryTime(pending)
        // Keep the full prefix until the first non-space token so that a line
        // break delivered in the next chunk cannot block normal streaming.
        if (!prose) return ''
        pending = prose
      }
      if (studio && isToolTemplateDraft(pending)) return ''
      const boundary = [...pending.matchAll(/\n[\t ]*\n/g)].at(-1)
      if (!boundary) return ordinaryIncrement()
      const end = boundary.index + boundary[0].length
      const complete = pending.slice(0, end)
      const introduction = complete.trimEnd().split(/\n\s*\n/).at(-1) ?? ''
      // An operation introduction ending in a colon owns the following payload;
      // publishing it now would lose classification context for that payload.
      if (isOperational(introduction) && /[=:：]\s*$/.test(introduction)) return ''
      // Examples and quotes can cross paragraph boundaries; wait for final.
      if ((complete.match(/```/g)?.length ?? 0) % 2 || (complete.match(/"/g)?.length ?? 0) % 2
        || (complete.match(/“/g)?.length ?? 0) !== (complete.match(/”/g)?.length ?? 0)
        || (complete.match(/「/g)?.length ?? 0) !== (complete.match(/」/g)?.length ?? 0)
        || (complete.match(/『/g)?.length ?? 0) !== (complete.match(/』/g)?.length ?? 0)
        || (complete.match(/‘/g)?.length ?? 0) !== (complete.match(/’/g)?.length ?? 0)
        || /<(?:invoke|tool_call|function_call|\s*[|｜]\s*[|｜]\s*DSML)/i.test(complete)
        || /<[^>]*$/.test(complete)
        || /^(?: {0,3})(?:`{3,}|~{3,})/m.test(complete)) return ''
      pending = pending.slice(end)
      const increment = projectAgentAuthorText(complete, studio, precedingParagraph).slice(published)
      precedingParagraph = serializedAgentToolContext(complete, precedingParagraph)
      published = 0
      return increment + ordinaryIncrement()
    },
    finish(): string {
      if (activityText) pending += activityText.finish(false)
      const text = projectAgentAuthorText(pending, studio, precedingParagraph).slice(published)
      pending = ''
      precedingParagraph = ''
      published = 0
      return text
    },
  }
}

// Message updates replace the changed part; completed parts retain their identity.
// Cache at this shared presentation boundary so store, transcript and copy do not
// repeatedly parse all previous prose on every new token. Weak keys retain no history.
const authorPartCache = new WeakMap<AgentMessagePart, AgentMessagePart | null>()
const streamingReasoningPartCache = new WeakMap<AgentMessagePart, AgentMessagePart | null>()

function projectAuthorPart(part: AgentMessagePart, streamingReasoning: boolean): AgentMessagePart | null {
  // Terminal reply transport remains an audit receipt, never an author activity card.
  if (part.type === 'tool-call' && part.toolName === 'task_respond') return null
  const cache = part.type === 'reasoning' && streamingReasoning ? streamingReasoningPartCache : authorPartCache
  if (cache.has(part)) return cache.get(part)!
  let projected: AgentMessagePart | null = part
  if (part.type === 'reasoning') {
    projected = publicAgentProgressPart(part)
  } else if (part.type === 'text') {
    // Older final replies may have stored a progress header in their text part.
    const text = projectAgentAuthorText(normalizeAgentFinalText(part.text))
    projected = text.trim()
      ? text === part.text ? part : { ...part, text } : null
  } else if (part.type === 'tool-call') {
    const title = getAgentToolPresentation(part.toolName).label
    const summary = part.summary ? projectAgentToolSummary(part.summary, part.status) : undefined
    projected = title === part.title && summary === part.summary ? part
      : { ...part, title, ...(summary !== undefined ? { summary } : {}) }
  }
  cache.set(part, projected)
  // The projected object can pass through another consumer before a new event.
  if (projected) cache.set(projected, projected)
  return projected
}

export function projectAgentAuthorParts(parts: readonly AgentMessagePart[], streamingReasoning = false, options?: { includePreparing?: boolean }): AgentMessagePart[] {
  const visible: AgentMessagePart[] = []
  for (const part of parts) {
    // Argument generation is a model stage, not an execution witness.
    if (part.type === 'tool-call' && part.preparing && !options?.includePreparing) continue
    if (part.type === 'tool-call' && part.toolName === 'execution_context_read'
      && (part.preparing || (part.args && typeof part.args === 'object' && 'toolNames' in part.args))) continue
    const projected = projectAuthorPart(part, streamingReasoning)
    if (projected) visible.push(projected)
  }
  return visible
}

/** An end-of-turn recap follows the tool results and keeps earlier progress text. */
export function appendAgentFinalTextAfterTools(parts: AgentMessagePart[], text: string): AgentMessagePart[] {
  const tail = parts.at(-1)
  if (!text) return parts
  if (tail?.type === 'text' && tail.text === text) {
    return tail.afterTools ? parts : [...parts.slice(0, -1), { ...tail, afterTools: true }]
  }
  return [...parts, { type: 'text', text, afterTools: true }]
}

export function projectAgentToolSummary(summary: string, status: string): string {
  const visible = projectAgentAuthorText(normalizeAgentProgressText(summary))
  if (/\b(?:Error|Exception|P\d{4}|HTTP|attempt|parser|workVersion)\b|\bat \S+\([^\n]+:\d+|[{}]/.test(visible)
    || !/[\p{Script=Han}]/u.test(visible)) {
    return status === 'failed' ? '本次操作未完成。请核对当前成果后重试，或调整要求。'
      : status === 'denied' ? '这项操作未获允许。请确认是否需要继续。' : ''
  }
  return visible
}

export function projectAgentAuthorMessage(message: AgentUIMessage): AgentUIMessage {
  return message.role === 'assistant' ? { ...message, parts: projectAgentAuthorParts(message.parts) } : message
}

export function getAgentAuthorMessageText(parts: readonly AgentMessagePart[]): string {
  return joinAgentAuthorText(projectAgentAuthorParts(parts))
}

export function joinAgentAuthorText(visibleParts: readonly AgentMessagePart[]): string {
  const text = visibleParts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n\n')
  // Leading indentation can be Markdown code and must survive copying.
  return /^(?:[ \t]*\r?\n)*(?: {4}| {0,3}\t)/u.test(text) ? text.trimEnd() : text.trim()
}
