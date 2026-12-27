import { withGoalExecutionContext, type GoalExecutionContext } from '../../api/lib/agent/goal-context.js'
import { beforeEach, expect, it, vi } from 'vitest'
import { executeImageOperation } from '../../api/lib/image-operation.js'
import { reconcileYunshuImageResults } from '../../api/lib/yunshu-image-maintenance.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { contentPolicyEnabledForUser } from '../../api/lib/generative-content-policy.js'

const m = vi.hoisted(() => ({ operation: null as Record<string, unknown> | null, runtime: {} as Record<string, unknown>, rows: new Map<string, Record<string, unknown>>(), responses: new Map<string, unknown>(),
  vision: vi.fn(), dispatch: vi.fn(), gatewayFetch: vi.fn(), resolve: vi.fn(), reference: vi.fn(), readReference: vi.fn(), debit: vi.fn(), intent: vi.fn(), reconcile: vi.fn(), assets: vi.fn(), recover: vi.fn(), storage: vi.fn(), goalAdmission: vi.fn(), reserveGoal: vi.fn(), syncGoal: vi.fn(), goalFence: vi.fn(), logs: new Map<string, Record<string, unknown>>(), goalUsages: new Map<string, string>(), goalStopped: false, goalStopCode: 'GOAL_EXECUTION_FENCED', nextId: 0, tx: {} as Record<string, unknown> }))
vi.mock('undici', async original => ({ ...await original<object>(), fetch: (...args: unknown[]) => m.gatewayFetch(...args) }))
vi.mock('../../api/lib/vision-service.js', () => ({ describeImageWithVision: (...args: unknown[]) => m.vision(...args) }))
vi.mock('../../api/lib/prisma.js', async original => ({ ...await original<object>(), prisma: new Proxy({}, { get: (_, property) => m.tx[String(property)] }) }))
vi.mock('../../api/lib/credit-policy.js', () => ({ creditTransaction: async (work: (tx: unknown) => Promise<unknown>) => work(m.tx) }))
vi.mock('../../api/lib/credits.js', () => ({ consumeCreditsInTransaction: (...args: unknown[]) => m.debit(...args), recordImageRefundIntentInTransaction: (...args: unknown[]) => m.intent(...args), reconcileCreditRefunds: (...args: unknown[]) => m.reconcile(...args) }))
vi.mock('../../api/lib/data-access.js', () => ({ createCoverAssetsInTransaction: (...args: unknown[]) => m.assets(...args), recoverCoverAssetStorageData: (...args: unknown[]) => m.recover(...args) }))
vi.mock('../../api/lib/ai-service.js', async original => ({ ...await original<object>(), resolveCoverImageRuntime: (...args: unknown[]) => m.resolve(...args), requestCoverImages: (...args: unknown[]) => m.dispatch(...args), prepareCoverProviderRequest: (...args: unknown[]) => m.reference(...args), readCoverReference: (...args: unknown[]) => m.readReference(...args) }))
vi.mock('../../api/lib/generative-content-policy.js', async original => ({ ...await original<object>(), contentPolicyEnabledForUser: vi.fn() }))
vi.mock('../../api/lib/agent/goal-budget.js', async original => ({ ...await original<object>(), assertGoalProviderAdmission: (...args: unknown[]) => m.goalAdmission(...args), reserveGoalUsageInTransaction: (...args: unknown[]) => m.reserveGoal(...args), syncGoalLegacyUsage: (...args: unknown[]) => m.syncGoal(...args) }))
vi.mock('../../api/lib/agent/goal-fence.js', async original => ({ ...await original<object>(), assertGoalFence: (...args: unknown[]) => m.goalFence(...args) }))
vi.mock('../../api/lib/agent/provider-image-storage.js', async original => ({ ...await original<object>(), prepareImageResponseStorage: async () => undefined,
  readImageResponse: async (identity: { attemptId: string }) => m.responses.get(identity.attemptId) ?? null,
  storeImageResponse: (...args: unknown[]) => m.storage(...args) }))

