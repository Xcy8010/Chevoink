import type { Inquiry } from '../../api/lib/ink-assistant/account-context.js'
import { expect, vi } from 'vitest'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import type { StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { personalTools } from '../../api/lib/ink-assistant/personal-tools.js'
import { fixture, address, iso, origin } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

export function queue(f: ReturnType<typeof fixture>, name: string, args: object = {}, answer?: string) {
  queueTools(f, [[discover(name)], [nativeCall(name, args)]], answer)
}

// A no-call provider response must leave business actions untouched. Text
// remains a regression corpus, not a test-time classifier or approval.
export async function noAction(text: string, previous?: Partial<RecordEntry>) {
  const f = fixture()
  await f.adopt()
  const operation = vi.fn(async () => { throw Error('unsolicited business operation') })
  Object.assign(f.studio, { communityRead: operation, communitySend: operation, craft: operation,
    authorModel: operation, globalMemory: operation, profileAvatar: operation })
  if (previous) await f.store.locked('a', async tx => tx.save(row(tx.account.version, 'prior', previous)))
  const before = f.store.read().account
  await f.say(text)
  expect(operation).not.toHaveBeenCalled()
  expect(f.studio.account).not.toHaveBeenCalled()
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.store.read().account.version).toBe(before.version)
}

function row(version: number, id: string, extra?: Partial<RecordEntry>): RecordEntry {
  return { version, epoch: 0, phase: 'done', fingerprint: id,
    turn: { id, at: iso(0), reply: { text: '' } }, ...extra }
}

// Exercise the production schema + executor with a synthetic journal.
// Capture the exact bridge request rather than inventing a tool outcome.
export async function project(text: string, name: string, args: object, prior?: Partial<RecordEntry>,
  owner = 'a', now = origin) {
  const f = fixture()
  f.studio.account.mockResolvedValue({ facts: {}, profileVersion: 'v1' })
  const capture = vi.fn(async (_owner: string, _request: unknown) => ({ reply: { text: '' }, text: '' }))
  const studio: StudioBridge = { ...f.studio, communityRead: capture, communitySend: capture, craft: capture,
    authorModel: capture, globalMemory: capture, profileAvatar: capture,
    memoryAccess: async () => ({ version: prior?.memoryAccess?.version ?? 0, epoch: prior?.memoryAccess?.epoch ?? 0, ask: false }),
    communityReadable: async (_, refs) => new Set(refs.map(ref => ref.stamp!)) }
  const tool = personalTools.find(t => t.definition.function.name === name)!
  const call = nativeCall(name, args)
  const result = await f.store.locked(owner, async tx => {
    const entry = row(tx.account.version, 'current')
    entry.turn.message = text
    return tool.run({ studio, owner, tx, now, entry, upload: name === 'account_avatar_preview' ? Buffer.from([1]) : undefined, prior: prior && row(tx.account.version, 'prior', prior),
      action: { kind: 'chat', text, ...address }, policy: f.policy, plan: 'plus' }, JSON.parse(call.function.arguments))
  })
  expect(capture.mock.calls.length).toBeLessThanOrEqual(1)
  return { request: capture.mock.calls[0]?.[1], result, account: f.studio.account.mock.calls }
}

export async function inquiry(text: string, sections: readonly string[], options: object = {}): Promise<Inquiry> {
  const profile = sections.includes('profile')
  const fields = 'profileFields' in options ? options.profileFields : ['nickname', 'bio', 'createdAt']
  const usage = sections.filter(key => key !== 'profile')
  const parts: Inquiry[] = []
  if (profile) parts.push((await project(text, 'account_profile_get', { fields })).account[0][1] as Inquiry)
  if (usage.length) {
    const args = { ...options, sections: usage }
    Reflect.deleteProperty(args, 'profileFields')
    parts.push((await project(text, 'account_usage_get', args)).account[0][1] as Inquiry)
  }
  return { ...parts[0], ...parts[1], sections: parts.flatMap(p => p.sections) }
}
