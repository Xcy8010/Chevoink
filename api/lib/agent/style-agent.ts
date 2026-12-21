import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { DataAccessError, prisma } from '../prisma.js'
import { extractDocumentText } from '../file-extract.js'
import { readAuthorizedAgentAttachment } from '../agent-attachment-storage.js'
import { assertNovelImportAttachment } from '../novel-import-service.js'
import { styleModelSelectionSchema } from '../../../shared/contracts/style-learning.js'
import { resolveDurableAuxiliaryRuntime } from './runtime-auxiliary-call.js'
import { extractAuthorStyleProfile } from './craft-library.js'
import { assertAccess, lockNovel } from './style-access.js'
import { enqueueStyleLearning } from './style-learning.js'
import { splitStyleArticle } from './style-article.js'
import type { StyleChunk } from './style-learning-analysis.js'
import type { ToolContext } from './tools/types.js'
import { learnArguments } from './tools/style-learn.js'

type Args = z.infer<typeof learnArguments>
type File = {name:string; url:string}
export type PreparedStyleStudy = Awaited<ReturnType<typeof prepareAgentStudy>>
const invalidSource = () => new DataAccessError(400, 'STYLE_SOURCE_SCOPE', '请按本轮附件的原文件名逐一指定写法。同名文件请先改名。')

export function matchStyleSources(files: File[], sources: Args['sources']) {
  if (!files.length || new Set(files.map(f => f.url)).size !== files.length ||
    !sources.length || new Set(sources.map(s => s.file)).size !== sources.length) throw invalidSource()
  const seen = new Set<string>()
  return sources.map(({file, focus}) => {
    const matches = files.filter(f => f.name === file)
    if (matches.length !== 1) throw invalidSource()
    if (sources.length > 1 && (focus === '综合' || seen.has(focus))) {
      throw new DataAccessError(400, 'STYLE_FOCUS_CONFLICT', '请先问作者每份附件分别学哪种写法，同一方向只需指定一份。')
    }
    seen.add(focus)
    return { ...matches[0], focus }
  })
}

// Called only after approval and admission. Parsing happens outside the effect
// transaction. Neither manuscript text nor credentials enter the tool receipt.
export async function prepareAgentStudy(ctx: ToolContext, input: unknown) {
  const {userId, novelId, runId, signal} = ctx
  const args = learnArguments.parse(input)
  if (ctx.inlineChild || !ctx.styleFiles || !ctx.modelSelection) throw invalidSource()
  const sources = matchStyleSources(ctx.styleFiles, args.sources)
  await assertAccess(userId, novelId, true)
  const parts: StyleChunk[] = []
  for (const source of sources) {
    signal.throwIfAborted()
    const file = await assertNovelImportAttachment(prisma, ctx, runId, source.url)
    if (file.name !== source.name || !file.url.toLowerCase().endsWith('.' + file.name.split('.').pop()!.toLowerCase()) || !/\.(txt|md|docx|pdf)$/i.test(file.name)) throw invalidSource()
    const bytes = await readAuthorizedAgentAttachment(file.url, userId)
    const {normalized} = await extractDocumentText(bytes,file.name)
    if (!normalized || normalized.includes('\uFFFD')) throw new DataAccessError(400, 'STYLE_DOCUMENT_EMPTY', '这份附件没有可用的文字，请换成可复制文字的文档。')
    const focus = source.focus === '综合' ? undefined : source.focus
    for (const part of splitStyleArticle({name:file.name,content:normalized})) {
      const name = part.name === file.name ? file.name : (file.name + ' · ' + part.name).slice(0,255)
      parts.push({name, content:part.content, ...(focus ? {focus} : {})})
    }
  }
  const { runtime } = await resolveDurableAuxiliaryRuntime(ctx)
  if (ctx.modelSelection.tier === 'custom' && (ctx.modelSelection.customModelRevision == null
    || runtime.customModelRevision !== ctx.modelSelection.customModelRevision)) {
    throw new DataAccessError(409, 'STYLE_MODEL_CHANGED', '模型配置已更改，请重新选择后再学习。')
  }
  const selection = styleModelSelectionSchema.parse({modelTier:ctx.modelSelection.tier,
    customModelId:ctx.modelSelection.customModelId, reasoningEffort:ctx.modelSelection.reasoningEffort})
  return { sources, parts, runtime, selection }
}

export async function queueAgentStyleStudy(tx: Prisma.TransactionClient, ctx: ToolContext, plan: PreparedStyleStudy) {
  const { userId, novelId, runId } = ctx
  await lockNovel(tx, userId, novelId)
  await assertAccess(userId, novelId, true, tx)
  const requestId = 'agent:' + runId
  if (await tx.styleLearningJob.findUnique({ where:{requestId}, select:{id:true} })) {
    throw new DataAccessError(409,'STYLE_ALREADY_QUEUED','本次对话已经创建了学习任务，请在文笔库查看进度。')
  }
  for (const file of plan.sources) {
    const current = await assertNovelImportAttachment(tx,ctx,runId,file.url)
    if (current.name !== file.name) throw invalidSource()
  }
  const {profileId, title} = await extractAuthorStyleProfile({userId, novelId, title:'', chapterIds:[], uploadedParts:plan.parts}, tx)
  await enqueueStyleLearning(tx, userId, novelId, {requestId, profileId}, plan.selection, plan.runtime)
  return title
}