const route = { provider: 'private-provider', modelName: 'private-model', baseUrl: 'https://image.invalid/generate', providerMode: 'real' }
const input = { operationId: 'fixed-operation', prompt: '书名与画面', size: '768x1024' as const, count: 1 }
const copy = <T,>(value: T): T => structuredClone(value)
beforeEach(async () => {
  vi.resetAllMocks(); m.operation = null; m.rows.clear(); m.responses.clear(); m.logs.clear(); m.goalUsages.clear(); m.goalStopped = false; m.goalStopCode = 'GOAL_EXECUTION_FENCED'
  vi.mocked(contentPolicyEnabledForUser).mockResolvedValue(true)
  m.runtime = { apiKey: 'never-persist-this-key', route }
  const { DataAccessError } = await import('../../api/lib/prisma.js')
  m.goalAdmission.mockImplementation(async (goal: unknown) => { if (goal && m.goalStopped) throw new DataAccessError(409, m.goalStopCode, 'Goal stopped') })
  m.goalFence.mockImplementation(async () => { if (m.goalStopped) throw new DataAccessError(409, 'GOAL_EXECUTION_FENCED', 'Goal stopped') })
  m.reserveGoal.mockImplementation(async (_tx: unknown, key: string) => {
    if (m.goalStopped) throw new DataAccessError(409, 'GOAL_EXECUTION_FENCED', 'Goal stopped')
    if ([...m.goalUsages.values()].includes('unknown')) throw new DataAccessError(409, 'GOAL_RECONCILIATION_REQUIRED', 'Unknown goal usage')
    m.goalUsages.set(key, 'reserved')
  })
  m.syncGoal.mockImplementation(async (id: string) => { const log = m.logs.get(id)!; m.goalUsages.set('legacy:' + id, log.billingStatus === 'provider_rejected' ? 'rejected' : log.billingStatus === 'observed' ? 'known' : 'unknown') })
  const { imageBlobSchema } = await import('../../api/lib/agent/provider-image-storage.js')
  m.tx = { user: { findUnique: async () => ({ bannedAt: null, accountRestrictions: [] }) },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(m.tx),
    $queryRaw: async (strings: TemplateStringsArray, cutoff?: Date, now?: Date) => strings.join('').includes('SELECT id FROM ai_usage_logs')
      ? [...m.logs.values()].filter(log => log.billingStatus === 'pending_usage' && log.usageSource === 'unknown'
        && (log.billingSnapshot as { yunshuImageRecovery?: unknown })?.yunshuImageRecovery
        && log.createdAt instanceof Date && cutoff && log.createdAt <= cutoff
        && log.billingRetryAt instanceof Date && now && log.billingRetryAt <= now).slice(0, 2).map(log => ({ id: log.id })) : [],
    imageOperation: {
    findUnique: async ({ where }: { where: { id?: string; userId_operationId?: { operationId: string } } }) => m.operation
      && (where.id ? m.operation.id === where.id : m.operation.operationId === where.userId_operationId?.operationId) ? copy(m.operation) : null, findUniqueOrThrow: async () => { if (!m.operation) throw new Error('missing'); return copy(m.operation) },
    create: async ({ data }: { data: Record<string, unknown> }) => copy(m.operation = { id: '11111111-1111-4111-8111-111111111111', state: 'prepared', routeIndex: 0, result: null, ...data }),
    update: async ({ data }: { data: Record<string, unknown> }) => copy(m.operation = { ...m.operation!, ...data }),
  }, coverAsset: { findMany: async () => [{ imageUrl: 'https://result.invalid/image.png' }] }, novel: { findFirst: async () => ({ id: 'novel' }) }, agentGoal: { findUniqueOrThrow: async () => ({ phase: 'running' }) }, aiUsageLog: { findUnique: async ({ where }: { where: { id: string } }) => copy(m.logs.get(where.id) ?? null),
    updateMany: async ({ where, data }: { where: { id: string; billingRetryAt?: { lte: Date }; billingStatus?: string; usageSource?: string }; data: Record<string, unknown> }) => {
      const log = m.logs.get(where.id)
      if (!log || (where.billingStatus && log.billingStatus !== where.billingStatus) || (where.usageSource && log.usageSource !== where.usageSource)
        || (where.billingRetryAt && (!(log.billingRetryAt instanceof Date) || log.billingRetryAt > where.billingRetryAt.lte))) return { count: 0 }
      Object.assign(log, data); return { count: 1 }
    }, create: async ({ data }: { data: Record<string, unknown> }) => { m.logs.set(String(data.id), { createdAt: new Date(), ...data }); return data }, update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => { const log = m.logs.get(where.id)!; Object.assign(log, data); return log } }, creditRefundIntent: { findUnique: async ({ where }: { where: { originalEntryId: string } }) => [...m.rows].find(([key, row]) => key.startsWith('pending:') && (row.metadata as { originalEntryId?: string } | undefined)?.originalEntryId === where.originalEntryId)?.[1] ?? null }, creditLedgerEntry: { findUnique: async ({ where }: { where: { idempotencyKey: string } }) => m.rows.get(where.idempotencyKey) ?? null } }
  m.resolve.mockImplementation(async (frozen?: typeof route) => ({ ...m.runtime, route: frozen ?? m.runtime.route }))
  m.dispatch.mockResolvedValue({ status: 200, body: JSON.stringify({ data: [{ url: 'https://result.invalid/image.png' }] }) })
  m.storage.mockImplementation(async (identity: { attemptId: string }, status: number, body: string | AsyncIterable<Uint8Array>) => {
    let text = typeof body === 'string' ? body : ''
    if (typeof body !== 'string') { const parts: Buffer[] = []; for await (const chunk of body) parts.push(Buffer.from(chunk)); text = Buffer.concat(parts).toString('utf8') }
    const saved = { body: text, pointer: imageBlobSchema.parse({ storageKey: 'a'.repeat(64) + '.blob', sha256: 'b'.repeat(64), bytes: 100, httpStatus: status }) }
    m.responses.set(identity.attemptId, saved); return saved
  })
  m.debit.mockImplementation(async (_tx: unknown, value: { userId: string; idempotencyKey: string; amountMilli: number }) => {
    m.rows.set(value.idempotencyKey, { ...value, id: 'debit-' + value.idempotencyKey, userId: value.userId, kind: 'usage', deltaMilli: -value.amountMilli })
    return { chargedMilli: value.amountMilli }
  })
  m.intent.mockImplementation(async (_tx: unknown, userId: string, key: string) => { const original = m.rows.get(key)!; m.rows.set('pending:' + key, { userId, deltaMilli: -Number(original.deltaMilli), metadata: { originalEntryId: original.id } }) })
  m.reconcile.mockImplementation(async () => { for (const [key, value] of m.rows) if (key.startsWith('pending:')) m.rows.set('refund:' + key.slice(8), { ...value, kind: 'refund' }) })
  m.assets.mockResolvedValue([])
  m.recover.mockImplementation(async (_user: string, id: string) => ({ id, imageUrl: '/api/uploads/novel-covers/' + id + '.png', modelName: '图片生成' }))
  // Use the production error class so classification follows the real boundary.
  m.dispatch.mockImplementation(async () => ({ status: 200, body: JSON.stringify({ data: [{ url: 'https://result.invalid/image.png' }] }) }))
})
it('persists the original admission and replays one paid request without keys or upstream names in the DTO', async () => {
  const first = await executeImageOperation('owner', input), second = await executeImageOperation('owner', input)
  expect(second).toEqual(first); expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce()
  expect(contentPolicyEnabledForUser).toHaveBeenCalledOnce()
  expect(m.resolve).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(m.operation)).not.toContain('never-persist-this-key')
  expect(JSON.stringify(first)).not.toMatch(/private-provider|private-model|image_call/)
  await expect(executeImageOperation('owner', { ...input, prompt: 'different' })).rejects.toMatchObject({ code: 'IMAGE_OPERATION_CONFLICT' })
  expect(m.dispatch).toHaveBeenCalledOnce()
})
it('uses cover design guidance only at dispatch and keeps author text intact on the editable asset', async () => {
  const prompt = '手绘蜡笔，无字。只画两把靠在一起的折椅。'
  const request = { ...input, prompt, negativePrompt: '排除人物和霓虹光' }
  await executeImageOperation('owner', request)
  await executeImageOperation('owner', request)
  expect(m.dispatch).toHaveBeenCalledOnce()
  const sent = m.dispatch.mock.calls[0][1].prompt as string
  expect(sent).toContain('3:4 竖版')
  expect(sent).toContain('唯一视觉重心')
  expect(sent).toContain('若要求无字，保留纯画面')
  expect(sent).toContain('长书名按语义分行')
  expect(sent).toContain('手机书架')
  expect(sent.split(prompt)).toHaveLength(2)
  expect(sent).toContain(request.negativePrompt)
  expect(sent).not.toContain('必须带作品名')
  expect(sent).not.toContain('参考图')
  expect(m.assets).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ prompt, negativePrompt: request.negativePrompt }), expect.anything())
  expect(m.debit).toHaveBeenCalledOnce()
})

