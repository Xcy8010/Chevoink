import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import type { InkAction, InkCommand, InkReply, InkSource, InkTurn } from '../../../shared/contracts/ink-assistant'
import { useShellStore } from '@/store/useShellStore'
import { coverQuestionForDraft, useMessageSequence } from './thread/use-message-sequence'
import { choiceMessage } from '../../../shared/ink-dialogue'
import { useInk } from './ink-context'
import { command, inkApi } from './ink-client'

type Local = { command: InkCommand; at: string; reply?: InkReply; uncertain?: boolean }
type Updates = { next?: { emoji: string | null }; revision: number }

export function useInkThread() {
  const ink = useInk()!
  const { owner, updated, refresh } = ink
  const epoch = ink.identity!.epoch
  const nickname = useShellStore(s => s.sessionUser?.id === owner ? s.sessionUser.nickname?.trim() : '')
  const client = useQueryClient()
  const queryKey = ['ink', owner, 'thread', epoch] as const
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => inkApi.view(signal, pageParam),
    getNextPageParam: page => page.turns.length === 40 ? page.turns[0].id : undefined,
    retry: 1,
    refetchOnWindowFocus: true,
    refetchInterval: q => q.state.data?.pages[0]?.turns.some(t => t.pending) ? 6000 : false,
    gcTime: 120_000,
  })
  const top = query.data?.pages[0]
  useLayoutEffect(() => { if (top) updated(top) }, [top, updated])
  const view = top?.epoch === epoch ? top : undefined
  const [local, setLocal] = useState<Local>()
  const [notice, setNotice] = useState('')
  const [offline, setOffline] = useState(!navigator.onLine)
  const flight = useRef(false)
  const tags = useRef(new Map<string, Updates>())
  const connected = useRef(false)
  useEffect(() => {
    connected.current = true
    const online = () => { setOffline(false); refresh() }
    const lost = () => setOffline(true)
    window.addEventListener('online', online)
    window.addEventListener('offline', lost)
    return () => {
      connected.current = false
      window.removeEventListener('online', online)
      window.removeEventListener('offline', lost)
    }
  }, [refresh])
  const persisted = new Map<string, InkTurn>()
  // Pages are newest first, each page is chronological. If a new turn
  // shifts a page boundary the newer version of that turn always wins.
  for (const page of [...(query.data?.pages ?? [])].reverse()) {
    if (page.epoch === epoch) for (const turn of page.turns) persisted.set(turn.id, turn)
  }
  const history = Array.from(persisted.values())
  const active = local?.command.epoch === epoch && !persisted.has(local.command.id) ? local : undefined
  if (active && !active.uncertain) {
    const { action, id } = active.command
    history.push({
      id, at: active.at, message: 'text' in action ? action.text : choiceMessage(action),
      acknowledgement: action.kind === 'apply-cover' ? '我来换封面。' : undefined,
      replyTo: action.kind === 'chat' ? action.replyTo : undefined,
      pending: !active.reply, reply: active.reply ?? { text: '' },
    })
  }
  const { turns, displayed, composing, opening } = useMessageSequence(history, view?.inbox, local?.command.id)
  const coverQuestionId = coverQuestionForDraft(view?.coverQuestionId, active && !active.uncertain ? history.at(-1) : undefined)
  const profileChoice = nickname && view ? { nickname, version: view.version } : undefined
  const live = useRef({ persisted, epoch })
  live.current = { persisted, epoch }
  const react = useCallback(async (target: InkSource, emoji: string | null) => {
    const key = target.turnId + ':' + target.side
    const data = live.current.persisted.get(target.turnId)
    if (!data) return
    const prior = tags.current.get(key)
    if (prior) { prior.next = { emoji }; return }
    const batch: Updates = { revision: data.reactions?.[target.side]?.revision ?? 0 }
    tags.current.set(key, batch)
    try {
      let next: Updates['next'] = { emoji }
      // Keep the very last tap if the author changes their mind during a write.
      while (next && connected.current && live.current.epoch === epoch) {
        delete batch.next
        const change = await inkApi.react({ epoch, target, revision: batch.revision, emoji: next.emoji })
        if (!change.ok || !change.tag) break
        batch.revision = change.tag.revision
        next = batch.next
      }
    } catch {
      setNotice('表情没能送达，稍后再试试。')
    } finally {
      tags.current.delete(key)
      refresh(true)
    }
  }, [epoch, refresh])

  async function dispatch(record: Local) {
    if (flight.current || record.command.epoch !== epoch) return
    flight.current = true
    setNotice('')
    setLocal(record)
    try {
      const reply = await inkApi.execute(record.command)
      // Include non-persisted outcomes (e.g. an exhausted allowance) without
      // inserting them into the permanent history or acknowledging other turns.
      setLocal({ ...record, reply })
      refresh(true)
      await client.refetchQueries({ queryKey, exact: true, type: 'active' })
    } catch {
      setLocal({ ...record, uncertain: true })
      refresh()
    } finally {
      flight.current = false
    }
  }
  function send(action: InkAction) {
    if (flight.current || !view || !navigator.onLine) return false
    void dispatch({ command: command(epoch, action), at: new Date().toISOString() })
    return true
  }
  const pending = [...turns].reverse().find(t => t.pending)
  return {
    view, turns, displayed, composing, opening, profileChoice, coverQuestionId, notice, setNotice, react, pending, send, ephemeral: active?.command.id,
    older: query.hasNextPage && !query.isFetching ? () => query.fetchNextPage({ cancelRefetch: false }) : undefined,
    retry: active?.uncertain ? () => void dispatch({ command: active.command, at: active.at }) : undefined,
    reconnect: offline || query.isError,
    reload: () => void query.refetch(),
  }
}
export type InkThread = ReturnType<typeof useInkThread>
