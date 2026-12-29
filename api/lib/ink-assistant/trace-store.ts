import type { PrismaClient } from '@prisma/client'
import type { InkApplied, InkReceived } from '../../../shared/contracts/ink-assistant.js'
import type { Account } from './store.js'
import { syncTicket } from './run-trace.js'

// A diagnostic must never create a missing account/turn, reschedule work,
// trigger a live invalidation, or run in the transaction paying for a call.
// Take the same owner lock first and issue the update in a fresh statement,
// so a concurrent save, reset or retry cannot overwrite an acknowledgement.
export async function recordClientTrace(db: PrismaClient, owner: string, input: InkApplied | InkReceived, now: number) {
  await db.$transaction(async tx => {
    const [account] = await tx.$queryRaw<(Pick<Account, 'version' | 'epoch' | 'syncReceipt'> & { profile: boolean })[]>`
      SELECT (data->>'epoch')::int AS epoch, (data->>'version')::int AS version,
        jsonb_typeof(data->'profile') = 'object' AS profile, data->'syncReceipt' AS "syncReceipt"
      FROM ink_assistant_accounts WHERE owner = ${owner}
        AND data->>'epoch' = ${String(input.epoch)} AND data->>'version' = ${String(input.version)}
      FOR UPDATE
    `
    if (!account?.profile) return
    if ('items' in input) {
      await tx.$executeRaw`
        UPDATE ink_assistant_turns t SET data = jsonb_set(t.data - 'clientTicket', '{trace,receivedAt}', to_jsonb(${now}::bigint))
        FROM jsonb_to_recordset(${JSON.stringify(input.items)}::jsonb) AS r(id uuid, ticket text)
        WHERE t.owner = ${owner} AND t.id = r.id AND t.data->>'clientTicket' = r.ticket
          AND t.data->>'epoch' = ${String(input.epoch)} AND t.data->>'version' = ${String(input.version)}
          AND t.data#>>'{trace,v}' = '1'
          AND t.data->>'phase' = 'done' AND t.data->>'hidden' IS DISTINCT FROM 'true'
          AND t.data->>'followUp' IS DISTINCT FROM 'true' AND t.data#>>'{trace,receivedAt}' IS NULL
          AND (t.data#>>'{trace,finishedAt}')::bigint BETWEEN ${now - 600_000} AND ${now}
      `
      return
    }
    if (!account.syncReceipt || input.ticket !== syncTicket(account, input.surface, now)) return
    const profile = input.surface === 'profile'
    const changes = profile ? { appliedAt: now } : { memorySync: 'ok' }
    await tx.$executeRaw`
      UPDATE ink_assistant_turns SET data = jsonb_set(data, '{trace}', (data->'trace') || ${JSON.stringify(changes)}::jsonb)
      WHERE owner = ${owner} AND id = ${account.syncReceipt.request}::uuid
        AND data->>'epoch' = ${String(input.epoch)} AND data->>'version' = ${String(input.version)}
        AND data#>>'{trace,v}' = '1'
        AND CASE WHEN ${profile} THEN data#>>'{trace,appliedAt}' IS NULL
          ELSE data#>>'{trace,memorySync}' = 'pending' END
    `
  })
}

export async function countDuplicate(db: PrismaClient, owner: string, request: string, epoch: number) {
  await db.$transaction(async tx => {
    const locked = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM ink_assistant_accounts WHERE owner = ${owner} AND data->>'epoch' = ${String(epoch)} FOR UPDATE
    `
    if (!locked.length) return
    await tx.$executeRaw`
      UPDATE ink_assistant_turns SET data = jsonb_set(data, '{trace,duplicates}',
        to_jsonb((data#>>'{trace,duplicates}')::bigint + 1))
      WHERE owner = ${owner} AND id = ${request}::uuid AND data->>'epoch' = ${String(epoch)}
        AND data#>>'{trace,v}' = '1' AND data#>>'{trace,duplicates}' IS NOT NULL
    `
  })
}