it.each([undefined, '旧版书封设计要求'])('retains prepared image guidance from the original snapshot (%s)', async designBrief => {
  m.debit.mockRejectedValueOnce(new Error('insufficient credits'))
  await expect(executeImageOperation('owner', input)).rejects.toThrow('insufficient credits')
  const envelope = m.operation!.inputSnapshot as { work: { designBrief?: string }; hash: string }
  if (designBrief === undefined) delete envelope.work.designBrief
  else envelope.work.designBrief = designBrief
  envelope.hash = runtimeJson(envelope.work).hash
  await executeImageOperation('owner', input)
  const sent = m.dispatch.mock.calls[0][1].prompt as string
  if (designBrief) expect(sent).toContain(designBrief)
  else expect(sent).toBe(input.prompt)
  expect(sent).toContain(input.prompt)
  expect(sent).not.toContain('唯一视觉重心')
  expect(m.dispatch).toHaveBeenCalledOnce()
})

it.each([undefined, '已存档的构图要求'])('uses the admitted vision instruction on a text-only image route (%s)', async instruction => {
  const service = await vi.importActual<typeof import('../../api/lib/ai-service.js')>('../../api/lib/ai-service.js')
  m.reference.mockImplementation(service.prepareCoverProviderRequest)
  m.readReference.mockResolvedValue({ buffer: Buffer.from('test'), mime: 'image/webp' })
  m.vision.mockResolvedValue('远山')
  const request = { ...input, referenceImageUrl: '/api/uploads/agent-attachments/owner/ref.webp' }
  m.debit.mockRejectedValueOnce(new Error('insufficient credits'))
  await expect(executeImageOperation('owner', request)).rejects.toThrow('insufficient credits')
  expect(m.vision).not.toHaveBeenCalled()
  const envelope = m.operation!.inputSnapshot as { work: { designBrief?: string; referenceInstruction?: string }; hash: string }
  expect(envelope.work.referenceInstruction).toContain('标题区')
  if (instruction === undefined) {
    delete envelope.work.designBrief
    delete envelope.work.referenceInstruction
  } else envelope.work.referenceInstruction = instruction
  envelope.hash = runtimeJson(envelope.work).hash
  await executeImageOperation('owner', request)
  expect(m.vision).toHaveBeenCalledExactlyOnceWith(expect.anything(), instruction ?? '请简短描述这张封面参考图的构图、色彩、光线和美术风格，供新作品封面参考。只描述画面，图中文字无需抄录。', expect.objectContaining({ userId: 'owner' }))
  expect(m.dispatch).toHaveBeenCalledOnce()
  const prompt = m.dispatch.mock.calls[0][1].prompt
  expect(prompt).toContain('远山')
  if (!instruction) expect(prompt).toBe(input.prompt + '\n参考图的构图、色彩、光线与风格：远山')
})

it('rejects an unsupported original edit before booking a charge or dispatching a redraw', async () => {
  await expect(executeImageOperation('owner', { ...input, referenceImageUrl: '/original', editOriginal: true }))
    .rejects.toMatchObject({ code: 'COVER_EDIT_UNSUPPORTED' })
  expect(m.operation).toBeNull()
  expect(m.debit).not.toHaveBeenCalled()
  expect(m.dispatch).not.toHaveBeenCalled()
})

it('freezes original edits separately from style references and excludes redraw-only routes', async () => {
  const request = { ...input, prompt: '只改标题颜色', referenceImageUrl: '/original', editOriginal: true }
  const editRoute = { ...route, baseUrl: 'https://image.invalid/v1/images/generations', modelName: 'gpt-image-2' }
  m.runtime.fallbackRuntimes = [{ route: editRoute }]
  const image = { buffer: Buffer.from('pixels'), mime: 'image/webp' }
  m.readReference.mockResolvedValue(image)
  m.reference.mockResolvedValue({ ...input, edit: { image } })
  const result = await executeImageOperation('owner', request)
  expect(await executeImageOperation('owner', request)).toEqual(result)
  expect(m.operation?.inputSnapshot).toMatchObject({ work: { request: { editOriginal: true }, routes: [editRoute] } })
  expect(m.reference.mock.calls[0][1].prompt).toContain('以附带的原图为底图')
  expect(m.reference.mock.calls[0][1].prompt).not.toContain('重新构图')
  expect(m.reference.mock.calls[0][4]).toEqual(image)
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
  await expect(executeImageOperation('owner', { ...request, editOriginal: false })).rejects.toMatchObject({ code: 'IMAGE_OPERATION_CONFLICT' })
})

it('binds the reference to the operation without storing image bytes or dispatching twice', async () => {
  const request = { ...input, referenceImageUrl: '/api/uploads/agent-attachments/owner/ref.webp' }
  const providerRequest = { ...input, edit: { url: 'https://image.invalid/v1/images/edits', image: { buffer: Buffer.from('synthetic-image-bytes'), mime: 'image/webp' } } }
  m.reference.mockResolvedValue(providerRequest)
  const first = await executeImageOperation('owner', request)

  expect(await executeImageOperation('owner', request)).toEqual(first)
  expect(m.reference).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
    referenceImageUrl: request.referenceImageUrl, prompt: expect.stringContaining('不照搬原封面'),
  }), 'owner', undefined, undefined, expect.stringContaining('标题区'))
  expect(m.reference.mock.calls[0][1].prompt).toContain(request.prompt)
  expect(m.dispatch).toHaveBeenCalledExactlyOnceWith(expect.anything(), providerRequest, undefined)
  expect(m.debit).toHaveBeenCalledOnce()
  expect(JSON.stringify(m.operation)).toContain(request.referenceImageUrl)
  expect(JSON.stringify(m.operation)).not.toContain('"buffer"')
  await expect(executeImageOperation('owner', { ...request, referenceImageUrl: request.referenceImageUrl.replace('ref', 'other') })).rejects.toMatchObject({ code: 'IMAGE_OPERATION_CONFLICT' })
})

