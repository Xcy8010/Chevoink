import { isPlainRunContinuation } from '../../../shared/contracts/agent-queue.js'
import { hasCoverScene } from '../../../shared/cover-scene.js'
import type { Prisma } from '@prisma/client'
import { originalPrompt, readOriginalTaskRequest } from './original-request.js'
import type { ToolContext } from './tools/types.js'
import { DataAccessError } from '../prisma.js'

/** The model chooses the tool. This identifies the human turn shared by the
 * parent, its children and resumed runs, independently of generated call IDs. */
export type CoverGenerationSource = {
  sourceMessageId: string
  imageMessageId?: string
  originalRootId?: string
  candidateCount?: 1 | 2
  authorBrief?: string
  answerId?: string
  legacySince?: Date
}

// Used only to avoid premature metadata wrap-up and trim unrelated guidance.
export function requestsCoverWork(prompt: string) {
  return /封面|书封|book cover/iu.test(prompt)
}

const oneOnlyCover = /(?:只(?:要|需|生成|制作|画|做|出)?|仅(?:需|限|生成|制作|画|做|出)?|最多|总共|先只)[^。！？!?；;\n]{0,14}(?:一|1)\s*张|(?:一|1)\s*张(?:[^。！？!?；;\n]{0,12})?(?:就够|即可|就好|为限|不要多|不能多)|(?:不要|不得|不能)超过(?:一|1)\s*张/iu
function outsideQuotes(value: string) {
  return value.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|《[^》]*》|「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"]*"|'[^'\n]*'|^[ \t]*>.*$/gmu, '')
}
function multipleCovers(author: string) {
  return /(?:两|二|[2-9]|多|几)\s*(?:张|款|版|种|幅|个候选)(?:不同的?|作品|小说|候选|的)*(?:封面|书封)|(?:封面|书封)[^。！？；\n]*(?:生成|制作|画|做|出)(?:两|二|[2-9]|多|几)\s*(?:张|款|版|种|幅)/u.test(author)
}

function explicitCount(text: string) {
  const author = outsideQuotes(text)
  if (oneOnlyCover.test(author)) return 1
  if (multipleCovers(author)) return 2
  if (author.split(/[。！？!?；;，,\n]+/u).some(clause =>
    /(?:生成|制作|设计|画|绘制|来|做|出|要|给我)\s*(?:一|1)\s*(?:张|版|款|幅)[^，。！？\n]{0,24}(?:封面|书封|候选图)|(?:封面|书封)[^，。！？\n]{0,10}(?:一|1)\s*(?:张|版|款|幅)|(?:^|请|只)(?:一|1)\s*(?:张|版|款|幅)(?:封面|书封)/u.test(clause))) return 1
}

export function coverCandidateCount(source: CoverGenerationSource | undefined, requested?: number) {
  return source?.candidateCount ?? requested ?? (source ? 2 : 1)
}

export async function readCoverGenerationSource(tx: Prisma.TransactionClient,
  subject: Pick<ToolContext, 'userId' | 'novelId' | 'runId' | 'authorQuestionAnswers' | 'durableCover' | 'coverInputIds'>): Promise<CoverGenerationSource> {
  const original = await readOriginalTaskRequest(tx, subject)
  let liveIds = subject.coverInputIds ?? []
  if (original.parentRunId && subject.durableCover) {
    const grant = await tx.agentChildExecutionGrant.findUnique({ where: { childRunId: subject.runId }, include: { parentOperation: true } })
    const frame = grant && (await (await import('./runtime-tool-cursor.js')).readToolOperationSource(tx, grant.parentOperation)).source
    liveIds = frame?.state.messages.flatMap(message => message.role === 'user' && message.historySourceId?.startsWith('live-')
      ? [message.historySourceId] : []) ?? []
  }
  const root = subject.durableCover && await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: original.taskId }, select: { sourceMessageId: true } })
  let consumedAt: Map<string, Date> | undefined
  if (!subject.durableCover && !original.parentRunId) {
    const consumed = await tx.agentQueuedRequest.findMany({ where: { userId: subject.userId, status: 'in_run_consumed',
      session: { novelId: subject.novelId }, payload: { path: ['targetRunId'], equals: subject.runId } },
      orderBy: { sequence: 'asc' }, select: { id: true, payload: true, updatedAt: true } })
    consumedAt = new Map(consumed.map(item => {
      const clientId = (item.payload as { clientRequestId?: string })?.clientRequestId
      return ['live-' + (clientId ?? item.id), item.updatedAt]
    }))
    liveIds = [...consumedAt.keys()]
  }
  const allowed = root ? { id: { in: [root.sourceMessageId, ...liveIds] } }
    : { OR: [{ NOT: { id: { startsWith: 'live-' } } }, { id: { in: liveIds } }] }
  const lookup = {
    where: { ...allowed, role: 'user', run: { userId: subject.userId, novelId: subject.novelId,
      ...(subject.durableCover ? { taskRootId: original.taskId }
        : { id: { in: original.parentRunId ? [original.sourceRunId] : [original.sourceRunId, subject.runId] } }) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, createdAt: true, parts: true },
  } satisfies Prisma.AgentMessageFindFirstArgs
  const rows = liveIds.length ? await tx.agentMessage.findMany(lookup) : []
  // The consumed frame is ordered. Several messages can share a database
  // timestamp, and a random message ID is not an ordering guarantee.
  const positions = new Map(liveIds.map((id, index) => [id, index]))
  rows.sort((left, right) => (positions.get(right.id) ?? -1) - (positions.get(left.id) ?? -1))
  const hasImages = (parts: Prisma.JsonValue) => Array.isArray(parts) && parts.some(part =>
    part && typeof part === 'object' && !Array.isArray(part) && part.type === 'attachment' && part.kind === 'image')
  const source = liveIds.length ? rows.find(row => row.id === root?.sourceMessageId || !row.id.startsWith('live-') || hasImages(row.parts)
    || !isPlainRunContinuation({ prompt: originalPrompt(row.parts) ?? '' })) : await tx.agentMessage.findFirst(lookup)
  if (!source) throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '无法核对封面请求的作者消息。')
  const text = originalPrompt(source.parts)?.trim() ?? original.prompt ?? ''
  // An answer can refine the count. It never creates a second purchase key
  // (in particular, answering the candidate picker must not buy more images).
  let answer: { id: string; answer: string } | undefined
  if (!original.parentRunId) {
    if (subject.durableCover) {
      answer = await (await import('./runtime-question.js')).readLatestOwnedQuestionAnswer(tx, subject.durableCover.lease, source.createdAt) ?? undefined
    } else {
      const latest = subject.authorQuestionAnswers && [...subject.authorQuestionAnswers].at(-1)
      if (latest) {
        const [id, row] = latest
        if (row.userId === subject.userId && row.novelId === subject.novelId && row.runId === subject.runId
          && row.answeredAt && row.answeredAt > source.createdAt) answer = { id, answer: row.answer }
      }
    }
  }
  const image = rows.find(row => hasImages(row.parts))
  return { sourceMessageId: source.id, ...(!root && { legacySince: consumedAt?.get(source.id) ?? source.createdAt }), ...(image && { imageMessageId: image.id }),
    ...(root && { originalRootId: original.taskId }), ...(answer && { answerId: answer.id }),
    candidateCount: (answer && explicitCount(answer.answer)) ?? explicitCount(text),
    ...(hasCoverScene(outsideQuotes(text)) && { authorBrief: text }) }
}
