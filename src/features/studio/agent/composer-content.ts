import type { ComposerReference } from './agentStore'

export const COMPOSER_REFERENCE_MIME = 'application/x-chevoink-reference'

export function serializeComposerReferenceTransfer(reference: Omit<ComposerReference, 'offset'>): string {
  return JSON.stringify(reference)
}

export function parseComposerReferenceTransfer(value: string): Omit<ComposerReference, 'offset'> | null {
  if (!value) return null
  try {
    const item = JSON.parse(value) as Partial<ComposerReference>
    if (
      typeof item.id !== 'string'
      || (item.kind !== 'chapter' && item.kind !== 'plan' && item.kind !== 'catalog' && item.kind !== 'memory')
      || typeof item.name !== 'string'
      || typeof item.text !== 'string'
      || typeof item.startLine !== 'number'
      || typeof item.endLine !== 'number'
    ) return null
    return {
      id: item.id,
      kind: item.kind,
      name: item.name,
      text: item.text,
      startLine: item.startLine,
      endLine: item.endLine,
    }
  } catch {
    return null
  }
}

function referenceLineLabel(reference: ComposerReference): string {
  // 记忆卡片没有行号概念，标签置空，由 referencePositionLabel 统一给出「卡片」文案
  if (reference.kind === 'memory' || reference.kind === 'agent') return ''
  return reference.startLine === reference.endLine
    ? `${reference.startLine}`
    : `${reference.startLine}-${reference.endLine}`
}

/** 引用 chip 右侧的位置文案：行号或「卡片」 */
export function referencePositionLabel(reference: ComposerReference): string {
  return reference.kind === 'memory' ? '卡片' : referenceLineLabel(reference)
}

/** 提示词中的引用后缀：记忆引用不带 L 行号 */
function referencePromptSuffix(reference: ComposerReference): string {
  return reference.kind === 'memory' || reference.kind === 'agent' ? '' : ` L${referenceLineLabel(reference)}`
}

/** Convert pre-unification drafts without rewriting already-admitted task bindings. */
export function normalizeComposerReference(reference: ComposerReference): ComposerReference {
  if (!reference.editRange) return reference
  const { editRange, ...rest } = reference
  return { ...rest, excerpt: true, offset: 0, source: rest.source ?? {
    id: editRange.chapterId,
    spans: [{ side: 'current', startLine: reference.startLine, endLine: reference.endLine,
      startOffset: editRange.start, endOffset: editRange.end }],
  } }
}

export function normalizeComposerReferences(references: ComposerReference[]): ComposerReference[] {
  return references.some(reference => reference.editRange) ? references.map(normalizeComposerReference) : references
}

export function referenceKindLabel(reference: ComposerReference): string {
  if (reference.kind === 'catalog') return '目录'
  if (reference.kind === 'plan') return '计划'
  if (reference.kind === 'agent') return '对话'
  if (reference.kind === 'memory') return '记忆'
  return '章节'
}

/** 按输入框中的真实位置组装提示词；已从 DOM 删除的引用不会进入请求。 */
export function buildComposerPrompt(draft: string, references: ComposerReference[]): string {
  return composeMessage(draft,references).prompt
}

export function composeMessage(draft:string,references:ComposerReference[]) {
  const normalized = normalizeComposerReferences(references).filter(ref=>!ref.context)
  // The tray is drawn above the editor and numbered in insertion order.
  // Keep those same ordinals even when inline document references are present.
  const excerpts = normalized.filter(reference => reference.excerpt)
  const ordered = normalized.filter(reference => !reference.excerpt).sort((left, right) => left.offset - right.offset)
  let cursor = 0
  const parts: string[] = excerpts.map((reference, index) => {
    const ordinal = index + 1
    const explicitSource = reference.source?.id
    // Existing excerpt IDs included a kind-qualified source in some versions.
    // Only use that evidence when it is actually present; never invent offsets.
    const recoveredSource = !explicitSource && reference.kind !== 'agent'
      ? reference.id.match(new RegExp(':' + reference.kind + ':([^:]+):'))?.[1] : undefined
    const sourceId = explicitSource ?? recoveredSource
    const locations = reference.source?.spans?.map(span => {
      const lines = span.startLine === span.endLine ? span.startLine : span.startLine + '-' + span.endLine
      return (span.side === 'before' ? '删除前' : '当前稿') + ' L' + lines + ' 字符偏移[' + span.startOffset + ',' + span.endOffset + ')'
    }).join('；')
    const position = locations ? '；位置：' + locations + '（LF 换行，UTF-16）' : referencePromptSuffix(reference)
    const label = '[用户引用 ' + ordinal + '｜' + referenceKindLabel(reference) + '：' + reference.name.replace(/[\r\n]+/g, ' ')
      + (sourceId ? '；来源ID：' + sourceId : '') + position
      + (reference.excerptEdited ? '；引用副本已由用户编辑，位置仍指原选文' : '')
      + '；选文字符数：' + reference.text.length + ']'
    return label + '\n' + reference.text + '\n[/用户引用 ' + ordinal + ']\n\n'
  })
  const prefix = parts.join('').length
  const additions:{offset:number;length:number}[]=[]
  for (const reference of ordered) {
    const offset = Math.max(cursor, Math.min(draft.length, reference.offset))
    parts.push(draft.slice(cursor, offset))
    parts.push(`\n\n[${referenceKindLabel(reference)}引用：${reference.name}${referencePromptSuffix(reference)}]\n${reference.text}\n\n`)
    additions.push({ offset,length:parts[parts.length-1].length })
    cursor = offset
  }
  parts.push(draft.slice(cursor))
  const raw = parts.join('')
  const prompt = raw.trim()
  const leading = raw.length-raw.trimStart().length
  function mapOffset(offset:number, before=false) {
    let value = prefix + offset - leading
    for (const part of additions) if (part.offset<offset || !before && part.offset===offset) value+=part.length
    return Math.max(0,Math.min(prompt.length,value))
  }
  return {prompt,mapOffset}
}

/** Presentation only. The original prompt is still used for provider input,
 * history, copying and replay. Length framing avoids consuming any selected
 * prose that happens to contain a literal quotation delimiter. */
export function displayComposerPrompt(prompt: string): string {
  let rest = prompt
  const excerpts: string[] = []
  const header = /^\[用户引用 (\d+)｜([^\r\n]+)；选文字符数：(\d+)\]\n/
  for (;;) {
    const match = header.exec(rest)
    if (!match) break
    const ordinal = excerpts.length + 1
    const length = Number(match[3])
    if (Number(match[1]) !== ordinal || !Number.isSafeInteger(length) || length > rest.length) return prompt
    const end = match[0].length + length
    const footer = '\n[/用户引用 ' + ordinal + ']'
    if (!rest.startsWith(footer, end)) return prompt
    const label = match[2].replace(/；(?:来源ID|位置|引用副本已由用户编辑).*$/, '')
    excerpts.push('[引用 ' + ordinal + '｜' + label + ']\n' + rest.slice(match[0].length, end))
    rest = rest.slice(end + footer.length)
    if (rest && !rest.startsWith('\n\n')) return prompt
    rest = rest.slice(2)
  }
  return excerpts.length ? [...excerpts, ...(rest ? [rest] : [])].join('\n\n') : prompt
}

export function formatReferenceLineLabel(reference: ComposerReference): string {
  return referenceLineLabel(reference)
}
