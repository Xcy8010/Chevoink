import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Prisma, PrismaClient } from '@prisma/client'
import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { coverByline } from '../cover-design.js'
import { localCover } from './results.js'
import { coverPath, currentCoverPath, hasPrivateArt, validPreview } from './private-art.js'

export type Draw = Extract<InkAction, { kind: 'draw' }>
export type PictureProof = { operation: string; stamp: string }
export type Picture = PictureProof & { revisionOf?: string; permission?: import('./picture-permission.js').Purchase; remember?: import('./picture-permission.js').PictureGrant; apply?: boolean; applied?: string; prompt: string; shape: Draw['shape']; sources?: string[]; asset?: Asset; coverTarget?: import('./cover-proposal.js').CoverIdentity }
export type Asset = { id: string; url: string }
export type ArtState =
  | { state: 'ready'; asset: Asset }
  | { state: 'pending' | 'stopped' | 'refused' | 'credits' | 'reserved' | 'unavailable' }
export type Gallery = {
  permissions?(): Promise<import('./picture-permission.js').Permissions>
  coverIdentity?(title: string): Promise<import('./cover-proposal.js').CoverIdentity | undefined>
  books(filter?: string, currentBook?: string, exact?: boolean): Promise<Book[]>
  assign(asset: Asset, expected: Book): Promise<'set' | 'changed' | 'unavailable'>
}
export type Book = { id: string; title: string; previous: string | null; url?: string; public: boolean; revision: string }
export type Choice = { source: string; books: Book[]; deadline: number; used?: boolean; selectable?: true }
export interface Pictures {
  draw(owner: string, picture: Picture): Promise<ArtState>
  inspect(owner: string, picture: PictureProof): Promise<ArtState>
}

const sizes = { wide: '1536x1024', square: '1024x1024', tall: '1024x1536', jacket: '768x1024' } as const
export function pictureRequest(input: Picture) {
  return { prompt: input.prompt, count: 1, operationId: input.operation, size: sizes[input.shape], novelId: null,
    ...(input.sources?.length && { editOriginal: true as const, referenceImageUrl: input.sources[0],
      ...(input.sources[1] && { additionalReferenceImageUrls: [input.sources[1]] }) }) }
}
const stamp = (operation: string, prompt: string, size: string, sources: string[] = []) =>
  createHash('sha256').update(JSON.stringify([operation, prompt, size, ...sources])).digest('hex')
export function newPicture(action: Draw, sources?: string[]): Picture {
  const operation = 'ink-art:' + randomUUID()
  return { operation, prompt: action.prompt, shape: action.shape, ...(sources && { sources }), stamp: stamp(operation, action.prompt, sizes[action.shape], sources) }
}
export function imageReply(outcome: ArtState): InkReply {
  switch (outcome.state) {
    case 'ready': return { text: '', component: { kind: 'picture', url: outcome.asset.url } }
    case 'pending': return { text: '图片结果待核对，未重复提交。', component: { kind: 'recheck' } }
    case 'refused': return { text: '图片生成请求被拒绝。' }
    case 'stopped': return { text: '图片未返回，没有重新提交。费用可在用量设置中核对。' }
    case 'reserved': return { text: '另一项任务还在结算，未使用重置卡。' }
    case 'credits': return { text: '当前创作额度不足，请查看用量。', component: { kind: 'studio-limit', next: ['usage'] } }
    case 'unavailable': return { text: '图片生成暂不可用，描述保留在对话里。' }
  }
}

const preview = z.object({ images: z.array(z.object({ id: z.string().min(1), imageUrl: z.string() })).length(1) })
const envelope = z.object({ work: z.object({ request: z.object({
  purpose: z.literal('illustration'), prompt: z.string(), size: z.string(), count: z.literal(1), novelId: z.null(),
  referenceImageUrl: z.string().optional(), additionalReferenceImageUrls: z.array(z.string()).max(1).optional(),
  editOriginal: z.literal(true).optional(),
}).passthrough(), assetIds: z.array(z.string()).length(1) }).passthrough(), hash: z.string() })

