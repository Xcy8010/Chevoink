import { assertWritingTarget } from './writing-scope.js'
import { assertChapterReviewRevision, readChapterReviewReadiness, createChapterReviewReadScope } from './chapter-review-guard.js'
import { verificationQualityAdviceRequiresDecision, readReviewCycle, qualityReviewCycleContext } from './review-cycle.js'
import { prepareReviewCycleTransition } from './review-cycle-store.js'
import { readOriginalTaskRequest } from './original-request.js'
import { readChapterWritingBackground } from './writing-request-context.js'
import type { readCurrentSavedTaskChapters } from './saved-chapter-work.js'
import { createHash } from 'node:crypto'

import type {
  ChapterQualityReport,
  Prisma,
  QualityFindingDisposition,
  QualityFindingFeedback,
  StoryCompilerMode,
} from '@prisma/client'

import type {
  CharacterVoiceProfileInput,
  CriticQualityFinding,
  ExperienceAnchorInput,
  HumanityQualitySignal,
} from '../../../shared/contracts/index.js'
import { DataAccessError, prisma } from '../prisma.js'
import { activeChapterScope } from '../data/internal.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import { assertAgentManuscriptCurrent } from './manuscript-scope.js'
import { compilationRunScope, readCompilerTaskIdentity } from './story-compiler.js'
import { requiresNextChapterDelivery } from './completion-guard.js'
import { isAgent2FeatureEnabled } from '../agent2-feature-flags.js'
import { assertCraftOutputSafe } from './craft-library.js'
import { recalcNovelStats } from './tools/novel-tools.js'
import { enqueueChapterMemoryExtraction } from './story-memory.js'
import { locateQualityFindingSpans, validateQualityEvidenceSources, type QualityEvidenceSources, type CriticResponseDiagnostic } from './quality-evidence.js'
import { qualityAutoRepairPending, qualityReportMatchesContent, selectAutomaticQualityFindings } from './quality-report-contract.js'

export const HUMANITY_CRITIC_VERSION = 'humanity-critic.v6'
export const FROZEN_V5_HUMANITY_CRITIC_VERSION = 'humanity-critic.v5'
/** Finding fields stay v6; prompt protocol separately identifies reassessment rules. */
export const HUMANITY_PROMPT_PROTOCOL = 'humanity-context.v7'
export type HumanityPromptProtocol = typeof HUMANITY_PROMPT_PROTOCOL | 'humanity-context.v2' | 'humanity-context.v3' | 'humanity-context.v4' | 'humanity-context.v5' | 'humanity-context.v6'
export const FROZEN_V4_HUMANITY_CRITIC_VERSION = 'humanity-critic.v4'
export const PREVIOUS_HUMANITY_CRITIC_VERSION = 'humanity-critic.v3'
export const LEGACY_HUMANITY_CRITIC_VERSION = 'humanity-critic.v2'
export const MAX_QUALITY_REPAIR_ROUNDS = 1

export type LocatedQualityFinding = {
  signal: HumanityQualitySignal
  source: 'deterministic' | 'critic'
  severity: 'advisory' | 'warning' | 'error'
  start: number
  end: number
  evidence: string
  explanation: string
  suggestion: string
  confidence: number
}

type Paragraph = { text: string; start: number; end: number }
type Sentence = { text: string; start: number; end: number }

const hashText = (value: string): string => createHash('sha256').update(value).digest('hex')
const clip = (value: string, max: number): string => value.length <= max ? value : `${value.slice(0, max - 1)}…`
const asStrings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

function splitParagraphs(content: string): Paragraph[] {
  const paragraphs: Paragraph[] = []
  const matcher = /[^\n]+/g
  let match: RegExpExecArray | null
  while ((match = matcher.exec(content))) {
    const raw = match[0]
    const leading = raw.length - raw.trimStart().length
    const text = raw.trim()
    if (!text) continue
    const start = match.index + leading
    paragraphs.push({ text, start, end: start + text.length })
  }
  return paragraphs
}

