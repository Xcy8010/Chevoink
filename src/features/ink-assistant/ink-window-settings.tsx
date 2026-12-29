import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { getSessionQueryScope } from '@/app/session-query-cache'
import { requestJson } from '@/app/api-client'
import { useAgentWindowConfiguration, windowConfigurationQueryKey } from '@/features/studio/agent/useAgentWindowConfiguration'
import { useShellStore } from '@/store/useShellStore'
import type { AgentWindowConfigurationPayload } from '../../../shared/contracts/agent-window-configuration'
import type { InkWindowRequest, InkWindowResult } from '../../../shared/ink-device-settings'
import type { InkSessionState } from './ink-context'
import { inkWindowHosts, type ModeChange, type ModeGuard } from './ink-device-settings-history'

export type InkWorkspaceModes = {
  owner?: string
  novelId: string
  sessionId: string | null
  draftScope?: string
  ready: boolean
  dual: boolean
  perspective: 'work' | 'ide'
  change: (value: 'work' | 'ide') => void
}
type Task = Exclude<InkWindowRequest, { field: 'clarify' }>
type Job = {
  target: InkWorkspaceModes
  task: Task
  dispatched?: { revision?: number }
  guard?: ModeGuard
  active: () => boolean
  finish: (result: InkWindowResult) => void
}

// Only a fresh read of the original authorized session can describe the
// current value. Even an exact match does not prove who submitted the PATCH.
async function inspectUnconfirmed(job: Job): Promise<InkWindowResult> {
  const { sessionId, novelId } = job.target
  const revision = job.dispatched?.revision
  const unknown = { issue: 'unverified' } as const
  if (!sessionId || revision === undefined || job.task.field !== 'creativeFreedom' || !job.task.value || !job.active()) return unknown
  try {
    const actual = await requestJson<AgentWindowConfigurationPayload>(
      '/api/agent/sessions/' + encodeURIComponent(sessionId) + '/configuration', { cache: 'no-store', signal: AbortSignal.timeout(4000) })
    if (job.active() && actual.sessionId === sessionId && actual.novelId === novelId && actual.revision === revision + 1 &&
        actual.configuration.creativeFreedom === job.task.value) return { ...unknown, observed: 'requested' }
  } catch { /* No receipt. A read failure must not schedule another mutation. */ }
  return unknown
}

// Mount the normal settings hook only for the duration of an explicit request.
// The composer already owns background fetching for the current window.
function WritingMode({ job }: { job: Job }) {
  const { novelId, sessionId, draftScope } = job.target
  const preferences = useAgentWindowConfiguration(novelId, sessionId, draftScope)
  const scope = sessionId ?? 'draft:' + novelId + ':' + draftScope
  const queryKey = windowConfigurationQueryKey(scope)
  const client = useQueryClient()
  const fetching = useIsFetching({ queryKey })
  const started = useRef(false)
  const [saved, setSaved] = useState<Extract<ModeChange, { field: 'creativeFreedom' }>>()
  useEffect(() => {
    if (!job.active()) return job.finish({ issue: 'changed' })
    if (job.task.field !== 'creativeFreedom') return
    const value = job.task.value
    const read = () => {
      const state = client.getQueryState<AgentWindowConfigurationPayload>(queryKey)
      const data = state?.data
      if (state?.status === 'success' && data?.sessionId === scope && data.novelId === novelId) {
        return { value: data.configuration.creativeFreedom, revision: sessionId ? data.revision : state.dataUpdateCount }
      }
    }
    if (saved) {
      // Draft writes can resolve while the hook reports a storage error.
      if (preferences.error) return job.finish({ issue: sessionId ? 'unverified' : 'temporary' })
      const current = read()
      if (!current || current.value !== saved.after || current.revision !== saved.revision) return job.finish({ issue: 'changed' })
      job.guard?.saved(saved)
      return job.finish({ creativeFreedom: current.value })
    }
    if (started.current || fetching || preferences.loading || client.isFetching({ queryKey })) return
    started.current = true
    async function apply() {
      await preferences.ready()
      if (!job.active()) return job.finish({ issue: 'changed' })
      const current = read()
      if (!current || !preferences.readyForScope || preferences.error) return job.finish({ issue: 'unverified' })
      const undo = job.guard?.undo
      if (undo && (undo.field !== 'creativeFreedom' || current.value !== undo.after || current.revision !== undo.revision)) {
        return job.finish({ issue: 'changed' })
      }
      if (!value || current.value === value) return job.finish({ creativeFreedom: current.value })
      const result = await preferences.update({ creativeFreedom: value }, before => {
        if (!job.active()) return false
        if (!before) return true
        if (before.sessionId !== sessionId || before.novelId !== novelId || before.configuration.creativeFreedom !== current.value ||
            undo && before.revision !== undo.revision) return false
        job.dispatched = { revision: before.revision }
        return true
      })
      if (!job.active()) return job.finish({ issue: 'changed' })
      if (result.sessionId !== scope || result.novelId !== novelId || result.configuration.creativeFreedom !== value) {
        return job.finish({ issue: 'unverified' })
      }
      const revision = sessionId ? result.revision : client.getQueryState(queryKey)?.dataUpdateCount
      if (revision === undefined) return job.finish({ issue: 'unverified' })
      setSaved({ field: 'creativeFreedom', before: current.value, after: value, revision })
    }
    void apply().catch(() => job.finish({ issue: 'unverified' }))
  })
  return null
}

