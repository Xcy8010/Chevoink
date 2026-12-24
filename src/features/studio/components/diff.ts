export type DiffChunk = {
  kind: 'unchanged' | 'added' | 'removed'
  text: string
}

function normalizeLineEndings(value: string) {
  return value.replace(/\r\n/g, '\n')
}

function splitLines(value: string) {
  return normalizeLineEndings(value).split('\n')
}

function mergeDiffChunks(chunks: DiffChunk[]) {
  const merged: DiffChunk[] = []

  for (const chunk of chunks) {
    if (!chunk.text) {
      continue
    }

    const lastChunk = merged[merged.length - 1]
    if (lastChunk?.kind === chunk.kind) {
      lastChunk.text = `${lastChunk.text}\n${chunk.text}`
      continue
    }

    merged.push({ ...chunk })
  }

  return merged
}

export function buildDiffChunks(beforeText: string, afterText: string): DiffChunk[] {
  const beforeLines = splitLines(beforeText)
  const afterLines = splitLines(afterText)

  if (beforeLines.length === 1 && beforeLines[0] === '' && afterLines.length === 1 && afterLines[0] === '') {
    return []
  }

  if (beforeText === afterText) {
    return beforeText ? [{ kind: 'unchanged', text: beforeText }] : []
  }

  // Protect the editor from very large quadratic diffs.
  if (beforeLines.length * afterLines.length > 120000) {
    const fallbackChunks: DiffChunk[] = [
      beforeText ? { kind: 'removed' as const, text: beforeText } : null,
      afterText ? { kind: 'added' as const, text: afterText } : null,
    ].filter(Boolean) as DiffChunk[]

    return mergeDiffChunks(fallbackChunks)
  }

  const lcs: number[][] = Array.from({ length: beforeLines.length + 1 }, () =>
    Array.from<number>({ length: afterLines.length + 1 }).fill(0),
  )

  for (let beforeIndex = beforeLines.length - 1; beforeIndex >= 0; beforeIndex -= 1) {
    for (let afterIndex = afterLines.length - 1; afterIndex >= 0; afterIndex -= 1) {
      lcs[beforeIndex][afterIndex] =
        beforeLines[beforeIndex] === afterLines[afterIndex]
          ? lcs[beforeIndex + 1][afterIndex + 1] + 1
          : Math.max(lcs[beforeIndex + 1][afterIndex], lcs[beforeIndex][afterIndex + 1])
    }
  }

  const chunks: DiffChunk[] = []
  let beforeIndex = 0
  let afterIndex = 0

  while (beforeIndex < beforeLines.length && afterIndex < afterLines.length) {
    if (beforeLines[beforeIndex] === afterLines[afterIndex]) {
      chunks.push({
        kind: 'unchanged',
        text: beforeLines[beforeIndex],
      })
      beforeIndex += 1
      afterIndex += 1
      continue
    }

    if (lcs[beforeIndex + 1][afterIndex] >= lcs[beforeIndex][afterIndex + 1]) {
      chunks.push({
        kind: 'removed',
        text: beforeLines[beforeIndex],
      })
      beforeIndex += 1
      continue
    }

    chunks.push({
      kind: 'added',
      text: afterLines[afterIndex],
    })
    afterIndex += 1
  }

  while (beforeIndex < beforeLines.length) {
    chunks.push({
      kind: 'removed',
      text: beforeLines[beforeIndex],
    })
    beforeIndex += 1
  }

  while (afterIndex < afterLines.length) {
    chunks.push({
      kind: 'added',
      text: afterLines[afterIndex],
    })
    afterIndex += 1
  }

  return mergeDiffChunks(chunks)
}

// —— 以下为 IDE 式分块审查所需的 hunk 级 diff ——
// 与 buildDiffChunks 不同：逐行保留（含空行）、不做丢行合并，保证能精确重建 before/after 原文

type DiffOp = {
  kind: 'unchanged' | 'added' | 'removed'
  line: string
}

export type ReviewDiffSegment = {
  kind: 'unchanged' | 'added' | 'removed'
  text: string
  /** 所属变更块序号（0 基）；未变更片段为 null */
  hunkIndex: number | null
}

