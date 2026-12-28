import { ownsDraft } from './workspace.js'
import { dialogueCopy } from './conversation-copy.js'
import { z } from 'zod'
import type { PrismaClient } from '@prisma/client'
import type { InkResult } from '../../../shared/contracts/ink-assistant.js'
import type { Delivery } from './store.js'

const display = z.object({ toolResult: z.object({
  outcome: z.literal('succeeded').optional(),
  display: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('webSearch'), results: z.array(z.object({
      title: z.string(), url: z.string(), eligible: z.literal(false).optional(),
    })) }),
    z.object({ kind: z.literal('coverImages'), images: z.array(z.object({ id: z.string(), url: z.string() })).max(2) }),
  ]),
}) })
// Match only the public Agent text contract. Private reasoning, nested calls
// and uncommitted deltas can carry a text field as well.
const publicPart = z.strictObject({ type: z.literal('text'), text: z.string(), afterTools: z.literal(true).optional() })
export function finalCopy(parts: unknown) {
  if (!Array.isArray(parts)) return
  const last = publicPart.safeParse(parts.at(-1)).data?.text.trim()
  if (!last || !dialogueCopy(last) || /(?:我是|使用的?是|模型是|底层|服务商|提供商|由).{0,20}(?:Claude|Anthropic|OpenAI|haiku|gemini|gpt[- ]?\d)/iu.test(last) || /(?:\b(?:runId|callId|coverAssetId|tool_calls|web_search|cover_generate|taskRootId|modelConfigId)\b|<(?:think|system|tool_call)\b|https?:\/\/|^(?:system|developer)\s*[:：])/imu.test(last)) return
  return last.length <= 420 ? last : Array.from(last).slice(0, 390).join('') + '…'
}
export function readDisplay(result: unknown) { return display.safeParse(result).data?.toolResult.display }
export function localCover(url: string) {
  return /^\/api\/uploads\/novel-covers\/[a-zA-Z0-9_-]{1,200}\.(?:png|webp|jpe?g)$/u.test(url)
}

// Verify the original request, owner, task root, immutable operation receipts
// and managed assets. Never guess the latest cover or research from a session.
export async function readResult(db: PrismaClient, owner: string, delivery: Delivery): Promise<InkResult | null> {
  const { novelId, sessionId } = delivery.target
  const queued = await db.agentQueuedRequest.findFirst({ where: { userId: owner, sessionId, id: delivery.queueId },
    select: { revision: true, runId: true, payload: true } })
  if (!queued?.runId || queued.revision !== 1 || !ownsDraft(queued.payload, delivery)) return null
  const { readHumanAdmission } = await import('../agent/goal-activation-authority.js')
  const request = readHumanAdmission(queued.payload)?.request
  if (request?.clientRequestId !== delivery.queueId || request.novelId !== novelId || request.sessionId !== sessionId
    || request.prompt !== delivery.prompt || request.publicWebQuestion !== delivery.query) return null
  const run = await db.agentRun.findFirst({ where: { id: queued.runId, userId: owner, novelId, sessionId,
    session: { status: 'active', spawnedFromRunId: null, novel: { authorId: owner, status: { not: 'archived' } } } },
    select: { id: true, taskRootId: true, status: true } })
  if (!run || !['completed', 'awaiting_approval'].includes(run.status)) return null
  const result: InkResult = {}
  if (run.status === 'completed') {
    const last = await db.agentMessage.findFirst({ where: { runId: run.id, sessionId, role: 'assistant' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { parts: true } })
    const copy = finalCopy(last?.parts)
    if (copy) result.summary = copy
  }
  if (run.taskRootId && delivery.mode !== 'delegate') {
    const { runtimeJsonHash } = await import('../agent/runtime-common.js')
    const { parsePublicHttpUrl } = await import('../public-http.js')
    const operations = await db.agentOperation.findMany({
      where: { originRunId: run.id, taskRootId: run.taskRootId, status: 'succeeded',
        action: { in: delivery.mode === 'cover' ? ['cover_generate'] : ['web_search', 'public_web_search'] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 5,
      select: { effectReceipt: { select: { result: true, resultHash: true } } },
    })
    const links = new Map<string, string>()
    const assets = new Map<string, string>()
    for (const { effectReceipt: proof } of operations) {
      if (!proof || runtimeJsonHash(proof.result) !== proof.resultHash) continue
      const panel = readDisplay(proof.result)
      if (delivery.mode === 'search' && panel?.kind === 'webSearch') {
        for (const item of panel.results) {
          if (item.eligible === false || links.size >= 4) continue
          let url
          try {
            url = parsePublicHttpUrl(item.url)
            if (!dialogueCopy(decodeURIComponent(url.href))) continue
          } catch { continue }
          if (!dialogueCopy(item.title) ||
              [...url.searchParams.keys()].some(key => /^(?:token|key|password|secret|sig|signature|authorization|api[-_]?key|access[-_]?token)$/iu.test(key))) continue
          links.set(url.href, item.title.replace(/\s+/gu, ' ').trim().slice(0, 100) || url.hostname)
        }
      }
      if (delivery.mode === 'cover' && panel?.kind === 'coverImages') {
        for (const image of panel.images) if (localCover(image.url)) assets.set(image.id, image.url)
      }
    }
    if (links.size) result.sources = [...links].map(([url, title]) => ({ title, url }))
    if (assets.size) {
      const rows = await db.coverAsset.findMany({ where: { ownerUserId: owner, novelId, id: { in: [...assets.keys()] } },
        select: { id: true, imageUrl: true } })
      const urls = [...assets].filter(([id, url]) => rows.some(row => row.id === id && row.imageUrl === url)).map(([, url]) => url)
      if (urls.length) result.covers = urls
    }
  }
  return Object.keys(result).length ? result : null
}
