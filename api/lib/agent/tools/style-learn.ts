import { styleStudyApprovalSchema } from '../../../../shared/contracts/style-learning.js'
import { DataAccessError } from '../../prisma.js'
import { defineTool } from './types.js'

export const learnArguments = styleStudyApprovalSchema

export const styleLearnTool = defineTool({
  name:'style_learn',
  title:'从附件学习文笔',
  description:'作者明确要求从附件学文笔或蒸馏时，一次提交作者指定的文件和分工。对白、写景等分别对应一个来源，分工有冲突先问作者。只建私有文笔，不改正文。作者确认后会使用当前模型学习。学完时本作品若没有在用的文笔，会自动启用新文笔。不要重复调用或轮询。',
  parameters:learnArguments,
  permission:{ plan:'deny', build:'ask', review:'deny' },
  alwaysConfirm:true, readOnly:false,
  async execute(ctx) {
    if (!ctx.transaction || !ctx.styleStudy || ctx.inlineChild) {
      throw new DataAccessError(403,'STYLE_SOURCE_SCOPE','请在当前作品的对话中上传原文并确认学习。')
    }
    const { queueAgentStyleStudy } = await import('../style-agent.js')
    const title = await queueAgentStyleStudy(ctx.transaction, ctx, ctx.styleStudy)
    return { output:'已开始学习「' + title + '」，可在技能 → 文笔库查看进度。学完时若没有在用的文笔，会自动用于本作品。', summary:'已开始学习文笔「' + title + '」' }
  },
})