it('does not debit or dispatch when the reference cannot be read by this owner', async () => {
  const { DataAccessError } = await import('../../api/lib/prisma.js')
  m.readReference.mockRejectedValue(new DataAccessError(403, 'FORBIDDEN', 'Attachment belongs to another user'))
  await expect(executeImageOperation('owner', { ...input, referenceImageUrl: '/api/uploads/agent-attachments/other/ref.webp' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(m.debit).not.toHaveBeenCalled()
  expect(m.dispatch).not.toHaveBeenCalled()
})

it('only prepares paid reference vision after obtaining the operation permit', async () => {
  const request = { ...input, referenceImageUrl: '/api/uploads/agent-attachments/owner/ref.webp' }
  m.debit.mockRejectedValueOnce(new Error('insufficient credits'))
  await expect(executeImageOperation('owner', request)).rejects.toThrow('insufficient credits')
  expect(m.reference).not.toHaveBeenCalled()
  expect(m.dispatch).not.toHaveBeenCalled()

  let complete: ((prepared: typeof input) => void) | undefined
  m.reference.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  const first = executeImageOperation('owner', request)
  await vi.waitFor(() => expect(m.reference).toHaveBeenCalledOnce())
  await expect(executeImageOperation('owner', request)).rejects.toMatchObject({ code: 'IMAGE_RECONCILIATION_REQUIRED' })
  expect(m.dispatch).not.toHaveBeenCalled()
  complete!(input)
  await first
  expect(m.reference).toHaveBeenCalledOnce()
  expect(m.dispatch).toHaveBeenCalledOnce()
})

it('refunds the existing debit if the fallback cannot prepare its reference before sending any image request', async () => {
  m.runtime = { ...m.runtime, fallbackRuntimes: [{ apiKey: 'backup', route: { ...route, routeId: '22222222-2222-4222-8222-222222222222' } }] }
  m.reference.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('reference vision unavailable'))
  m.dispatch.mockResolvedValueOnce({ status: 503, body: '{}' })
  await expect(executeImageOperation('owner', { ...input, referenceImageUrl: '/api/uploads/agent-attachments/owner/ref.webp' })).rejects.toThrow('reference vision unavailable')
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
  expect(m.intent).toHaveBeenCalledWith(expect.anything(), 'owner', expect.any(String), { outcome: 'rejected', deliveredImages: 0 })
  expect(m.operation).toMatchObject({ state: 'failed', errorCode: 'COVER_REFERENCE_FAILED' })
})

it('keeps a known content refusal terminal and refunds the original debit even when the client aborts', async () => {
  m.runtime = { ...m.runtime, fallbackRuntimes: [{ apiKey: 'fallback-key', route: { ...route, routeId: '22222222-2222-4222-8222-222222222222' } }] }
  const controller = new AbortController()
  m.dispatch.mockImplementationOnce(async () => {
    controller.abort()
    return { status: 400, body: JSON.stringify({ error: { code: 'content_policy_violation' } }) }
  })
  const refusal = { status: 422, code: 'COVER_CONTENT_REFUSED', message: expect.stringContaining('环境构图') }
  await expect(executeImageOperation('owner', input, controller.signal)).rejects.toMatchObject(refusal)
  vi.mocked(contentPolicyEnabledForUser).mockResolvedValue(false)
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject(refusal)
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
  expect(m.intent).toHaveBeenCalledOnce()
  expect([...m.rows.values()].filter(row => row.kind === 'refund')).toHaveLength(1)
  expect(m.operation).toMatchObject({ state: 'failed', errorCode: 'COVER_CONTENT_REFUSED', routeIndex: 0 })
  expect(m.assets).not.toHaveBeenCalled()
})

it('preserves provider quota rejection on reread without dispatching or refunding twice', async () => {
  m.dispatch.mockResolvedValueOnce({ status: 429, body: JSON.stringify({ error: { code: 'credit_balance_exhausted', type: 'insufficient_quota' } }) })
  const code = 'AI_PROVIDER_QUOTA_EXCEEDED'
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code })
  expect(m.operation).toMatchObject({ state: 'failed', errorCode: code })
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code })
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.intent).toHaveBeenCalledOnce()
  expect([...m.rows.values()].filter(row => row.kind === 'refund')).toHaveLength(1)
  expect(m.assets).not.toHaveBeenCalled()
})

