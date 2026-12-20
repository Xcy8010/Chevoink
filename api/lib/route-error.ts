import type { Response } from 'express'

import { buildError } from './http.js'
import { DataAccessError, normalizeDataAccessError } from './prisma.js'

export function routeErrorResponse(requestId: string, error: unknown) {
  if (error instanceof DataAccessError) {
    return { status: error.status, body: buildError(requestId, error.code, error.message, error.fieldErrors) }
  }

  const normalizedError = normalizeDataAccessError(error, 'route')
  if (normalizedError.code !== 'DATA_ACCESS_ERROR') {
    return { status: normalizedError.status, body: buildError(requestId, normalizedError.code, normalizedError.message) }
  }

  console.error(error)
  return { status: 500, body: buildError(requestId, 'INTERNAL_SERVER_ERROR', '服务暂时不可用，请稍后重试。') }
}

export function sendRouteError(res: Response, requestId: string, error: unknown): void {
  const { status, body } = routeErrorResponse(requestId, error)
  const req=res.req
  if(req&&status>=500&&req.method!=='GET'&&/^\/api\/(?:novels|agent|ai|changesets)(?:\/|$)/.test(req.originalUrl)){
    const path=req.originalUrl.split('?')[0]
    const code=error instanceof DataAccessError?error.code:'INTERNAL_SERVER_ERROR'
    void Promise.all([import('./creation-failure.js'),import('./auth-session.js')]).then(([{recordCreationFailure,studioStage},{getSessionUserId}])=>{
      const stage=studioStage(path)
      const userId=getSessionUserId(req)
      if(!stage||!userId)return
      return recordCreationFailure({source:'workspace',operationId:requestId,stage,userId,code})
    }).catch(()=>console.error('[creation-failure] 未能读取操作归属'))
  }
  res.status(status).json(body)
}
