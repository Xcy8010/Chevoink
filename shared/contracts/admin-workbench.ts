import { z } from 'zod'

export const categories = ['feedback', 'report', 'refund', 'failure'] as const
export type Category = (typeof categories)[number]
export const queueLabels = { feedback: '用户反馈', report: '待审举报', refund: '退款申请', failure: '创作失败' }
export const queueQuery = z.object({
  category: z.enum(categories).optional(),
  q: z.string().trim().max(100).default(''),
  cursor: z.string().max(180).optional(),
  history: z.enum(['yes', 'no']).optional(),
})
export type QueueRow = {
  category: Category
  id: string
  title: string
  name: string
  createdAt: string
  reviewed?: boolean
}
export type Workbench = { items: QueueRow[]; counts: Record<Category, number | null>; next: string | null }
export type FailureDetail = {
  id: string
  source: string
  operationId: string
  stage: string
  reason: string
  model: string | null
  reviewedAt: string | null
  reviewer: string | null
  createdAt: string
}
export const shortcuts = {
  '/admin/users': '用户与额度',
  '/admin/orders': '订单与退款',
  '/admin/feedback': '用户反馈',
  '/admin/novels': '作品管理',
  '/admin/posts': '帖子与评论',
  '/admin/governance': '举报与申诉',
  '/admin/creation-records': '创作管理',
  '/admin/ink-runs': '小墨运行管理',
  '/admin/models': '模型配置',
  '/admin/tokens': '用量与费用',
  '/admin/site-settings': '站点管理',
  '/admin/email': '定向邮件',
  '/admin/app-releases': '应用版本',
  '/admin/logs': '操作审计',
  '/admin?category=failure': '创作失败',
  '/admin/orders?tab=refunds': '退款申请',
  '/admin/tokens?tab=calls': '调用记录',
  '/admin/comments': '评论',
  '/admin/credits': '额度管理',
  '/admin/content': '公告与帮助政策',
  '/admin/craft': '素材与授权',
  '/admin/evals': '写作对比评测',
}
export type Shortcut = keyof typeof shortcuts
export function allowedShortcut(path: string, superAdmin: boolean): path is Shortcut {
  return (
    Object.prototype.hasOwnProperty.call(shortcuts, path) &&
    (superAdmin || !['/admin/email', '/admin/app-releases'].includes(path))
  )
}
export const saveShortcuts = z.object({
  pages: z
    .array(z.string())
    .max(Object.keys(shortcuts).length)
    .refine((p) => new Set(p).size === p.length),
  version: z.number().int().nonnegative(),
})
export type Preferences = { pages: Shortcut[]; version: number }