it('keeps the old error response for an account on the stable release', async () => {
  vi.mocked(contentPolicyEnabledForUser).mockResolvedValue(false)
  m.dispatch.mockResolvedValueOnce({ status: 400, body: JSON.stringify({ error: { code: 'content_policy_violation' } }) })
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' })
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.operation).toMatchObject({ state: 'failed', errorCode: 'AI_PROVIDER_ERROR' })
  expect(m.intent).toHaveBeenCalledOnce()
})
it('keeps an unknown dispatch unresolved and never redraws or dispatches on replay', async () => {
  m.dispatch.mockRejectedValue(new Error('connection lost'))
  await expect(executeImageOperation('owner', input)).rejects.toThrow('connection lost')
  expect(m.operation?.state).toBe('unknown')
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_RECONCILIATION_REQUIRED' })
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.resolve).toHaveBeenCalledTimes(2)
})
it('shares one original scheduled debit across the ordered known-failure fallback', async () => {
  m.runtime = { ...m.runtime, price: { tariff: 'image_call_scheduled_v2', amountMilli: 3000, baseAmountMilli: 6000, baseMultiplierBps: 10000, effectiveMultiplierBps: 5000, admittedAt: '2026-11-02T15:00:00.000Z', activity: { baseMultiplierBps: 10000, effectiveMultiplierBps: 5000, revision: 1, timezone: 'Asia/Shanghai', admittedAt: '2026-11-02T15:00:00.000Z', activityId: 'discount', activityName: '折扣' } },
    fallbackRuntimes: [{ apiKey: 'fallback-key', route: { ...route, routeId: '22222222-2222-4222-8222-222222222222', modelName: 'fallback-private', baseUrl: 'https://fallback.invalid/image' } }] }
  m.dispatch.mockResolvedValueOnce({ status: 500, body: '{}' }).mockImplementationOnce(async () => {
    expect([...m.rows.keys()].some(key => key.startsWith('refund:'))).toBe(false)
    return { status: 200, body: JSON.stringify({ data: [{ url: 'https://result.invalid/image.png' }] }) }
  })
  await executeImageOperation('owner', input)
  expect(m.debit.mock.calls.map(([, value]) => value.amountMilli)).toEqual([3000])
  expect(m.debit.mock.calls[0][1]).toMatchObject({ multiplierBps: 5000, metadata: { activity: { effectiveMultiplierBps: 5000, activityId: 'discount' } } })
  expect([...m.rows.values()].filter(row => row.kind === 'refund')).toEqual([])
})
it('refunds the one original amount once when the frozen sequence exhausts', async () => {
  m.runtime = { ...m.runtime, fallbackRuntimes: [{ apiKey: 'fallback-key', route: { ...route, routeId: '22222222-2222-4222-8222-222222222222' } }] }
  m.dispatch.mockResolvedValue({ status: 500, body: '{}' })
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' })
  expect(m.operation?.state).toBe('failed'); expect(m.dispatch).toHaveBeenCalledTimes(2)
  expect(m.debit).toHaveBeenCalledOnce(); expect(m.intent).toHaveBeenCalledOnce()
  expect([...m.rows.values()].filter(row => row.kind === 'refund').map(row => row.deltaMilli)).toEqual([6000])
})
it('preserves storage-failure unknown state without generating a fallback', async () => {
  m.storage.mockRejectedValue(new Error('disk failure'))
  await expect(executeImageOperation('owner', input)).rejects.toThrow('disk failure')
  expect(m.operation?.state).toBe('unknown')
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_RECONCILIATION_REQUIRED' })
  expect(m.dispatch).toHaveBeenCalledOnce()
})
it('rejects concurrent redelivery during the one dispatched provider request', async () => {
  let complete: ((value: { status: number; body: string }) => void) | undefined
  m.dispatch.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  const first = executeImageOperation('owner', input)
  await vi.waitFor(() => expect(m.dispatch).toHaveBeenCalledOnce())
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_RECONCILIATION_REQUIRED' })
  complete!({ status: 200, body: JSON.stringify({ data: [{ url: 'https://result.invalid/image.png' }] }) })
  await first
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce()
})
it('fences a cancelled admission so a fresh HTTP signal cannot resume its fallback', async () => {
  const controller = new AbortController()
  controller.abort()
  await expect(executeImageOperation('owner', input, controller.signal)).rejects.toBeDefined()
  expect(m.operation?.state).toBe('failed')
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_CANCELLED' })
  expect(m.dispatch).not.toHaveBeenCalled(); expect(m.debit).not.toHaveBeenCalled()
})
it('rejects an altered frozen route before recovery without drawing or dispatching again', async () => {
  m.dispatch.mockRejectedValueOnce(new Error('transport unknown'))
  await expect(executeImageOperation('owner', input)).rejects.toThrow('transport unknown')
  const envelope = m.operation!.inputSnapshot as { work: { routes: Array<{ modelName: string }> } }
  envelope.work.routes[0].modelName = 'changed-private-model'
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_RECONCILIATION_REQUIRED' })
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.resolve).toHaveBeenCalledTimes(2)
})
const goal: GoalExecutionContext = { goalId: 'goal', revision: 1, epoch: 2n, userId: 'owner', novelId: 'novel', sessionId: 'session', runId: 'original-run' }
it.each([408, 504])('keeps real HTTP %s parser classification unknown, including sealed response replay', async status => {
  m.runtime = { ...m.runtime, fallbackRuntimes: [{ apiKey: 'fallback-key', route: { ...route, routeId: '22222222-2222-4222-8222-222222222222' } }] }
  m.dispatch.mockResolvedValueOnce({ status, body: JSON.stringify({ error: { message: 'private upstream timeout' } }) })
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_RECONCILIATION_REQUIRED' })
  expect(m.operation).toMatchObject({ state: 'unknown', routeIndex: 0, errorCode: 'AI_PROVIDER_TIMEOUT', result: { httpStatus: status } })
  expect([...m.logs.values()][0]).toMatchObject({ billingStatus: 'pending_usage', usageSource: 'unknown', requestTokens: null, responseTokens: null })
  expect(m.intent).toHaveBeenCalledWith(m.tx, 'owner', expect.any(String), { outcome: 'unknown', deliveredImages: 0 })
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_RECONCILIATION_REQUIRED' })
  expect(m.operation?.state).toBe('unknown')
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce()
  expect([...m.rows.values()].filter(row => row.kind === 'refund')).toHaveLength(1)
  expect(new Set(m.intent.mock.calls.map(([, , key]) => key)).size).toBe(1)
})
it('retains original goal run identity and unknown usage that blocks the next independent provider operation', async () => {
  m.dispatch.mockRejectedValueOnce(new Error('transport unknown'))
  const request = { ...input, novelId: goal.novelId }
  await expect(withGoalExecutionContext(goal, () => executeImageOperation('owner', request))).rejects.toThrow('transport unknown')
  const log = [...m.logs.values()][0]
  expect(log).toMatchObject({ agentRunId: goal.runId, usageSource: 'unknown', billingStatus: 'pending_usage', creditChargeMilli: 0 })
  expect(m.goalUsages.get('legacy:' + log.id)).toBe('unknown')
  await expect(withGoalExecutionContext(goal, () => executeImageOperation('owner', { ...request, operationId: 'next-independent-image' }))).rejects.toMatchObject({ code: 'GOAL_RECONCILIATION_REQUIRED' })
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce()
})
it.each(['GOAL_EXECUTION_FENCED', 'GOAL_BUDGET_EXHAUSTED'])('blocks fallback after known rejection when the original goal is denied by %s', async code => {
  m.runtime = { ...m.runtime, fallbackRuntimes: [{ apiKey: 'fallback-key', route: { ...route, routeId: '22222222-2222-4222-8222-222222222222' } }] }
  m.dispatch.mockImplementationOnce(async () => { m.goalStopped = true; m.goalStopCode = code; return { status: 503, body: '{}' } })
  await expect(withGoalExecutionContext(goal, () => executeImageOperation('owner', { ...input, novelId: goal.novelId }))).rejects.toMatchObject({ code })
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce()
  expect(m.goalUsages.values().next().value).toBe('rejected')
  expect(m.operation).toMatchObject({ state: 'failed', errorCode: code })
  expect(m.intent).toHaveBeenCalledWith(m.tx, 'owner', expect.any(String), { outcome: 'rejected', deliveredImages: 0 })
})

it('keeps the original workshop title with the design when the author renames a work before retrying', async () => {
  const request = { ...input, novelId: 'novel', prompt: '江边只有一盏纸灯' }
  await executeImageOperation('owner', request, undefined, 'http', '渡江')
  await executeImageOperation('owner', request, undefined, 'http', '改名后')
  expect(m.dispatch).toHaveBeenCalledOnce()
  const sent = m.dispatch.mock.calls[0][1].prompt as string
  expect(sent).toContain('渡江')
  expect(sent).not.toContain('改名后')
  expect(m.assets).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ prompt: request.prompt }), expect.anything())
})

it('rejects a missing secondary image before any debit and forbids changing its order on retry', async () => {
  const request = { ...input, referenceImageUrl: '/a', additionalReferenceImageUrls: ['/b'] }
  m.runtime.fallbackRuntimes = [{ route: { ...route, modelName: 'gpt-image-2', baseUrl: 'https://image.invalid/v1/images/generations' } }]
  m.readReference.mockResolvedValueOnce({ buffer: Buffer.from('A'), mime: 'image/png' }).mockRejectedValueOnce(new Error('missing B'))
  await expect(executeImageOperation('owner', request)).rejects.toThrow('missing B')
  expect(m.debit).not.toHaveBeenCalled()
  expect(m.dispatch).not.toHaveBeenCalled()
  await expect(executeImageOperation('owner', { ...request, referenceImageUrl: '/b', additionalReferenceImageUrls: ['/a'] }))
    .rejects.toMatchObject({ code: 'IMAGE_OPERATION_CONFLICT' })
})

