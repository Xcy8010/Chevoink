import { prisma } from './prisma.js'

type Failure = {
  source: 'agent' | 'provider' | 'cover' | 'import' | 'style' | 'graph' | 'workspace'
  operationId: string
  userId: string
  stage: string
  code: string
  model?: string
  personalProvider?: boolean
}
const reasons: Record<string, string> = {
  AGENT_RECOVERY_DELAYED: '模型持续不可用，正在自动恢复',
  AGENT_RECONCILING: '原请求结果待核对',
  AGENT_SERVER_BUSY: '服务器资源持续紧张',
  AI_PROVIDER_UNAVAILABLE: '模型服务不可用',
  AI_PROVIDER_ROUTES_EXHAUSTED: '无可用模型线路',
  AI_PROVIDER_QUOTA_EXCEEDED: '平台服务额度不足',
  AI_PROVIDER_AUTH_ERROR: '服务配置错误',
  AI_PROVIDER_TIMEOUT: '模型响应超时',
  IMAGE_GENERATION_FAILED: '未能生成图片',
  IMPORT_PARSE_TIMEOUT: '解析超时',
  IMPORT_PARSE_FAILED: '解析失败',
  STYLE_RESPONSE_INVALID: '模型返回格式异常',
  GOAL_EXECUTION_UNAVAILABLE: '启动失败',
  RUN_INTERRUPTED: '服务中断',
}
export function actionableFailure({ code, personalProvider }: Pick<Failure, 'code' | 'personalProvider'>) {
  if (
    [
      'AI_PROVIDER_BILLING_UNCONFIRMED',
      'IMAGE_RESULT_UNKNOWN',
      'MODEL_RECEIPT_PENDING',
      'GOAL_EXECUTION_FENCED',
      'CREDITS_EXHAUSTED',
      'CREDITS_RESERVED',
      'CREDITS_ACCOUNT_SUSPENDED',
      'CREDITS_SETTLEMENT_PENDING',
      'IMAGE_RECONCILIATION_REQUIRED',
      'IMAGE_CANCELLED',
      'IMPORT_PARSE_CANCELLED',
      'GOAL_BUDGET_EXHAUSTED',
      'GOAL_AUTHOR_INPUT_REQUIRED',
      'COVER_CONTENT_REFUSED',
      'USER_CANCELLED',
    ].includes(code)
  )
    return false
  return !(personalProvider && code === 'AI_PROVIDER_QUOTA_EXCEEDED')
}

// Called only at confirmed outcomes. Do not retain text, prompts, or provider error bodies.
export async function recordCreationFailure(failure: Failure) {
  if (!actionableFailure(failure)) return
  const { source, operationId, userId, stage, model, code } = failure
  try {
    await prisma.creationFailure.createMany({
      data: [{ source, operationId, userId, stage, model, reason: reasons[code] ?? '执行失败' }],
      skipDuplicates: true,
    })
  } catch {
    // A monitoring failure must not change the original operation's outcome.
    console.error('[creation-failure] 待办记录写入失败', source)
  }
}
export function studioStage(path: string) {
  if (/\/(search|favorite|preview|cancel|poll|stop|pause|feedback)$/.test(path)) return null
  if (path === '/api/ai/cover-prompt') return '设计封面'
  if (path.startsWith('/api/changesets')) return '保存工作区变更'
  if (path.startsWith('/api/agent/')) {
    if (path.includes('/memory-graph/')) return '刷新记忆图谱'
    if (path.includes('/style-learning')) return '样章学习'
    if (path.includes('/plans')) return '编辑计划'
    if (path.includes('/goals')) return '目标任务'
    if (path.includes('/skills')) return '创作技能'
    if (path.includes('/memory/')) return '编辑记忆'
    if (path.endsWith('/compact')) return '压缩会话'
    if (path.endsWith('/fork')) return '创建分支'
    if (path.endsWith('/style-profile')) return '写作风格'
    return null
  }
  if (!/^\/api\/novels(?:\/|$)/.test(path) || path.endsWith('/favorite')) return null
  if (path === '/api/novels' || path === '/api/novels/') return '新建作品'
  if (path.includes('/imports')) return '导入作品'
  if (path.includes('/export')) return '导出作品'
  if (path.includes('/publish')) return '发布作品'
  if (path.includes('/cover')) return '应用封面'
  if (path.includes('/chapters')) return '编辑章节'
  if (path.includes('/volumes')) return '编辑卷'
  return /^\/api\/novels\/[^/]+\/?$/.test(path) ? '更新作品' : null
}