function splitSentences(content: string): Sentence[] {
  const sentences: Sentence[] = []
  const matcher = /[^。！？!?…\n]+(?:[。！？!?…]+|(?=\n|$))/g
  let match: RegExpExecArray | null
  while ((match = matcher.exec(content))) {
    const raw = match[0]
    const leading = raw.length - raw.trimStart().length
    const text = raw.trim()
    if (text.length < 2) continue
    const start = match.index + leading
    sentences.push({ text, start, end: start + text.length })
  }
  return sentences
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** World-internal display rows are data, not parallel narrative sentences. */
function isDisplayRow(text: string): boolean {
  return /^[「【[][^\n：:，,。！？（）()]{1,24}[：:][^\n]{1,160}[」】\]][。！!]?$/u.test(text.trim())
}

function chineseBigrams(value: string): Set<string> {
  const compact = value.replace(/[\s，。！？!?、：“”‘’（）()—…]/g, '')
  const result = new Set<string>()
  for (let index = 0; index < compact.length - 1; index += 1) result.add(compact.slice(index, index + 2))
  return result
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  let intersection = 0
  for (const item of left) if (right.has(item)) intersection += 1
  return intersection / (left.size + right.size - intersection)
}

function evidenceFinding(input: Omit<LocatedQualityFinding, 'evidence'> & { content: string }): LocatedQualityFinding {
  const { content, ...finding } = input
  const end = Math.min(input.end, input.start + 360)
  return { ...finding, end, evidence: content.slice(input.start, end) }
}

export function analyzeDeterministicQuality(content: string, recentChapterTexts: string[] = []): {
  metrics: Record<string, number | string[]>
  findings: LocatedQualityFinding[]
} {
  const paragraphs = splitParagraphs(content)
  const sentences = splitSentences(content)
  const sentenceLengths = sentences.map((item) => item.text.replace(/\s/g, '').length)
  const findings: LocatedQualityFinding[] = []
  const medianSentenceChars = median(sentenceLengths)
  const dialogueChars = paragraphs
    .filter((item) => /^[“「『"]/.test(item.text) || /[”」』"]\s*$/.test(item.text))
    .reduce((sum, item) => sum + item.text.length, 0)

  for (let index = 1; index < paragraphs.length; index += 1) {
    const previous = splitSentences(paragraphs[index - 1].text).map((item) => item.text.length)
    const current = splitSentences(paragraphs[index].text).map((item) => item.text.length)
    const previousMedian = median(previous)
    const currentMedian = median(current)
    const ratio = Math.max(previousMedian, currentMedian) / Math.max(1, Math.min(previousMedian, currentMedian))
    if (ratio >= 2.8 && paragraphs[index].text.length >= 70 && paragraphs[index - 1].text.length >= 40) {
      findings.push(evidenceFinding({
        signal: 'style_drift', source: 'deterministic', severity: 'advisory', confidence: 0.72,
        start: paragraphs[index].start, end: paragraphs[index].end, content,
        explanation: `相邻段落句长中位数从 ${Math.round(previousMedian)} 变为 ${Math.round(currentMedian)}，变化达到 ${ratio.toFixed(1)} 倍；这里只提示漂移，不判定长句或短句本身错误。`,
        suggestion: '核对该变化是否来自视角、场景节奏或作者有意处理；若不是，只调整这一段的句群节奏。',
      }))
    }
  }

  for (let index = 1; index < sentences.length; index += 1) {
    if (isDisplayRow(sentences[index - 1].text) && isDisplayRow(sentences[index].text) && sentences[index - 1].text !== sentences[index].text) continue
    const similarity = jaccard(chineseBigrams(sentences[index - 1].text), chineseBigrams(sentences[index].text))
    if (similarity >= 0.58 && Math.min(sentences[index - 1].text.length, sentences[index].text.length) >= 12) {
      findings.push(evidenceFinding({
        signal: 'explanation_echo', source: 'deterministic', severity: 'warning', confidence: Math.min(0.95, similarity),
        start: sentences[index].start, end: sentences[index].end, content,
        explanation: `本句与前句词组重合度为 ${similarity.toFixed(2)}，可能在动作或对白后再次解释同一信息。`,
        suggestion: '优先删除重复解释；若承担新信息，只保留新增部分。',
      }))
    }
  }

  for (let index = 0; index <= sentences.length - 3; index += 1) {
    const group = sentences.slice(index, index + 3)
    if (group.every(item => isDisplayRow(item.text)) && new Set(group.map(item => item.text)).size === group.length) continue
    const openings = group.map((item) => item.text.replace(/^[“「『"'‘’\s]+/, '').slice(0, 3))
    const lengths = group.map((item) => item.text.length)
    const closeLengths = Math.max(...lengths) - Math.min(...lengths) <= Math.max(5, median(lengths) * 0.18)
    if (openings.every((item) => item && item === openings[0]) || closeLengths && group.every((item) => /[，,]/.test(item.text))) {
      findings.push(evidenceFinding({
        signal: 'sentence_homology', source: 'deterministic', severity: 'advisory', confidence: 0.68,
        start: group[0].start, end: group[2].end, content,
        explanation: '连续三句具有相同起句或近似长度与停顿结构，可能形成机械排比；有意排比则可保留。',
        suggestion: '仅在非刻意修辞时打散其中一句的观察角度或信息落点，不做同义词轮换。',
      }))
      index += 2
    }
  }

  const allReference = recentChapterTexts.join('\n')
  const imageMatcher = /(像|仿佛|如同|好似)[^，。！？!?\n]{2,28}/g
  const seen = new Map<string, number>()
  let image: RegExpExecArray | null
  while ((image = imageMatcher.exec(content))) {
    const normalized = image[0].replace(/\s/g, '')
    const priorCount = seen.get(normalized) ?? 0
    const repeatedRecently = allReference.includes(normalized)
    if (priorCount > 0 || repeatedRecently) {
      findings.push(evidenceFinding({
        signal: 'image_repetition', source: 'deterministic', severity: 'advisory', confidence: repeatedRecently ? 0.78 : 0.7,
        start: image.index, end: image.index + image[0].length, content,
        explanation: repeatedRecently ? '这个完整意象在近期章节已经出现。' : '这个完整意象在本章重复出现。',
        suggestion: '若不是主题回声，保留最有效的一处，其余改为人物动作、物件变化或直接叙述。',
      }))
    }
    seen.set(normalized, priorCount + 1)
  }

  // World-internal panels, written quotes and dialogue may contain motion or
  // parentheses. Narrative emphasis outside those contexts remains reviewable.
  const cornerQuoteMatcher = /「([^」\n]{18,360})」/g
  let cornerQuote: RegExpExecArray | null
  while ((cornerQuote = cornerQuoteMatcher.exec(content))) {
    const inner = cornerQuote[1]
    const prefix = content.slice(Math.max(0, cornerQuote.index - 40), cornerQuote.index)
    if (isDisplayRow(cornerQuote[0]) || /(?:说|问|喊|答|念|写着|写道|记着|记载|显示|提示|面板|屏幕|读到|引文)[^。！？\n]{0,16}$/u.test(prefix)) continue
    const narrationCue = /[（）()]|(?:镜头|画面|转场|那段|过程|一路|拐进|挤着|穿过|进入|走到|来到|门内|屋里)/.test(inner)
    if (!narrationCue) continue
    findings.push(evidenceFinding({
      signal: 'punctuation_misuse', source: 'deterministic', severity: 'warning', confidence: 0.9,
      start: cornerQuote.index, end: cornerQuote.index + cornerQuote[0].length, content,
      explanation: '这段包含转场、画面或动作过程，却被「」整体包裹；「」不能作为叙述段落的视觉强调符号。',
      suggestion: '保留原叙述内容，只移除误用的「」；人物直接说出或逐字引用的内容不改。',
    }))
  }

  const deduplicated = findings.filter((finding, index, all) =>
    all.findIndex((item) => item.signal === finding.signal && item.start === finding.start && item.end === finding.end) === index)
  return {
    metrics: {
      paragraphCount: paragraphs.length,
      sentenceCount: sentences.length,
      medianSentenceChars: Math.round(medianSentenceChars * 10) / 10,
      maxSentenceChars: sentenceLengths.length ? Math.max(...sentenceLengths) : 0,
      dialogueRatio: content.length ? Math.round((dialogueChars / content.length) * 1_000) / 1_000 : 0,
      deterministicSignalCount: deduplicated.length,
      deterministicSignals: [...new Set(deduplicated.map((item) => item.signal))],
    },
    findings: deduplicated.slice(0, 20),
  }
}

export async function getOwnedQualityChapter(userId: string, novelId: string, chapterId: string, db: Prisma.TransactionClient = prisma) {
  const chapter = await db.chapter.findFirst({
    where: { id: chapterId, ...activeChapterScope(novelId), authorId: userId },
    include: { novel: { select: { title: true, categoryName: true, tagNames: true } } },
  })
  if (!chapter) throw new DataAccessError(404, 'CHAPTER_NOT_FOUND', 'chapterId 不是当前作品的有效章节编号，请使用 chapter_read 或作品目录返回的真实 chapterId；不能填 compilationId，也无需为独立检查准备新编译。')
  return chapter
}

export async function qualityCompilationScope(db: Prisma.TransactionClient, userId: string, novelId: string, runId?: string | null): Promise<Prisma.StoryCompilationWhereInput> {
  if (!runId) return {}
  try {
    return await compilationRunScope(db, { userId, novelId, runId })
  } catch (error) {
    if (error instanceof DataAccessError && error.code === 'RUN_NOT_FOUND') throw new DataAccessError(409, 'QUALITY_RUN_SCOPE_INVALID', '质量检查不属于当前作品任务。')
    throw error
  }
}

/** Server-side next-chapter delivery evidence, including resumed task lineage. */
export async function hasCommittedTaskChapter(db: Prisma.TransactionClient, userId: string, novelId: string, runId: string,
  observedSaved?: Awaited<ReturnType<typeof readCurrentSavedTaskChapters>>): Promise<boolean> {
  const saved = observedSaved ?? await (await import('./saved-chapter-work.js')).readCurrentSavedTaskChapters(db, { userId, novelId, runId })
  if (saved.length) {
    const { readWritingScope } = await import('./writing-scope.js')
    const scope = await readWritingScope(db, { userId, novelId, runId })
    return scope.writing?.kind !== 'bounded' || !scope.writing.targets.length || scope.writing.targets.every(target =>
      saved.some(chapter => chapter.id === (target.chapterId ?? scope.bindings?.targets.find(item => item.orderIndex === target.orderIndex)?.chapterId)))
  }
  const scope = await qualityCompilationScope(db, userId, novelId, runId)
  const rows = await db.storyCompilation.findMany({
    where: { userId, novelId, ...scope, status: { not: 'abandoned' } },
    select: { status: true, stage: true, chapterId: true, createdAt: true,
      chapter: { select: { id: true, novelId: true, revision: true, wordCount: true, archivedAt: true,
        volume: { select: { novelId: true, archivedAt: true } } } },
      bridge: { select: { toChapterId: true, targetRevision: true, committedAt: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  })
  // Historical re-preparation can leave an old active compiler for the same
  // chapter. Only its newest preparation certifies that target; other unfinished
  // chapters still prevent the task from claiming delivery.
  const targets = new Map<string, Date>()
  const current = rows.filter(row => {
    if (!row.chapterId) return true
    const newer = targets.get(row.chapterId)
    if (newer && row.createdAt && newer > row.createdAt) return false
    if (row.createdAt) targets.set(row.chapterId, row.createdAt)
    return true
  })
  return current.length > 0 && current.every(row => row.status === 'completed' && row.stage === 'commit'
    && row.chapter && row.chapter.novelId === novelId && row.chapter.wordCount > 0
    && row.chapter.archivedAt === null && row.chapter.volume.archivedAt === null && row.chapter.volume.novelId === novelId
    && row.chapterId === row.chapter.id && row.bridge?.toChapterId === row.chapter.id
    && row.bridge.committedAt !== null && row.bridge.targetRevision === row.chapter.revision)
}

/** Explicit targets win; omitted targets belong to the active task, not a stale editor tab. */
export async function resolveQualityChapterTarget(
  input: { userId: string; novelId: string; runId?: string; chapterId?: string; compilationId?: string; fallbackChapterId?: string | null },
  db: Prisma.TransactionClient = prisma,
  compilationScope?: Prisma.StoryCompilationWhereInput,
) {
  if (input.compilationId && !input.runId) throw new DataAccessError(409, 'QUALITY_RUN_SCOPE_INVALID', '编译编号必须属于当前任务；独立审阅仅传真实 chapterId。')
  if (input.runId) {
    const { task } = await readCompilerTaskIdentity(db, { ...input, runId: input.runId }).catch(error => {
      if (error instanceof DataAccessError && error.code === 'RUN_NOT_FOUND') throw new DataAccessError(409, 'QUALITY_RUN_SCOPE_INVALID', '质量检查不属于当前作品任务。')
      throw error
    })
    if (task && requiresNextChapterDelivery(task.goals)) {
      const scope = compilationScope ?? await qualityCompilationScope(db, input.userId, input.novelId, input.runId)
      const targets = await db.storyCompilation.findMany({
        where: { userId: input.userId, novelId: input.novelId, status: { in: ['active', 'completed'] }, ...scope,
          ...(input.chapterId ? { chapterId: input.chapterId } : {}), ...(input.compilationId ? { id: input.compilationId } : {}) },
        select: { chapterId: true }, take: 2,
      })
      if (targets.length === 1 && targets[0].chapterId) return targets[0].chapterId
      const bound = input.compilationId ? await db.storyCompilation.findFirst({
        where: { userId: input.userId, novelId: input.novelId, status: { in: ['active', 'completed'] }, ...scope, id: input.compilationId },
        select: { chapterId: true },
      }) : null
      throw new DataAccessError(409, 'QUALITY_TASK_TARGET_REQUIRED',
        `当前任务要求检查本任务新章，传入目标未匹配，本次未调用模型。${bound?.chapterId ? `该同任务编译compilationId=${input.compilationId}实际绑定chapterId=${bound.chapterId}；用chapter_read核对原授权新章，再提交准确配对，不自动改检查另一章。` : '先用chapter_bridge_get核对本任务编译；尚无正文时按原冻结目标准备并保存，不回到历史旧章重复修订。'}`)
    }
  }
  if (input.chapterId) {
    if (input.compilationId) {
      const compilation = await db.storyCompilation.findFirst({ where: { id: input.compilationId, userId: input.userId, novelId: input.novelId, status: { in: ['active', 'completed'] },
        ...(compilationScope ?? await qualityCompilationScope(db, input.userId, input.novelId, input.runId)) }, select: { chapterId: true } })
      // A copied chapter ID is not a compiler binding. Only the independent
      // review branch may suggest omitting it, after checking the real scope.
      if (!compilation && input.chapterId === input.compilationId) {
        throw new DataAccessError(409, 'QUALITY_TARGET_AMBIGUOUS',
          '检查未执行。误把章节编号填入了 compilationId。独立检查既有章节时，保留原 chapterId，删除 compilationId 字段后直接重新调用 quality_analyze。只读要求保持不变。')
      }
      if (!compilation || compilation.chapterId !== input.chapterId) throw new DataAccessError(409, 'QUALITY_TARGET_AMBIGUOUS',
        `chapterId 与 compilationId 不对应或编译不属于本任务，本次未调用模型。${compilation?.chapterId ? `该同任务编译compilationId=${input.compilationId}实际绑定chapterId=${compilation.chapterId}；先用chapter_read核对该目标与原请求，只在目标一致时提交准确配对，不自动改检查另一章。` : '用chapter_bridge_get读取本任务真实编译；不要借其他任务或猜测目标。'}独立检查既有章只传chapter_read返回的chapterId，无需准备编译。`)
    }
    return input.chapterId
  }
  if (!input.runId) {
    if (input.compilationId) throw new DataAccessError(409, 'QUALITY_RUN_SCOPE_INVALID', '请在当前任务中指定质量检查的章节。')
    return input.fallbackChapterId
  }
  const scope = compilationScope ?? await qualityCompilationScope(db, input.userId, input.novelId, input.runId)
  const candidates = await db.storyCompilation.findMany({
    where: { userId: input.userId, novelId: input.novelId, status: { in: ['active', 'completed'] }, ...scope, ...(input.compilationId ? { id: input.compilationId } : {}) },
    select: { chapterId: true }, take: 2,
  })
  if (candidates.length === 1 && candidates[0].chapterId) return candidates[0].chapterId
  if (candidates.length > 0 || input.compilationId) {
    throw new DataAccessError(409, 'QUALITY_TARGET_AMBIGUOUS', '当前编译的质量检查目标未确定，请明确传入章节与编译编号；本次未调用模型。')
  }
  return input.fallbackChapterId
}

export async function buildHumanityQualityContext(userId: string, novelId: string, chapterId: string, runId?: string, db: Prisma.TransactionClient = prisma) {
  const chapter = await getOwnedQualityChapter(userId, novelId, chapterId, db)
  const scope = await qualityCompilationScope(db, userId, novelId, runId)
  const [charter, compilation, profiles, anchors, recentChapters, feedback, dataControl, original] = await Promise.all([
    db.storyCharter.findUnique({ where: { novelId } }),
    db.storyCompilation.findFirst({
      where: { userId, novelId, chapterId, status: runId ? { in: ['active', 'completed'] } : 'active', ...scope },
      include: { bridge: true, sceneTasks: { orderBy: { ordinal: 'asc' } } },
      orderBy: { updatedAt: 'desc' },
    }),
    db.characterVoiceProfile.findMany({ where: { userId, novelId, status: 'confirmed' }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: 12 }),
    db.experienceAnchor.findMany({ where: { userId, novelId, status: 'confirmed' }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: 30 }),
    db.chapter.findMany({
      where: { ...activeChapterScope(novelId), orderIndex: { lt: chapter.orderIndex } },
      select: { id: true, title: true, revision: true, content: true, orderIndex: true }, orderBy: { orderIndex: 'desc' }, take: 3,
    }),
    db.qualityFinding.groupBy({
      by: ['signal', 'authorFeedback'], where: { userId, novelId, authorFeedback: { not: null } }, _count: { _all: true }, orderBy: [{ signal: 'asc' }, { authorFeedback: 'asc' }],
    }),
    db.agentDataControl.findUnique({ where: { userId_novelId: { userId, novelId } }, select: { qualityTelemetryEnabled: true } }),
    runId ? readOriginalTaskRequest(db, { userId, novelId, runId }) : Promise.resolve(null),
  ])

  const mentionedProfiles = profiles.filter((profile) => chapter.content.includes(profile.characterName)).slice(0, 6)
  const mentionedNames = new Set(mentionedProfiles.map((profile) => profile.characterName))
  const relevantAnchors = anchors
    .filter((anchor) => mentionedNames.has(anchor.characterName) || chapter.content.includes(anchor.characterName))
    .sort((left, right) => {
      const leftScore = Number(chapter.content.includes(left.triggerEvent.slice(0, 12))) + Number(chapter.content.includes(left.sensoryCue.slice(0, 8)))
      const rightScore = Number(chapter.content.includes(right.triggerEvent.slice(0, 12))) + Number(chapter.content.includes(right.sensoryCue.slice(0, 8)))
      return rightScore - leftScore
    })
    .slice(0, 3)

  const priorReviewCycle = original && compilation ? qualityReviewCycleContext(readReviewCycle(compilation.preparedContext,
    { taskId: original.taskId, userId, novelId, chapterId }), chapter) : null
  // A current-version report is deliberately excluded: saving this assessment
  // must not alter its own input hash. Stale older reports remain real history.
  const priorReport = priorReviewCycle && compilation ? await db.chapterQualityReport.findFirst({
    where: { userId, novelId, chapterId, compilationId: compilation.id, status: { in: ['passed', 'needs_repair', 'repaired', 'stale'] },
      deterministicMetrics: { path: ['independentCheck'], equals: 'complete' },
      OR: [{ chapterRevision: { lt: chapter.revision } },
        { status: 'repaired', chapterRevision: chapter.revision, AND: [{ deterministicMetrics: { path: ['sourceRevision'], lt: chapter.revision } }] }] },
    orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, chapterRevision: true, status: true, deterministicMetrics: true,
      findings: { orderBy: [{ startOffset: 'asc' }, { id: 'asc' }], select: { id: true, signal: true, severity: true,
        evidenceExcerpt: true, explanation: true, suggestion: true, disposition: true, authorFeedback: true, feedbackReason: true } } },
  }) : null
  return { chapter, charter, compilation, profiles: mentionedProfiles, anchors: relevantAnchors, recentChapters, feedback: dataControl?.qualityTelemetryEnabled === false ? [] : feedback,
    originalRequest: original?.prompt ?? null,
    chapterWritingBackground: runId ? await readChapterWritingBackground(db, { userId, novelId, runId }, chapterId) : [],
    ...(priorReviewCycle ? { priorReviewCycle } : {}), ...(priorReport ? { priorQualityJudgment: {
      reportId: priorReport.id, reportRevision: priorReport.chapterRevision,
      sourceRevision: priorReport.deterministicMetrics && typeof priorReport.deterministicMetrics === 'object' && !Array.isArray(priorReport.deterministicMetrics)
        && typeof priorReport.deterministicMetrics.sourceRevision === 'number' ? priorReport.deterministicMetrics.sourceRevision : priorReport.chapterRevision,
      independentCheck: 'complete' as const, findings: priorReport.findings,
    } } : {}) }
}

export function qualityReviewContextHash(bundle: Awaited<ReturnType<typeof buildHumanityQualityContext>>, promptProtocol: HumanityPromptProtocol = HUMANITY_PROMPT_PROTOCOL): string {
  return hashText(JSON.stringify({
    ...(promptProtocol === 'humanity-context.v2' ? { contextProtocol: 2 } : { contextProtocol: 3, criticPromptProtocol: promptProtocol }),
    chapter: { title: bundle.chapter.title, revision: bundle.chapter.revision, content: bundle.chapter.content, novel: bundle.chapter.novel },
    charter: bundle.charter, compiler: bundle.compilation ? { id: bundle.compilation.id, bridge: bundle.compilation.bridge, sceneTasks: bundle.compilation.sceneTasks } : null,
    profiles: bundle.profiles, anchors: bundle.anchors, recentChapters: bundle.recentChapters, feedback: bundle.feedback, originalRequest: bundle.originalRequest ?? null,
    chapterWritingBackground: bundle.chapterWritingBackground,
    ...(promptProtocol === HUMANITY_PROMPT_PROTOCOL ? { priorQualityJudgment: bundle.priorQualityJudgment ?? null } : {}),
    ...((promptProtocol === 'humanity-context.v5' || promptProtocol === 'humanity-context.v6' || promptProtocol === HUMANITY_PROMPT_PROTOCOL) ? { priorReviewCycle: bundle.priorReviewCycle ?? null } : {}),
  }))
}

export function locateCriticFindings(content: string, findings: CriticQualityFinding[], sources?: QualityEvidenceSources, preserveJudgments = false): LocatedQualityFinding[] {
  const located: LocatedQualityFinding[] = []
  const occupied = new Set<string>()
  for (const finding of findings) {
    // 逐字优先、等价变形（引号样式/全半角/省略号/跨段落换行）回映射兜底；证据始终取自正文原文切片。
    const spans = locateQualityFindingSpans(content, finding, sources)
    if (spans.length !== 1) continue
    const span = spans[0]
    if (!preserveJudgments && occupied.has(`${finding.signal}:${span.start}`)) continue
    occupied.add(`${finding.signal}:${span.start}`)
    const end = Math.min(span.end, span.start + 360)
    located.push({
      signal: finding.signal,
      source: 'critic',
      severity: finding.severity,
      start: span.start,
      end,
      evidence: content.slice(span.start, end),
      explanation: finding.explanation,
      suggestion: finding.suggestion,
      confidence: finding.confidence,
    })
  }
  return located
}

export function prepareQualityFindings(content: string, deterministicFindings: LocatedQualityFinding[], criticFindings: CriticQualityFinding[], criticComplete: boolean, sources?: QualityEvidenceSources, parserVersion?: 1 | 2 | 3) {
  const located = locateCriticFindings(content, criticFindings, sources, parserVersion === 3)
  const supplied = [...deterministicFindings, ...located]
  // Database identity is a source/signal/span, not a single editorial judgment.
  // New reviews retain every distinct judgment under that identity; old frozen
  // reviews preserve their original projection and display-count contract.
  const all = parserVersion === 3 ? [...supplied.reduce((groups, item) => {
    const key = JSON.stringify([item.source, item.signal, item.start, item.end])
    const group = groups.get(key) ?? []
    if (!group.some(existing => existing.explanation === item.explanation && existing.suggestion === item.suggestion
      && existing.severity === item.severity && existing.confidence === item.confidence)) group.push(item)
    groups.set(key, group)
    return groups
  }, new Map<string, LocatedQualityFinding[]>()).values()].map(group => group.length === 1 ? group[0] : {
    ...group[0], severity: group.some(item => item.severity === 'error') ? 'error' as const
      : group.some(item => item.severity === 'warning') ? 'warning' as const : 'advisory' as const,
    confidence: Math.max(...group.map(item => item.confidence)),
    explanation: group.map((item, index) => `${index + 1}. ${item.explanation}`).join('\n'),
    suggestion: group.map((item, index) => `${index + 1}. ${item.suggestion}`).join('\n'),
  }) : supplied.filter((finding, index, values) => values.findIndex(item => item.signal === finding.signal && item.start === finding.start && item.end === finding.end) === index)
  // 独立检查按“有正文证据可核验”判定完成：部分引用不可定位时保留已绑定意见并只记录未定位计数；
  // 全部引用都不可定位意味着报告没有一条可核验证据（可能审查了其他文本），仍视为未完成，不能冒充通过。
  // 旧冻结协议保留 36 条投影与 omittedFindings；新协议保存全部已定位意见。
  const invalidSource = criticFindings.some(finding => finding.sourceId !== undefined && locateQualityFindingSpans(content, finding, sources).length !== 1)
  return { findings: parserVersion === 3 ? all : all.slice(0, 36), complete: criticComplete && !invalidSource && (criticFindings.length === 0 || located.length > 0),
    unlocatedFindings: criticFindings.length - located.length, omittedFindings: parserVersion === 3 ? 0 : Math.max(0, all.length - 36), criticFindingCount: criticFindings.length }
}

export async function persistHumanityQualityReport(input: {
  userId: string
  novelId: string
  runId?: string
  compilationId?: string
  chapterId: string
  chapterRevision: number
  mode: StoryCompilerMode
  deterministicMetrics: Record<string, number | string[]>
  qualityContextHash?: string
  criticPromptProtocol?: HumanityPromptProtocol
  /** Recovered pre-upgrade paid work retains the critic rules it actually used. */
  criticVersion?: typeof HUMANITY_CRITIC_VERSION | typeof FROZEN_V5_HUMANITY_CRITIC_VERSION | typeof FROZEN_V4_HUMANITY_CRITIC_VERSION | typeof PREVIOUS_HUMANITY_CRITIC_VERSION | typeof LEGACY_HUMANITY_CRITIC_VERSION
  sources?: QualityEvidenceSources
  deterministicFindings: LocatedQualityFinding[]
  criticFindings: CriticQualityFinding[]
  /** Explicit successful independent response, never inferred from an empty array. */
  criticComplete?: boolean
  /** 逐条容错解析时被丢弃的 critic 条目数，仅作审计指标，不影响判定。 */
  criticDropped?: number
  criticResponseDiagnostic?: CriticResponseDiagnostic
}, transaction?: Prisma.TransactionClient): Promise<ChapterQualityReport & { findings: Array<{ id: string; signal: string; source: string; severity: string; startOffset: number; endOffset: number; evidenceExcerpt: string; explanation: string; suggestion: string; disposition: QualityFindingDisposition }> }> {
  if (!transaction) return prisma.$transaction(tx => persistHumanityQualityReport(input, tx))
  const tx = transaction
  await lockNovelActiveScope(tx, input.novelId)
  if (input.runId) await assertAgentManuscriptCurrent(tx, { userId: input.userId, novelId: input.novelId, runId: input.runId })
  await tx.$queryRaw`SELECT id FROM chapters WHERE id = ${input.chapterId} AND author_id = ${input.userId} AND novel_id = ${input.novelId} FOR UPDATE`
  const chapter = await getOwnedQualityChapter(input.userId, input.novelId, input.chapterId, tx)
  if (chapter.revision !== input.chapterRevision) throw new DataAccessError(409, 'QUALITY_SOURCE_STALE', '章节在质量检查期间已被修改，请基于最新版本重新检查。')
  if (input.qualityContextHash && qualityReviewContextHash(await buildHumanityQualityContext(input.userId, input.novelId, input.chapterId, input.runId, tx), input.criticPromptProtocol) !== input.qualityContextHash) {
    throw new DataAccessError(409, 'QUALITY_SOURCE_STALE', '邻章、作者要求或质量参考在检查期间已变化，旧意见未保存为当前报告。')
  }

  if (input.sources && !validateQualityEvidenceSources(input.sources, { userId: input.userId, novelId: input.novelId,
    chapterId: input.chapterId, chapterRevision: chapter.revision }, chapter.content)) throw new DataAccessError(409, 'QUALITY_SOURCE_STALE', '原文证据表与当前作者、作品、章节或版本不一致，未保存为完整报告。')
  const { findings, complete, unlocatedFindings, omittedFindings, criticFindingCount } = prepareQualityFindings(chapter.content, input.deterministicFindings, input.criticFindings, input.criticComplete === true, input.sources, input.criticResponseDiagnostic?.parserVersion)
  const actionableCount = findings.filter((finding) => finding.severity !== 'advisory').length
  const scope = await qualityCompilationScope(tx, input.userId, input.novelId, input.runId)
  if (input.compilationId && !await tx.storyCompilation.findFirst({ where: { id: input.compilationId, userId: input.userId, novelId: input.novelId, chapterId: input.chapterId, ...scope } })) {
    throw new DataAccessError(409, 'QUALITY_COMPILATION_SCOPE_INVALID', '质量报告的编译任务与目标章节不一致。')
  }
  await tx.chapterQualityReport.updateMany({
    where: { userId: input.userId, novelId: input.novelId, chapterId: input.chapterId, chapterRevision: { not: chapter.revision }, status: { not: 'stale' } },
    data: { status: 'stale' },
  })
  return tx.chapterQualityReport.create({
    data: {
      userId: input.userId, novelId: input.novelId, runId: input.runId, compilationId: input.compilationId,
      chapterId: input.chapterId, chapterRevision: chapter.revision, mode: input.mode,
      status: !complete ? 'failed' : actionableCount > 0 ? 'needs_repair' : 'passed', repairRound: 0,
      deterministicMetrics: { ...input.deterministicMetrics, ...(input.criticPromptProtocol ? { criticPromptProtocol: input.criticPromptProtocol } : {}), ...(input.qualityContextHash ? { qualityContextHash: input.qualityContextHash } : {}), independentCheck: complete ? 'complete' : 'unavailable', contentHash: hashText(chapter.content),
        ...(input.sources ? { evidenceSourceProtocol: input.sources.protocol, evidenceSourceIdentity: input.sources.identity,
          evidenceSourceTableHash: hashText(JSON.stringify(input.sources)) } : {}),
        unlocatedFindings, omittedFindings, criticFindingCount, droppedFindings: input.criticDropped ?? 0,
        ...(input.criticResponseDiagnostic ? { criticResponse: input.criticResponseDiagnostic } : {}) } as Prisma.InputJsonValue,
      criticVersion: input.criticVersion ?? HUMANITY_CRITIC_VERSION, checkedAt: new Date(),
      findings: {
        create: findings.map((finding) => ({
          userId: input.userId, novelId: input.novelId, signal: finding.signal, source: finding.source,
          severity: finding.severity, startOffset: finding.start, endOffset: finding.end,
          evidenceExcerpt: finding.evidence, evidenceHash: hashText(chapter.content.slice(finding.start, finding.end)),
          explanation: finding.explanation, suggestion: finding.suggestion, confidence: finding.confidence,
        })),
      },
    },
    include: { findings: { orderBy: [{ severity: 'desc' }, { startOffset: 'asc' }] } },
  })
}

export async function getQualityReport(userId: string, novelId: string, reportId: string, db: Prisma.TransactionClient = prisma) {
  const report = await db.chapterQualityReport.findFirst({
    where: { id: reportId, userId, novelId },
    include: { chapter: true, findings: { orderBy: [{ startOffset: 'asc' }] } },
  })
  if (!report) throw new DataAccessError(404, 'QUALITY_REPORT_NOT_FOUND', '质量报告不存在或不属于当前作品。')
  return report
}

export async function getLatestQualityReport(userId: string, novelId: string, chapterId: string, db: Prisma.TransactionClient = prisma, compilationId?: string | null) {
  return db.chapterQualityReport.findFirst({
    where: { userId, novelId, chapterId, ...(compilationId !== undefined ? { compilationId } : {}) }, include: { findings: { orderBy: { startOffset: 'asc' } } }, orderBy: { createdAt: 'desc' },
  })
}

/** 传统执行器在模型调用前预留一次尝试，避免空补丁、崩溃或缓存续跑重复付费改文。 */
export async function reserveQualityAutoRepair(input: { userId: string; novelId: string; runId: string; reportId: string }) {
  return prisma.$transaction(async tx => {
    await lockNovelActiveScope(tx, input.novelId)
    await assertAgentManuscriptCurrent(tx, input)
    const report = await getQualityReport(input.userId, input.novelId, input.reportId, tx)
    if (report.compilationId) {
      await tx.$queryRaw`SELECT id FROM story_compilations WHERE id = ${report.compilationId} FOR UPDATE`
      if (!await tx.storyCompilation.findFirst({ where: { id: report.compilationId, userId: input.userId, novelId: input.novelId,
        chapterId: report.chapterId, status: 'active', ...await qualityCompilationScope(tx, input.userId, input.novelId, input.runId) } })) {
        throw new DataAccessError(409, 'QUALITY_COMPILATION_SCOPE_INVALID', '质量修订报告不属于本任务的活跃编译。')
      }
    } else if (report.runId !== input.runId) return false
    await tx.$queryRaw`SELECT id FROM chapters WHERE id = ${report.chapterId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM chapter_quality_reports WHERE id = ${report.id} FOR UPDATE`
    const current = await getQualityReport(input.userId, input.novelId, input.reportId, tx)
    if (!qualityReportMatchesContent(current, current.chapter.revision, current.chapter.content)) {
      throw new DataAccessError(409, 'QUALITY_REPORT_STALE', '正文或报告已变化，未启动旧报告修订。')
    }
    if (!qualityAutoRepairPending(current)) return false
    if (current.compilationId && verificationQualityAdviceRequiresDecision(
      await readChapterReviewReadiness(tx, input, current.compilationId), selectAutomaticQualityFindings(current.findings))) return false
    const metrics = current.deterministicMetrics as Prisma.JsonObject
    await tx.chapterQualityReport.update({ where: { id: current.id }, data: {
      deterministicMetrics: { ...metrics, autoRepairAttempted: true },
    } })
    return true
  }, { timeout: 20_000 })
}

export async function selectQualityFindings(userId: string, novelId: string, reportId: string, selectedIds: string[]) {
  const report = await getQualityReport(userId, novelId, reportId)
  if (report.chapter.revision !== report.chapterRevision) throw new DataAccessError(409, 'QUALITY_REPORT_STALE', '章节已变化，请重新检查后再选择修订项。')
  const allowed = new Set(report.findings.map((finding) => finding.id))
  if (selectedIds.some((id) => !allowed.has(id))) throw new DataAccessError(400, 'QUALITY_FINDING_SCOPE_INVALID', '存在不属于该报告的质量问题。')
  await prisma.$transaction([
    prisma.qualityFinding.updateMany({ where: { reportId, id: { in: selectedIds } }, data: { disposition: 'selected' } }),
    prisma.qualityFinding.updateMany({ where: { reportId, id: { notIn: selectedIds }, disposition: { in: ['pending', 'selected'] } }, data: { disposition: 'pending' } }),
  ])
  return getQualityReport(userId, novelId, reportId)
}

/** Explicit reasons for selected candidates for which the bounded repairer
 * returned no actual patch. The source/report/ID remains immutable evidence. */
export function retainedQualityCandidates(report: { id: string; findings: Array<{ id: string; severity: string; startOffset: number; endOffset: number; disposition?: string; authorFeedback?: string | null }> },
  replacements: Array<{ findingId: string; replacement: string }>, retained: Array<{ findingId: string; reason: string }> = []) {
  return selectAutomaticQualityFindings(report.findings).filter(finding => !replacements.some(patch => patch.findingId === finding.id))
    .map(finding => ({ source: 'quality' as const, reportId: report.id, findingId: finding.id,
      reason: retained.find(item => item.findingId === finding.id)?.reason ?? '本次有界修订未返回该意见可验证且实际改变原文的安全补丁；保留证据与建议交作者决定，不追加自动修订。' }))
}

export async function applyQualityRepair(input: {
  userId: string
  novelId: string
  runId?: string | null
  reportId: string
  replacements: Array<{ findingId: string; replacement: string }>
  retainedFindings?: Array<{ source: 'quality'; reportId: string; findingId: string; reason: string }>
  expectedContextHash?: string
  signal?: AbortSignal
  automatic?: boolean
}, transaction?: Prisma.TransactionClient) {
  input = { ...input, replacements: input.replacements.map(item => ({ ...item })) }
  const report = await getQualityReport(input.userId, input.novelId, input.reportId, transaction ?? prisma)
  if (report.repairRound >= MAX_QUALITY_REPAIR_ROUNDS) throw new DataAccessError(409, 'QUALITY_REPAIR_LIMIT', '单次质量检查只允许一次自动局部修订；请交由作者审阅。')
  if (report.chapter.revision !== report.chapterRevision) throw new DataAccessError(409, 'QUALITY_REPORT_STALE', '章节已变化，请重新检查后再修订。')
  const findingById = new Map(report.findings.map((finding) => [finding.id, finding]))
  const patches = input.replacements.map((replacement) => {
    const finding = findingById.get(replacement.findingId)
    if (!finding || finding.authorFeedback === 'rejected' || finding.disposition === 'repaired') throw new DataAccessError(400, 'QUALITY_FINDING_SCOPE_INVALID', '修订项不属于该报告、已修复或已被作者拒绝。')
    const before = report.chapter.content.slice(finding.startOffset, finding.endOffset)
    if (hashText(before) !== finding.evidenceHash) throw new DataAccessError(409, 'QUALITY_EVIDENCE_STALE', '质量证据已变化，请重新检查。')
    return { finding, before, replacement: replacement.replacement }
  }).filter(patch => patch.before !== patch.replacement).sort((left, right) => right.finding.startOffset - left.finding.startOffset)
  for (let index = 1; index < patches.length; index += 1) {
    if (patches[index - 1].finding.startOffset < patches[index].finding.endOffset) {
      throw new DataAccessError(400, 'QUALITY_PATCH_OVERLAP', '选中的证据范围重叠，本次正文未改动；合并为一个安全补丁或明确留置重叠意见，不增加自动修订轮次。')
    }
  }
  let after = report.chapter.content
  for (const patch of patches) {
    after = `${after.slice(0, patch.finding.startOffset)}${patch.replacement}${after.slice(patch.finding.endOffset)}`
  }
  const leakageCandidate = patches.map((patch) => patch.replacement).join('\n')
  if (after === report.chapter.content) throw new DataAccessError(409, 'QUALITY_REPAIR_NO_CHANGE', '没有实际正文变化，不消耗修订轮次，也不把问题标为已修复。')
  if (isAgent2FeatureEnabled('craftLibrary', input.userId) && leakageCandidate.trim().length >= 80) {
    await assertCraftOutputSafe({
      userId: input.userId, novelId: input.novelId, runId: input.runId, chapterId: report.chapterId, content: leakageCandidate,
    }, transaction ?? prisma)
  }
  const apply = async (tx: Prisma.TransactionClient) => {
    await lockNovelActiveScope(tx, input.novelId)
    if (input.runId) await assertAgentManuscriptCurrent(tx, { userId: input.userId, novelId: input.novelId, runId: input.runId })
    if (input.automatic && !await (await import('./personalization-tool-policy.js')).automaticRepairPermitted(input.userId, tx, 'quality', true))
      throw new DataAccessError(409, 'REPAIR_NOT_AUTHORIZED', '当前个性化权限要求单独确认修订，正文未修改。')
    if (input.runId) {
      // 授权由 assertChapterReviewRevision 统一判定（原始修复授权或本任务新稿一次
      // 合并修订，质量通道）；这里只保留范围与谱系保护，不再要求原始请求显式含修复词。
      await assertWritingTarget(tx, { userId: input.userId, novelId: input.novelId, runId: input.runId }, { chapterId: report.chapterId })
    }
    const scope = await qualityCompilationScope(tx, input.userId, input.novelId, input.runId)
    if (report.compilationId) await tx.$queryRaw`SELECT id FROM story_compilations WHERE id = ${report.compilationId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM chapters WHERE id = ${report.chapter.id} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM chapter_quality_reports WHERE id = ${report.id} FOR UPDATE`
    const current = await getQualityReport(input.userId, input.novelId, input.reportId, tx)
    const fingerprint = (value: typeof current) => JSON.stringify(value.findings.map(item => ({ id: item.id, start: item.startOffset, end: item.endOffset, evidenceHash: item.evidenceHash, disposition: item.disposition, authorFeedback: item.authorFeedback })).sort((a, b) => a.id.localeCompare(b.id)))
    if (current.chapterRevision !== report.chapterRevision || current.chapter.content !== report.chapter.content || current.repairRound !== report.repairRound
      || current.status !== report.status || current.status === 'stale' || JSON.stringify(current.deterministicMetrics) !== JSON.stringify(report.deterministicMetrics)
      || fingerprint(current) !== fingerprint(report)) throw new DataAccessError(409, 'QUALITY_REPORT_STALE', '质量报告、作者选择或正文已变化，未应用旧修订。')
    input.signal?.throwIfAborted()
    if (input.expectedContextHash && qualityReviewContextHash(await buildHumanityQualityContext(input.userId, input.novelId, report.chapterId, input.runId ?? undefined, tx)) !== input.expectedContextHash) {
      throw new DataAccessError(409, 'QUALITY_SOURCE_STALE', '邻章、作者要求或修订参考已变化，未应用旧上下文生成的补丁。')
    }
    const readScope = createChapterReviewReadScope()
    const consumeReviewRevision = input.runId ? await assertChapterReviewRevision(tx, { userId: input.userId, novelId: input.novelId, runId: input.runId }, report.chapter, {
      requireQualityChannel: true, mutation: 'replace', after, readScope,
      editRanges: patches.map(patch => ({ start: patch.finding.startOffset, end: patch.finding.endOffset, newText: patch.replacement })),
      retainedFindings: input.retainedFindings,
    }) : undefined
    const recordCycle = input.runId && report.compilationId ? await prepareReviewCycleTransition(tx,
      { userId: input.userId, novelId: input.novelId, runId: input.runId }, report.chapter, report.compilationId, after,
      patches.map(patch => ({ start: patch.finding.startOffset, end: patch.finding.endOffset, newText: patch.replacement })), readScope) : undefined
    const write = await tx.chapter.updateMany({
      where: { id: report.chapter.id, ...activeChapterScope(input.novelId), authorId: input.userId, revision: report.chapterRevision, content: report.chapter.content },
      data: { content: after, wordCount: after.length, revision: { increment: 1 } },
    })
    if (write.count !== 1) throw new DataAccessError(409, 'QUALITY_REPORT_STALE', '章节在修订期间已变化，请重新检查。')
    await consumeReviewRevision?.()
    await recordCycle?.()
    await tx.qualityFinding.updateMany({ where: { reportId: report.id, id: { in: patches.map((patch) => patch.finding.id) } }, data: { disposition: 'repaired' } })
    const updatedChapter = await tx.chapter.findUniqueOrThrow({ where: { id: report.chapter.id } })
    const metrics = report.deterministicMetrics && typeof report.deterministicMetrics === 'object' && !Array.isArray(report.deterministicMetrics) ? report.deterministicMetrics : {}
    await tx.chapterQualityReport.update({
      where: { id: report.id },
      data: { status: metrics.independentCheck === 'complete' ? 'repaired' : 'failed', chapterRevision: updatedChapter.revision, repairRound: { increment: 1 }, checkedAt: new Date(),
        deterministicMetrics: { ...metrics, repairedContentHash: hashText(after), sourceRevision: report.chapterRevision } },
    })
    if (report.compilationId) {
      const compilation = await tx.storyCompilation.findFirst({
        where: { id: report.compilationId, userId: input.userId, novelId: input.novelId, status: 'active', ...scope },
        select: { chapterId: true },
      })
      if (!compilation || compilation.chapterId !== report.chapterId) throw new DataAccessError(409, 'QUALITY_COMPILATION_SCOPE_INVALID', '修订报告的编译已结束或不属于当前任务，未改动正文。')
      if (compilation?.chapterId === report.chapterId) {
        await tx.storyCompilation.update({
          where: { id: report.compilationId },
          data: { stage: 'repair' },
        })
        await tx.sceneTask.updateMany({ where: { compilationId: report.compilationId }, data: { chapterId: report.chapterId, status: 'writing' } })
        await tx.chapterBridge.update({ where: { compilationId: report.compilationId }, data: { toChapterId: report.chapterId, targetRevision: updatedChapter.revision } })
      }
    }
    await recalcNovelStats(input.novelId, tx)
    if (isAgent2FeatureEnabled('memory2', input.userId)) await enqueueChapterMemoryExtraction({ novelId: input.novelId, chapterId: report.chapterId, chapterRevision: updatedChapter.revision, before: report.chapter.content, after }, tx)
    if (input.runId) {
      if (!await tx.agentRun.findFirst({ where: { id: input.runId, userId: input.userId, novelId: input.novelId } })) throw new DataAccessError(409, 'QUALITY_RUN_SCOPE_INVALID', '修订记录不属于当前作品任务。')
      await tx.agentArtifact.create({ data: { runId: input.runId, artifactType: 'rewriteSelection', title: `${updatedChapter.title} · 人类感自动局部修订`, content: JSON.stringify(input.replacements),
        summary: `${patches.length} 个证据范围 / r${report.chapterRevision}→r${updatedChapter.revision}`, metadata: { reportId: report.id, findingIds: patches.map(patch => patch.finding.id), sourceRevision: report.chapterRevision, targetRevision: updatedChapter.revision, phase: 'humanity_revision_auto' } } })
    }
    const { recordWritingSignal } = await import('./writing-experiments.js')
    await recordWritingSignal(input.userId, input.novelId, 'quality_revision_round', 1, tx)
    input.signal?.throwIfAborted()
    return updatedChapter
  }
  const updated = transaction ? await apply(transaction) : await prisma.$transaction(apply, { timeout: 20_000 })
  return { report, updated, before: report.chapter.content, after, repairedFindingIds: patches.map((patch) => patch.finding.id) }
}

export async function recordQualityFindingFeedback(input: {
  userId: string
  novelId?: string
  findingId: string
  accepted: boolean
  reason?: string
}, db: Prisma.TransactionClient = prisma) {
  const finding = await db.qualityFinding.findFirst({ where: { id: input.findingId, userId: input.userId, ...(input.novelId ? { novelId: input.novelId } : {}) } })
  if (!finding) throw new DataAccessError(404, 'QUALITY_FINDING_NOT_FOUND', '质量问题不存在或不属于当前用户。')
  const updated = await db.qualityFinding.update({
    where: { id: finding.id },
    data: { authorFeedback: input.accepted ? 'accepted' : 'rejected', feedbackReason: input.reason?.trim() || null },
  })
  const { recordWritingSignal } = await import('./writing-experiments.js')
  await recordWritingSignal(input.userId, finding.novelId, input.accepted ? 'quality_feedback_accepted' : 'quality_feedback_rejected', 1, db)
  return updated
}

export async function saveCharacterVoiceProfile(userId: string, novelId: string, input: CharacterVoiceProfileInput, db: Prisma.TransactionClient = prisma) {
  const novel = await db.novel.findFirst({ where: { id: novelId, authorId: userId }, select: { id: true } })
  if (!novel) throw new DataAccessError(404, 'NOVEL_NOT_FOUND', '作品不存在或不属于当前用户。')
  if (input.confirmed) {
    if (input.voiceSamples.length < 3) throw new DataAccessError(400, 'VOICE_SAMPLE_COUNT_REQUIRED', '确认版 Voice DNA 至少需要 3 条逐字声口样本。')
    if (new Set(input.voiceSamples.map((sample) => sample.text)).size !== input.voiceSamples.length) throw new DataAccessError(400, 'VOICE_SAMPLE_DUPLICATED', '确认版声口样本不能重复。')
    for (const sample of input.voiceSamples) {
      if (!sample.sourceChapterId || !sample.sourceRevision) throw new DataAccessError(400, 'VOICE_SAMPLE_EVIDENCE_REQUIRED', '确认版声口样本必须提供章节与 revision 证据。')
      const chapter = await db.chapter.findFirst({ where: { id: sample.sourceChapterId, novelId, authorId: userId, revision: sample.sourceRevision }, select: { content: true } })
      if (!chapter || !chapter.content.includes(sample.text)) throw new DataAccessError(400, 'VOICE_SAMPLE_EVIDENCE_INVALID', '声口样本必须逐字存在于指定章节 revision。')
    }
  }
  const data = {
    userId, vocabularyLevel: input.vocabularyLevel, sentenceLength: input.sentenceLength,
    addressSystem: input.addressSystem, pressureResponse: input.pressureResponse, avoidedTopics: input.avoidedTopics,
    attentionBias: input.attentionBias, voiceSamples: input.voiceSamples, forbiddenKnowledge: input.forbiddenKnowledge,
    evolutionNotes: input.evolutionNotes, status: input.confirmed ? 'confirmed' as const : 'draft' as const,
  }
  return db.characterVoiceProfile.upsert({
    where: { novelId_characterName: { novelId, characterName: input.characterName } },
    create: { novelId, characterName: input.characterName, ...data },
    update: { ...data, revision: { increment: 1 } },
  })
}

export async function listCharacterVoiceProfiles(userId: string, novelId: string, db: Prisma.TransactionClient = prisma) {
  return db.characterVoiceProfile.findMany({ where: { userId, novelId, status: { not: 'archived' } }, orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }] })
}

export async function saveExperienceAnchor(userId: string, novelId: string, input: ExperienceAnchorInput, db: Prisma.TransactionClient = prisma) {
  const novel = await db.novel.findFirst({ where: { id: novelId, authorId: userId }, select: { id: true } })
  if (!novel) throw new DataAccessError(404, 'NOVEL_NOT_FOUND', '作品不存在或不属于当前用户。')
  if (input.sourceType === 'chapter') {
    if (!input.sourceRevision) throw new DataAccessError(400, 'ANCHOR_REVISION_REQUIRED', '章节经历锚点必须携带 revision。')
    const chapter = await db.chapter.findFirst({ where: { id: input.sourceId, novelId, authorId: userId, revision: input.sourceRevision }, select: { content: true } })
    if (!chapter || !chapter.content.includes(input.concreteDetail)) throw new DataAccessError(400, 'ANCHOR_EVIDENCE_INVALID', '经历锚点的具体细节必须存在于指定章节 revision。')
  }
  return db.experienceAnchor.upsert({
    where: { novelId_characterName_title_sourceId: { novelId, characterName: input.characterName, title: input.title, sourceId: input.sourceId } },
    create: { userId, novelId, ...input },
    update: input,
  })
}

export async function listExperienceAnchors(userId: string, novelId: string, characterName?: string, db: Prisma.TransactionClient = prisma) {
  return db.experienceAnchor.findMany({
    where: { userId, novelId, status: 'confirmed', ...(characterName ? { characterName } : {}) },
    orderBy: { updatedAt: 'desc' }, take: 30,
  })
}

export function renderQualityLearning(feedback: Array<{ signal: string; authorFeedback: QualityFindingFeedback | null; _count: { _all: number } }>): string {
  const bySignal = new Map<string, { accepted: number; rejected: number }>()
  for (const item of feedback) {
    const value = bySignal.get(item.signal) ?? { accepted: 0, rejected: 0 }
    if (item.authorFeedback === 'accepted') value.accepted += item._count._all
    if (item.authorFeedback === 'rejected') value.rejected += item._count._all
    bySignal.set(item.signal, value)
  }
  const lines = [...bySignal.entries()].map(([signal, counts]) => `${signal}: 接受 ${counts.accepted} / 拒绝 ${counts.rejected}`)
  return lines.length ? `作者历史反馈（只调整置信度，不覆盖本次正文证据）：${lines.join('；')}` : '作者尚无质量 finding 反馈。'
}

export function calibrateCriticFindings(
  findings: CriticQualityFinding[],
  feedback: Array<{ signal: string; authorFeedback: QualityFindingFeedback | null; _count: { _all: number } }>,
): CriticQualityFinding[] {
  const counts = new Map<string, { accepted: number; rejected: number }>()
  for (const item of feedback) {
    const current = counts.get(item.signal) ?? { accepted: 0, rejected: 0 }
    if (item.authorFeedback === 'accepted') current.accepted += item._count._all
    if (item.authorFeedback === 'rejected') current.rejected += item._count._all
    counts.set(item.signal, current)
  }
  return findings.map((finding) => {
    const signal = counts.get(finding.signal)
    const total = (signal?.accepted ?? 0) + (signal?.rejected ?? 0)
    if (!signal || total < 3) return finding
    const acceptanceRate = signal.accepted / total
    const delta = acceptanceRate >= 0.7 ? 0.1 : acceptanceRate <= 0.3 ? -0.25 : 0
    return { ...finding, confidence: Math.max(0, Math.min(1, finding.confidence + delta)) }
  })
}

export function renderVoiceAndAnchorContext(input: Awaited<ReturnType<typeof buildHumanityQualityContext>>): string {
  const profiles = input.profiles.map((profile) => {
    const samples = Array.isArray(profile.voiceSamples) ? profile.voiceSamples as Array<{ text?: unknown }> : []
    return `${profile.characterName}：词汇=${profile.vocabularyLevel}；压力反应=${clip(profile.pressureResponse, 180)}；关注=${asStrings(profile.attentionBias).slice(0, 4).join('、') || '未记'}；禁知=${asStrings(profile.forbiddenKnowledge).slice(0, 4).join('、') || '无'}；确认声口=${samples.map((sample) => typeof sample.text === 'string' ? `「${clip(sample.text, 80)}」` : '').filter(Boolean).slice(0, 3).join(' / ')}`
  })
  const anchors = input.anchors.map((anchor) => `${anchor.characterName}/${anchor.title}：${clip(anchor.concreteDetail, 180)}；触发=${clip(anchor.triggerEvent, 100)}；习惯反应=${clip(anchor.habitualResponse, 100)}`)
  return `确认版 Character Voice DNA：\n${profiles.join('\n') || '无（不得凭空编造声口规则）'}\n相关 Experience Anchors（最多 3 条）：\n${anchors.join('\n') || '无（不得用模板身体反应代替）'}`
}
