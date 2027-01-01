import type { Prisma } from '@prisma/client'
import type { AdminInkConversation } from '../../../shared/contracts/admin-ink.js'
import { containsCredential } from '../../../shared/ink-chat-privacy.js'
import { prisma } from '../prisma.js'
import { assertAdminCreditMutationActor } from '../admin-credit-adjustment.js'
import { withRuleSnapshot } from '../agent/personalization.js'
import { studioBridge } from '../ink-assistant/workspace.js'
import { inJournal } from '../ink-assistant/read-scope.js'
import { readableTurns } from '../ink-assistant/history.js'
import type { Account, RecordEntry } from '../ink-assistant/store.js'

// The conversation projection shares the author's current access checks. Nothing
// from the trace, original model context, binaries or usage ledger is returned.
export async function readConversation(tx: Prisma.TransactionClient, adminId: string, owner: string,
  q: { date?: string; before?: string }, now: Date): Promise<AdminInkConversation> {
  await assertAdminCreditMutationActor(tx, adminId)
  const items: AdminInkConversation['items'] = []
  const [account] = await tx.$queryRaw<Pick<Account, 'epoch' | 'version' | 'agreements' | 'pictureGrants'>[]>`
    SELECT data->'epoch' AS epoch,data->'version' AS version,data->'agreements' AS agreements,
      data->'pictureGrants' AS "pictureGrants" FROM ink_assistant_accounts
    WHERE owner=${owner} AND length(trim(data#>>'{profile,name}')) BETWEEN 1 AND 24`
  if (!account) return { items, before: null }
  const start = q.date ? Date.parse(q.date + 'T00:00:00+08:00') : undefined
  const rows = await tx.$queryRaw<{ data: RecordEntry }[]>`
    SELECT data FROM ink_assistant_turns WHERE owner=${owner} AND data->>'epoch'=${String(account.epoch)}
      AND data->>'hidden' IS DISTINCT FROM 'true'
      AND (${q.before ?? null}::uuid IS NULL OR seq < (SELECT seq FROM ink_assistant_turns
        WHERE owner=${owner} AND id=${q.before ?? null}::uuid AND data->>'epoch'=${String(account.epoch)}))
      AND (${start === undefined} OR data#>>'{turn,at}' >= ${start === undefined ? '' : new Date(start).toISOString()}
        AND data#>>'{turn,at}' < ${start === undefined ? '' : new Date(start + 86400000).toISOString()})
    ORDER BY seq DESC LIMIT 41`
  const page = rows.slice(0, 40).reverse().map(r => r.data)
  const visible = await withRuleSnapshot(tx, () => inJournal(prisma, tx, () => readableTurns(studioBridge(prisma), owner, page, {
    active: new Set(account.agreements.map(a => a.id)), grants: account.pictureGrants, now: +now, version: account.version,
  })))
  for (const turn of visible) {
    const append = (role: 'user' | 'assistant', key: string, at: string, text?: string, attachments: string[] = []) => {
      if ((!text?.trim() && !attachments.length) || text && containsCredential(text)) return
      items.push({ role, id: turn.id + '-' + key, at, text: text ?? '', attachments })
    }
    if (!turn.buttonReply) append('user', 'message', turn.at, turn.message,
      [...(turn.image ? ['图片'] : []), ...(turn.attachmentNames?.length ? ['文件'] : [])])
    append('assistant', 'ack', turn.ackAt ?? turn.at, turn.acknowledgement)
    const { reply } = turn
    if (!reply.status && !reply.delivery && !reply.failure && !reply.absent && !turn.answeredBy) {
      append('assistant', 'reply', turn.replyAt ?? turn.at, reply.text, reply.component?.kind === 'picture' ? ['图片'] : [])
    }
  }
  return { items, before: rows.length > 40 ? page[0].turn.id : null }
}