it('refunds one debit if a secondary reference disappears after a rejected first route', async () => {
  const direct = { ...route, modelName: 'gpt-image-2', baseUrl: 'https://image.invalid/v1/images/generations' }
  m.runtime = { ...m.runtime, route: direct, fallbackRuntimes: [{ apiKey: 'backup', route: { ...direct, routeId: '22222222-2222-4222-8222-222222222222' } }] }
  m.resolve.mockImplementation(async frozen => ({ ...m.runtime, route: frozen ?? direct }))
  const image = { buffer: Buffer.from('A'), mime: 'image/png' }
  m.readReference.mockResolvedValueOnce(image).mockResolvedValueOnce(image).mockRejectedValue(new Error('missing B'))
  m.reference.mockResolvedValueOnce(input).mockRejectedValueOnce(new Error('missing B'))
  m.dispatch.mockResolvedValueOnce({ status: 503, body: '{}' })
  await expect(executeImageOperation('owner', { ...input, referenceImageUrl: '/a', additionalReferenceImageUrls: ['/b'] })).rejects.toThrow('missing B')
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
  expect(m.intent).toHaveBeenCalledOnce()
  expect([...m.rows.values()].filter(row => row.kind === 'refund').map(row => row.deltaMilli)).toEqual([6000])
  expect(m.operation).toMatchObject({ state: 'failed', routeIndex: 1, errorCode: 'COVER_REFERENCE_FAILED' })
})

it('links a physical gateway response to its image usage once across replay', async () => {
  const requestId = '1'.repeat(23)+'a'.repeat(16)
  const capability = vi.spyOn(await import('../../api/lib/app-releases.js'), 'hasPlatformGovernanceCapability').mockResolvedValue(true)
  const createMany = vi.fn()
  m.tx.yunshuRequestLink = {createMany}
  m.dispatch.mockResolvedValueOnce({ url:'https://yunshu.chevolink.com/v1/images/generations', redirected:false,
    headers:new Headers({'x-oneapi-request-id':requestId}),status:200,body:JSON.stringify({data:[{url:'https://result.invalid/image.png'}]}) })
  await executeImageOperation('owner',input)
  await executeImageOperation('owner',input)
  expect(capability).toHaveBeenCalledWith('owner',expect.anything())
  capability.mockRestore()
  expect(createMany).toHaveBeenCalledExactlyOnceWith({data:[{kind:'usage',localId:[...m.logs.keys()][0],requestId}],skipDuplicates:true})
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
})


it('keeps the same paid operation and candidate when storage is temporarily unavailable, then delivers the stored original', async () => {
  const { DataAccessError } = await import('../../api/lib/prisma.js')
  m.recover.mockRejectedValueOnce(new DataAccessError(503, 'COVER_STORAGE_PENDING', 'pending'))
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'COVER_STORAGE_PENDING' })
  const original = copy(m.operation)
  expect(original?.state).toBe('assets_saved')
  expect(m.intent).not.toHaveBeenCalled()
  const result = await executeImageOperation('owner', input)
  expect(result.images[0].imageUrl).toMatch(/^\/api\/uploads\/novel-covers\//)
  expect(m.recover.mock.calls[1]).toEqual(m.recover.mock.calls[0])
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
  expect(m.assets).toHaveBeenCalledOnce()
  expect(await executeImageOperation('owner', input)).toEqual(result)
})

it('refunds a verified missing source only once without generating another image', async () => {
  const { DataAccessError } = await import('../../api/lib/prisma.js')
  m.recover.mockRejectedValue(new DataAccessError(404, 'COVER_STORAGE_SOURCE_MISSING', 'missing'))
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'COVER_STORAGE_SOURCE_MISSING' })
  expect(m.operation?.state).toBe('failed')
  expect(m.intent).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'owner', expect.any(String), { outcome: 'source_missing', deliveredImages: 0 })
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'COVER_STORAGE_SOURCE_MISSING' })
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
  expect(m.assets).toHaveBeenCalledOnce()
  expect(m.intent).toHaveBeenCalledOnce()
})

it('delivers the available stored candidate without refunding the whole generation when a second original source is missing', async () => {
  const { DataAccessError } = await import('../../api/lib/prisma.js')
  m.dispatch.mockResolvedValue({ status: 200, body: JSON.stringify({ data: [{ url: 'https://result.invalid/one.png' }, { url: 'https://result.invalid/two.png' }] }) })
  m.recover.mockRejectedValueOnce(new DataAccessError(404, 'COVER_STORAGE_SOURCE_MISSING', 'missing'))
  const result = await executeImageOperation('owner', { ...input, count: 2 })
  expect(result.images).toHaveLength(1)
  expect(m.intent).not.toHaveBeenCalled()
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
})


it('prefers same-item original pixels over the corresponding expiring URL while keeping old bound receipt identities unchanged', async () => {
  const { parseCoverImageResponse } = await import('../../api/lib/ai-service.js')
  const sharp = (await import('sharp')).default
  const bytes = await sharp({ create: { width: 1086, height: 1448, channels: 3, background: '#334455' } }).png().toBuffer()
  const url = 'https://result.invalid/expired-image.png'
  const body = JSON.stringify({ data: [{ url, b64_json: bytes.toString('base64') }] })
  expect(parseCoverImageResponse(200, body)).toEqual([url])
  const exact = 'data:image/png;base64,' + bytes.toString('base64')
  expect(parseCoverImageResponse(200, body, false, true)).toEqual([exact])
  m.dispatch.mockResolvedValue({ status: 200, body })
  await executeImageOperation('owner', input)
  expect(m.assets).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ imageUrls: [exact] }), expect.anything())
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
})