function buildDiffOps(beforeText: string, afterText: string): DiffOp[] {
  const beforeLines = splitLines(beforeText)
  const afterLines = splitLines(afterText)

  if (normalizeLineEndings(beforeText) === normalizeLineEndings(afterText)) {
    return beforeLines.map((line) => ({ kind: 'unchanged' as const, line }))
  }

  // 超大文本退化为整段替换，避免 O(n²) LCS 卡顿
  if (beforeLines.length * afterLines.length > 120000) {
    return [
      ...beforeLines.map((line) => ({ kind: 'removed' as const, line })),
      ...afterLines.map((line) => ({ kind: 'added' as const, line })),
    ]
  }

  const lcs: number[][] = Array.from({ length: beforeLines.length + 1 }, () =>
    Array.from<number>({ length: afterLines.length + 1 }).fill(0),
  )

  for (let beforeIndex = beforeLines.length - 1; beforeIndex >= 0; beforeIndex -= 1) {
    for (let afterIndex = afterLines.length - 1; afterIndex >= 0; afterIndex -= 1) {
      lcs[beforeIndex][afterIndex] =
        beforeLines[beforeIndex] === afterLines[afterIndex]
          ? lcs[beforeIndex + 1][afterIndex + 1] + 1
          : Math.max(lcs[beforeIndex + 1][afterIndex], lcs[beforeIndex][afterIndex + 1])
    }
  }

  const ops: DiffOp[] = []
  let beforeIndex = 0
  let afterIndex = 0

  while (beforeIndex < beforeLines.length && afterIndex < afterLines.length) {
    if (beforeLines[beforeIndex] === afterLines[afterIndex]) {
      ops.push({ kind: 'unchanged', line: beforeLines[beforeIndex] })
      beforeIndex += 1
      afterIndex += 1
      continue
    }

    if (lcs[beforeIndex + 1][afterIndex] >= lcs[beforeIndex][afterIndex + 1]) {
      ops.push({ kind: 'removed', line: beforeLines[beforeIndex] })
      beforeIndex += 1
      continue
    }

    ops.push({ kind: 'added', line: afterLines[afterIndex] })
    afterIndex += 1
  }

  while (beforeIndex < beforeLines.length) {
    ops.push({ kind: 'removed', line: beforeLines[beforeIndex] })
    beforeIndex += 1
  }

  while (afterIndex < afterLines.length) {
    ops.push({ kind: 'added', line: afterLines[afterIndex] })
    afterIndex += 1
  }

  return ops
}

/** 构建审查视图片段：连续的变更行归入同一个 hunk（变更块），供逐块导航与定夺 */
export function buildReviewDiff(beforeText: string, afterText: string): {
  segments: ReviewDiffSegment[]
  hunkCount: number
} {
  const ops = buildDiffOps(beforeText, afterText)
  const segments: ReviewDiffSegment[] = []
  let hunkCount = 0
  let inHunk = false

  for (const op of ops) {
    const isChange = op.kind !== 'unchanged'
    if (isChange && !inHunk) {
      inHunk = true
      hunkCount += 1
    }
    if (!isChange) {
      inHunk = false
    }

    const hunkIndex = isChange ? hunkCount - 1 : null
    const lastSegment = segments[segments.length - 1]
    if (lastSegment && lastSegment.kind === op.kind && lastSegment.hunkIndex === hunkIndex) {
      lastSegment.text = `${lastSegment.text}\n${op.line}`
      continue
    }

    segments.push({ kind: op.kind, text: op.line, hunkIndex })
  }

  return { segments, hunkCount }
}

/** Display empty documents without inventing an added or removed blank row. */
export function buildDisplayDiff(before: string, after: string): ReviewDiffSegment[] {
  if (!before && after) return [{ kind: 'added', text: after, hunkIndex: 0 }]
  if (before && !after) return [{ kind: 'removed', text: before, hunkIndex: 0 }]
  return buildReviewDiff(before, after).segments
}

/** 审查视图单次渲染的行数上限：超过后默认截断并提供「展开完整对比」，避免单次渲染超大 DOM */
export const REVIEW_DIFF_LINE_LIMIT = 2000

