import { governanceAvailableFor } from './governance-restrictions.js'
import { prisma } from './prisma.js'

type GatewayResponse = { url: string; redirected: boolean; headers: { get(name: string): string | null } }

export function yunshuResponseId(response: GatewayResponse) {
  const url = URL.parse(response.url)
  if (response.redirected || url?.origin !== 'https://yunshu.chevolink.com' || !['/v1/chat/completions','/v1/responses','/v1/images/generations','/v1/images/edits'].includes(url.pathname)) return null
  const id = response.headers.get('X-Oneapi-Request-Id')
  return id && /^[0-9]{23}[0-9A-Za-z]{16}$/.test(id) ? id : null
}

export async function recordYunshuResponse(response: GatewayResponse, userId: string, call: {kind:'usage'|'attempt'; id:string} | null) {
  try {
    const id = yunshuResponseId(response)
    if (!id || !call) return
    if (!await governanceAvailableFor(userId)) return
    await prisma.yunshuRequestLink.createMany({data:[{kind:call.kind,localId:call.id,requestId:id}],skipDuplicates:true})
  } catch {
    // Missing observational evidence must not tear down a paid response or replay a dispatch.
    console.warn('[yunshu] 供应商关联记录暂未保存')
  }
}

/** A recovery GET is not a billed POST; only the explicitly original gateway
 * request ID can be linked to the existing charge observation. */
export async function recordRecoveredYunshuImageResponse(response: GatewayResponse, userId: string, attemptId: string, usageLogId: string) {
  try {
    const id = response.headers.get('X-Chevoink-Original-Request-Id')
    if (response.redirected || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attemptId)
      || response.url !== 'https://yunshu.chevolink.com/v1/images/results/' + attemptId
      || !id || !/^[0-9]{23}[0-9A-Za-z]{16}$/.test(id) || !await governanceAvailableFor(userId)) return
    await prisma.yunshuRequestLink.createMany({ data: [{ kind: 'usage', localId: usageLogId, requestId: id }], skipDuplicates: true })
  } catch {
    console.warn('[yunshu] 原图片请求关联记录暂未保存')
  }
}