const officialEndpoint = 'https://yunshu.chevolink.com/v1/images/generations'
const originalBody = JSON.stringify({ data: [{ url: 'https://result.invalid/image.png' }] })
function officialCover() {
  m.runtime.route = { ...route, baseUrl: officialEndpoint }
}
function recoveredResponse() {
  return new Response(originalBody, { status: 200, headers: { 'content-type': 'application/json', 'X-Chevoink-Image-Result': 'ready' } })
}
it('recovers the same paid workshop operation after original response headers were lost', async () => {
  officialCover()
  m.dispatch.mockRejectedValueOnce(new TypeError('transport interrupted before headers'))
  m.gatewayFetch.mockImplementation(async () => recoveredResponse())
  const images = await executeImageOperation('owner', input)
  expect(images.images).toHaveLength(1)
  expect(await executeImageOperation('owner', input)).toEqual(images)
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce(); expect(m.intent).not.toHaveBeenCalled()
  const attemptId = m.dispatch.mock.calls[0][3]
  expect(m.gatewayFetch).toHaveBeenCalledExactlyOnceWith('https://yunshu.chevolink.com/v1/images/results/' + attemptId,
    expect.objectContaining({ method: 'GET', headers: { Authorization: 'Bearer never-persist-this-key', Accept: 'application/json' } }))
  expect(JSON.stringify([...m.logs.values()])).not.toContain('never-persist-this-key')
})
it('refunds the same recovered workshop operation when the URL-only original has expired', async () => {
  officialCover()
  const { DataAccessError } = await import('../../api/lib/prisma.js')
  m.dispatch.mockRejectedValueOnce(new TypeError('original response interrupted'))
  m.gatewayFetch.mockImplementation(async () => recoveredResponse())
  m.recover.mockRejectedValue(new DataAccessError(404, 'COVER_STORAGE_SOURCE_MISSING', 'expired source'))
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'COVER_STORAGE_SOURCE_MISSING' })
  expect(m.operation?.state).toBe('failed')
  expect(m.intent).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'owner', expect.any(String), { outcome: 'source_missing', deliveredImages: 0 })
  expect([...m.rows.values()].filter(row => row.kind === 'refund')).toHaveLength(1)
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'COVER_STORAGE_SOURCE_MISSING' })
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce(); expect(m.gatewayFetch).toHaveBeenCalledOnce(); expect(m.intent).toHaveBeenCalledOnce()
})

it('uses the recovered original inline bytes rather than an expired provider URL without a new generation or debit', async () => {
  officialCover()
  const sharp = (await import('sharp')).default
  const bytes = await sharp({ create: { width: 1086, height: 1448, channels: 3, background: '#334455' } }).png().toBuffer()
  const url = 'https://result.invalid/expired-image.png'
  const exact = 'data:image/png;base64,' + bytes.toString('base64')
  m.dispatch.mockRejectedValueOnce(new TypeError('original response interrupted'))
  m.gatewayFetch.mockImplementation(async () => new Response(JSON.stringify({ data: [{ url, b64_json: bytes.toString('base64') }] }),
    { status: 200, headers: { 'content-type': 'application/json', 'X-Chevoink-Image-Result': 'ready' } }))
  const result = await executeImageOperation('owner', input)
  expect(result.images).toHaveLength(1)
  expect(result.images[0].imageUrl).toMatch(/^\/api\/uploads\/novel-covers\//)
  expect(m.assets).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ imageUrls: [exact] }), expect.anything())
  expect(await executeImageOperation('owner', input)).toEqual(result)
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce(); expect(m.gatewayFetch).toHaveBeenCalledOnce(); expect(m.intent).not.toHaveBeenCalled()
})

it('keeps pending workshop retrieval unpaid anew across recovery and persists the exact original attempt', async () => {
  officialCover()
  m.dispatch.mockRejectedValueOnce(new TypeError('body lost'))
  m.gatewayFetch.mockImplementationOnce(async () => new Response(null, { status: 202 }))
    .mockImplementationOnce(async () => new Response(null, { status: 202 }))
    .mockImplementation(async () => recoveredResponse())
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_RESULT_UNKNOWN' })
  expect(m.operation?.state).toBe('unknown'); expect(m.intent).not.toHaveBeenCalled()
  const images = await executeImageOperation('owner', input)
  expect(images.images).toHaveLength(1)
  expect(m.debit).toHaveBeenCalledOnce(); expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.intent).not.toHaveBeenCalled()
  expect(new Set(m.gatewayFetch.mock.calls.map(call => call[0])).size).toBe(1)
})
it.each(['old-api', 'key-rotation'] as const)('ends the original workshop operation without automatically buying a replacement after %s', async scenario => {
  officialCover()
  m.dispatch.mockRejectedValueOnce(new TypeError('original lost'))
  if (scenario === 'old-api') {
    m.gatewayFetch.mockImplementation(async () => new Response(null, { status: 404 }))
    await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_GENERATION_FAILED' })
  } else {
    m.gatewayFetch.mockImplementation(async () => new Response(null, { status: 503 }))
    await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_RESULT_UNKNOWN' })
    m.runtime.apiKey = 'different-key'; m.gatewayFetch.mockClear()
    await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_GENERATION_FAILED' })
    expect(m.gatewayFetch).not.toHaveBeenCalled()
  }
  expect(m.debit).toHaveBeenCalledOnce(); expect(m.dispatch).toHaveBeenCalledOnce()
  expect([...m.rows.values()].filter(row => row.kind === 'refund')).toHaveLength(1)
  await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_GENERATION_FAILED' })
  expect(m.dispatch).toHaveBeenCalledOnce()
})

