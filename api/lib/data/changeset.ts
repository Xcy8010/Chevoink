import { createHash, randomUUID } from 'node:crypto'

import type { ChangeSet as PrismaChangeSet, ChangeSetPatch as PrismaChangeSetPatch, Prisma } from '@prisma/client'

import {
  changeSetSchema,
  type ApplyChangeSetRequest,
  type BulkReplacePreviewRequest,
  type ChangeSet,
  type ChangeSetValidation,
  type ProjectSearchMatch,
  type ProjectSearchRequest,
  type ProjectSearchResult,
} from '../../../shared/contracts/index.js'
import { DataAccessError, prisma } from '../prisma.js'
import { activeChapterScope, ensureNovelOwner, recalculateNovelStats } from './internal.js'
import { lockNovelActiveScope } from './novel-write-lock.js'
import { plainChapterTitle } from '../../../shared/structure/chapter-title.js'

type ChangeSetRecord = PrismaChangeSet & { patches: PrismaChangeSetPatch[] }

const INTERNAL_REBASE_VALIDATION = 'INTERNAL_BULK_REPLACE_OPERATION'
const INTERNAL_AUTHOR_APPLICATION = 'INTERNAL_AUTHOR_CHANGESET_APPLICATION'

type BulkReplaceRebaseOperation = Pick<BulkReplacePreviewRequest, 'query' | 'replacement' | 'caseSensitive' | 'preserveQuotedText'>

function readRebaseOperation(validations: Prisma.JsonValue): BulkReplaceRebaseOperation | null {
  if (!Array.isArray(validations)) return null
  const entry = validations.find((item) => item && typeof item === 'object' && !Array.isArray(item) && item.code === INTERNAL_REBASE_VALIDATION)
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.message !== 'string') return null
  try {
    const parsed = JSON.parse(entry.message) as Partial<BulkReplaceRebaseOperation>
    if (typeof parsed.query !== 'string' || typeof parsed.replacement !== 'string') return null
    return {
      query: parsed.query,
      replacement: parsed.replacement,
      caseSensitive: parsed.caseSensitive !== false,
      preserveQuotedText: parsed.preserveQuotedText === true,
    }
  } catch {
    return null
  }
}

function hashValue(value: string | null): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
export { hashValue as changeSetFieldHash }

export function changeSetBaselineHash(value: ChangeSet): string {
  return createHash('sha256').update(JSON.stringify({ id: value.id, novelId: value.novelId, taskSpecId: value.taskSpecId,
    status: value.status, baseRevision: value.baseRevision, patches: [...value.patches].sort((a, b) => a.id.localeCompare(b.id)),
    validations: value.validations, snapshotId: value.snapshotId ?? null })).digest('hex')
}

function toChangeSet(record: ChangeSetRecord): ChangeSet {
  const validations = Array.isArray(record.validations)
    ? record.validations.filter((item) => !(item && typeof item === 'object' && !Array.isArray(item) && (item.code === INTERNAL_REBASE_VALIDATION || item.code === INTERNAL_AUTHOR_APPLICATION)))
    : []
  return changeSetSchema.parse({
    id: record.id,
    novelId: record.novelId,
    taskSpecId: record.taskSpecId,
    status: record.status,
    baseRevision: record.baseRevision,
    patches: record.patches.map((patch) => ({
      id: patch.id,
      targetType: patch.targetType,
      targetId: patch.targetId,
      field: patch.field,
      beforeHash: patch.beforeHash,
      expectedRevision: patch.expectedRevision,
      appliedRevision: patch.appliedRevision,
      anchor: patch.anchor ?? undefined,
      before: patch.before,
      after: patch.after,
      reason: patch.reason,
      selected: patch.selected,
    })),
    validations,
    snapshotId: record.snapshotId ?? undefined,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  })
}

function exactMatches(value: string, query: string, caseSensitive: boolean) {
  const source = caseSensitive ? value : value.toLocaleLowerCase()
  const needle = caseSensitive ? query : query.toLocaleLowerCase()
  const matches: Array<{ offset: number; length: number; confidence: number }> = []
  let cursor = 0
  while (cursor <= source.length - needle.length) {
    const offset = source.indexOf(needle, cursor)
    if (offset < 0) break
    matches.push({ offset, length: query.length, confidence: 1 })
    cursor = offset + Math.max(1, needle.length)
  }
  return matches
}

