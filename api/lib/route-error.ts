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
  res.status(status).json(body)
}
