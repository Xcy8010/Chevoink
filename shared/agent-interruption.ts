import { AGENT_RECONNECT_STOP_MESSAGE } from './agent-reconnect.js'

export const REVIEW_RETRY_DECISION = '任务要求的检查还没有返回结果。重新检查可能再次收费，请决定是否重试。'

export const MODEL_RECEIPT_PENDING_MESSAGE = '模型连接中断，原请求结果仍需核对。'

export const PROVIDER_AUTH_ERROR_MESSAGE = '供应商模型认证失败，请联系管理员或稍后重试。'

export const PROVIDER_SERVICE_UNAVAILABLE_MESSAGE = '模型供应商服务出现故障或临时维护，请稍后重试'

export const PROVIDER_QUOTA_USAGE_PENDING_MESSAGE = '供应商因额度不足拒绝了上一次请求。原请求的用量仍待核对，暂时无法重试。'

export const MODEL_RETRY_BLOCKED_MESSAGE = '原模型请求的回执尚不足以重试，已保存的进度仍在。'

export const PROVIDER_ROUTES_EXHAUSTED_MESSAGE = '模型供应商过于繁忙，请稍后重试'

const TASK_EXECUTION_PAUSED_MESSAGE = '任务已暂停，已保存的进度仍在。'
const MODEL_STALLED_MESSAGE = '模型连续多轮未生成新内容，本次任务已暂停。已保存的进度仍在。'
const SERVER_RESTART_MESSAGE = '服务重启中断了本次任务，已保存的进度仍在。'

export type AgentInterruption = { code: string; message: string; at: string }

export function interruptionNeedsStatusCheck(code: string | null) {
  return ['model_receipt_pending', 'ai_provider_quota_usage_pending', 'provider_service_receipt_pending',
    'model_retry_blocked', 'credits_settlement_pending'].includes(code?.toLowerCase() ?? '')
}

export function pauseExplanation(reason?: string) {
  switch (reason) {
    case 'provider_routes_exhausted': return PROVIDER_ROUTES_EXHAUSTED_MESSAGE
    case 'model_receipt_pending': return MODEL_RECEIPT_PENDING_MESSAGE
    case 'provider_auth_error': return PROVIDER_AUTH_ERROR_MESSAGE
    case 'provider_service_unavailable': return PROVIDER_SERVICE_UNAVAILABLE_MESSAGE
    case 'approval_timeout': return '等待确认的时间到了。你的进度已经保留。'
    case 'connection_lost': return AGENT_RECONNECT_STOP_MESSAGE
    case 'model_stalled': return MODEL_STALLED_MESSAGE
    case 'review_retry_decision': return REVIEW_RETRY_DECISION
    case 'needs_input': return TASK_EXECUTION_PAUSED_MESSAGE
    default: return null
  }
}

export function interruptionMessage(code: string | null, message: string) {
  if (code?.toLowerCase() === 'ai_provider_routes_exhausted' || code === 'provider_routes_exhausted') return PROVIDER_ROUTES_EXHAUSTED_MESSAGE
  if (code?.toLowerCase() === 'ai_provider_quota_exceeded' || /(?:自定义模型的供应商|上游供应商)账号余额或额度不足|模型供应方额度不足/u.test(message))
    return '所选模型供应商额度耗尽。可换其它可用模型，或等待管理员恢复后重试。'
  switch (code?.toLowerCase()) {
    case 'model_receipt_pending': return MODEL_RECEIPT_PENDING_MESSAGE
    case 'connection_lost': return AGENT_RECONNECT_STOP_MESSAGE
    case 'review_retry_decision': return REVIEW_RETRY_DECISION
    case 'credits_settlement_pending': return '上一次使用的额度还在核对。已经保存的内容还在，请等核对完成后再试。'
    case 'credits_reserved': return '有一部分额度正在给其他任务使用。等那些任务结束后，可以再试。'
    case 'provider_auth_error':
    case 'ai_provider_auth_error': return PROVIDER_AUTH_ERROR_MESSAGE
    case 'provider_service_unavailable':
    case 'provider_service_receipt_pending':
    case 'ai_provider_service_unavailable': return PROVIDER_SERVICE_UNAVAILABLE_MESSAGE
  }
  // Existing sessions and cached clients may still supply the previous text.
  switch (message) {
    case '任务停在了上一步。你可以补充要求，或稍后重试。': return TASK_EXECUTION_PAUSED_MESSAGE
    case '模型连续几次没有写出新内容，任务停在了上一步。': return MODEL_STALLED_MESSAGE
    case '服务更新导致任务中断。点击输入框启动按钮可继续原任务。':
    case '服务器重启了，这次任务停在了上一步。已经保存的内容还在。': return SERVER_RESTART_MESSAGE
    default: return message.includes('任务停在了上一步') ? TASK_EXECUTION_PAUSED_MESSAGE : message
  }
}