function regexMatches(value: string, pattern: string, caseSensitive: boolean) {
  if (/\([^)]*[+*][^)]*\)[+*{]|(?:\+\+|\*\*|\+\*|\*\+)/u.test(pattern)) {
    throw new DataAccessError(400, 'UNSAFE_SEARCH_PATTERN', '正则表达式包含高风险嵌套量词，请简化后重试。')
  }
  let regex: RegExp
  try {
    regex = new RegExp(pattern, caseSensitive ? 'gu' : 'giu')
  } catch {
    throw new DataAccessError(400, 'INVALID_SEARCH_PATTERN', '正则表达式格式不正确。')
  }
  if (new RegExp(pattern, caseSensitive ? 'u' : 'iu').test('')) {
    throw new DataAccessError(400, 'INVALID_SEARCH_PATTERN', '正则表达式不能匹配空字符串。')
  }
  return [...value.matchAll(regex)].map((match) => ({
    offset: match.index,
    length: match[0].length,
    confidence: 1,
  }))
}

function trigrams(value: string): Set<string> {
  const normalized = `  ${value.toLocaleLowerCase()}  `
  const result = new Set<string>()
  for (let index = 0; index <= normalized.length - 3; index += 1) result.add(normalized.slice(index, index + 3))
  return result
}

function diceSimilarity(left: string, right: string): number {
  const a = trigrams(left)
  const b = trigrams(right)
  let overlap = 0
  for (const gram of a) if (b.has(gram)) overlap += 1
  return a.size + b.size === 0 ? 1 : (2 * overlap) / (a.size + b.size)
}

function fuzzyMatches(value: string, query: string) {
  const segments = value.split(/(?<=[。！？!?\n])/u)
  let cursor = 0
  return segments
    .map((segment) => {
      const offset = cursor
      cursor += segment.length
      return { offset, length: segment.length, confidence: diceSimilarity(segment.trim(), query) }
    })
    .filter((match) => match.length > 0 && match.confidence >= 0.22)
    .sort((left, right) => right.confidence - left.confidence)
    .slice(0, 5)
}

function collectFieldMatches(
  value: string,
  query: string,
  mode: ProjectSearchRequest['mode'],
  caseSensitive: boolean,
) {
  if (mode === 'regex') return regexMatches(value, query, caseSensitive)
  if (mode === 'fuzzy') return fuzzyMatches(value, query)
  return exactMatches(value, query, caseSensitive)
}

export async function searchProjectData(
  userId: string,
  novelId: string,
  input: ProjectSearchRequest,
  transaction: Prisma.TransactionClient = prisma,
): Promise<ProjectSearchResult> {
  await ensureNovelOwner(userId, novelId, transaction)
  const lexicalOr: Prisma.ChapterWhereInput[] = input.mode === 'exact'
    ? input.fields.map((field) => ({
        [field]: {
          contains: input.query,
          ...(input.caseSensitive ? {} : { mode: 'insensitive' as const }),
        },
      }))
    : []
  const chapters = await transaction.chapter.findMany({
    where: {
      ...activeChapterScope(novelId),
      volumeId: input.volumeIds?.length ? { in: input.volumeIds } : undefined,
      id: input.chapterIds?.length ? { in: input.chapterIds } : undefined,
      OR: lexicalOr.length ? lexicalOr : undefined,
    },
    orderBy: { orderIndex: 'asc' },
    include: { volume: { select: { title: true } } },
  })

  const matches: ProjectSearchMatch[] = []
  let total = 0
  for (const chapter of chapters) {
    for (const field of input.fields) {
      const value = field === 'summary' ? chapter.summary ?? '' : chapter[field]
      for (const found of collectFieldMatches(value, input.query, input.mode, input.caseSensitive)) {
        total += 1
        if (matches.length >= input.limit) continue
        const contextRadius = 72
        matches.push({
          chapterId: chapter.id,
          chapterTitle: chapter.title,
          volumeId: chapter.volumeId,
          volumeTitle: chapter.volume.title,
          field,
          offset: found.offset,
          length: found.length,
          contextBefore: value.slice(Math.max(0, found.offset - contextRadius), found.offset),
          match: value.slice(found.offset, found.offset + found.length),
          contextAfter: value.slice(found.offset + found.length, found.offset + found.length + contextRadius),
          revision: chapter.revision,
          confidence: Math.round(found.confidence * 1000) / 1000,
        })
      }
    }
  }

  return {
    query: input.query,
    mode: input.mode,
    total,
    truncated: total > matches.length,
    indexState: 'fresh',
    matches,
  }
}

