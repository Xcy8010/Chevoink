import type { Prisma } from '@prisma/client'

// An inline tool shares its parent's session. Its outcome cannot replace
// that of the visible task when a reader asks for the current run.
export const MAIN_RUN_FILTER = { incomingChildGrant: { isNot: { kind: 'inline' } } } satisfies Prisma.AgentRunWhereInput