export function directPictures(db: PrismaClient): Pictures {
  // Reconciliation may finish storage of an already admitted result. The
  // recovery entry point cannot create an operation or obtain a POST permit.
  async function inspect(owner: string, picture: PictureProof, recover = true): Promise<ArtState> {
    const { operation } = picture
    const row = await db.imageOperation.findUnique({
      where: { userId_operationId: { userId: owner, operationId: operation } },
      select: { state: true, requestHash: true, inputSnapshot: true, result: true, errorCode: true },
    })
    async function idle(): Promise<ArtState> {
      const { closeIdleIllustration } = await import('../image-operation.js')
      return { state: await closeIdleIllustration(owner, operation) ? 'stopped' : 'pending' }
    }
    if (!row) return idle()
    const seal = envelope.safeParse(row.inputSnapshot).data
    const { runtimeJsonHash } = await import('../agent/runtime-common.js')
    if (!seal || runtimeJsonHash(seal.work) !== seal.hash || runtimeJsonHash(seal.work.request) !== row.requestHash) return { state: 'pending' }
    const { prompt, size } = seal.work.request
    const { referenceImageUrl, additionalReferenceImageUrls, editOriginal } = seal.work.request
    const sources = referenceImageUrl ? [referenceImageUrl, ...(additionalReferenceImageUrls ?? [])] : undefined
    if (!!editOriginal !== !!sources || stamp(operation, prompt, size, sources) !== picture.stamp) return { state: 'pending' }
    if (row.state === 'prepared' || row.state === 'route_failed') return idle()
    if (row.state === 'failed') return { state: row.errorCode === 'COVER_CONTENT_REFUSED' ? 'refused' : 'stopped' }
    if (recover && ['received', 'assets_saved', 'dispatched', 'unknown'].includes(row.state)) {
      const shape = (Object.keys(sizes) as Draw['shape'][]).find(key => sizes[key] === size)
      if (!shape) return { state: 'pending' }
      const { executeImageOperation } = await import('../image-operation.js')
      const { withCoverRequest } = await import('../governance-cover-requests.js')
      try {
        await withCoverRequest(owner, undefined, signal => executeImageOperation(owner,
          pictureRequest({ ...picture, prompt, shape, sources }), signal, 'recovery', undefined, undefined, 'illustration'))
      } catch { /* re-read committed facts even if the initial acknowledgement was lost */ }
      return inspect(owner, picture, false)
    }
    if (row.state !== 'succeeded') return { state: 'pending' }
    const image = preview.safeParse(row.result).data?.images[0]
    if (!image || image.id !== seal.work.assetIds[0]) return { state: 'pending' }
    const asset = { id: image.id, url: image.imageUrl }
    if (!validPreview(asset)) return { state: 'pending' }
    return await hasPrivateArt(db, owner, operation, image.id) ? { state: 'ready', asset } : { state: 'stopped' }
  }
  return {
    inspect,
    async draw(owner, picture) {
      const { executeImageOperation } = await import('../image-operation.js')
      const { withCoverRequest } = await import('../governance-cover-requests.js')
      try {
        // Existing image operation owns route choice, pricing, precharge,
        // refund proof, request identity and managed asset storage.
        await withCoverRequest(owner, undefined, signal =>
          executeImageOperation(owner, pictureRequest(picture), signal, 'http', undefined, undefined, 'illustration'))
      } catch (error) {
        const code = (error as { code?: string })?.code
        if (code === 'CREDITS_RESERVED') return { state: 'reserved' }
        if (code === 'CREDITS_EXHAUSTED') return { state: 'credits' }
        if (code === 'COVER_CONTENT_REFUSED') return { state: 'refused' }
        if (code === 'IMAGE_PROVIDER_UNAVAILABLE' || code === 'MODEL_ROUTES_INVALID') return { state: 'unavailable' }
        // A lost acknowledgement may conceal a committed debit or result.
      }
      return inspect(owner, picture, false)
    },
  }
}

