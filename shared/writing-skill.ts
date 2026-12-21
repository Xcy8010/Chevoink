import type { AgentSkillDraftInput, AgentSkillPhase } from './contracts/skill-contracts.js'

// SKILL.md files can contain arbitrary tool declarations. Only the two text
// fields used by a writing skill belong in its title and instructions.
function frontText(front: string, field: 'name' | 'description') {
  const lines = front.split('\n')
  const index = lines.findIndex(line => line.toLowerCase().startsWith(field + ':'))
  if (index < 0) return ''
  const first = lines[index].slice(field.length + 1).trim()
  const block = /^[|>][-+]?$/.test(first)
  const value = block ? [] : [first]
  for (const line of lines.slice(index + 1)) {
    if (/^\S/.test(line)) break
    if (line.trim()) value.push(line.trim())
  }
  return value.join(first.startsWith('|') ? '\n' : ' ').replace(/^(['"])([\s\S]*)\1$/, '$2').trim()
}

export function readWritingTemplate(filename: string, source: string) {
  if (!/\.(md|markdown|txt)$/i.test(filename)) throw new Error('请选择 Markdown 或 TXT 文件。')
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (!text || text.includes('\0') || text.includes('\uFFFD')) throw new Error('无法读取正文，请使用 UTF-8 文本。')
  const front = text.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/)
  const id = frontText(front?.[1] ?? '', 'name')
  const description = frontText(front?.[1] ?? '', 'description')
  const body = text.slice(front?.[0].length ?? 0).trim()
  const heading = body.match(/^#[ \t]+([^\n]+)(?:\n|$)/)
  const title = heading?.[1].trim() ?? ''
  const name = /^[a-z0-9-]+$/.test(id) && /\p{Script=Han}/u.test(title)
    ? title : id || title || filename.replace(/\.[^.]+$/, '').trim()
  const rules = body.slice(heading?.[0].length ?? 0).trim()
  const instructions = description && !rules.startsWith(description) ? description + '\n\n' + rules : rules
  if (!rules) throw new Error('文件中没有写作要求。')
  if (name.length > 120 || instructions.length > 12000) throw new Error('技能名称最多 120 字，写作要求最多 12000 字。')
  return { name, instructions }
}

const topics: [AgentSkillPhase, RegExp][] = [
  ['critique', /审稿|审阅|审查|复查|核查|检查|校对/],
  ['revision', /润色|改写|修订|改稿/],
  ['plan', /大纲|细纲|卷纲|分卷|世界观|人物设定|规划/],
]
export function writingDraft(name: string, instructions: string): AgentSkillDraftInput {
  const scenario = instructions.match(/^(?:#{1,4}[ \t]*)?(?:适用场景|何时使用|适用范围|When to use)[：:]?[ \t]*\n?[ \t]*(.+)/im)?.[1]
  const conditions = scenario?.split(/[、，,；;|]/).map(s => s.replace(/^[-*]\s+/, '').trim()).filter(Boolean) ?? []
  const summary = instructions.split('\n').find(line => line.trim() && !line.startsWith('#'))?.trim() ?? name
  const phase = topics.find(([, pattern]) => pattern.test(name + (scenario ?? '')))?.[0]
    ?? topics.find(([, pattern]) => pattern.test(summary))?.[0] ?? 'draft'
  const intent = phase === 'critique' ? 'review' : phase === 'revision' ? 'revise' : phase === 'plan' ? 'plan' : 'write'
  const writeAndReview = phase === 'critique' && /(?:写作|创作|写|续写)(?:正文|对白|对话|场景|章节|时)/u.test(scenario ?? summary)
  const trigger = conditions.length ? conditions : (name + ' ' + summary).match(/对话|对白|悬疑|追逐|打斗|伏笔|战斗|反转|场景|大纲|细纲|分卷|卷纲|润色|改写|审稿|审查|审阅|复查|校对|设定/g)
    ?? (phase === 'draft' ? ['写一章', '写正文', '续写', '接着写'] : [])
  return {
    name, description: summary.slice(0, 500),
    phases: writeAndReview ? ['draft','critique'] : [phase], intents: writeAndReview ? ['write','review'] : [intent],
    modes: writeAndReview ? ['build','review'] : [intent === 'review' || intent === 'plan' ? intent : 'build'],
    instructions: writeAndReview ? { draft:instructions, critique:instructions } : { [phase]: instructions },
    triggerPhrases: [...new Set([name, ...trigger].map(s => s.slice(0, 80)))].slice(0, 24),
    negativeTriggerPhrases: ['只整理目录', '不要使用技能'], priority: 70,
  }
}
