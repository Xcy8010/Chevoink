import { lexAuthorWritingRequest } from '../author-writing-request.js'

// Separate a request to use a named skill from examples in the manuscript.
// Keep quoted skill names when the author explicitly refers to a skill.
function skillRequestText(prompt: string, catalog: readonly { name: string; id: string }[]) {
  const { masked, quoted } = lexAuthorWritingRequest(prompt)
  if (!quoted.length || !catalog.length) return masked
  const names = new Set(catalog.flatMap(skill => [skill.name, skill.id]))
  const chars = masked.split('')
  for (const span of quoted) {
    if (!span.closed || span.kind === 'code') continue
    const value = prompt.slice(span.contentStart, span.contentEnd)
    if (!names.has(value) || !(/(?:用|按|启用|禁用|跳过|技能)\s*$/u.test(masked.slice(0, span.start))
      || /^\s*技能/u.test(masked.slice(span.end)))) continue
    for (let i = span.contentStart; i < span.contentEnd; i++) chars[i] = prompt[i]
  }
  return chars.join('')
}

const declinesSkill = /(?:不要|无需|禁止|不必|别|不想|不)(?:再|进行|做|用技能)?(?:调用|使用|用|按|审查|检查|审阅|审稿|复查|校对|启用)|跳过|禁用|(?:不要|无需|不必)(?:再|进行|做)?(?:人类感|质量|衔接|连续性)检查/u

export function skillRequest(prompt: string, catalog: readonly { name: string; id: string }[] = []) {
  const text = skillRequestText(prompt, catalog)
  const clauses = text.replace(/(?:不要|别|不得|不能|不必|不)跳过/gu, '').split(/[，,。！？;；\n]/u)
  const declined = clauses.filter(line => declinesSkill.test(line))
  const affirmative = declined.length ? clauses.filter(line => !declinesSkill.test(line)).join('，') : text
  return { text, affirmative, declined }
}
