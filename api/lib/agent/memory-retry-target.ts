import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { prisma } from '../prisma.js'
import type { AgentMessagePart } from '../../../shared/contracts/index.js'
import { parseToolArgsTolerant } from './tool-argument-parser.js'

const operationCall = z.object({ input: z.object({ callId: z.string() }) })
const rejectedSave = z.object({ input: z.object({ callId: z.string(), rejection: z.object({
  code: z.literal('TOOL_SCHEMA_INVALID'), rawArguments: z.string(),
}) }) })
const savedSection = z.object({ memoryId: z.string().trim().min(1).max(64), section: z.string().trim().min(1).max(160) })

/** Failed admissions retain the original model input privately. Expose only the two identifiers needed to reconcile a section edit. */
export function rejectedMemorySection(snapshot: unknown) {
  const op = rejectedSave.safeParse(snapshot)
  if (!op.success) return null
  try {
    const target = savedSection.safeParse(parseToolArgsTolerant(op.data.input.rejection.rawArguments, false))
    return target.success ? { callId: op.data.input.callId, args: target.data } : null
  } catch { return null }
}

export async function projectMemoryRetryTargets(userId: string, messages: Array<{ runId: string; parts: AgentMessagePart[] }>, db: Prisma.TransactionClient = prisma) {
  const missing = messages.flatMap(row => row.parts.flatMap(part => part.type === 'tool-call' && part.toolName === 'memory_save'
    && part.status === 'failed' && part.summary === '参数校验失败' && !savedSection.safeParse(part.args).success
    ? [{ runId: row.runId, part }] : []))
  if (!missing.length) return
  const operations = await db.agentOperation.findMany({ where: { action: 'memory_save', status: 'failed', taskRoot: { userId },
    originRunId: { in: [...new Set(missing.map(item => item.runId))] } }, select: { originRunId: true, inputSnapshot: true } })
  const keyFor = (run: string, call: string) => JSON.stringify([run, call])
  const targets = new Map<string, z.infer<typeof savedSection> | null>()
  const seen = new Set<string>()
  for (const { runId, part } of missing) {
    const key = keyFor(runId, part.callId)
    if (seen.has(key)) targets.set(key, null)
    seen.add(key)
  }
  for (const op of operations) {
    const identity = operationCall.safeParse(op.inputSnapshot)
    if (!identity.success) continue
    const key = keyFor(op.originRunId, identity.data.input.callId)
    targets.set(key, targets.has(key) ? null : rejectedMemorySection(op.inputSnapshot)?.args ?? null)
  }
  for (const { runId, part } of missing) {
    const args = targets.get(keyFor(runId, part.callId))
    if (args) part.args = args
  }
}