function buildQuoteMask(value: string): boolean[] {
  const mask = Array.from({ length: value.length }, () => false)
  const pairs: Record<string, string> = { '“': '”', '‘': '’', '「': '」', '『': '』' }
  const stack: string[] = []
  let asciiQuote: '"' | "'" | null = null
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]
    if (character === '"' || character === "'") asciiQuote = asciiQuote === character ? null : character
    else if (pairs[character]) stack.push(pairs[character])
    else if (stack.at(-1) === character) stack.pop()
    mask[index] = stack.length > 0 || asciiQuote !== null || Object.prototype.hasOwnProperty.call(pairs, character)
  }
  return mask
}

function replaceExact(
  value: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
  preserveQuotedText: boolean,
) {
  const quoteMask = preserveQuotedText ? buildQuoteMask(value) : []
  const found = exactMatches(value, query, caseSensitive)
  let cursor = 0
  let after = ''
  let replaced = 0
  let excluded = 0
  let firstOffset = -1
  for (const match of found) {
    const insideQuote = preserveQuotedText && quoteMask.slice(match.offset, match.offset + match.length).some(Boolean)
    after += value.slice(cursor, match.offset)
    if (insideQuote) {
      after += value.slice(match.offset, match.offset + match.length)
      excluded += 1
    } else {
      after += replacement
      replaced += 1
      if (firstOffset < 0) firstOffset = match.offset
    }
    cursor = match.offset + match.length
  }
  after += value.slice(cursor)
  return { after, replaced, excluded, firstOffset }
}

export async function previewBulkReplaceData(
  userId: string,
  novelId: string,
  input: BulkReplacePreviewRequest,
  transaction?: Prisma.TransactionClient,
): Promise<ChangeSet> {
  const db = transaction ?? prisma
  await ensureNovelOwner(userId, novelId, db)
  if (input.query === input.replacement) {
    throw new DataAccessError(400, 'NO_CHANGE', '替换前后的文本相同，无需创建变更集。')
  }
  const chapters = await db.chapter.findMany({
    where: {
      ...activeChapterScope(novelId),
      id: input.excludeChapterIds.length ? { notIn: input.excludeChapterIds } : undefined,
      OR: input.fields.map((field) => ({
        [field]: {
          contains: input.query,
          ...(input.caseSensitive ? {} : { mode: 'insensitive' as const }),
        },
      })),
    },
    orderBy: { orderIndex: 'asc' },
  })
  const patches: Prisma.ChangeSetPatchCreateWithoutChangeSetInput[] = []
  let excludedOccurrences = 0
  let replacedOccurrences = 0

  for (const chapter of chapters) {
    for (const field of input.fields) {
      const before = field === 'summary' ? chapter.summary : chapter[field]
      if (before === null) continue
      const result = replaceExact(before, input.query, input.replacement, input.caseSensitive, input.preserveQuotedText)
      excludedOccurrences += result.excluded
      replacedOccurrences += result.replaced
      if (result.replaced === 0) continue
      const after = field === 'title' ? plainChapterTitle(result.after) : result.after
      if (field === 'title' && !after) {
        throw new DataAccessError(400, 'INVALID_TITLE_REPLACEMENT', '替换会产生空章节标题，已停止生成预览。')
      }
      const anchorStart = Math.max(0, result.firstOffset - 36)
      patches.push({
        targetType: 'chapter',
        targetId: chapter.id,
        field,
        beforeHash: hashValue(before),
        expectedRevision: chapter.revision,
        anchor: before.slice(anchorStart, result.firstOffset + input.query.length + 36),
        before,
        after,
        reason: `${input.reason}；本字段命中 ${result.replaced} 处`,
        selected: true,
      })
    }
  }

  if (patches.length === 0) {
    throw new DataAccessError(404, 'NO_SEARCH_MATCH', '全书未找到可替换的匹配项。')
  }

  const validations: ChangeSetValidation[] = [
    {
      code: 'PREVIEW_GENERATED',
      status: 'passed',
      message: `已生成 ${patches.length} 个字段补丁，共替换 ${replacedOccurrences} 处。`,
      targetIds: patches.map((patch) => patch.targetId),
    },
    ...(excludedOccurrences > 0
      ? [{
          code: 'QUOTED_OCCURRENCES_EXCLUDED',
          status: 'warning' as const,
          message: `按策略保留了引号内 ${excludedOccurrences} 处旧文本。`,
          targetIds: [],
        }]
      : []),
  ]
  const persistedValidations = [
    ...validations,
    {
      code: INTERNAL_REBASE_VALIDATION,
      status: 'passed' as const,
      message: JSON.stringify({
        query: input.query,
        replacement: input.replacement,
        caseSensitive: input.caseSensitive,
        preserveQuotedText: input.preserveQuotedText,
      } satisfies BulkReplaceRebaseOperation),
      targetIds: [],
    },
  ]
  const baseRevision = chapters.reduce((maximum, chapter) => Math.max(maximum, chapter.revision), 0)
  const record = await db.changeSet.create({
    data: {
      novelId,
      userId,
      taskSpecId: input.taskSpecId ?? `adhoc-${randomUUID()}`,
      baseRevision,
      validations: persistedValidations,
      patches: { create: patches },
    },
    include: { patches: { orderBy: { createdAt: 'asc' } } },
  })
  return toChangeSet(record)
}

