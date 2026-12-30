import { useEffect } from 'react'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { getSessionQueryScope } from '@/app/session-query-cache'
import { useShellStore } from '@/store/useShellStore'
import type { InkReply, InkTurn } from '../../../shared/contracts/ink-assistant'

// Retain only outstanding receipt IDs across popup/workspace switches. A
// historical successful card on a new login is not a new local transaction.
type Pending = { owner: string; epoch: number; ids: Set<string> }
const pending = new WeakMap<QueryClient, Pending>()

function current(client: QueryClient, owner: string) {
  const shell = useShellStore.getState()
  return getSessionQueryScope().client === client && shell.authStatus === 'authenticated' && shell.sessionUser?.id === owner
}

async function refresh(client: QueryClient, owner: string) {
  function affected({ queryKey: [group, kind, subject, id] }: { queryKey: readonly unknown[] }) {
    if (group !== 'credits') return false
    if (kind === 'summary') return subject === undefined || subject === owner
    if (kind === 'activity') return subject !== 'profile' || id === owner
    return kind === 'usage' || kind === 'card-history'
  }
  // Don't let the initial fetch deliver a pre-redemption balance after
  // invalidation. Queries with data already cancel on active refetch.
  await client.cancelQueries({ predicate: query => affected(query) &&
    query.state.fetchStatus === 'fetching' && query.state.data === undefined })
  if (current(client, owner)) await client.invalidateQueries({ predicate: affected })
}

function receive(client: QueryClient, owner: string, epoch: number, id: string, reply: InkReply) {
  const waiting = pending.get(client)
  if (waiting?.owner !== owner || waiting.epoch !== epoch || !waiting.ids.has(id) || !current(client, owner)) return
  if (reply.creditsChanged === true) {
    waiting.ids.delete(id)
    void refresh(client, owner)
  } else if (reply.delivery !== 'unanswered' && reply.component?.kind !== 'recheck') waiting.ids.delete(id)
}

export function useInkCreditReceipts(owner: string, epoch: number, turns: ReadonlyMap<string, InkTurn>, active = true) {
  const client = useQueryClient()
  useEffect(() => {
    if (!active) return
    const waiting = pending.get(client)
    if (waiting?.owner !== owner || waiting.epoch !== epoch) return
    for (const id of waiting.ids) {
      const turn = turns.get(id)
      if (turn && !turn.pending) receive(client, owner, epoch, id, turn.reply)
    }
  }, [client, owner, epoch, turns, active])
  return {
    track(id: string) {
      if (!current(client, owner)) return
      const waiting = pending.get(client)
      if (waiting?.owner === owner && waiting.epoch === epoch) waiting.ids.add(id)
      else pending.set(client, { owner, epoch, ids: new Set([id]) })
    },
    receive: (id: string, reply: InkReply) => receive(client, owner, epoch, id, reply),
  }
}
