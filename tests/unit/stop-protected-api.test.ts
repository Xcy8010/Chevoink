import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { stopProtectedApi } from '../../scripts/stop-protected-api.mjs'

const processIdentity = { pid: 17, start: 25 }
it.each(['busy', 'stale', 'unavailable', 'contended', 'safe'])('protects the API at cutover: %s', async scenario => {
  let fenced = false
  const db = { $transaction: async (work: (tx: unknown) => Promise<void>) => {
    try {
      await work({
        $executeRawUnsafe: async (sql: string) => {
          expect(sql).toContain('LOCK TABLE agent_runs, agent_run_leases IN SHARE MODE NOWAIT')
          if (scenario === 'contended') throw Error('locked')
          fenced = true
        },
        $queryRawUnsafe: async (sql: string, start: number) => {
          expect(sql).toContain('l.device_effect_active')
          expect(start).toBe(processIdentity.start)
          expect(fenced).toBe(true)
          expect(sql).toContain('expires_at')
          expect(sql).toContain("p.type='question.parked'")
          expect(sql).toContain("b.event_key='question-answer:'")
          expect(sql).toContain("NOT l.device_effect_active AND l.last_device_effect_state='waiting'")
          expect(sql).toContain('a.dispatched_at < (to_timestamp($1')
          expect(sql).toContain('b.operation_id=o.id AND b.id<>a.id')
          return scenario === 'unavailable' ? [] : [{ busy: scenario === 'busy' }]
        },
      })
    } finally { fenced = false }
  } }
  const stop = vi.fn(async () => { expect(fenced).toBe(true) })
  const action = stopProtectedApi(db, JSON.stringify(processIdentity), async () => scenario === 'stale' ? { pid: 18 } : processIdentity, stop)
  if (scenario === 'safe') {
    await action
    expect(stop).toHaveBeenCalledOnce()
  } else {
    await expect(action).rejects.toThrow()
    expect(stop).not.toHaveBeenCalled()
  }
  expect(fenced).toBe(false)
})

it('passes protection after the publication argument and keeps the ordinary entry compatible', () => {
  const host = readFileSync('scripts/deploy-production.ps1', 'utf8')
  const remote = readFileSync('deploy/deploy-production.sh', 'utf8').replace(/\r\n/g, '\n')
  expect(host).toContain("$guard = if ($ProtectActiveAgents) { 'protect-agents' }")
  expect(host).toContain("bash -s -- '$revision' '$($package.archiveSha256)' '$ExpectedCurrentRevision' '$remoteArchive' '$remoteManifest' '$publication' '$guard'")
  expect(remote).toContain('PUBLICATION="${6:-full}"')
  expect(remote).toContain('if [[ "${7:-ordinary}" == protect-agents ]]; then\n  node scripts/stop-protected-api.mjs "$PROCESS_BEFORE" "$REVISION"')
})