async function loadOwnedChangeSet(userId: string, changeSetId: string, transaction?: Prisma.TransactionClient): Promise<ChangeSetRecord | null> {
  return (transaction ?? prisma).changeSet.findFirst({
    where: { id: changeSetId, userId },
    include: { patches: { orderBy: { createdAt: 'asc' } } },
  })
}

function fieldValue(chapter: { title: string; summary: string | null; content: string }, field: string): string | null {
  if (field === 'title' || field === 'summary' || field === 'content') return chapter[field]
  throw new DataAccessError(400, 'UNSUPPORTED_CHANGESET_FIELD', `暂不支持修改字段 ${field}。`)
}

function assertChangeSetManuscriptCurrent(validations: Prisma.JsonValue) {
  if (Array.isArray(validations) && validations.some(item => item && typeof item === 'object' && !Array.isArray(item) && item.code === 'IMPORT_SCOPE_CHANGED')) {
    throw new DataAccessError(409, 'IMPORT_SCOPE_CHANGED', '来源稿件已导入或恢复，旧变更集不能重试；请基于当前正文重新预览。')
  }
}

export async function applyChangeSetData(
  userId: string,
  changeSetId: string,
  input: ApplyChangeSetRequest,
  assertTargets?: (tx: Prisma.TransactionClient, novelId: string, chapterIds: string[]) => Promise<void>,
  transaction?: Prisma.TransactionClient,
  authorConfirmed = false,
): Promise<ChangeSet | null> {
  const existing = await loadOwnedChangeSet(userId, changeSetId, transaction)
  if (!existing) return null
  const checkSelection = (patches: { id: string; selected: boolean }[]) => {
    if (input.selectedPatchIds && !samePatchSelection(input.selectedPatchIds, patches.filter(patch => patch.selected).map(patch => patch.id))) {
      throw new DataAccessError(409, 'CHANGESET_SELECTION_CONFLICT', '这次修改已经完成，不能再修改本次选择。')
    }
  }
  if (existing.status === 'applied') { checkSelection(existing.patches); return toChangeSet(existing) }
  assertChangeSetManuscriptCurrent(existing.validations)
  if (!['draft', 'approved', 'conflicted', 'failed'].includes(existing.status)) {
    throw new DataAccessError(409, 'CHANGESET_STATE_CONFLICT', `当前变更集状态 ${existing.status} 不允许应用。`)
  }
  const selectedIds = input.selectedPatchIds ? new Set(input.selectedPatchIds) : null
  const selected = existing.patches.filter((patch) => selectedIds ? selectedIds.has(patch.id) : patch.selected)
  if (selected.length === 0) throw new DataAccessError(400, 'EMPTY_CHANGESET', '至少选择一个补丁后再应用。')
  const rebaseOperation = readRebaseOperation(existing.validations)
  if (authorConfirmed && input.selectedPatchIds && !samePatchSelection(input.selectedPatchIds, selected.map(patch => patch.id))) {
    throw new DataAccessError(400, 'CHANGESET_SELECTION_CONFLICT', '选择的修改已变化，请重新查看。')
  }
  let rebasedPatchCount = 0
  let exactPreview = true

  try {
    const apply = async (tx: Prisma.TransactionClient) => {
      await lockNovelActiveScope(tx, existing.novelId)
      await assertTargets?.(tx, existing.novelId, [...new Set(selected.map(patch => patch.targetId))])
      // Re-read under the import lock: an outside-lock preview may have raced
      // an archive+restore cycle and must not erase its permanent invalidation.
      const current = await loadOwnedChangeSet(userId, changeSetId, tx)
      if (!current) throw new DataAccessError(409, 'CHANGESET_TARGET_MISSING', '变更集已不存在。')
      assertChangeSetManuscriptCurrent(current.validations)
      if (current.status === 'applied') { checkSelection(current.patches); return }
      if (authorConfirmed && changeSetBaselineHash(toChangeSet(current)) !== changeSetBaselineHash(toChangeSet(existing))) {
        throw new DataAccessError(409, 'CHANGESET_PREVIEW_STALE', '修改预览已变化，请重新查看后确认。')
      }
      await tx.changeSet.update({ where: { id: changeSetId }, data: { status: 'applying' } })
      if (selectedIds) {
        await tx.changeSetPatch.updateMany({ where: { changeSetId }, data: { selected: false } })
        await tx.changeSetPatch.updateMany({ where: { id: { in: [...selectedIds] }, changeSetId }, data: { selected: true } })
      }

      const byChapter = new Map<string, PrismaChangeSetPatch[]>()
      for (const patch of selected) {
        if (patch.targetType !== 'chapter') throw new DataAccessError(400, 'UNSUPPORTED_CHANGESET_TARGET', '当前版本仅支持章节补丁。')
        const bucket = byChapter.get(patch.targetId) ?? []
        bucket.push(patch)
        byChapter.set(patch.targetId, bucket)
      }

      for (const [chapterId, patches] of byChapter) {
        const chapter = await tx.chapter.findFirst({ where: { id: chapterId, authorId: userId, ...activeChapterScope(existing.novelId) } })
        if (!chapter) throw new DataAccessError(409, 'CHANGESET_TARGET_MISSING', `章节 ${chapterId} 已不存在。`)
        const expectedRevision = patches[0].expectedRevision
        if (patches.some((patch) => patch.expectedRevision !== expectedRevision)) {
          throw new DataAccessError(409, 'CHANGESET_REVISION_CONFLICT', `章节《${chapter.title}》的补丁基线不一致。`)
        }
        const writeRevision = chapter.revision
        if (writeRevision !== expectedRevision) exactPreview = false
        const update: Prisma.ChapterUpdateManyMutationInput = { revision: { increment: 1 } }
        let hasMutation = false
        for (const patch of patches) {
          const current = fieldValue(chapter, patch.field)
          let next = patch.after
          if (patch.field === 'title' && (!next || plainChapterTitle(next) !== next)) {
            throw new DataAccessError(409, 'CHANGESET_TITLE_PREVIEW_REQUIRED', '旧标题预览包含章序、外层书名号或空标题，请重新预览后再应用。')
          }
          let baselineRebased = false
          if (hashValue(current) !== patch.beforeHash) {
            if (hashValue(current) === hashValue(patch.after)) {
              next = current
              baselineRebased = true
            } else if (rebaseOperation && current !== null) {
              const rebased = replaceExact(
                current,
                rebaseOperation.query,
                rebaseOperation.replacement,
                rebaseOperation.caseSensitive,
                rebaseOperation.preserveQuotedText,
              )
              if (rebased.replaced === 0) {
                throw new DataAccessError(409, 'CHANGESET_REBASE_CONFLICT', `章节《${chapter.title}》的 ${patch.field} 已修改，且原替换目标不再存在。`)
              }
              next = patch.field === 'title' ? plainChapterTitle(rebased.after) : rebased.after
              if (patch.field === 'title' && !next) throw new DataAccessError(409, 'INVALID_TITLE_REPLACEMENT', '重新计算的替换会产生空章节标题。')
              baselineRebased = true
              rebasedPatchCount += 1
            } else {
              throw new DataAccessError(409, 'CHANGESET_HASH_CONFLICT', `章节《${chapter.title}》的 ${patch.field} 内容已变化。`)
            }
          }
          if (baselineRebased) {
            exactPreview = false
            // 回滚必须恢复“真正应用前”的最新内容，不能恢复预览时的旧快照而抹掉并发编辑。
            await tx.changeSetPatch.update({
              where: { id: patch.id },
              data: { before: current, beforeHash: hashValue(current), after: next, expectedRevision: writeRevision },
            })
          }
          if (current === next) continue
          hasMutation = true
          if (patch.field === 'title') update.title = next ?? ''
          if (patch.field === 'summary') update.summary = next
          if (patch.field === 'content') {
            update.content = next ?? ''
            update.wordCount = (next ?? '').length
          }
        }
        if (hasMutation) {
          const updated = await tx.chapter.updateMany({
            where: { id: chapterId, authorId: userId, ...activeChapterScope(existing.novelId), revision: writeRevision },
            data: update,
          })
          if (updated.count !== 1) throw new DataAccessError(409, 'CHANGESET_REVISION_CONFLICT', `章节《${chapter.title}》写入时发生冲突。`)
        }
        await tx.changeSetPatch.updateMany({
          where: { id: { in: patches.map((patch) => patch.id) } },
          data: { appliedRevision: hasMutation ? writeRevision + 1 : writeRevision },
        })
      }

      await recalculateNovelStats(tx, existing.novelId)
      const validations: ChangeSetValidation[] = [
        { code: 'ALL_PATCHES_ATOMIC', status: 'passed', message: `已原子应用 ${selected.length} 个补丁。`, targetIds: [...byChapter.keys()] },
        { code: 'REVISION_AND_HASH_VERIFIED', status: 'passed', message: '所有目标版本与内容哈希校验通过。', targetIds: [...byChapter.keys()] },
        ...(rebasedPatchCount > 0 ? [{ code: 'CONCURRENT_CHANGES_REBASED', status: 'passed' as const, message: `检测到先前变更，已在最新正文上安全重放 ${rebasedPatchCount} 个补丁。`, targetIds: [...byChapter.keys()] }] : []),
      ]
      await tx.changeSet.update({
        where: { id: changeSetId },
        data: { status: 'applied', snapshotId: changeSetId, validations },
      })
      // An authenticated direct confirmation can be observed by the originating
      // Agent later. Never label a recalculated edit as that exact preview.
      if (authorConfirmed && exactPreview) {
        const applied = await loadOwnedChangeSet(userId, changeSetId, tx)
        const confirmedAt = applied!.updatedAt.toISOString()
        const evidence = { previewHash: changeSetBaselineHash(toChangeSet(current)), selectedPatchIds: selected.map(patch => patch.id).sort(),
          previewDefaultSelectedIds: current.patches.filter(patch => patch.selected).map(patch => patch.id).sort(),
          appliedHash: changeSetBaselineHash(toChangeSet(applied!)), confirmedAt }
        await tx.changeSet.update({ where: { id: changeSetId }, data: { validations: [...validations,
          { code: INTERNAL_AUTHOR_APPLICATION, status: 'passed', message: JSON.stringify(evidence), targetIds: [] }] } })
      }
    }
    if (transaction) await apply(transaction)
    else await prisma.$transaction(apply)
  } catch (error) {
    if (!transaction && error instanceof DataAccessError && error.status === 409 && !['AUTHOR_LOCAL_SCOPE', 'AUTHOR_LOCAL_STALE', 'AUTHOR_SELECTION_SCOPE', 'AUTHOR_SELECTION_STALE', 'CHANGESET_SELECTION_CONFLICT', 'CHANGESET_PREVIEW_STALE'].includes(error.code)) {
      await prisma.changeSet.update({
        where: { id: changeSetId },
        data: {
          status: 'conflicted',
          validations: [{ code: error.code, status: 'failed', message: error.message, targetIds: [] }],
        },
      })
    }
    throw error
  }

  return toChangeSet((await loadOwnedChangeSet(userId, changeSetId, transaction))!)
}

