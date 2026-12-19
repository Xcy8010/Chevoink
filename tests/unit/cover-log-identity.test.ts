import { verifiedAssistantToolViews } from '../../api/lib/agent/runtime-tool-view.js'
import { createHash, randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { FIXED_NOVEL_COVER_SIZE } from '../../shared/contracts/index.js'
// Load the source validator during collection so cold module loading does not consume the first assertion's timeout.
import '../../api/lib/agent/runtime-tool-cursor.js'
import { readCoverAdmission } from '../../api/lib/agent/runtime-cover-accounting.js'
import { coverSelectionTurn, coverRequest, coverWorkSchema } from '../../api/lib/agent/runtime-cover-contract.js'
import { runtimeJson, type RuntimeTx } from '../../api/lib/agent/runtime-common.js'
import { enforceCoverTitleInPrompt } from '../../api/lib/agent/tools/cover-prompt.js'

describe('fixed cover accounting log authenticates original ownership, including before dispatch', () => {
  it.each(['pair', 'brief', 'wrong-brief', 'pending', 'observed', 'foreign-key', 'foreign-owner', 'resumed-run', 'wrong-operation', 'wrong-model', 'wrong-action', 'references', 'reordered'] as const)('%s', async scenario => {
    const brief = scenario === 'brief' || scenario === 'wrong-brief'
    const pair = scenario === 'pair' || brief
    const multi = scenario === 'references' || scenario === 'reordered'
    const args = { prompt: '雪原上的小屋', count: 1, ...(multi && { referenceImageNumbers: [1, 2] }) }, parentId = 'parent-operation', childId = 'image-operation', rootId = 'original-root'
    const source = { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
      successfulToolSignatures: [], messages: [{ role: 'user', content: '请生成封面' }, { role: 'assistant', content: null,
        toolCalls: [{ id: 'cover-call', name: 'cover_generate', arguments: JSON.stringify(args) }] }] }
    const sourceHash = runtimeJson(source).hash
    const work = coverWorkSchema.parse({ version: 1, novelId: 'novel', title: '书名', displayTitle: null,
      prompt: brief ? '作者的画面描述' : enforceCoverTitleInPrompt(args.prompt, '书名', null),
      count: pair ? 2 : 1, assetIds: pair ? [randomUUID(), randomUUID()] : [randomUUID()], size: FIXED_NOVEL_COVER_SIZE,
      ...(multi && { references: (scenario === 'reordered' ? [2, 1] : [1, 2]).map(number => ({ number, url: '/api/uploads/agent-attachments/owner/' + number + '.png' })) }),
      tariff: 'image_call_6000_v1', amountMilli: 6000, route: { provider: 'fixture', modelName: 'image-model', baseUrl: multi ? 'https://images.invalid/v1/images/generations' : 'https://images.invalid/generate', providerMode: 'mock' } })
    const parentInput = runtimeJson({ kind: 'tool', action: 'cover_generate', parentOperationId: null, input: { novelId: 'novel', callId: 'cover-call', args, work,
      ...(pair && { coverPair: true, coverConsentSource: 'author' }),
      ...(brief && { coverBriefHash: runtimeJson(scenario === 'brief' ? work.prompt : 'another').hash }),
      normalization: { version: 1, rawArguments: JSON.stringify(args), normalizedArgsHash: runtimeJson(args).hash, sourceRevision: 0, sourceSnapshotHash: sourceHash } } })
    const parent = { id: parentId, kind: 'tool', action: 'cover_generate', taskRootId: rootId, operationKey: 'exec:0', originRunId: 'original-run', inputSnapshot: parentInput.value, inputHash: parentInput.hash }
    const logId = createHash('sha256').update(`cover:${parentId}:0`).digest('hex'), chargeKey = `image:${parentId}`, request = coverRequest(work)
    if (multi) expect(request).toMatchObject({ endpoint: 'https://images.invalid/v1/images/edits', references: work.references })
    const childInput = runtimeJson({ kind: 'provider', action: 'cover_generate_image', parentOperationId: parentId,
      input: { version: 1, parentInputHash: parent.inputHash, workHash: runtimeJson(work).hash, usageLogId: scenario === 'foreign-key' ? 'foreign-log' : logId, chargeKey, request } })
    const requestSnapshot = runtimeJson({ provider: 'fixture', model: 'image-model', request })
    const attempt = { id: randomUUID(), attemptKey: '1', provider: 'fixture', model: 'image-model', requestSnapshot: requestSnapshot.value, requestHash: requestSnapshot.hash,
      runId: 'resumed-run', operation: { id: childId, kind: 'provider', action: 'cover_generate_image', operationKey: `cover:${parentId}:0`, parentOperationId: parentId,
        taskRootId: rootId, taskRoot: { userId: 'owner', novelId: 'novel' }, parent, attempts: [{ id: 'single-attempt' }], inputSnapshot: childInput.value, inputHash: childInput.hash } }
    const log = { id: logId, userId: scenario === 'foreign-owner' ? 'other-owner' : 'owner', novelId: 'novel', agentRunId: scenario === 'resumed-run' ? 'resumed-run' : 'original-run',
      providerType: 'image', modelName: scenario === 'wrong-model' ? 'different-model' : 'image-model', providerMode: 'mock',
      action: scenario === 'wrong-action' ? 'another-image-task' : 'generateCoverImage', targetType: 'imageCharge', targetId: chargeKey, creditChargeMilli: 6000,
      usageSource: scenario === 'observed' ? 'fixed_unit' : 'unknown', billingStatus: scenario === 'observed' ? 'observed' : 'pending_usage',
      billingEvidence: { taskRootId: rootId, operationId: scenario === 'wrong-operation' ? 'other-operation' : childId } }
    const debit = { id: 'actual-debit', userId: 'owner', sourceType: 'image_generation', kind: 'usage', deltaMilli: -6000, referenceId: childId,
      metadata: { agentCover: { version: 1, taskRootId: rootId, parentOperationId: parentId, parentInputHash: parent.inputHash, operationId: childId,
        requestHash: attempt.requestHash, workHash: runtimeJson(work).hash, tariff: work.tariff, amountMilli: 6000, chargeKey } } }
    const tx = { agentProviderAttempt: { findUnique: vi.fn().mockResolvedValue(attempt) }, aiUsageLog: { findUnique: vi.fn().mockResolvedValue(log) }, creditLedgerEntry: { findUnique: vi.fn().mockResolvedValue(debit) },
      agentExecutionFrame: { findUnique: vi.fn().mockResolvedValue({ revision: 0, snapshot: source, snapshotHash: sourceHash, previousHash: null }) },
      agentExecutionOutbox: { findUnique: vi.fn().mockResolvedValue({ taskRootId: rootId, type: 'execution.state.saved', payload: { revision: 0, snapshotHash: sourceHash, previousHash: null } }) } }
    const admitted = await readCoverAdmission(tx as unknown as RuntimeTx, attempt.id)
    if (scenario === 'pair' || scenario === 'brief' || scenario === 'pending' || scenario === 'observed' || scenario === 'references') expect(admitted).toMatchObject({ input: { usageLogId: logId }, parent: { originRunId: 'original-run' } })
    else expect(admitted).toBeNull()
  })
})

it('binds the local choice to the saved pair, in order, without changing old receipts', () => {
  const work = { assetIds: ['a', 'b'], count: 2 }
  const input = { input: { callId: 'make', coverPair: true, work } }
  const turn = (ids: string[], snapshot: unknown = input) => coverSelectionTurn('op', snapshot,
    { toolResult: { display: { kind: 'coverImages', images: ids.map(id => ({ id, url: '/' + id })) } } }, 'make')
  const pick = turn(['a', 'b'])!
  expect(pick.toolCalls[0].name).toBe('ask_user')
  expect(JSON.parse(pick.toolCalls[0].arguments).options).toEqual([
    { label: '应用候选封面 1', coverAssetId: 'a' }, { label: '应用候选封面 2', coverAssetId: 'b' }, { label: '暂不应用' },
  ])
  expect(turn(['a', 'b'])).toEqual(pick)
  expect(turn(['a', 'b'], { input: { callId: 'make', work } })).toBeUndefined()
  expect(turn(['b', 'a'])).toBeUndefined()
  expect(turn(['a', 'a'])).toBeUndefined()
  expect(turn([])).toBeUndefined()
  expect(JSON.parse(turn(['a'])!.toolCalls[0].arguments).options).toHaveLength(2)
})

it('authenticates the picker after a skipped sibling and exposes only the actual choice tool', async () => {
  const input = { input: { callId: 'make', coverPair: true, work: { assetIds: ['a', 'b'], count: 2 } } }
  const result = { toolResult: { display: { kind: 'coverImages', images: [{ id: 'a', url: '/a' }, { id: 'b', url: '/b' }] } } }
  const pick = coverSelectionTurn('op', input, result, 'make')!
  const source = { id: 'op', inputSnapshot: input, inputHash: runtimeJson(input).hash,
    effectReceipt: { result, resultHash: runtimeJson(result).hash } }
  const tx = { agentOperation: { findFirst: vi.fn().mockResolvedValue(source) } }
  const tools = ['ask_user', 'cover_apply'].map(name => ({ type: 'function' as const,
    function: { name, description: '', parameters: { required: ['purpose'] } } }))
  const read = () => verifiedAssistantToolViews(tx as unknown as RuntimeTx, 'root', { state: {
    messages: [{ role: 'tool', toolCallId: 'make' }, { role: 'tool', toolCallId: 'skipped' }, pick],
  } } as never, tools, { novelDirectionRequired: true } as never)
  const views = await read()
  expect(views.map(view => view.function.name)).toEqual(['ask_user'])
  expect(views[0].function.parameters.required).toEqual([])
  expect(tools[0].function.parameters.required).toEqual(['purpose'])
  pick.toolCalls[0].arguments = '{}'
  await expect(read()).rejects.toThrow('封面选择与生成回执不一致')
})