/** 统计 diff 片段总行数（供截断渲染判定） */
export function countReviewDiffLines(segments: ReviewDiffSegment[]): number {
  return segments.reduce((total, segment) => total + segment.text.split('\n').length, 0)
}

/**
 * 按用户对第 hunkIndex 个变更块的定夺重建基线与结果：
 * - accept（采纳）：把该块的新内容写进基线 before，结果 after 不变
 * - reject（撤回）：把该块从结果 after 中还原为旧内容，基线 before 不变
 */
export function resolveReviewHunk(
  beforeText: string,
  afterText: string,
  hunkIndex: number,
  decision: 'accept' | 'reject',
): { before: string; after: string } {
  const ops = buildDiffOps(beforeText, afterText)
  const beforeLines: string[] = []
  const afterLines: string[] = []
  let currentHunk = -1
  let inHunk = false

  for (const op of ops) {
    const isChange = op.kind !== 'unchanged'
    if (isChange && !inHunk) {
      inHunk = true
      currentHunk += 1
    }
    if (!isChange) {
      inHunk = false
    }
    const inTarget = isChange && currentHunk === hunkIndex

    if (op.kind === 'unchanged') {
      beforeLines.push(op.line)
      afterLines.push(op.line)
      continue
    }

    if (op.kind === 'removed') {
      // 基线独有的行：采纳目标块=从基线剔除；撤回目标块=同时还原到结果里
      if (!inTarget) {
        beforeLines.push(op.line)
        continue
      }
      if (decision === 'accept') {
        continue
      }
      beforeLines.push(op.line)
      afterLines.push(op.line)
      continue
    }

    // added：结果独有的行：采纳目标块=写进基线；撤回目标块=从结果剔除
    if (!inTarget) {
      afterLines.push(op.line)
      continue
    }
    if (decision === 'reject') {
      continue
    }
    beforeLines.push(op.line)
    afterLines.push(op.line)
  }

  return { before: beforeLines.join('\n'), after: afterLines.join('\n') }
}


/** Paragraph review units are distinct from the contiguous line hunks used by
 * legacy review receipts. Each nonblank changed paragraph owns its surrounding
 * blank separator lines, and old/new paragraphs in an unmatched block pair by
 * ordinal. Excess old/new paragraphs and blank-only edits remain reviewable. */
export type ParagraphReviewRow = {
  kind: 'unchanged' | 'added' | 'removed'
  text: string
  unitIndex: number | null
  unitAnchor: boolean
}

type ParagraphReviewPart = { before: string[]; after: string[]; changed: boolean }

function paragraphPieces(lines: string[]): string[][] {
  const pieces: string[][] = []
  let pending: string[] = []
  for (const line of lines) {
    pending.push(line)
    if (line.trim()) {
      pieces.push(pending)
      pending = []
    }
  }
  if (pending.length) {
    if (pieces.length) pieces[pieces.length - 1].push(...pending)
    else pieces.push(pending)
  }
  return pieces
}

