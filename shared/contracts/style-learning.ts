import { selectableModelTierSchema } from './model-tier.js'
import { z } from 'zod'

export const STYLE_DIMENSIONS = ['叙述视角', '语言与句式', '对白', '场景与格式', '节奏与冲突', '悬念与转折', '人物塑造'] as const
// These are observation points within ONE analysis request, not extra model calls or progress stages.
const observations = {
  '叙述视角': ['叙述视角', '人物观察角度', '视角切换', '叙事距离'],
  '语言与句式': ['句子长短', '用词习惯', '停顿与断句', '句式变化'],
  '对白': ['人物对白', '人物语气', '对白停顿', '问答节奏', '对白与动作的衔接'],
  '场景与格式': ['场景描写', '写景顺序', '感官细节', '段落衔接'],
  '节奏与冲突': ['叙事节奏', '冲突推进', '场面调度', '情绪变化'],
  '悬念与转折': ['悬念铺设', '线索安排', '转折时机', '伏笔回收'],
  '人物塑造': ['人物刻画', '动作细节', '心理描写', '人物间的互动'],
} satisfies Record<typeof STYLE_DIMENSIONS[number], string[]>

export function styleObservations(focus?: typeof STYLE_DIMENSIONS[number]) {
  return focus ? observations[focus] : ['叙述视角', '用词与句式', '人物对白', '场景描写', '叙事节奏', '人物刻画', '段落衔接', '悬念与转折']
}

export const styleStudyApprovalSchema = z.object({
  sources: z.array(z.object({
    file: z.string().min(1).max(255).describe('附件原文件名，含扩展名'),
    focus: z.enum([...STYLE_DIMENSIONS, '综合']).describe('本文件只学习哪个方向。未指定方向时用综合'),
  })).min(1).max(3),
})
export const styleRuleSchema = z.object({
  dimension: z.enum(STYLE_DIMENSIONS),
  rule: z.string().trim().min(1).max(300),
  evidence: z.string().trim().min(1).max(160),
})
export const styleAnalysisSchema = z.object({ rules: z.array(styleRuleSchema).max(14) })
export const styleModelSelectionSchema = z.object({
  modelTier: selectableModelTierSchema,
  customModelId: z.string().min(1).max(64).nullable().default(null),
  reasoningEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
}).refine(value => value.modelTier !== 'custom' || Boolean(value.customModelId), '请选择自定义模型')
export const startStyleLearningSchema = z.object({
  requestId: z.string().uuid(), profileId: z.string().min(1).max(64),
  model: z.object({ ...styleModelSelectionSchema.shape, reasoningEffort: styleModelSelectionSchema.shape.reasoningEffort.optional() })
    .refine(value => value.modelTier !== 'custom' || Boolean(value.customModelId), '请选择自定义模型').optional(), consent: z.literal(true),
})
export const mergeSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind:z.enum(['mine','personal']), id:z.string().min(1).max(64), revision:z.number().int().nonnegative() }).strict(),
  z.object({ kind:z.literal('public'), id:z.string().uuid() }).strict(),
])
export const startStyleMergeSchema = z.object({
  requestId:z.string().uuid(), title:z.string().trim().min(1).max(160), useDefaultName:z.literal(true).optional(),
  sources:z.array(mergeSourceSchema).min(2).max(12).refine(list=>new Set(list.map(item=>item.id)).size===list.length),
  model:styleModelSelectionSchema, consent:z.literal(true),
}).strict()
export type StartStyleMerge = z.infer<typeof startStyleMergeSchema>
export type MergeSource = z.infer<typeof mergeSourceSchema>
export type StyleChoice = { ids:number[]; label:string; from:string; rules:string[] }
export type StyleConflict = { question:string; options:StyleChoice[] }
export type MergeView = {
  sources:{name:string; author?:string}[]
  unavailable:boolean
  questions:StyleConflict[]
}
export const changeStyleLearningSchema = z.object({
  revision: z.number().int().nonnegative(),
  action: z.enum(['pause', 'resume', 'retry', 'enable', 'disable', 'discard', 'finishMerge']),
  rules: z.array(styleRuleSchema).min(1).max(48).optional(),
  answers: z.array(z.number().int().nonnegative().nullable()).optional(),
  consent: z.literal(true).optional(),
}).refine(v => v.action !== 'retry' || v.consent === true, '重试可能再次计费，需要确认')
export type StyleModelSelection = z.infer<typeof styleModelSelectionSchema>
export type StartStyleLearning = z.infer<typeof startStyleLearningSchema>
export type ChangeStyleLearning = z.infer<typeof changeStyleLearningSchema>
export type StyleRule = z.infer<typeof styleRuleSchema>
export type StyleLearningView = {
  id: string; profileId: string; status: string; revision: number; enabled: boolean
  processed: number; total: number; pauseRequested: boolean; modelLabel: string
  merge?: MergeView
  currentArticle?: string; currentFocus?: StyleRule['dimension']; billing?: 'provider' | 'credits'
  rules: StyleRule[]; reports: { chunk: number; article?: string; rules: StyleRule[] }[]
  error: string | null; updatedAt: string
}
export type StyleSampleView = {
  id: string; sourceId: string; name: string; createdAt: string
  files: { name: string; focus?: StyleRule['dimension']; chars: number; chapterId?: string }[]; canLearn: boolean; chars: number
}
export const publicationSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('publish'), jobId: z.string().min(1).max(64), revision: z.number().int().nonnegative(),
    title: z.string().trim().min(1).max(48), consent: z.literal(true),
  }).strict(),
  z.object({ action: z.enum(['withdraw', 'apply', 'remove']), id: z.string().uuid() }).strict(),
])
export type PublicationAction = z.infer<typeof publicationSchema>
export type PublishedStyle = { id: string; title: string; author: string; rules: Pick<StyleRule, 'dimension' | 'rule'>[]; mine?: { sourceId: string } }
export const personalStyleSchema = z.object({
  action: z.enum(['apply','remove']), jobId: z.string().min(1).max(64), revision: z.number().int().nonnegative(),
}).strict()
export type PersonalStyleAction = z.infer<typeof personalStyleSchema>
export type PersonalStyle = {
  id: string; name: string; novelId: string; novelTitle: string; enabled: boolean
  sourceId?: string
  result?: { jobId: string; revision: number }
  withdrawn?: boolean
}
export type StyleCatalog = { items: PublishedStyle[]; next: string | null }
export type StyleLearningWorkspace = {
  samples: StyleSampleView[]; jobs: StyleLearningView[]; privateStyleEnabled: boolean
  otherStyles?: PersonalStyle[]
  published?: { sourceId: string; id: string; title: string }[]
  applied?: PublishedStyle | null
}
