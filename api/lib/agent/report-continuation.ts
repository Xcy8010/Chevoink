import type { ChatMessage } from '../ai-service.js'
import { containsAgentProtocolInvocation, countReportChineseCharacters } from '../../../shared/agent-output.js'

const marker = '【续写报告】'
export const reportGuidance = '沿用已有材料与分析。接着上一段补写时，以【续写报告】开头，只输出尚缺的报告正文，系统合并后统一核验。若上次内容不适合作为报告开头，直接输出新的报告正文。重复段落、代码、网址和标点不计入汉字数，不重复执行已完成操作。'

// The provider view may lose the last reminder during compaction. Rebuild
// from the durable draft, without editing the saved transcript or receipts.
export function reportProjection(draft: string, minimum: number) {
  const progress = '报告已核验' + countReportChineseCharacters(draft) + '个汉字，至少需要' + minimum + '个汉字。'
  const tail = draft.slice(-400).replace(/^[\uDC00-\uDFFF]/u, '')
  return (messages: ChatMessage[]): ChatMessage[] => {
    const projected = messages.map(message => {
      if (message.role !== 'assistant' || message.toolCalls?.length || !message.content || message.content.length <= 400
        || !(message.content === draft || draft.startsWith(message.content + '\n\n'))) return message
      return { ...message, content: '[报告前文已保存，以下为段尾]\n' + message.content.slice(-400).replace(/^[\uDC00-\uDFFF]/u, '') }
    })
    const last = projected.at(-1)
    if (!projected.some(message => message.role === 'assistant' && message.content?.endsWith(tail))) {
      projected.push({ role: 'assistant', content: '[已保存报告末尾，仅供衔接]\n' + tail })
    }
    if (last?.role !== 'system' || !last.content.includes(reportGuidance) || last !== projected.at(-1)) {
      projected.push({ role: 'system', content: progress + reportGuidance })
    }
    return projected
  }
}

// An unmarked response stands alone. Never combine arbitrary conversation,
// a tool proposal, or a supplemental reply with an earlier report.
export function reportText(draft: string | undefined, text: string) {
  if (!draft || !text.trimStart().startsWith(marker) || containsAgentProtocolInvocation(text)) return text
  const next = text.trimStart().slice(marker.length).trim()
  if (!next) return ''
  const saved = new Set(draft.split(/\n\s*\n/u).map(p => p.trim()))
  const sections = next.split(/\n\s*\n/u).filter(p => !saved.has(p.trim()))
  return sections.length ? [draft, ...sections].join('\n\n') : ''
}
