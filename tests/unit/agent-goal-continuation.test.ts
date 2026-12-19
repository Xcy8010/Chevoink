import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ execution: vi.fn(), run: vi.fn(), inspect: vi.fn(), revision: vi.fn(), binding: vi.fn() }))
vi.mock('../../api/lib/prisma.js', () => ({
  prisma: { agentRun: { findFirst: mocks.run }, agentGoalRevision: { findUniqueOrThrow: mocks.revision },
    agentGoalExecution: { findUniqueOrThrow: mocks.binding }, $transaction: (fn: (tx: object) => unknown) => fn({}) },
}))
vi.mock('../../api/lib/agent/goal-fence.js', () => ({ readGoalExecution: mocks.execution }))
vi.mock('../../api/lib/agent/runtime-child.js', () => ({ MAIN_RUN_FILTER: { incomingChildGrant: null } }))
vi.mock('../../api/lib/agent/goal-evidence.js', () => ({ inspectGoalEvidence: mocks.inspect }))
import { buildGoalContextMessages } from '../../api/lib/agent/goal-runtime.js'

const current = { sessionId: 's', novelId: 'n', createdAt: new Date(10000), startRequest: {} }
const goal = { userId: 'u', novelId: 'n', sessionId: 's', currentRevision: 2, status: 'cancelled' }
const previous = { goalExecution: { trigger: 'author', goal, goalRevision: 2 } }

beforeEach(() => vi.resetAllMocks())

it('uses only the last same-session scope on a new continue without reviving the cancelled execution', async () => {
  mocks.run.mockResolvedValueOnce(current).mockResolvedValueOnce(previous)
  const chapters = Array.from({ length: 5 }, (_, i) => ({ id: 'id' + i, orderIndex: i + 6 }))
  mocks.inspect.mockResolvedValue({ objective: '写后五章', facts: { chapters }, requirements: { targets: chapters, requiredChapterCount: 5 } })
  const messages = await buildGoalContextMessages('u', 'new', '继续')
  expect(mocks.run.mock.calls[1][0].where).toMatchObject({ userId: 'u', sessionId: 's', novelId: 'n', createdAt: { lt: current.createdAt } })
  expect(mocks.inspect).toHaveBeenCalledWith({}, goal)
  expect(messages[0].content).toContain('不能再开新章')
  expect(messages[0].content).toContain('"orderIndex":10')
  expect(messages[0].content).not.toContain('"orderIndex":11')
})

it('leaves explicit new tasks, unrelated prompts and other goal revisions alone', async () => {
  expect(await buildGoalContextMessages('u', 'new', '继续写第十一章')).toEqual([])
  expect(mocks.run).not.toHaveBeenCalled()
  mocks.run.mockResolvedValueOnce({ ...current, startRequest: { newTask: true } })
  expect(await buildGoalContextMessages('u', 'new', '继续')).toEqual([])
  mocks.run.mockResolvedValueOnce(current).mockResolvedValueOnce({ goalExecution: { ...previous.goalExecution, goalRevision: 1 } })
  expect(await buildGoalContextMessages('u', 'new', '继续')).toEqual([])
  expect(mocks.inspect).not.toHaveBeenCalled()
})

it('allows an ordinary reply without forcing either a goal read or a report round', async () => {
  mocks.execution.mockResolvedValue({ goalId: 'g', revision: 2 })
  mocks.binding.mockResolvedValue({ trigger: 'author' })
  mocks.revision.mockResolvedValue({ objective: '你好' })
  const messages = await buildGoalContextMessages('u', 'new', '你好')
  expect(messages[0].content).toContain('简单问答直接回答')
  expect(messages[0].content).not.toContain('goal_report')
  expect(mocks.run).not.toHaveBeenCalled()
})