export async function rollbackChangeSetData(userId: string, changeSetId: string,
  assertTargets?: (tx: Prisma.TransactionClient, novelId: string, chapterIds: string[]) => Promise<void>, transaction?: Prisma.TransactionClient): Promise<ChangeSet | null> {
  const existing = await loadOwnedChangeSet(userId, changeSetId, transaction)
  if (!existing) return null
  if (existing.status === 'rolled_back') return toChangeSet(existing)
  if (existing.status !== 'applied') {
    throw new DataAccessError(409, 'CHANGESET_STATE_CONFLICT', '只有已应用的变更集可以整体回滚。')
  }
  const selected = existing.patches.filter((patch) => patch.selected && patch.appliedRevision !== null)

  try {
    const rollback = async (tx: Prisma.TransactionClient) => {
      await lockNovelActiveScope(tx, existing.novelId)
      await assertTargets?.(tx, existing.novelId, [...new Set(selected.map(patch => patch.targetId))])
      const byChapter = new Map<string, PrismaChangeSetPatch[]>()
      for (const patch of selected) {
        const bucket = byChapter.get(patch.targetId) ?? []
        bucket.push(patch)
        byChapter.set(patch.targetId, bucket)
      }
      for (const [chapterId, patches] of byChapter) {
        const chapter = await tx.chapter.findFirst({ where: { id: chapterId, authorId: userId, ...activeChapterScope(existing.novelId) } })
        if (!chapter) throw new DataAccessError(409, 'CHANGESET_TARGET_MISSING', `章节 ${chapterId} 已不存在。`)
        const appliedRevision = patches[0].appliedRevision
        if (!appliedRevision || chapter.revision !== appliedRevision) {
          throw new DataAccessError(409, 'CHANGESET_ROLLBACK_CONFLICT', `章节《${chapter.title}》在应用后又被修改，不能整体回滚。`)
        }
        const update: Prisma.ChapterUpdateManyMutationInput = { revision: { increment: 1 } }
        for (const patch of patches) {
          const current = fieldValue(chapter, patch.field)
          if (hashValue(current) !== hashValue(patch.after)) {
            throw new DataAccessError(409, 'CHANGESET_ROLLBACK_CONFLICT', `章节《${chapter.title}》当前内容与变更集结果不一致。`)
          }
          if (patch.field === 'title') update.title = patch.before ?? ''
          if (patch.field === 'summary') update.summary = patch.before
          if (patch.field === 'content') {
            update.content = patch.before ?? ''
            update.wordCount = (patch.before ?? '').length
          }
        }
        const restored = await tx.chapter.updateMany({ where: { id: chapterId, authorId: userId, ...activeChapterScope(existing.novelId), revision: appliedRevision }, data: update })
        if (restored.count !== 1) throw new DataAccessError(409, 'CHANGESET_ROLLBACK_CONFLICT', `章节《${chapter.title}》回滚时发生冲突。`)
      }
      await recalculateNovelStats(tx, existing.novelId)
      await tx.changeSet.update({
        where: { id: changeSetId },
        data: {
          status: 'rolled_back',
          validations: [{ code: 'ROLLBACK_COMPLETE', status: 'passed', message: `已整体回滚 ${selected.length} 个补丁。`, targetIds: [...byChapter.keys()] }],
        },
      })
    }
    if (transaction) await rollback(transaction)
    else await prisma.$transaction(rollback)
  } catch (error) {
    if (!transaction && error instanceof DataAccessError && error.status === 409 && !['AUTHOR_LOCAL_SCOPE', 'AUTHOR_LOCAL_STALE', 'AUTHOR_SELECTION_SCOPE', 'AUTHOR_SELECTION_STALE', 'CHANGESET_SELECTION_CONFLICT', 'CHANGESET_PREVIEW_STALE'].includes(error.code)) {
      await prisma.changeSet.update({
        where: { id: changeSetId },
        data: { validations: [{ code: error.code, status: 'failed', message: error.message, targetIds: [] }] },
      })
    }
    throw error
  }
  return toChangeSet((await loadOwnedChangeSet(userId, changeSetId, transaction))!)
}

