// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentPermissionCard } from '../../src/features/studio/agent/components/AgentPermissionCard'

afterEach(cleanup)
const approval = { callId: 'style', title: '文笔', expiresAt: 'future', allowAlways: false }
it('shows the proposed rules and private save only, without printing source quotes or implying free agent usage', () => {
  const args = { name: '雨夜', rules: [{ dimension: '对白', rule: '减少独白', evidence: '不展示原话' }] }
  const decide = vi.fn()
  render(<AgentPermissionCard approval={{ ...approval, toolName: 'style_create', args }} onResolve={decide} />)
  expect(screen.getByText(/保存至私有文笔库，暂不启用/)).toBeTruthy()
  expect(screen.getByText(/不会额外发起样章学习/)).toBeTruthy()
  expect(screen.getByText(/减少独白/)).toBeTruthy()
  expect(screen.queryByText(/不展示原话|免费|始终允许/)).toBeNull()
  fireEvent.click(screen.getByText('拒绝本次'))
  expect(decide).toHaveBeenCalledExactlyOnceWith(false, false)
})
it('identifies the selected candidate and effect of the optional session confirmation', () => {
  render(<AgentPermissionCard approval={{ ...approval, toolName: 'style_apply', args: { name: '雨夜', selectedId: 'private-id' } }} onResolve={vi.fn()} />)
  expect(screen.getByText(/只启用「雨夜」。原文笔会停用/)).toBeTruthy()
  expect(screen.queryByText(/private-id/)).toBeNull()
})
