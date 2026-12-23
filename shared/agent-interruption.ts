import { AGENT_RECONNECT_STOP_MESSAGE } from './agent-reconnect.js'

export const REVIEW_RETRY_DECISION = '任务要求的检查还没有返回结果。重新检查可能再次收费，请决定是否重试。'

export const MODEL_RECEIPT_PENDING_MESSAGE = '上次模型请求结果及用量待核对，已保存进度仍在。安全继续后，新请求正常计费。'

export const PROVIDER_AUTH_ERROR_MESSAGE = '供应商模型认证失败，请联系管理员或稍后重试。'
export const PROVIDER_QUOTA_EXCEEDED_MESSAGE = '所选模型供应商额度耗尽。可换其它可用模型，或等待管理员恢复后重试。'

export const PROVIDER_SERVICE_UNAVAILABLE_MESSAGE = '模型供应商服务出现故障或临时维护，请稍后重试'
export const PROVIDER_REQUEST_REJECTED_MESSAGE = '模型服务拒绝了本次请求（400）。已保存的内容仍在，可更换模型或调整请求后重新发送。'

export const PROVIDER_QUOTA_USAGE_PENDING_MESSAGE = '供应商因额度不足拒绝了上一次请求。原请求的用量仍待核对，暂时无法重试。'

export const MODEL_RETRY_BLOCKED_MESSAGE = '暂时无法确认上一次模型请求的结果，请稍后重试。'

export const PROVIDER_ROUTES_EXHAUSTED_MESSAGE = '模型供应商过于繁忙，请稍后重试'

const TASK_EXECUTION_PAUSED_MESSAGE = '任务执行中断，请重试。'
export const MODEL_STALLED_MESSAGE = '模型连续多次没有生成新内容，请调整要求或重试。'
const SERVER_RESTART_MESSAGE = '服务重启中断了任务，请重试。'

export type AgentInterruption = { code: string; message: string; at: string }

export function interruptionNeedsStatusCheck(code: string | null) {
  return ['model_receipt_pending', 'ai_provider_quota_usage_pending', 'provider_service_receipt_pending',
    'model_retry_blocked', 'credits_settlement_pending'].includes(code?.toLowerCase() ?? '')
}

export function isCustomModelInterruption(code?: string | null) {
  return ['model_configuration_changed', 'custom_model_not_found', 'custom_model_selection_required', 'model_prepared_route_changed'].includes(code?.toLowerCase() ?? '')
}

export function pauseExplanation(reason?: string) {
  switch (reason) {
    case 'provider_routes_exhausted': return PROVIDER_ROUTES_EXHAUSTED_MESSAGE
    case 'model_receipt_pending': return MODEL_RECEIPT_PENDING_MESSAGE
    case 'provider_auth_error': return PROVIDER_AUTH_ERROR_MESSAGE
    case 'provider_service_unavailable': return PROVIDER_SERVICE_UNAVAILABLE_MESSAGE
    case 'approval_timeout': return 'Agent 等待你确认操作超时，请重试。'
    case 'connection_lost': return AGENT_RECONNECT_STOP_MESSAGE
    case 'model_stalled': return MODEL_STALLED_MESSAGE
    case 'review_retry_decision': return REVIEW_RETRY_DECISION
    case 'server_timeout': return '服务器处理任务超时，请重试。'
    case 'model_configuration_changed': return '自定义模型配置已变更。请重新选择要使用的自定义模型，然后继续任务。'
    case 'custom_model_not_found': return '原自定义模型已停用或删除。请重新启用或选择其他自定义模型后继续。'
    case 'custom_model_selection_required': return '请使用自定义模型继续原任务。如需改用内置模型，请发送新要求。'
    case 'model_prepared_route_changed': return '已有待发送的请求。请恢复原自定义模型配置后继续，或发送新要求。'
    case 'save_conflict': return TASK_EXECUTION_PAUSED_MESSAGE
    case 'child_incomplete': return '子任务尚未完成，请查看子任务的执行情况。'
    case 'operation_pending': return '有操作尚未确认，请检查任务详情后重试。'
    case 'needs_input': return TASK_EXECUTION_PAUSED_MESSAGE
    default: return null
  }
}

export function interruptionMessage(code: string | null, message: string) {
  if (code?.toLowerCase() === 'ai_provider_routes_exhausted' || code === 'provider_routes_exhausted') return PROVIDER_ROUTES_EXHAUSTED_MESSAGE
  if (code?.toLowerCase() === 'ai_provider_quota_exceeded' || /(?:自定义模型的供应商|上游供应商)账号余额或额度不足|模型供应方额度不足/u.test(message))
    return PROVIDER_QUOTA_EXCEEDED_MESSAGE
  const known = pauseExplanation(code?.toLowerCase())
  if (known && code?.toLowerCase() !== 'needs_input') return known
  switch (code?.toLowerCase()) {
    case 'model_retry_blocked': return MODEL_RETRY_BLOCKED_MESSAGE
    case 'ai_provider_quota_usage_pending': return PROVIDER_QUOTA_USAGE_PENDING_MESSAGE
    case 'model_receipt_pending': return MODEL_RECEIPT_PENDING_MESSAGE
    case 'connection_lost': return AGENT_RECONNECT_STOP_MESSAGE
    case 'review_retry_decision': return REVIEW_RETRY_DECISION
    case 'credits_settlement_pending': return '上一次请求的用量尚未确认，请稍后重试。'
    case 'credits_reserved': return '其他任务正在使用额度，请等任务结束后重试。'
    case 'provider_auth_error':
    case 'ai_provider_auth_error': return PROVIDER_AUTH_ERROR_MESSAGE
    case 'provider_request_rejected': return PROVIDER_REQUEST_REJECTED_MESSAGE
    case 'provider_service_unavailable':
    case 'provider_service_receipt_pending':
    case 'ai_provider_service_unavailable': return PROVIDER_SERVICE_UNAVAILABLE_MESSAGE
  }
  // Existing sessions and cached clients may still supply the previous text.
  if (message.startsWith('执行遇到异常，已暂停并保留原始进度。')) return TASK_EXECUTION_PAUSED_MESSAGE
  switch (message) {
    case '等待确认的时间到了。你的进度已经保留。': return pauseExplanation('approval_timeout')!
    case '原模型请求的回执尚不足以重试，已保存的进度仍在。': return MODEL_RETRY_BLOCKED_MESSAGE
    case '这次任务没能完成。已经保存的内容还在。':
    case '这次任务没能完成，已保存的内容还在。':
    case '任务已暂停，已保存的进度仍在。': return TASK_EXECUTION_PAUSED_MESSAGE
    case '模型连续多轮未生成新内容，本次任务已暂停。已保存的进度仍在。': return MODEL_STALLED_MESSAGE
    case '服务重启中断了本次任务，已保存的进度仍在。': return SERVER_RESTART_MESSAGE
    case '任务停在了上一步。你可以补充要求，或稍后重试。': return TASK_EXECUTION_PAUSED_MESSAGE
    case '模型连续几次没有写出新内容，任务停在了上一步。': return MODEL_STALLED_MESSAGE
    case '服务更新导致任务中断。点击输入框启动按钮可继续原任务。':
    case '服务器重启了，这次任务停在了上一步。已经保存的内容还在。': return SERVER_RESTART_MESSAGE
    default: return message.includes('任务停在了上一步') ? TASK_EXECUTION_PAUSED_MESSAGE : message
  }
}
