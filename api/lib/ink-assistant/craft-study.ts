import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { styleModelSelectionSchema } from '../../../shared/contracts/style-learning.js'
import { styleNameKey } from '../../../shared/style-name.js'
import { getModelAssignments, resolveAssignedModel } from '../agent/model-assignments.js'
import { assertAccess, owned } from '../agent/style-access.js'
import { enqueueStyleLearning } from '../agent/style-learning.js'
import { selectWeightedModelRuntime } from '../model-weighted-routing.js'
import { owned as activeBook } from './catalog-access.js'
import { pending, safeName, stamp, stale, type Book, type Plan, type PreparedStudy } from './craft-plan.js'
import type { CraftOffer } from './craft-request.js'

async function studyFacts({ tx, owner, novelId }: Book, name: string) {
  const matches = (await tx.styleProfile.findMany({
    where: { ...owned(owner, novelId), source: { userId: owner, rightsStatus: 'approved' } },
    select: { id: true, name: true, sampleChars: true, contentHash: true, documentId: true,
      learningJobs: { where: { status: { not: 'discarded' } }, take: 1, select: { status: true } } },
  })).filter(item => styleNameKey(item.name) === styleNameKey(name))
  if (matches.length !== 1 || !matches[0].documentId) return { error: '请指定这部作品里唯一一份已保存的私人样章。' }
  const profile = matches[0]
  if (profile.learningJobs.length) return { error: '这份样章已有学习记录。请在工作台查看原任务，不会重复发起学习。' }
  const assignments = await getModelAssignments(owner, novelId, tx)
  const selection = assignments.effective.style_learning?.selection
  if (!selection) return { error: '请先在工作台为风格学习选定模型。尚未发起学习。' }
  const custom = selection.modelTier === 'custom'
  const configs = await tx.aiModelConfig.findMany({
    where: { enabled: true, archivedAt: null, ...(custom ? { id: selection.customModelId, ownerUserId: owner } :
      { ownerUserId: null, tier: selection.modelTier, selectable: true }) },
    select: { id: true, displayName: true, revision: true, multiplierBps: true }, take: 2,
  })
  if (configs.length !== 1) return { error: '学习模型不可用，请在工作台重新选择。尚未发起学习。' }
  const config = configs[0]
  const price = custom ? null : await tx.creditRateCard.findFirst({
    where: { modelTier: selection.modelTier, status: 'active' }, select: { id: true, revision: true, priceHash: true },
  })
  return { profile, config, selection, custom,
    stamp: stamp([owner, novelId, profile, selection, config, price, assignments.global.revision, assignments.novel?.revision]) }
}

export async function studyPlan(book: Book, name: string): Promise<Plan> {
  const facts = await studyFacts(book, name)
  if ('error' in facts) return { text: facts.error! }
  const billing = facts.custom ? '费用由自定义模型服务商收取。' : '可能按实际用量扣除创作区额度。'
  return {
    text: '确认把《' + safeName(book.title) + '》的私人样章「' + safeName(facts.profile.name) + '」（' +
      facts.profile.sampleChars + ' 个有效字符）发送给「' + safeName(facts.config.displayName) + '」进行风格学习吗？' +
      billing + '若本书尚未选择文笔，第一份学成的文笔会自动启用。',
    confirm: {
      stamp: facts.stamp, label: '确认发送并开始学习',
      async commit(offer, prepared) {
        if (!prepared || offer.turnId !== prepared.offerId || prepared.stamp !== facts.stamp) {
          return { error: 'unavailable', text: '无法核对学习模型或样章，尚未发起学习。请重新查看后确认。' }
        }
        return prepared.queue(book.tx, offer)
      },
    },
  }
}

// Bind retries to this owner's one offer, even if two owners used the same
// client-generated id. Keep the Studio request UUID shape.
function learningId(owner: string, turnId: string) {
  const hash = stamp(['ink-style-learning', owner, turnId])
  return [hash.slice(0, 8), hash.slice(8, 12), '8' + hash.slice(13, 16), '8' + hash.slice(17, 20), hash.slice(20, 32)].join('-')
}

// Model resolution uses the ordinary Studio connection pool, so it must run
// outside the owner transaction. This phase is read-only. The transaction
// repeats access and version checks before enqueueing and consuming the card.
export async function prepareStudy(db: PrismaClient, owner: string, offerId: string, now: number): Promise<PreparedStudy | undefined> {
  if (!z.uuid().safeParse(offerId).success) return
  const [row] = await db.$queryRaw<{ offer: CraftOffer }[]>`
    SELECT t.data->'craftOffer' AS offer FROM ink_assistant_turns t
    JOIN ink_assistant_accounts a ON a.owner = t.owner
    WHERE t.owner = ${owner} AND t.id = ${offerId}::uuid AND t.data->>'epoch' = a.data->>'epoch'
    AND t.data->>'phase' = 'done' AND t.data->>'hidden' IS DISTINCT FROM 'true'
    AND t.data#>>'{turn,reply,component,kind}' = 'craft' AND t.data#>>'{craftOffer,stage}' = 'apply'
    AND t.data#>>'{craftOffer,command,kind}' = 'study'`
  const offer = row?.offer
  if (!offer || !pending(owner, offer, now) || offer.turnId !== offerId || offer.command.kind !== 'study') return
  const { novelId, title } = offer
  if (!await db.novel.findFirst({ where: { id: novelId, title, ...activeBook(owner) }, select: { id: true } })) return
  try {
    await assertAccess(owner, novelId, true, db)
    const facts = await studyFacts({ tx: db, owner, novelId, title }, offer.command.name)
    if ('error' in facts || facts.stamp !== offer.stamp) return
    const selected = await resolveAssignedModel(owner, facts.selection, false, true)
    const { runtime } = selected
    if (runtime.tier !== facts.selection.modelTier || (facts.custom
      ? runtime.customModelRevision !== facts.config.revision
      : runtime.modelConfigId !== facts.config.id || runtime.modelConfigRevision !== facts.config.revision)) return
    const selection = styleModelSelectionSchema.parse({ ...selected.selection, customModelId: selected.selection.customModelId ?? null })
    const route = selectWeightedModelRuntime(runtime)
    if (!route.apiKey || !route.modelName || !route.baseUrl) return
    const requestId = learningId(owner, offerId)
    const profileId = facts.profile.id
    return {
      offerId, stamp: facts.stamp,
      async queue(tx, saved) {
        if (saved.owner !== owner || saved.turnId !== offerId || saved.novelId !== novelId || saved.stamp !== facts.stamp) {
          return { text: stale, error: 'conflict' }
        }
        const job = await enqueueStyleLearning(tx, owner, novelId, { requestId, profileId }, selection, route)
        return { committed: true, text: '《' + safeName(title) + '》的文笔「' + safeName(facts.profile.name) + '」已加入学习队列，共 ' +
          job.total + ' 段。可在工作台查看进度。' }
      },
    }
  } catch {
    // Model configuration failures may contain sensitive provider diagnostics.
    // Only the server's unavailable-state receipt is shown in the assistant.
    return
  }
}
