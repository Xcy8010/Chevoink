// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSkillListItem } from '../../shared/contracts'
import SkillManagerDialog from '../../src/features/studio/components/SkillManagerDialog'

const { getDetail, update, success } = vi.hoisted(() => ({
  getDetail: vi.fn(), update: vi.fn(), success: vi.fn(),
}))
vi.mock('../../src/features/studio/api', () => ({
  getNovelSkillDetailApi: getDetail, updateNovelSkill: update,
}))
vi.mock('@/components/ui/toast-context', () => ({ useToast: () => ({ success }) }))

const skill: AgentSkillListItem = {
  id: 'mine', name: '悬疑伏笔', description: '写伏笔', source: 'user', license: 'Private-File',
  status: 'active', activeVersion: '1.0.1', defaultVersion: '1.0.2', enabled: true,
  phases: ['draft'], triggerLabels: [], negativeTriggerLabels: [], tokenBudget: 300,
  priority: 10, lastUsedAt: null, usageCount: 0, canEdit: true, latestAudit: null,
  versions: [2, 1, 0].map(i => ({
    version: '1.0.' + i, createdAt: '2026-12-21T03:50:0' + i + '.000Z', status: 'active', contentHash: String(i),
  })),
}
const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute('open') } })
  getDetail.mockImplementation(async (_novel, _skill, version) => ({
    item: skill, version, manifest: { phases: ['draft'] }, instructions: { draft: '## 写作要求\n规则 ' + version },
  }))
  update.mockResolvedValue({ items: [] })
})
afterEach(() => {
  cleanup()
  if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

function open(item = skill) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const close = vi.fn()
  render(<QueryClientProvider client={client}>
    <SkillManagerDialog novelId="book" skill={item} onClose={close} onPayload={vi.fn()} />
  </QueryClientProvider>)
  return close
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

it('previews a previous save without changing the active version, even when the latest save is not current', async () => {
  open()
  await screen.findByText('规则 1.0.1')
  expect(screen.queryByRole('time')).toBeNull()
  click('版本历史')
  const times = screen.getAllByRole('time')
  expect(new Set(times.map(t => t.textContent)).size).toBe(3)
  expect(times[1].closest('button')?.getAttribute('aria-current')).toBe('true')
  fireEvent.click(times[2])
  await screen.findByText('规则 1.0.0')
  click('返回列表')
  fireEvent.click(screen.getAllByRole('time')[1])
  expect(screen.queryByText('恢复此版本')).toBeNull()
  click('返回')
  click('返回')
  await screen.findByText('规则 1.0.1')
  expect(update).not.toHaveBeenCalled()
})

it('restores only the explicitly selected version and only on command', async () => {
  const close = open()
  await screen.findByText('规则 1.0.1')
  click('版本历史')
  fireEvent.click(screen.getAllByRole('time')[2])
  await screen.findByText('规则 1.0.0')
  expect(update).not.toHaveBeenCalled()
  click('恢复此版本')
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  expect(update).toHaveBeenCalledExactlyOnceWith('book', 'mine', { lockedVersion: '1.0.0', enabled: true })
})

it('does not offer empty history for a skill with a single version', async () => {
  open({ ...skill, versions: [skill.versions[1]] })
  await screen.findByText('规则 1.0.1')
  expect(screen.queryByText('版本历史')).toBeNull()
})

it('shows the long outline template and example directly for a built-in skill', () => {
  open({ ...skill, source: 'builtin', id: 'cn-long-outline.v3', name: '中文网文长篇规划', canEdit: false })
  for (const name of ['适用场景', '写作步骤', '示例', '自检']) expect(screen.getByRole('heading', { name })).toBeTruthy()
  expect(screen.getAllByRole('listitem')).toHaveLength(3)
  expect(screen.getByText(/阿青终于找到失踪的父亲/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /编辑|版本历史/ })).toBeNull()
  expect(getDetail).not.toHaveBeenCalled()
})
