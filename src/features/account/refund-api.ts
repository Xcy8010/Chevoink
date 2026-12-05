import { requestJson, ApiClientError } from '@/app/api-client'
export const refundLabels = {requested:'待审核',processing:'退款处理中',succeeded:'退款成功',rejected:'已拒绝',review:'待核对'}
export function postDecision<T>(path:string, body:object) {
  return requestJson<T>(path,{method:'POST',body:JSON.stringify(body)})
}
export function decisionError(error:unknown) {
  return error instanceof ApiClientError ? error.message : '未能确认操作结果，请刷新记录后再核对。'
}
