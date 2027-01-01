import { getSessionQueryScope } from '@/app/session-query-cache'

type Transfer = { token: string; owner: string; novelId: string; title: string; file: File; generation: number }
let pending: Transfer | undefined

// Keep the source in memory only. Neither a URL nor a replayed message
// can initiate an upload without the matching, single-use client gesture.
export function stageInkImport(owner: string, novelId: string, title: string, file: File) {
  const token = crypto.randomUUID()
  pending = { token, owner, novelId, title, file, generation: getSessionQueryScope().generation }
  window.setTimeout(() => { if (pending?.token === token) pending = undefined }, 60_000)
  return token
}

export function takeInkImport(token: string, owner: string, novelId: string) {
  const transfer = pending
  if (!transfer || transfer.token !== token) return
  pending = undefined
  if (transfer.owner === owner && transfer.novelId === novelId &&
      transfer.generation === getSessionQueryScope().generation) return transfer
}