// Exact LCS in bounded memory. Myers traces stay small for ordinary manuscript
// edits; highly divergent chapters use the linear-space Hirschberg recurrence.
function exactLargeParagraphOps(a: string[], b: string[]): DiffOp[] {
  const limit = Math.min(a.length + b.length, 512)
  const offset = limit + 1
  let frontier = new Int32Array(2 * limit + 3).fill(-1)
  frontier[offset + 1] = 0
  const trace: Int32Array[] = []
  for (let d = 0; d <= limit; d++) {
    const current = frontier.slice()
    for (let k = -d; k <= d; k += 2) {
      const index = offset + k
      let x = k === -d || (k !== d && frontier[index - 1] < frontier[index + 1]) ? frontier[index + 1] : frontier[index - 1] + 1
      let y = x - k
      while (x < a.length && y < b.length && a[x] === b[y]) { x++; y++ }
      current[index] = x
      if (x >= a.length && y >= b.length) {
        const ops: DiffOp[] = []
        for (let step = d; step > 0; step--) {
          const prev = trace[step - 1], diagonal = x - y
          const prevK = diagonal === -step || (diagonal !== step && prev[offset + diagonal - 1] < prev[offset + diagonal + 1]) ? diagonal + 1 : diagonal - 1
          const prevX = prev[offset + prevK], prevY = prevX - prevK
          while (x > prevX && y > prevY) { ops.push({ kind: 'unchanged', line: a[--x] }); y-- }
          if (x === prevX) ops.push({ kind: 'added', line: b[--y] })
          else ops.push({ kind: 'removed', line: a[--x] })
        }
        while (x > 0 && y > 0) { ops.push({ kind: 'unchanged', line: a[--x] }); y-- }
        return ops.reverse()
      }
    }
    trace.push(current)
    frontier = current
  }

  const ops: DiffOp[] = []
  function scores(alo: number, ahi: number, blo: number, bhi: number, reverse: boolean) {
    const n = bhi - blo
    const row = new Uint32Array(n + 1)
    for (let i = 0; i < ahi - alo; i++) {
      let diagonal = 0
      const line = a[reverse ? ahi - 1 - i : alo + i]
      for (let j = 1; j <= n; j++) {
        const previous = row[j]
        row[j] = line === b[reverse ? bhi - j : blo + j - 1] ? diagonal + 1 : Math.max(previous, row[j - 1])
        diagonal = previous
      }
    }
    return row
  }
  function split(alo: number, ahi: number, blo: number, bhi: number): number {
    const middle = (alo + ahi) >> 1
    const forward = scores(alo, middle, blo, bhi, false)
    const backward = scores(middle, ahi, blo, bhi, true)
    let best = -1, at = 0
    for (let j = 0; j <= bhi - blo; j++) {
      const score = forward[j] + backward[bhi - blo - j]
      if (score > best) { best = score; at = j }
    }
    return blo + at
  }
  function walk(alo: number, ahi: number, blo: number, bhi: number) {
    if (alo === ahi) { for (let j = blo; j < bhi; j++) ops.push({ kind: 'added', line: b[j] }); return }
    if (blo === bhi) { for (let i = alo; i < ahi; i++) ops.push({ kind: 'removed', line: a[i] }); return }
    if (ahi - alo === 1) {
      let match = blo
      while (match < bhi && b[match] !== a[alo]) match++
      if (match === bhi) { ops.push({ kind: 'removed', line: a[alo] }); walk(ahi, ahi, blo, bhi); return }
      walk(ahi, ahi, blo, match)
      ops.push({ kind: 'unchanged', line: a[alo] })
      walk(ahi, ahi, match + 1, bhi)
      return
    }
    const middle = (alo + ahi) >> 1
    const at = split(alo, ahi, blo, bhi)
    walk(alo, middle, blo, at)
    walk(middle, ahi, at, bhi)
  }
  // Disjoint lines need no quadratic recurrence.
  const candidates = new Set(b)
  if (!a.some(line => candidates.has(line))) return [...a.map(line => ({ kind: 'removed' as const, line })), ...b.map(line => ({ kind: 'added' as const, line }))]
  walk(0, a.length, 0, b.length)
  return ops
}

function paragraphReviewOps(before: string, after: string): DiffOp[] {
  const old = before ? splitLines(before) : []
  const next = after ? splitLines(after) : []
  let prefix = 0, suffix = 0
  while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix++
  while (suffix < old.length - prefix && suffix < next.length - prefix &&
    old[old.length - suffix - 1] === next[next.length - suffix - 1]) suffix++
  const a = old.slice(prefix, old.length - suffix), b = next.slice(prefix, next.length - suffix)
  const identical = (line: string): DiffOp => ({ kind: 'unchanged', line })
  const removed = (line: string): DiffOp => ({ kind: 'removed', line })
  const added = (line: string): DiffOp => ({ kind: 'added', line })
  let middle: DiffOp[]
  if (!a.length) middle = b.map(added)
  else if (!b.length) middle = a.map(removed)
  else if (a.length * b.length <= 120000) middle = buildDiffOps(a.join('\n'), b.join('\n'))
  else middle = exactLargeParagraphOps(a, b)

  return [...old.slice(0, prefix).map(identical), ...middle, ...old.slice(old.length - suffix).map(identical)]
}

