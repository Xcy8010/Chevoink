import { z } from 'zod'
import { styleRuleSchema } from './style-learning.js'

export const createPrivateStyleSchema = z.object({
  name: z.string().trim().min(1).max(160),
  rules: z.array(styleRuleSchema.extend({
    evidence: styleRuleSchema.shape.evidence.describe('逐字引用作者本次要求或补充中的短语。不能编造依据、引用助手建议或粘贴整段原文。'),
  }).strict()).min(1).max(14),
}).strict()
export const applyPrivateStyleSchema = z.object({
  selectedId: z.string().min(1).max(64), name: createPrivateStyleSchema.shape.name,
}).strict()
