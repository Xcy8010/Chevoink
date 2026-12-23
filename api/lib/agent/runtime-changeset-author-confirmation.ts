import { z } from 'zod'
import { readAuthorAppliedChangeSet } from '../data/changeset.js'
import { readObservedBaseline } from './runtime-observed-baseline.js'
import type { RuntimeTx } from './runtime-common.js'
import type { RunLeaseToken } from './runtime-lease.js'

const argsSchema = z.object({ changeSetId: z.string().min(1), selectedPatchIds: z.array(z.string().min(1)).optional() })

/** Only an exact prior preview already delivered to this task may be matched
 * with the author's separately committed confirmation. This proves a readback,
 * not permission to execute any additional write. */
export async function readAuthorChangeSetObservation(tx: RuntimeTx, token: RunLeaseToken, revision: number, args: unknown) {
  const parsed = argsSchema.safeParse(args)
  if (!parsed.success) return null
  const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
  const baseline = await readObservedBaseline(tx, token.taskRootId, revision, { kind: 'changeset', id: parsed.data.changeSetId })
  if (baseline?.kind !== 'changeset') return null
  return readAuthorAppliedChangeSet(tx, { userId: token.userId, novelId: root.novelId }, parsed.data.changeSetId, baseline.hash, parsed.data.selectedPatchIds)
}