// Both chat hosts use the authenticated session's binding. Only a mounted
// Studio can supply the active task and acknowledge a perspective change.
export function InkWindowControls({ binding, source }: { binding: InkSessionState['binding']; source: InkWorkspaceModes }) {
  const client = useQueryClient()
  const live = useRef(source)
  const perspectiveRevision = useRef(0)
  const active = useRef<Job>()
  const [writing, setWriting] = useState<Job>()
  useLayoutEffect(() => {
    if (live.current.perspective !== source.perspective) perspectiveRevision.current++
    live.current = source
    const job = active.current
    if (!job) return
    if (!job.active()) job.finish({ issue: 'changed' })
    else if (job.task.field === 'perspective' && job.task.value === source.perspective) {
      job.guard?.saved({ field: 'perspective', before: job.target.perspective, after: source.perspective, revision: perspectiveRevision.current })
      job.finish({ perspective: source.perspective })
    }
  }, [source])
  useLayoutEffect(() => {
    function authenticated(owner: string) {
      const shell = useShellStore.getState()
      return getSessionQueryScope().client === client && shell.authStatus === 'authenticated' && shell.sessionUser?.id === owner
    }
    inkWindowHosts.set(binding, async (owner, action, task, guard) => {
      const target = live.current
      if (!authenticated(owner) || owner !== target.owner || !target.novelId || !target.draftScope) return { issue: 'missing' }
      if (action.novelId && action.novelId !== target.novelId || (action.sessionId ?? null) !== target.sessionId) return { issue: 'changed' }
      if (active.current || !target.ready) return { issue: 'busy' }
      const epoch = () => client.getQueryData<{ epoch: number }>(['ink', owner, 'identity'])?.epoch
      const initialEpoch = epoch()
      if (task.field === 'perspective') {
        const undo = guard?.undo
        if (undo && (undo.field !== 'perspective' || undo.revision !== perspectiveRevision.current || undo.after !== target.perspective)) {
          return { issue: 'changed' }
        }
        if (task.value === 'work' && !target.dual) return { issue: 'disabled' }
        if (!task.value || task.value === target.perspective) return { perspective: target.perspective }
      }
      return new Promise<InkWindowResult>(resolve => {
        let checking = false
        const timer = window.setTimeout(() => job.finish({ issue: 'unverified' }), 15000)
        const job: Job = {
          target, task, guard,
          active() {
            const current = live.current
            return active.current === job && (!guard || guard.active()) && authenticated(owner) && epoch() === initialEpoch && current.ready && current.owner === owner &&
              current.novelId === target.novelId && current.sessionId === target.sessionId && current.draftScope === target.draftScope
          },
          finish(result) {
            if (active.current !== job || checking) return
            window.clearTimeout(timer)
            if ('issue' in result && job.dispatched) {
              checking = true
              void inspectUnconfirmed(job).then(receipt => {
                if (active.current === job) {
                  active.current = undefined
                  setWriting(undefined)
                }
                resolve(receipt)
              })
              return
            }
            active.current = undefined
            setWriting(undefined)
            resolve('issue' in result && result.issue === 'unverified' && task.value && target.sessionId
              ? { issue: 'not_sent' } : result)
          },
        }
        active.current = job
        if (task.field === 'creativeFreedom') setWriting(job)
        else if (task.value) {
          if (!job.active()) return job.finish({ issue: 'changed' })
          job.dispatched = {}
          try { target.change(task.value) } catch { job.finish({ issue: 'unverified' }) }
        }
      })
    })
    return () => {
      inkWindowHosts.delete(binding)
      const job = active.current
      job?.finish({ issue: 'changed' })
      active.current = undefined
    }
  }, [binding, client, source.owner, source.novelId, source.sessionId, source.draftScope])
  return writing ? <WritingMode job={writing}/> : null
}