// The gallery is part of the same owner transaction as the reply and its
// idempotency record. It does not own provider credentials or a credit path.
export function gallery(tx: Prisma.TransactionClient, owner: string): Gallery {
  const where = { authorId: owner, status: { not: 'archived' as const } }
  const select = { id: true, title: true, displayTitle: true, updatedAt: true, coverAssetId: true,
    coverAsset: { select: { imageUrl: true } }, visibility: true, status: true } as const
  return {
    async permissions() {
      const { readPersonalizationRules } = await import('../agent/personalization.js')
      const rules = await readPersonalizationRules(owner, tx, 'share')
      return { generate: rules.find(r => r.toolName === 'cover_generate')?.permission,
        apply: rules.find(r => r.toolName === 'cover_apply')?.permission }
    },
    async coverIdentity(title) {
      const rows = await tx.novel.findMany({ where: { ...where, OR: [{ title }, { displayTitle: title }] },
        select: { id: true, title: true, displayTitle: true, updatedAt: true, author: { select: { nickname: true } } }, take: 2 })
      if (rows.length !== 1) return
      const row = rows[0]
      return { id: row.id, title: row.displayTitle?.trim() || row.title, revision: row.updatedAt.toISOString(),
        byline: coverByline(row.author.nickname) }
    },
    async books(filter, currentBook, exact) {
      const title = exact ? filter : { contains: filter }
      const rows = await tx.novel.findMany({ where: { ...where, ...(currentBook && { id: currentBook }),
        ...(filter ? { OR: [{ title }, { displayTitle: title }] } : {}) },
        select, take: 24, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] })
      return rows.map(row => ({
        id: row.id, title: row.displayTitle || row.title, previous: row.coverAssetId, revision: row.updatedAt.toISOString(),
        url: row.coverAsset && (localCover(row.coverAsset.imageUrl) || currentCoverPath(row.coverAsset.imageUrl)) ? row.coverAsset.imageUrl : undefined,
        public: row.visibility !== 'private' && row.status !== 'draft',
      }))
    },
    async assign(asset, expected) {
      if (!validPreview(asset)) return 'unavailable'
      const { lockNovelActiveScope } = await import('../data/novel-write-lock.js')
      const { assertGovernanceAllowed } = await import('../governance-access.js')
      await lockNovelActiveScope(tx, expected.id)
      const row = await tx.novel.findFirst({ where: { ...where, id: expected.id }, select })
      if (!row) return 'unavailable'
      const exposed = row.visibility !== 'private' && row.status !== 'draft'
      if (row.coverAssetId !== expected.previous || row.updatedAt.toISOString() !== expected.revision ||
        exposed !== expected.public || (row.displayTitle || row.title) !== expected.title) return 'changed'
      try {
        await assertGovernanceAllowed(owner, 'agent', tx)
        if (exposed) await assertGovernanceAllowed(owner, 'novel_publish', tx)
      } catch (error) {
        if ((error as { code?: string }).code === 'ACCOUNT_FEATURE_RESTRICTED') return 'unavailable'
        throw error
      }
      const promoted = await tx.$executeRaw`
        UPDATE ink_assistant_drawings SET applied = true
        WHERE owner = ${owner} AND asset_id = ${asset.id}::uuid AND pixels IS NOT NULL AND NOT dismissed
      `
      if (promoted !== 1) return 'unavailable'
      const imageUrl = coverPath(asset.id)
      const binding = { ownerUserId: owner, novelId: row.id, sourceType: 'ai_generated' as const, imageUrl }
      const existing = await tx.coverAsset.findFirst({ where: binding, select: { id: true } })
      const selected = existing ?? await tx.coverAsset.create({ data: binding, select: { id: true } })
      await tx.novel.update({ where: { id: row.id }, data: { coverAssetId: selected.id } })
      await tx.readingProgress.updateMany({ where: { novelId: row.id }, data: { coverUrl: imageUrl } })
      return 'set'
    },
  }
}
