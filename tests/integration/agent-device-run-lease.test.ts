import request from 'supertest'
import { nextDeviceEffect, type DeviceEffectCursor } from '../../shared/contracts/agent-device-effect.js'
import { composeDeviceChapter } from '../../shared/contracts/agent-device-chapter.js'
import { buildSessionTokens } from '../../api/lib/auth-session.js'
import { chapterReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { chapterBridgeCommitTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { env } from '../../api/config/env.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { readDeviceEffectCursor } from '../../api/lib/agent/runtime-device-effects.js'
import { initializeExecutionState as initializeWithModel, saveExecutionState as saveWithModel } from '../support/native-tool-test-state.js'
import { chapterAppendTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { toOpenAIParameters } from '../../api/lib/agent/tool-schema.js'
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { revokeDevice } from '../../api/lib/device-session.js'
import { acquireDeviceRunLease, readDeviceRunLease, releaseRunLease, renewRunLease,
  withManuscriptRunLease, withRunLease } from '../../api/lib/agent/runtime-lease.js'
import { beginDurableChat } from '../../api/lib/agent/runtime-provider.js'
import { recoverDurableLoopRuns } from '../../api/lib/agent/run-service.js'
import { finalizeDurableTask, pauseDurableTask, pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { initializeExecutionState, loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { markProviderDispatched } from '../../api/lib/agent/runtime-operations.js'
import { DataAccessError, prisma } from '../../api/lib/prisma.js'
import * as reducer from '../../api/lib/agent/runtime-reducer.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

async function deviceFor(userId: string) {
  const { tokenVersion } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { tokenVersion: true } })
  const deviceId = 'fg1-' + randomUUID()
  await prisma.accountDeviceSession.create({ data: { id: deviceId, userId, tokenVersion, deviceName: 'Isolated device fixture',
    expiresAt: new Date(Date.now() + 3600000) } })
  return { userId, deviceId, tokenVersion }
}

function setDevicePlacement(rootId: string) {
  return prisma.agentTaskRoot.update({ where: { id: rootId }, data: { executionLocation: 'device', placementProtocolVersion: 1 } })
}

async function expireRunLease(runId: string) {
  // Simulate an elapsed heartbeat deterministically against the real database.
  await prisma.agentRunLease.update({ where: { runId }, data: { expiresAt: new Date(0) } })
}

describe.runIf(available)('device execution leases (real isolated PG)', () => {
  it.each(['device', 'cloud'] as const)('recovers an unavailable bridge on the original production %s task only when enabled', async placement => {
    const { default: app } = await import('../../api/app.js')
    await fixture(async f => {
      const identity = placement === 'device' ? await deviceFor(f.userId) : null
      if (identity) await setDevicePlacement(f.rootId)
      const lease = identity ? await acquireDeviceRunLease(identity, { runId: f.runId, claimId: randomUUID() }) : await claim(f)
      const tools = [chapterBridgeCommitTool, chapterReadTool]
      await initializeWithModel(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
        creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'low', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: toOpenAIParameters(tool.parameters) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })),
        protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        successfulToolSignatures: [], messages: [{ role: 'user', content: '核对本章' },
          { role: 'assistant', content: null, toolCalls: [
            { id: 'no-bridge', name: 'chapter_bridge_commit', arguments: '{}' },
            { id: 'read-saved', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) },
          ] }] } })
      const original = await loadExecutionState(f.userId, f.runId)
      const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId }, select: { revision: true, content: true } })
      const attempts = await prisma.agentProviderAttempt.count({ where: { runId: f.runId } })
      expect(f.spec.scope.agentReviewReadback).toBeUndefined()
      const appEnv = env.appEnv
      try {
        env.appEnv = 'production'
        if (identity) {
          const token = buildSessionTokens(identity.userId, identity.tokenVersion, identity.deviceId).accessToken
          const advance = (sequence: number, before: DeviceEffectCursor) => request(app).post(`/api/agent/device-runs/${f.runId}/lease`)
            .set('Authorization', 'Bearer ' + token).set('X-Chevoink-Device', identity.deviceId)
            .send({ action: 'advance', claimId: lease.claimId, epoch: lease.epoch.toString(), sequence,
              cursor: { revision: before.revision, snapshotHash: before.snapshotHash }, intent: nextDeviceEffect(before.turn) })
          const raw = await readDeviceEffectCursor(lease)
          const deferred = await advance(1, raw)
          expect(deferred.body).toMatchObject({ success: true, data: { state: 'progress', cursor: { revision: raw.revision + 1 } } })
          const continued = await advance(2, deferred.body.data.cursor)
          expect(continued.body).toMatchObject({ success: true, data: { state: 'progress' } })
          expect(await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } }))
            .toMatchObject({ epoch: lease.epoch, deviceEffectSequence: 2, lastDeviceEffectState: 'progress' })
          expect(await prisma.agentExecutionOutbox.findMany({ where: { taskRootId: f.rootId, type: 'review.proposal.deferred' } }))
            .toEqual([expect.objectContaining({ runId: f.runId, payload: expect.objectContaining({ callId: 'no-bridge', toolName: 'chapter_bridge_commit' }) })])
        } else {
          await expect(executeDurableToolStep(lease, new AbortController().signal, 'no-bridge'))
            .rejects.toMatchObject({ code: 'COMPILATION_NOT_FOUND' })
          expect((await loadExecutionState(f.userId, f.runId)).frame).toMatchObject({ revision: original.frame.revision, snapshotHash: original.frame.snapshotHash })
          expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'review.proposal.deferred' } })).toBe(0)
        }
      } finally { env.appEnv = appEnv }
      const current = await loadExecutionState(f.userId, f.runId)
      expect(current.originalSpec).toEqual(original.originalSpec)
      expect(current.originalRequest).toEqual(original.originalRequest)
      expect(current.configuration).toEqual(original.configuration)
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'chapter_bridge_commit' } })).toBe(0)
      expect(await prisma.agentProviderAttempt.count({ where: { runId: f.runId } })).toBe(attempts)
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId }, select: { revision: true, content: true } })).toEqual(chapter)
    })
  }, 25_000)

  it('rejects the wrong placement and prevents an authenticated device from claiming another author’s run', async () => {
    await fixture(async f => {
      const identity = await deviceFor(f.userId)
      const request = { runId: f.runId, claimId: randomUUID() }
      await expect(acquireDeviceRunLease(identity, request)).rejects.toMatchObject({ code: 'RUNTIME_EXECUTION_LOCATION_MISMATCH' })
      await setDevicePlacement(f.rootId)
      await expect(claim(f)).rejects.toMatchObject({ code: 'RUNTIME_EXECUTION_LOCATION_MISMATCH' })
      await expect(acquireDeviceRunLease({ ...identity, userId: 'different-account' }, request))
        .rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
      await expect(acquireDeviceRunLease({ ...identity, deviceId: randomUUID() }, request))
        .rejects.toMatchObject({ code: 'RUNTIME_DEVICE_SESSION_LOST' })
      expect(await prisma.agentRunLease.findUnique({ where: { runId: f.runId } })).toBeNull()
      const lease = await acquireDeviceRunLease(identity, request)
      await expect(withRunLease({ ...lease, device: undefined }, async () => true))
        .rejects.toMatchObject({ code: 'RUNTIME_EXECUTION_LOCATION_MISMATCH' })
    })
  })

  it('keeps an owned device run discoverable outside rollout while another device holds the lease', async () => {

    const { default: app } = await import('../../api/app.js')
    await fixture(async f => {
      await setDevicePlacement(f.rootId)
      const owner = await deviceFor(f.userId)
      const observer = await deviceFor(f.userId)
      const lease = await acquireDeviceRunLease(owner, { runId: f.runId, claimId: randomUUID() })
      const discover = (identity: Awaited<ReturnType<typeof deviceFor>>) =>
        request(app).get('/api/agent/device-runs?resume=1')
          .set('Authorization', 'Bearer ' + buildSessionTokens(identity.userId, identity.tokenVersion, identity.deviceId).accessToken)
          .set('X-Chevoink-Device', identity.deviceId)
      const held = await discover(observer)
      expect(held.body).toMatchObject({ success: true, data: { alreadyAdmitted: true, runs: [] } })
      await fixture(async other => {
        const unrelated = await discover(await deviceFor(other.userId))
        expect(unrelated.body).toMatchObject({ success: true, data: { alreadyAdmitted: false, runs: [] } })
      })
      await expect(releaseRunLease(lease)).resolves.toBe(true)
      const free = await discover(observer)
      expect(free.body).toMatchObject({ success: true, data: { alreadyAdmitted: true, runs: [f.runId] } })
      await pauseDurableTask(f.userId, f.runId)
      const stopped = await discover(observer)
      expect(stopped.body).toMatchObject({ success: true, data: { alreadyAdmitted: false, runs: [] } })
    })
  }, 25_000)

  it('elects one of two competing devices, fences the old writer, and permits a clean handoff', async () => {
    await fixture(async f => {
      await setDevicePlacement(f.rootId)
      const first = await deviceFor(f.userId)
      const b = await deviceFor(f.userId)
      const c = await deviceFor(f.userId)
      const old = await acquireDeviceRunLease(first, { runId: f.runId, claimId: randomUUID() })
      await expect(acquireDeviceRunLease(b, { runId: f.runId, claimId: randomUUID() }))
        .rejects.toMatchObject({ code: 'RUNTIME_LEASE_BUSY' })
      await expect(renewRunLease(old)).resolves.toBeUndefined()
      await expireRunLease(f.runId)
      const attempts = await Promise.allSettled([b, c].map(identity =>
        acquireDeviceRunLease(identity, { runId: f.runId, claimId: randomUUID() })))
      const winner = attempts.find(result => result.status === 'fulfilled')
      expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(attempts.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'RUNTIME_LEASE_BUSY' } })
      if (!winner) throw new Error('No device acquired the expired lease')
      const current = winner.value
      const currentDevice = current.device?.deviceId === b.deviceId ? b : c
      expect(current.epoch).toBeGreaterThan(old.epoch)
      await expect(readDeviceRunLease(currentDevice, current)).resolves.toEqual(current)
      await expect(readDeviceRunLease(first, current)).rejects.toMatchObject({ code: 'RUNTIME_LEASE_LOST' })
      await expect(readDeviceRunLease(first, old)).rejects.toMatchObject({ code: 'RUNTIME_LEASE_LOST' })
      await expect(renewRunLease(old)).rejects.toMatchObject({ code: 'RUNTIME_LEASE_LOST' })
      await expect(releaseRunLease(old)).resolves.toBe(false)
      const write = vi.fn()
      await expect(withManuscriptRunLease(old, async tx => {
        write()
        await tx.chapter.update({ where: { id: f.chapterId }, data: { content: 'Stale', revision: { increment: 1 } } })
      })).rejects.toMatchObject({ code: 'RUNTIME_LEASE_LOST' })
      expect(write).not.toHaveBeenCalled()
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '原文' })
      await expect(releaseRunLease(current)).resolves.toBe(true)
      const next = await acquireDeviceRunLease(first, { runId: f.runId, claimId: randomUUID() })
      expect(next.epoch).toBeGreaterThan(current.epoch)
    })
  })

  it('rejects saved device tokens after revocation without letting them release the current row', async () => {
    await fixture(async f => {
      await setDevicePlacement(f.rootId)
      const identity = await deviceFor(f.userId)
      const lease = await acquireDeviceRunLease(identity, { runId: f.runId, claimId: randomUUID() })
      const before = await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } })
      await expect(revokeDevice(f.userId, identity.tokenVersion, identity.deviceId)).resolves.toMatchObject({ count: 1 })
      await expect(readDeviceRunLease(identity, lease)).rejects.toMatchObject({ code: 'RUNTIME_DEVICE_SESSION_LOST' })
      await expect(renewRunLease(lease)).rejects.toMatchObject({ code: 'RUNTIME_DEVICE_SESSION_LOST' })
      const effect = vi.fn()
      await expect(withRunLease(lease, effect)).rejects.toMatchObject({ code: 'RUNTIME_DEVICE_SESSION_LOST' })
      expect(effect).not.toHaveBeenCalled()
      await expect(releaseRunLease(lease)).resolves.toBe(false)
      expect(await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } })).toEqual(before)
    })
  })

  it('blocks terminal and attention transitions after device logout and retains the author stop control', async () => {
    const prompt = '请回答当前状态，不改动作品。'
    await fixture(async f => {
      await setDevicePlacement(f.rootId)
      const identity = await deviceFor(f.userId)
      const lease = await acquireDeviceRunLease(identity, { runId: f.runId, claimId: randomUUID() })
      const { frame } = await initializeExecutionState(lease, {
        configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
          model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
          tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: '当前状态已确认，可以继续。' }], successfulToolSignatures: [] },
      })
      const cursor = { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }
      await expect(revokeDevice(f.userId, identity.tokenVersion, identity.deviceId)).resolves.toMatchObject({ count: 1 })
      await expect(finalizeDurableTask(lease, cursor)).rejects.toMatchObject({ code: 'RUNTIME_DEVICE_SESSION_LOST' })
      await expect(pauseDurableTaskForAttention(lease, cursor)).rejects.toMatchObject({ code: 'RUNTIME_DEVICE_SESSION_LOST' })
      expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({ status: 'queued' })
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: { in: ['execution.completion.decided', 'run.paused'] } } })).toBe(0)
      await expect(pauseDurableTask(f.userId, f.runId)).resolves.toEqual({ stopped: true, runIds: [f.runId] })
      expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({ status: 'paused' })
    }, undefined, prompt)
  })

  it.each(['clean', 'author edit', 'revoke before read', 'revoke after read', 'receipt lost before checkpoint'])('hands off a prepared chapter append with %s', async scenario => {
    const conflict = scenario === 'author edit'
    const revoked = scenario.startsWith('revoke')
    const prompt = '请补写当前章节的结尾。'
    await fixture(async f => {
      await setDevicePlacement(f.rootId)
      await prisma.user.update({ where: { id: f.userId }, data: {
        email: randomUUID() + '@synthetic.invalid', emailVerifiedAt: new Date(), phoneVerifiedAt: new Date(), accountSetupFinishedAt: new Date(),
      } })
      const [a, b] = await Promise.all([deviceFor(f.userId), deviceFor(f.userId)])
      const setup = await acquireDeviceRunLease(a, { runId: f.runId, claimId: randomUUID() })
      const content = '灯亮了。她终于找到回家的路。'
      await initializeWithModel(setup, {
        configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
          model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
          tools: [chapterReadTool, chapterAppendTool].map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description,
            parameters: toOpenAIParameters(tool.parameters) } })),
          toolAuthority: [chapterReadTool, chapterAppendTool].map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })),
          protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null,
            toolCalls: [{ id: 'read', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) }] }], successfulToolSignatures: [] },
      })
      await expect(releaseRunLease(setup)).resolves.toBe(true)
      const { default: app } = await import('../../api/app.js')
      const api = '/api/agent/device-runs/' + f.runId
      const post = (device: typeof a, suffix: string, data: unknown) => request(app).post(api + suffix)
        .set('Authorization', 'Bearer ' + buildSessionTokens(f.userId, device.tokenVersion, device.deviceId).accessToken)
        .set('X-Chevoink-Device', device.deviceId).send(data)
      async function claimDevice(device: typeof a, claimId = randomUUID()) {
        const response = await post(device, '/claim', { claimId })
        expect(response.body).toMatchObject({ success: true })
        return { claimId, epoch: response.body.data.epoch as string, cursor: response.body.data.cursor as DeviceEffectCursor }
      }
      function command(grant: Awaited<ReturnType<typeof claimDevice>>, sequence = 1) {
        const { claimId, epoch, cursor: { revision, snapshotHash, turn } } = grant
        return { claimId, epoch, action: 'advance', sequence, cursor: { revision, snapshotHash }, intent: nextDeviceEffect(turn) }
      }
      const first = await claimDevice(a)
      const readBaseline = await post(a, '/lease', command(first))
      expect(readBaseline.body, JSON.stringify(readBaseline.body.error)).toMatchObject({ success: true })
      const lease = await readDeviceRunLease(a, { runId: f.runId, claimId: first.claimId, epoch: BigInt(first.epoch) })
      const { frame } = await loadExecutionState(f.userId, f.runId)
      await saveWithModel(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
        snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: null,
          toolCalls: [{ id: 'append', name: 'chapter_append', arguments: JSON.stringify({ chapterId: f.chapterId, content }) }] }] } })
      const refreshed = await claimDevice(a, first.claimId)
      const prepared = await post(a, '/lease', command(refreshed, 2))
      expect(prepared.body, JSON.stringify(prepared.body.error)).toMatchObject({ success: true, data: { state: 'progress', cursor: { turn: { chapterWork: true } } } })
      const operationId = prepared.body.data.cursor.turn.pendingOperationId as string
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '原文', revision: 1 })
      await expireRunLease(f.runId)
      const second = await claimDevice(b)
      expect(second.cursor.turn).toMatchObject({ pendingOperationId: operationId, chapterWork: true })
      const read = { action: 'read-chapter', operationId }
      const oldRead = await post(a, '/lease', { ...read, claimId: first.claimId, epoch: first.epoch })
      expect(oldRead.body.error?.code).toBe('RUNTIME_LEASE_LOST')
      const denyWrite = () => prisma.agentSession.update({ where: { id: f.sessionId }, data: { toolPolicy: { contentWrite: 'deny' } } })
      if (scenario === 'revoke before read') await denyWrite()
      const work = await post(b, '/lease', { ...read, claimId: second.claimId, epoch: second.epoch })
      expect(work.body, JSON.stringify(work.body.error)).toMatchObject({ success: true, data: { effect: 'append', before: scenario === 'revoke before read' ? null : '原文', operationId } })
      const chapter = composeDeviceChapter(work.body.data)
      if (scenario === 'revoke after read') await denyWrite()
      if (conflict) await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者新改', revision: { increment: 1 } } })
      let sequence = 1
      if (scenario === 'clean') {
        const forged = await post(b, '/lease', { ...command(second), chapter: { ...chapter, after: '伪造正文' } })
        expect(forged.body.error?.code).toBe('RUNTIME_STATE_CONFLICT')
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '原文', revision: 1 })
        sequence++
      }
      const submission = { ...command(second, sequence), chapter, streamReceipt: true }
      const lostReceipt = scenario === 'receipt lost before checkpoint'
      if (lostReceipt) vi.spyOn(reducer, 'reduceExecutionReceipt').mockRejectedValueOnce(new DataAccessError(503, 'FIXTURE_CONNECTION_LOST', 'Interrupted after commit'))
      const completed = await post(b, '/lease', submission)
      expect(completed.headers['x-accel-buffering']).toBe('no')
      expect(completed.text.startsWith(' ')).toBe(true)
      if (lostReceipt) {
        expect(completed.body.error?.code).toBe('FIXTURE_CONNECTION_LOST')
        const initialReceipt = await prisma.agentEffectReceipt.findUniqueOrThrow({ where: { operationId } })
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '原文\n\n' + content, revision: 2 })
        await expireRunLease(f.runId)
        const replacement = await claimDevice(a)
        expect(replacement.cursor.turn.pendingOperationId).toBe(operationId)
        expect(replacement.cursor.turn.chapterWork).toBeUndefined()
        const reconciled = await post(a, '/lease', command(replacement))
        expect(reconciled.body, JSON.stringify(reconciled.body.error)).toMatchObject({ success: true, data: { state: 'progress' } })
        expect(await prisma.agentEffectReceipt.findUniqueOrThrow({ where: { operationId } })).toEqual(initialReceipt)
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '原文\n\n' + content, revision: 2 })
        return
      }
      expect(completed.body, JSON.stringify(completed.body.error)).toMatchObject({ success: true, data: { state: revoked ? 'stopped' : 'progress' } })
      if (revoked) {
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '原文', revision: 1 })
        expect(await prisma.agentOperation.findUniqueOrThrow({ where: { id: operationId } })).toMatchObject({ status: 'prepared' })
        expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({ status: 'paused' })
        const retry = await post(b, '/claim', { claimId: randomUUID() })
        expect(retry.body.error?.code).toBe('RUNTIME_NOT_ACTIVE')
        return
      }
      const replay = await post(b, '/lease', submission)
      expect(replay.body.data).toEqual(completed.body.data)
      const operation = await prisma.agentOperation.findUniqueOrThrow({ where: { id: operationId } })
      expect(operation.status).toBe(conflict ? 'failed' : 'succeeded')
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } }))
        .toMatchObject({ content: conflict ? '作者新改' : '原文\n\n' + content, revision: 2 })
      if (conflict) expect(operation.inputSnapshot).toMatchObject({ input: { args: { content } } })
    }, undefined, prompt)
  }, 25_000)

  it('pauses an expired device with an unconfirmed provider result without a second dispatch', async () => {
    await fixture(async f => {
      await setDevicePlacement(f.rootId)
      const identity = await deviceFor(f.userId)
      const lease = await acquireDeviceRunLease(identity, { runId: f.runId, claimId: randomUUID() })
      const { frame } = await initializeExecutionState(lease, {
        configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced',
          qualityMode: 'premium', model: { tier: 'custom', provider: 'fixture', modelName: 'isolated-model',
            customModelId: null, reasoningEffort: 'low', routeRevision: 'a'.repeat(64) }, tools: [], toolAuthority: [],
          protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          successfulToolSignatures: [], messages: [{ role: 'user', content: '修改本章' }] },
      })
      await prisma.agentRun.update({ where: { id: f.runId }, data: { status: 'running' } })
      const admit = vi.fn(async () => {})
      const price = { version: 'credits-v1-exact', modelTier: 'custom', multiplierBps: 0 } as const
      const dispatch = await beginDurableChat({ userId: f.userId, agentRunId: f.runId, action: 'workspaceAgent', provider: 'fixture',
        model: 'isolated-model', request: { prompt: '合成请求' }, price, admit,
        execution: { lease, operationKey: 'exec:0', attemptKey: '1', price,
          cursor: { expectedRevision: frame.revision, expectedHash: frame.snapshotHash } } })
      await dispatch.interrupted('stream_error', { content: '仅到一半', reasoning: '' })
      const pending = await loadExecutionState(f.userId, f.runId)
      const attempt = await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: dispatch.attemptId } })
      expect(attempt.status).toBe('unknown')
      await recoverDurableLoopRuns()
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).status).toBe('running')

      await expireRunLease(f.runId)
      await recoverDurableLoopRuns()
      await recoverDurableLoopRuns()
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).status).toBe('paused')
      expect((await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })).status).toBe('paused')
      expect((await loadExecutionState(f.userId, f.runId)).frame).toEqual(pending.frame)
      expect(await prisma.agentProviderAttempt.findMany({ where: { operationId: attempt.operationId } })).toEqual([attempt])
      expect(admit).toHaveBeenCalledTimes(1)
      expect(await prisma.agentRunEvent.findMany({ where: { runId: f.runId, type: 'run.paused' } })).toEqual([
        expect.objectContaining({ payload: expect.objectContaining({ reason: 'model_receipt_pending' }) }),
      ])
    })
  })

  it('blocks a second model dispatch after handoff while the original outcome is unconfirmed', async () => {
    await fixture(async f => {
      await setDevicePlacement(f.rootId)
      const first = await deviceFor(f.userId)
      const second = await deviceFor(f.userId)
      const lease = await acquireDeviceRunLease(first, { runId: f.runId, claimId: randomUUID() })
      const admit = vi.fn(async () => {})
      const price = { version: 'credits-v1-exact', modelTier: 'custom', multiplierBps: 0 } as const
      const request = { userId: f.userId, agentRunId: f.runId, action: 'workspaceAgent', provider: 'fixture',
        model: 'isolated-model', request: { prompt: '合成请求' }, price, admit }
      const execution = { lease, operationKey: 'device:model:1', attemptKey: '1', price }
      const original = await beginDurableChat({ ...request, execution })
      const saved = await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: original.attemptId } })
      expect(saved).toMatchObject({ status: 'dispatched', ownerEpoch: lease.epoch, result: null })
      await expireRunLease(f.runId)
      const replacement = await acquireDeviceRunLease(second, { runId: f.runId, claimId: randomUUID() })
      await expect(beginDurableChat({ ...request, execution: { ...execution, lease: replacement } }))
        .rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
      await expect(beginDurableChat({ ...request, execution: { ...execution, lease: replacement, attemptKey: '2' } }))
        .rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
      await expect(markProviderDispatched(replacement, saved.id)).resolves.toMatchObject({ dispatchGranted: false })
      expect(admit).toHaveBeenCalledOnce()
      expect(await prisma.agentProviderAttempt.findMany({ where: { operationId: saved.operationId } })).toEqual([saved])
      expect(await prisma.agentProviderUsageReceipt.count({ where: { attemptId: saved.id } })).toBe(0)
    })
  })
})
