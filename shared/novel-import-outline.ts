/** Long chapters use only source-aligned candidate lines. Never send a truncated body. */
export function importOutline(content: string) {
  if (content.length <= 7000) return null
  const lines: string[] = []
  const offsets = new Set([0])
  let size = 0
  let fence = ''
  for (const match of content.matchAll(/^[^\n]+/gm)) {
    const raw = match[0]
    const line = raw.trim()
    const delimiter = /^(?:`{3,}|~{3,})/.exec(line)?.[0]
    if (delimiter && !fence) { fence = delimiter; continue }
    if (fence) {
      if (delimiter?.startsWith(fence) && line === delimiter) fence = ''
      continue
    }
    if (!line || line.length > 96 || /^(?: {4}|\t)/.test(raw) || /^(?:>|[-+*] |\[)/.test(line)) continue
    if (!/^(?:#{1,6}\s|\*\*|__|第|[\d０-９一二三四五六七八九十百]+[.、：: \t]|卷|章|序|楔子|尾声|番外|chapter\s)/i.test(line)) continue
    const candidate = match.index + ' ' + line
    size += candidate.length + 1
    if (size > 7000) return null
    offsets.add(match.index)
    lines.push(candidate)
  }
  if (offsets.size < 2) return null
  return { text: lines.join('\n'), offsets }
}