it('retains an opt-in paused workshop charge and recovers the exact original image on the next author request', async () => {
  officialCover()
  const controller = new AbortController()
  m.dispatch.mockImplementationOnce(async () => {
    controller.abort(new Error('author paused'))
    throw new Error('author paused')
  })
  await expect(executeImageOperation('owner', input, controller.signal)).rejects.toThrow('author paused')
  expect(m.operation?.state).toBe('unknown'); expect(m.intent).not.toHaveBeenCalled(); expect(m.gatewayFetch).not.toHaveBeenCalled()
  m.gatewayFetch.mockImplementation(async () => recoveredResponse())
  expect((await executeImageOperation('owner', input)).images).toHaveLength(1)
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce(); expect(m.intent).not.toHaveBeenCalled()
})
it.each(['sealed', 'closed'] as const)('maintenance only %s a due paused workshop request; no auto creation, refund twice, or repeated scan', async outcome => {
  officialCover()
  const controller = new AbortController()
  m.dispatch.mockImplementationOnce(async () => {
    controller.abort(new Error('author paused'))
    throw new Error('author paused')
  })
  await expect(executeImageOperation('owner', input, controller.signal)).rejects.toThrow('author paused')
  const log = [...m.logs.values()][0], snapshot = copy(log.billingSnapshot)
  const future = new Date((log.billingRetryAt as Date).getTime() + 1000)
  m.gatewayFetch.mockImplementation(async () => outcome === 'sealed' ? recoveredResponse() : new Response(null, { status: 404 }))
  expect(await reconcileYunshuImageResults(future)).toEqual([outcome])
  expect(await reconcileYunshuImageResults(future)).toEqual([])
  expect(log.billingSnapshot).toEqual(snapshot); expect(log.billingRetryAt).toBeNull()
  expect(m.dispatch).toHaveBeenCalledOnce(); expect(m.assets).not.toHaveBeenCalled(); expect(m.debit).toHaveBeenCalledOnce()
  expect(m.gatewayFetch).toHaveBeenCalledOnce()
  if (outcome === 'sealed') {
    expect(m.intent).not.toHaveBeenCalled()
    expect((await executeImageOperation('owner', input)).images).toHaveLength(1)
    expect(m.gatewayFetch).toHaveBeenCalledOnce(); expect(m.debit).toHaveBeenCalledOnce()
  } else {
    expect(m.intent).toHaveBeenCalledOnce()
    await expect(executeImageOperation('owner', input)).rejects.toMatchObject({ code: 'IMAGE_GENERATION_FAILED' })
    expect(m.dispatch).toHaveBeenCalledOnce()
  }
})
it('binds fallback edit attempt to its actual official edit endpoint, not the first failed route', async () => {
  const draft = { ...input, referenceImageUrl: '/fixture/ref.png' }
  const fallbackRoute = { ...route, modelName: 'gpt-image-fixture', baseUrl: officialEndpoint }
  m.runtime.fallbackRuntimes = [{ apiKey: 'never-persist-this-key', route: fallbackRoute }]
  m.readReference.mockResolvedValue({ buffer: Buffer.from('fixture'), mime: 'image/png' })
  m.reference.mockImplementation(async runtime => runtime.route.modelName === fallbackRoute.modelName
    ? { ...draft, edit: { url: 'https://yunshu.chevolink.com/v1/images/edits', images: [] } } : draft)
  m.dispatch.mockResolvedValueOnce({ status: 503, body: '{"error":{}}' })
  expect((await executeImageOperation('owner', draft)).images).toHaveLength(1)
  const logs = [...m.logs.values()]
  expect(logs[0].billingSnapshot).not.toHaveProperty('yunshuImageRecovery')
  expect(logs[1].billingSnapshot).toMatchObject({ yunshuImageRecovery: {
    endpoint: 'https://yunshu.chevolink.com/v1/images/edits', attemptId: m.dispatch.mock.calls[1][3],
  } })
  expect(m.debit).toHaveBeenCalledOnce(); expect(m.dispatch).toHaveBeenCalledTimes(2)
})

// Same mocked transport, credit journal and operation lock as the existing
// workshop fixtures. No actual image provider or upload directory is used.
function illustrationFixture() {
  const ticket = { dismissed: false, idle: false, failStore: false }
  const raw = m.tx.$queryRaw as (query: TemplateStringsArray) => Promise<unknown>
  m.tx.$queryRaw = async (query: TemplateStringsArray) => {
    const sql = query.join('')
    if (sql.includes('AS active FROM ink_assistant_drawings')) return [{ active: !ticket.dismissed }]
    if (sql.includes('FROM ink_assistant_drawings')) return [ticket]
    if (sql.includes('UPDATE ink_assistant_drawings')) {
      if (ticket.failStore) throw Error('fixture storage paused')
      return [{ created: new Date(0) }]
    }
    return raw(query)
  }
  m.tx.$executeRaw = async () => { ticket.dismissed = true; return 1 }
  const draft = { ...input, prompt: '水墨小舟，不题字', operationId: 'ink-art:2916fdc0-add5-4194-839e-fd74ae72c6c9', novelId: null }
  const run = (mode: 'http' | 'recovery' = 'http') => executeImageOperation('owner', draft, undefined, mode, undefined, undefined, 'illustration')
  const image = (bytes: string) => ({ status: 200, body: JSON.stringify({ data: [{ b64_json: bytes }] }) })
  const good = image('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
  const close = async () => (await import('../../api/lib/image-operation.js')).closeIdleIllustration('owner', draft.operationId)
  return { ticket, draft, run, image, good, close }
}

it('retains private illustrations through a storage interruption without a second charge or a public cover', async () => {
  const { ticket, draft, run, good, close } = illustrationFixture()
  ticket.failStore = true
  m.dispatch.mockResolvedValueOnce(good)
  await expect(run()).rejects.toThrow('fixture storage paused')
  expect(m.operation?.state).toBe('assets_saved')
  ticket.idle = true
  expect(await close()).toBe(false)
  ticket.failStore = false
  const recovered = await run('recovery')
  expect(recovered.images[0].imageUrl).toMatch(/^\/api\/ink-assistant\/pictures\//u)
  expect(await run()).toEqual(recovered)
  expect(m.dispatch.mock.calls[0][1].prompt).toBe(draft.prompt)
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
  expect(m.intent).not.toHaveBeenCalled()
  expect(m.assets).not.toHaveBeenCalled()
  expect(m.recover).not.toHaveBeenCalled()
})

it('ends an unusable illustration with original zero-delivery evidence and no retry', async () => {
  const { run, image } = illustrationFixture()
  m.dispatch.mockResolvedValueOnce(image('iVBORw0KGgoAAAANSUhEUg=='))
  await expect(run()).rejects.toThrow()
  await expect(run('recovery')).rejects.toThrow()
  expect(m.operation?.state).toBe('failed')
  expect(m.intent).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'owner', expect.any(String), { outcome: 'source_missing', deliveredImages: 0 })
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
  expect(m.assets).not.toHaveBeenCalled()
})

it('a reset between an explicit rejection and the fallback settles only the original image debit', async () => {
  const { ticket, run, close } = illustrationFixture()
  m.runtime = { ...m.runtime, fallbackRuntimes: [{ apiKey: 'backup', route: { ...route, routeId: '22222222-2222-4222-8222-222222222222' } }] }
  m.dispatch.mockImplementationOnce(async () => {
    ticket.dismissed = true
    return { status: 503, body: '{}' }
  })
  await expect(run()).rejects.toMatchObject({ code: 'INK_DRAWING_CLOSED' })
  expect(await close()).toBe(true)
  expect(await close()).toBe(false)
  expect(m.operation?.state).toBe('failed')
  expect(m.intent).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'owner', expect.any(String), { outcome: 'rejected', deliveredImages: 0 })
  expect(m.dispatch).toHaveBeenCalledOnce()
  expect(m.debit).toHaveBeenCalledOnce()
})

it('closes a stale drawing without an operation row and revokes a delayed first POST', async () => {
  const { ticket, run, close } = illustrationFixture()
  expect(await close()).toBe(false)
  ticket.idle = true
  expect(await close()).toBe(true)
  await expect(run()).rejects.toMatchObject({ code: 'INK_DRAWING_CLOSED' })
  expect(m.dispatch).not.toHaveBeenCalled()
  expect(m.debit).not.toHaveBeenCalled()
})
