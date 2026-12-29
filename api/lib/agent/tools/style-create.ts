import { createHash } from 'node:crypto'
import { applyPrivateStyleSchema, createPrivateStyleSchema } from '../../../../shared/contracts/agent-style.js'
import { styleRuleSchema } from '../../../../shared/contracts/style-learning.js'
import { DataAccessError } from '../../prisma.js'
import { defineTool, type ToolContext } from './types.js'
import { assertAccess, lockNovel, personalLibrary, styleTitle } from '../style-access.js'
import { checkPrivateText } from '../style-publication.js'
import { mergePlan } from '../style-merge.js'
import { selectedStyleAnswer, styleQuestion } from '../style-selection.js'

const changed = () => new DataAccessError(409, 'STYLE_REFERENCE_CHANGED', '文笔版本、启用状态或选择已变化。未替换，请重新引用。')
async function authorTransaction(ctx: ToolContext) {
  if (!ctx.transaction || ctx.inlineChild || !ctx.styleAuthor || ctx.mode !== 'build') {
    throw new DataAccessError(403, 'STYLE_SOURCE_SCOPE', '仅可在作者本人的创作任务中操作文笔。')
  }
  await lockNovel(ctx.transaction, ctx.userId, ctx.novelId)
  await assertAccess(ctx.userId, ctx.novelId, true, ctx.transaction)
  return { tx: ctx.transaction, author: ctx.styleAuthor }
}

export const styleCreateTool = defineTool({
  name: 'style_create', title: '创建私有文笔',
  description: '根据作者输入或本任务补充提炼文字规则。每条 evidence 必须是作者原话，rule 用自己的话概括，不复制原文。缺依据用 ask_user 补充。审批后仅保存至私有库，系统会请本人选择是否启用。不会额外发起样章学习。附件蒸馏请用 style_learn。',
  parameters: createPrivateStyleSchema,
  permission: { plan: 'deny', build: 'ask', review: 'deny' }, alwaysConfirm: true, readOnly: false,
  async execute(ctx, { name, rules }) {
    const { tx, author } = await authorTransaction(ctx)
    const { userId, novelId } = ctx
    const evidence = [...new Set(rules.map(rule => rule.evidence))]
    if (evidence.some(quote => !author.texts.some(text => text.includes(quote)))) {
      throw new DataAccessError(400, 'STYLE_EVIDENCE_INVALID', '每条依据须逐字来自作者当前请求或真实补充。材料不足请先提问。')
    }
    // Keep only the cited passages, never duplicate whole messages, files or earlier dialogue.
    const chunks = evidence.map(content => ({ name: '作者文字要求', content }))
    checkPrivateText(name, rules, chunks, evidence, '请把原句概括为通用写法，原话仅放在依据中。')
    const fingerprint = createHash('sha256').update(JSON.stringify([userId, novelId, author.rootId, name, rules])).digest('hex')
    const previous = await tx.styleLearningJob.findUnique({ where: { requestId: fingerprint }, include: { profile: true } })
    if (previous) {
      if (previous.profile.userId !== userId || previous.profile.novelId !== novelId || previous.profile.contentHash !== fingerprint
        || previous.status !== 'ready' || previous.revision !== 0 || previous.profile.name !== name) throw changed()
      return { output: '本次请求已保存同一份文笔，未重复创建或重新申请启用。', summary: '已保存，无重复写入' }
    }
    const { activeStyleWitness } = await import('../context-refs.js')
    const active = await activeStyleWitness(userId, novelId, tx)
    await styleTitle(tx, userId, novelId, name)
    const source = await tx.corpusSource.create({ data: { userId, novelId, name, scope: 'novel', sourceClass: 'author_private',
      rightsHolder: userId, license: 'Private-Author-Rules', rightsStatus: 'approved', auditedAt: new Date(),
      rightsEvidence: '作者确认保存的私人写作规则。未授权公开或转让。' } })
    const profile = await tx.styleProfile.create({ data: { userId, novelId, name, kind: 'author', sourceId: source.id,
      stats: { type: 'author-rules.v1' }, sampleCount: 0, sampleChars: 0, contentHash: fingerprint } })
    const job = await tx.styleLearningJob.create({ data: {
      requestId: fingerprint, profileId: profile.id, status: 'ready', enabled: false, rules, chunks, processed: chunks.length,
      selection: { type: 'author-rules.v1' }, modelIdentity: { type: 'author-rules.v1' },
    } })
    return { summary: '已保存私有文笔「' + name + '」，暂未启用',
      output: '已保存私有文笔「' + name + '」，暂未启用。只有收到启用成功的真实回执后才能按新文笔写作。',
      styleCandidate: { novelId, name, selectedId: job.id, revision: job.revision, ...active } }
  },
})

export const styleApplyTool = defineTool({
  name: 'style_apply', title: '启用所选文笔',
  description: '仅由系统在作者本人选择文笔卡后执行，原子替换本作品的在用文笔。模型不可自行调用、伪造选项或代答。',
  parameters: applyPrivateStyleSchema,
  permission: { plan: 'deny', build: 'allow', review: 'deny' }, readOnly: false,
  async execute(ctx, args) {
    const { tx, author } = await authorTransaction(ctx)
    const { userId, novelId } = ctx
    const choice = author.selection?.candidate
    if (!choice || !author.selection?.answerOperationId || choice.novelId !== novelId || args.selectedId !== choice.selectedId
      || args.name !== choice.name || author.answer?.operationId !== author.selection.answerOperationId
      || author.answer.question !== styleQuestion(choice).question || !selectedStyleAnswer(choice, author.answer.answer)) throw changed()
    const { activeStyleWitness } = await import('../context-refs.js')
    const active = await activeStyleWitness(userId, novelId, tx)
    if (active?.activeId !== choice.activeId || active?.activeVersion !== choice.activeVersion) throw changed()
    if (choice.version) {
      // Recheck reference visibility, personal policy and the active/selected
      // version pair while holding the same lock as the eventual switch.
      const { resolveContextRefs } = await import('../context-refs.js')
      const resolved = await resolveContextRefs(userId, '', [{ kind: 'style', id: choice.selectedId, novelId,
        version: choice.version, offset: 0 }], tx)
      if (resolved.styleChoice?.revision !== choice.revision) throw changed()
    }
    const job = await tx.styleLearningJob.findFirst({ where: { id: choice.selectedId, revision: choice.revision, status: 'ready',
      error: null, profile: { ...personalLibrary(userId), name: choice.name } }, include: { profile: true } })
    if (!job || !job.profile.novelId || !Array.isArray(job.rules) || !job.rules.length) throw changed()
    const { changeStyleLearning, getLearnedStyleDigest } = await import('../style-learning.js')
    if (job.profile.novelId === novelId) {
      await changeStyleLearning(userId, novelId, job.id, { action: 'enable', revision: job.revision,
        ...(!mergePlan(job) && { rules: styleRuleSchema.array().parse(job.rules) }) }, tx)
    } else {
      const { changePersonalStyle } = await import('../personal-styles.js')
      await changePersonalStyle(userId, novelId, { action: 'apply', jobId: job.id, revision: job.revision }, tx)
    }
    if ((await activeStyleWitness(userId, novelId, tx))?.activeId !== job.id) throw changed()
    const summary = '本作品已启用「' + choice.name + '」' + (active ? '，已停用「' + active.activeName + '」' : '')
    return { output: summary + '。当前唯一生效的文笔：\n' + await getLearnedStyleDigest(userId, novelId, tx), summary }
  },
})