function samePatchSelection(left: string[], right: string[]) {
  return left.length === right.length && new Set(left).size === left.length && left.every(id => right.includes(id))
}

/** The original preview, exact selected IDs, and current committed fields are
 * all verified; an applied status alone does not prove author confirmation. */
export async function readAuthorAppliedChangeSet(tx: Prisma.TransactionClient, subject: { userId: string; novelId: string },
  changeSetId: string, previewHash: string, selectedPatchIds?: string[]) {
  const candidate = await loadOwnedChangeSet(subject.userId, changeSetId, tx)
  if (!candidate || candidate.novelId !== subject.novelId || candidate.status !== 'applied') return null
  // Serialize the final observation against another apply or rollback.
  await lockNovelActiveScope(tx, subject.novelId)
  const record = await loadOwnedChangeSet(subject.userId, changeSetId, tx)
  if (!record || record.novelId !== subject.novelId || record.status !== 'applied' || record.snapshotId !== changeSetId || !Array.isArray(record.validations)) return null
  const marker = record.validations.find(item => item && typeof item === 'object' && !Array.isArray(item) && item.code === INTERNAL_AUTHOR_APPLICATION)
  if (!marker || typeof marker !== 'object' || Array.isArray(marker) || marker.status !== 'passed' || typeof marker.message !== 'string') return null
  let evidence: unknown
  try { evidence = JSON.parse(marker.message) } catch { return null }
  if (!evidence || typeof evidence !== 'object') return null
  const proof = evidence as Record<string, unknown>
  const changeSet = toChangeSet(record)
  const selected = changeSet.patches.filter(patch => patch.selected)
  if (proof.previewHash !== previewHash || proof.appliedHash !== changeSetBaselineHash(changeSet)
    || typeof proof.confirmedAt !== 'string' || !Number.isFinite(Date.parse(proof.confirmedAt))
    || !Array.isArray(proof.selectedPatchIds) || !proof.selectedPatchIds.every(id => typeof id === 'string') || !selected.length
    || !Array.isArray(proof.previewDefaultSelectedIds) || !proof.previewDefaultSelectedIds.every(id => typeof id === 'string' && changeSet.patches.some(patch => patch.id === id))
    || new Set(proof.previewDefaultSelectedIds).size !== proof.previewDefaultSelectedIds.length
    || !samePatchSelection(proof.selectedPatchIds, selected.map(patch => patch.id))
    || (selectedPatchIds && !samePatchSelection(selectedPatchIds, selected.map(patch => patch.id)))) return null
  const current = await tx.chapter.findMany({ where: { id: { in: [...new Set(selected.map(patch => patch.targetId))] },
    authorId: subject.userId, ...activeChapterScope(subject.novelId) } })
  for (const patch of selected) {
    const chapter = current.find(item => item.id === patch.targetId)
    if (!chapter || patch.targetType !== 'chapter' || patch.appliedRevision !== chapter.revision || !['title','summary','content'].includes(patch.field)
      || hashValue(fieldValue(chapter, patch.field)) !== hashValue(patch.after)) return null
  }
  return { changeSet, confirmedAt: proof.confirmedAt, receiptHash: hashValue(marker.message),
    authorChangedSelection: !selectedPatchIds && !samePatchSelection(proof.previewDefaultSelectedIds, proof.selectedPatchIds) }
}

export async function getChangeSetData(userId: string, changeSetId: string, transaction?: Prisma.TransactionClient): Promise<ChangeSet | null> {
  const record = await loadOwnedChangeSet(userId, changeSetId, transaction)
  return record ? toChangeSet(record) : null
}

export async function listChangeSetsData(userId: string, novelId: string): Promise<ChangeSet[]> {
  await ensureNovelOwner(userId, novelId)
  const records = await prisma.changeSet.findMany({
    where: { userId, novelId },
    include: { patches: { orderBy: { createdAt: 'asc' } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  })
  return records.map(toChangeSet)
}