function paragraphReviewParts(before: string, after: string): ParagraphReviewPart[] {
  const ops = paragraphReviewOps(before, after)
  const parts: ParagraphReviewPart[] = []
  let old: string[] = [], next: string[] = []
  const flush = () => {
    if (!old.length && !next.length) return
    const removed = paragraphPieces(old), added = paragraphPieces(next)
    for (let index = 0; index < Math.max(removed.length, added.length); index++) {
      parts.push({ before: removed[index] ?? [], after: added[index] ?? [], changed: true })
    }
    old = []
    next = []
  }
  for (const op of ops) {
    if (op.kind === 'unchanged') {
      flush()
      parts.push({ before: [op.line], after: [op.line], changed: false })
    } else if (op.kind === 'removed') old.push(op.line)
    else next.push(op.line)
  }
  flush()
  return parts
}

function reviewUnitAnchor(lines: string[]) {
  const index = lines.findIndex(line => Boolean(line.trim()))
  return index < 0 ? 0 : index
}

export function buildParagraphReviewRows(before: string, after: string): ParagraphReviewRow[] {
  let unitIndex = 0
  return paragraphReviewParts(before, after).flatMap<ParagraphReviewRow>(part => {
    if (!part.changed) return part.after.map(text => ({ kind: 'unchanged' as const, text, unitIndex: null, unitAnchor: false }))
    const unit = unitIndex++
    const oldAnchor = reviewUnitAnchor(part.before), newAnchor = reviewUnitAnchor(part.after)
    return [
      ...part.before.map((text, index) => ({ kind: 'removed' as const, text, unitIndex: unit, unitAnchor: index === oldAnchor && !part.after.length })),
      ...part.after.map((text, index) => ({ kind: 'added' as const, text, unitIndex: unit, unitAnchor: index === newAnchor })),
    ]
  })
}

export function resolveParagraphReview(before: string, after: string, unitIndex: number, decision: 'accept' | 'reject') {
  const original: string[] = [], revised: string[] = []
  let current = 0
  for (const part of paragraphReviewParts(before, after)) {
    const selected = part.changed && current++ === unitIndex
    original.push(...(selected && decision === 'accept' ? part.after : part.before))
    revised.push(...(selected && decision === 'reject' ? part.before : part.after))
  }
  return { before: original.join('\n'), after: revised.join('\n') }
}

/** Apply an author's edit to one current-side line, retaining the
 * immediately pre-edit current line as its comparison baseline. */
export function editParagraphReview(before: string, after: string, lineIndex: number, expected: string, replacement: string) {
  if (after === '') return lineIndex === 0 && expected === '' ? { before, after: replacement } : null
  const original: string[] = [], revised: string[] = []
  let current = 0, found = false
  for (const part of paragraphReviewParts(before, after)) {
    const local = lineIndex - current
    current += part.after.length
    if (local >= 0 && local < part.after.length) {
      if (part.after[local] !== expected) return null
      const edited = part.after.slice()
      edited.splice(local, 1, ...splitLines(replacement))
      original.push(...part.after)
      revised.push(...edited)
      found = true
    } else {
      original.push(...part.before)
      revised.push(...part.after)
    }
  }
  return found ? { before: original.join('\n'), after: revised.join('\n') } : null
}

// A row textarea contains its own text, not the separator to its neighbour.
export function removeInlineBoundary(source: string, line: number, expected: string, replacement: string, backward: boolean) {
  const starts = [0]
  for (const match of source.matchAll(/\r?\n/g)) starts.push(match.index! + match[0].length)
  const start = starts[line]
  if (start === undefined) return null
  const following = starts[line + 1]
  const end = following === undefined ? source.length : following - (source.slice(following - 2, following) === '\r\n' ? 2 : 1)
  if (source.slice(start, end) !== expected) return null
  const edited = source.slice(0, start) + replacement + source.slice(end)
  if (backward) {
    if (!start) return null
    const at = start - (source.slice(start - 2, start) === '\r\n' ? 2 : 1)
    return { content: edited.slice(0, at) + edited.slice(start), caret: at, exact: replacement === expected ? { start: at, end: start, replacement: '' } : { start: at, end, replacement } }
  }
  if (following === undefined) return null
  const at = start + replacement.length
  return { content: edited.slice(0, at) + edited.slice(at + following - end), caret: at, exact: replacement === expected ? { start: end, end: following, replacement: '' } : { start, end: following, replacement } }
}
