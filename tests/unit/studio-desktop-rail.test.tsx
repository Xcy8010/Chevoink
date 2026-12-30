// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ToastProvider } from '../../src/components/ui/Toast'
import * as feedback from '../../src/features/feedback/api'
import * as feedbackMedia from '../../src/features/feedback/feedback-media'
import type { ComponentProps } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockNativeDialog } from '../helpers/test-native-dialog'
import type { AnnouncementInbox } from '../../shared/contracts/site-content'
import type { CreditAccountSummary } from '../../shared/contracts'
import StudioDesktopRail from '../../src/features/studio/components/StudioDesktopRail'
import { useAgentStore } from '../../src/features/studio/agent/agentStore'

const credits = vi.hoisted(() => ({ data: undefined as CreditAccountSummary | undefined, isError: false, refetch: vi.fn() }))
vi.mock('../../src/features/studio/hooks/useStudioCredits', () => ({ useStudioCredits: () => credits }))
const inboxState = vi.hoisted(() => ({
  query: { data: undefined as AnnouncementInbox | undefined, refetch: vi.fn() },
  read: { reset: vi.fn(), mutate: vi.fn() }, viewerId: 'writer',
}))
vi.mock('../../src/features/site-content/ReleaseInbox',()=>({ReleaseInboxControl:({children}:{children:(control:{hasUnread:boolean;open:()=>void;dialogId:string;expanded:boolean})=>React.ReactNode})=>children({hasUnread:false,open:vi.fn(),dialogId:'release-inbox',expanded:false})}))
vi.mock('../../src/features/site-content/announcement-inbox-api', () => ({ useAnnouncementInbox: () => inboxState }))
beforeEach(() => {
  inboxState.query.data = undefined
  inboxState.read.mutate.mockClear()
  credits.data = { plan: 'public_beta', publicBetaEnabled: true, planLabel: '公测版', totalRemaining: 780, dailyRemaining: 378,
    dailyAllowance: 450, bonusRemaining: 402, resetsAt: '2026-11-25T16:00:00Z' } as CreditAccountSummary
  credits.isError = false
})
afterEach(cleanup)
function CurrentPath() {
  return <span aria-label="当前页面">{useLocation().pathname}</span>
}

function fixture(ide?: ComponentProps<typeof StudioDesktopRail>['ide'], sidebarToggle?: ComponentProps<typeof StudioDesktopRail>['sidebarToggle']) {
  const open = vi.fn()
  render(<MemoryRouter initialEntries={['/studio/example']}><StudioDesktopRail ide={ide} sidebarToggle={sidebarToggle} onOpenSettings={open} onInvite={vi.fn()} /><CurrentPath /></MemoryRouter>)
  return { open, usage: screen.getByRole('button', { name: '查看剩余额度' }), profile: screen.getByRole('button', { name: /^个人菜单/ }) }
}
it('places the actual tablet sidebar toggle first and removes the duplicate IDE toggle', async () => {
  const toggle = vi.fn(), oldToggle = vi.fn()
  fixture({ tab: 'work', open: true, onSelect: vi.fn(), onToggle: oldToggle }, { open: true, disabled: false, onToggle: toggle })
  const rail = screen.getByRole('navigation', { name: 'Editor 工作区导航' })
  const button = within(rail).getByRole('button', { name: '折叠左侧栏' })
  expect(rail.firstElementChild).toBe(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(within(rail).queryByRole('button', { name: '收起左侧面板' })).toBeNull()
  await userEvent.click(button)
  await userEvent.keyboard('{Enter}')
  expect(toggle).toHaveBeenCalledTimes(2)
  expect(oldToggle).not.toHaveBeenCalled()
})
it('keeps both tablet perspectives in the same navigation slots without a synthetic tap tooltip', () => {
  const select = vi.fn()
  const toggle = { open: true, disabled: false, onToggle: vi.fn() }
  const slots = () => Array.from(document.querySelectorAll('.studio-rail-navigation > .studio-rail-button'), item => item.getAttribute('aria-label'))
  fixture(undefined, toggle)
  const shared = slots()
  expect(shared).toEqual(['折叠左侧栏','首页','发现','创作区','社区','更多入口','消息','设置'])
  cleanup()
  fixture({ tab: 'work', open: true, onSelect: select, onToggle: vi.fn() }, toggle)
  expect(slots()).toEqual([...shared, '作品', '变更'])
  fireEvent.mouseOver(screen.getByRole('link', { name: '首页' }))
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '变更' }))
  expect(select).toHaveBeenCalledWith('changes')
})

it('keeps a blocked tablet sidebar control unavailable and ordinary desktop without an extra control', () => {
  fixture(undefined, { open: false, disabled: true, onToggle: vi.fn() })
  expect(screen.getByRole('button', { name: '展开左侧栏' })).toHaveProperty('disabled', true)
  cleanup()
  fixture()
  expect(screen.queryByRole('button', { name: /展开左侧栏|折叠左侧栏/ })).toBeNull()
})
it('shows the daily percentage on hover and focus without exact wallet totals', () => {
  const { open, usage, profile } = fixture()
  expect(usage.nextElementSibling).toBe(profile)
  expect(Number(usage.querySelector('.studio-ring-value')?.getAttribute('stroke-dashoffset'))).toBeCloseTo(17)
  fireEvent.mouseOver(usage)
  expect(screen.getByRole('tooltip').textContent).toBe('每日额度剩余 84%')
  fireEvent.mouseOut(usage)
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.focus(usage)
  expect(usage.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id)
  fireEvent.click(usage)
  const card = within(screen.getByRole('region', { name: '额度概览' }))
  expect(card.getByRole('heading', { name: /额度来源/ })).toBeTruthy()
  expect(card.getByText('剩余 84%')).toBeTruthy()
  expect(card.getAllByRole('term').map(item => item.textContent)).toEqual(['每日额度', '额度'])
  expect(card.getAllByRole('definition').map(item => item.textContent)).toEqual(['剩余 84%', '402 Credits'])
  expect(card.queryByText(/当前可用|780|公测版/)).toBeNull()
  expect(card.getByTitle(/重置/)).toBeTruthy()
  expect(card.queryByRole('link', { name: '升级套餐' })).toBeNull()
  fireEvent.click(card.getByRole('button', { name: '管理用量' }))
  expect(open).toHaveBeenCalledWith('usage', usage)
  expect(screen.queryByRole('region', { name: '额度概览' })).toBeNull()
})
it('draws a continuous closed stroke at full allowance', () => {
  Object.assign(credits.data!, { dailyRemaining: 450 })
  const { usage } = fixture()
  const circle = usage.querySelector('.studio-ring-value')
  expect(circle).toBeTruthy()
  expect(Number(circle?.getAttribute('stroke-dasharray')?.split(' ')[0])).toBeGreaterThan(100)
  expect(circle?.getAttribute('stroke-dashoffset')).toBe('0')
  fireEvent.focus(usage)
  expect(screen.getByRole('tooltip').textContent).toContain('100%')
})
it('reserves the 100% label for a genuinely full ring', () => {
  Object.assign(credits.data!, { dailyRemaining: 999, dailyAllowance: 1000 })
  const { usage } = fixture()
  fireEvent.focus(usage)
  expect(screen.getByRole('tooltip').textContent).toContain('99%')
  const circle = usage.querySelector('.studio-ring-value')
  const dash = Number(circle?.getAttribute('stroke-dasharray')?.split(' ')[0])
  expect(dash - Number(circle?.getAttribute('stroke-dashoffset'))).toBeCloseTo(99.9)
})
it('keeps free accounts with bonus-only credits meaningful without a fabricated usage percentage', () => {
  Object.assign(credits.data!, { plan: 'free', publicBetaEnabled: false, planLabel: '免费版', totalRemaining: 125, dailyRemaining: 0, dailyAllowance: 0, bonusRemaining: 125 })
  const { usage } = fixture()
  fireEvent.focus(usage)
  expect(screen.getByRole('tooltip').textContent).toBe('免费版')
  expect(usage.querySelector('.studio-ring-value')).toBeNull()
  fireEvent.click(usage)
  expect(screen.getByRole('heading', { name: '额度来源 · 免费版' })).toBeTruthy()
  expect(screen.queryByText(/剩余.*%/)).toBeNull()
  expect(screen.getByText('未开通')).toBeTruthy()
  expect(screen.getByText('125 Credits')).toBeTruthy()
  expect(screen.queryByText(/重置/)).toBeNull()
})
it('restores focus on Escape, switches cards and sends account actions to their corresponding settings', () => {
  const { open, profile, usage } = fixture()
  fireEvent.click(usage)
  fireEvent.click(profile)
  expect(screen.queryByRole('region', { name: '额度概览' })).toBeNull()
  fireEvent.keyDown(screen.getByRole('button', { name: '个人资料' }), { key: 'Escape' })
  expect(document.activeElement).toBe(profile)
  expect(screen.queryByRole('region', { name: '个人菜单' })).toBeNull()
  for (const [name, section] of [['个人资料', 'profile'], ['创作区设置', 'general'], ['个性化', 'personalization']]) {
    fireEvent.click(profile)
    expect(screen.getByText('Free')).toBeTruthy()
    const upgrade = screen.getByRole('link', { name: '升级订阅套餐' })
    expect(upgrade.getAttribute('href')).toBe('/plan')
    expect(upgrade.hasAttribute('target')).toBe(false)
    expect(upgrade.nextElementSibling?.textContent).toBe('个性化')
    const account = screen.getByRole('link', { name: '创作账号' })
    expect(account.getAttribute('href')).toBe('/account/profile')
    expect(account.getAttribute('target')).toBe('_blank')
    fireEvent.click(screen.getByRole('button', { name: '帮助' }))
    expect(screen.getByRole('link', { name: '用户指南' }).getAttribute('href')).toBe('/account/docs')
    fireEvent.click(screen.getByRole('button', { name }))
    expect(open).toHaveBeenLastCalledWith(section, profile)
  }
  fireEvent.click(profile)
  fireEvent.pointerDown(document.body)
  expect(profile.getAttribute('aria-expanded')).toBe('false')
})
it('offers a retry on unavailable credits without displaying a zero balance', () => {
  credits.data = undefined
  credits.isError = true
  const { usage } = fixture()
  fireEvent.click(usage)
  expect(screen.getByRole('status').textContent).toContain('额度暂时无法读取')
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(credits.refetch).toHaveBeenCalledOnce()
  expect(screen.queryByText('0')).toBeNull()
})

it('offers only the external packs CTA in the Ultra meter and keeps the help submenu reachable by mouse and keyboard', async () => {
  const user = userEvent.setup()
  Object.assign(credits.data!, { plan: 'ultra', planLabel: 'Ultra', publicBetaEnabled: false,
    formalMembership: {
      subscriptionEndsAt: '2026-12-20T07:00:00Z', periodStartedAt: '2026-11-24T07:00:00Z', resetsAt: '2026-12-01T07:00:00Z',
      awaitingFirstUse: false, remainingPercent: 0, bonusRemaining: 0, walletExhausted: true, spendable: false,
    },
  })
  const { usage, profile } = fixture()
  await user.click(usage)
  const meter = within(screen.getByRole('region', { name: '额度概览' }))
  expect(meter.getByText('每周限额')).toBeTruthy()
  expect(meter.getByText('剩余 0%')).toBeTruthy()
  const packs = meter.getByRole('link', { name: '添加额度' })
  expect([packs.getAttribute('href'), packs.getAttribute('target')]).toEqual(['/packs', '_blank'])
  expect(meter.queryByRole('link', { name: '升级套餐' })).toBeNull()
  await user.click(profile)
  const help = screen.getByRole('button', { name: '帮助' })
  await user.hover(help)
  await user.hover(screen.getByRole('link', { name: '用户指南' }))
  expect(help.getAttribute('aria-expanded')).toBe('true')
  help.focus()
  await user.keyboard('{ArrowRight}')
  expect(screen.getByRole('link', { name: '新功能' })).toBeTruthy()
  await user.keyboard('{Escape}')
  expect(document.activeElement).toBe(help)
  expect(screen.queryByRole('link', { name: '新功能' })).toBeNull()
})


it.each(['work', 'ide'])('opens an ordered two-item settings card in %s without prematurely leaving the current page', mode => {
  const { open } = fixture(mode === 'ide' ? { tab: 'work', open: true, onSelect: vi.fn(), onToggle: vi.fn() } : undefined)
  const gear = screen.getByRole('button', { name: '设置' })
  fireEvent.click(gear)
  const card = screen.getByRole('region', { name: '设置入口' })
  expect(Array.from(card.querySelectorAll('button, a'), item => item.textContent)).toEqual(['创作区设置', '账号设置'])
  expect(within(card).getByRole('link', { name: '账号设置' }).getAttribute('href')).toBe('/settings')
  fireEvent.keyDown(card, { key: 'Escape' })
  expect(document.activeElement).toBe(gear)
  fireEvent.click(gear)
  fireEvent.click(screen.getByRole('button', { name: '创作区设置' }))
  expect(open).toHaveBeenCalledWith('general', gear)
  expect(screen.getByLabelText('当前页面').textContent).toBe('/studio/example')
  fireEvent.click(gear)
  fireEvent.click(screen.getByRole('link', { name: '账号设置' }))
  expect(screen.getByLabelText('当前页面').textContent).toBe('/settings')
})
it('keeps discovery beside the four site links and moves the archived work entry into More', () => {
  const { open } = fixture()
  const nav = within(screen.getByRole('navigation', { name: '桌面工作区导航' }))
  expect(nav.getAllByRole('link').map(item => item.getAttribute('aria-label'))).toEqual(['首页', '发现', '创作区', '社区', '消息'])
  const more = nav.getByRole('button', { name: '更多入口' })
  fireEvent.click(more)
  expect(within(nav.getByRole('region', { name: '更多入口' })).queryByRole('link', { name: '发现' })).toBeNull()
  expect(nav.getByRole('link', { name: '个人书架' }).getAttribute('href')).toBe('/me')
  const divider = more.nextElementSibling?.nextElementSibling
  expect(divider?.className).toBe('studio-rail-divider')
  const operations = nav.getByRole('button', { name: 'Agent 与定时' })
  const messages = nav.getByRole('link', { name: '消息' })
  expect(divider?.nextElementSibling).toBe(messages)
  expect(messages.nextElementSibling).toBe(nav.getByRole('button', { name: '设置' }))
  expect(nav.getByRole('region', { name: '更多入口' }).contains(operations)).toBe(true)
  fireEvent.click(nav.getByRole('button', { name: '归档内容' }))
  expect(open).toHaveBeenCalledWith('archives', more)
  fireEvent.click(more)
  fireEvent.click(nav.getByRole('button', { name: 'Agent 与定时' }))
  expect(open).toHaveBeenCalledWith('operations', more)
  fireEvent.click(more)
  fireEvent.pointerDown(document.body)
  expect(more.getAttribute('aria-expanded')).toBe('false')
})
it.each(['studio', 'editor'])('places the shared tracking switch immediately after notifications in %s', mode => {
  fixture(mode === 'editor' ? { open: true, tab: 'work', onSelect: vi.fn(), onToggle: vi.fn() } : undefined)
  fireEvent.click(screen.getByRole('button', { name: '更多入口' }))
  const menu = within(screen.getByRole('region', { name: '更多入口' }))
  const toggle = menu.getByRole('switch', { name: '正文追踪' })
  expect(toggle.previousElementSibling).toBe(menu.getByRole('button', { name: '更新日志' }))
  expect(toggle.previousElementSibling?.previousElementSibling).toBe(menu.getByRole('button', { name: '站内通知' }))
  const initial = useAgentStore.getState().autoFollow
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-checked')).toBe(String(!initial))
  expect(useAgentStore.getState().autoFollow).toBe(!initial)
  fireEvent.click(toggle)
  expect(useAgentStore.getState().autoFollow).toBe(initial)
})
it('keeps hidden IDE tools selectable while the tree is folded', () => {
  const select = vi.fn()
  fixture({ open: false, tab: 'work', onSelect: select, onToggle: vi.fn() })
  const nav = within(screen.getByRole('navigation', { name: 'Editor 工作区导航' }))
  expect(nav.getByRole('button', { name: '展开左侧面板' })).toBeTruthy()
  expect(nav.getByRole('link', { name: '发现' }).getAttribute('href')).toBe('/discover')
  expect(nav.queryByRole('button', { name: 'Agent 与定时' })).toBeNull()
  expect(nav.getByRole('button', { name: '作品' })).toBeTruthy()
  expect(nav.queryByRole('button', { name: '技能' })).toBeNull()
  fireEvent.click(nav.getByRole('button', { name: '更多入口' }))
  expect(nav.getByRole('button', { name: '关系网' })).toBeTruthy()
  expect(nav.getByRole('button', { name: '记忆' })).toBeTruthy()
  fireEvent.click(nav.getByRole('button', { name: '技能' }))
  expect(select).toHaveBeenCalledWith('skills')
  expect(nav.queryByRole('region', { name: '更多入口' })).toBeNull()
})

it('exposes every rail icon label on hover and Tab, and restores keyboard focus after dismissal', async () => {
  const user = userEvent.setup()
  const { usage } = fixture()
  const rail = screen.getByRole('complementary', { name: '创作区活动栏' })
  const icons = Array.from(rail.querySelectorAll<HTMLElement>('.studio-rail-button'))
  for (const icon of icons) {
    await user.hover(icon)
    const hint = screen.getByRole('tooltip')
    expect(icon.getAttribute('aria-describedby')).toBe(hint.id)
    expect(hint.textContent).toContain(icon === usage ? '每日额度剩余 84%' : icon.getAttribute('aria-label'))
    await user.unhover(icon)
    expect(screen.queryByRole('tooltip')).toBeNull()
  }
  for (const icon of icons) {
    await user.tab()
    expect(document.activeElement).toBe(icon)
    expect(icon.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id)
    if (icon.getAttribute('aria-label') === '更多入口') {
      await user.keyboard('{Enter}')
      expect(screen.queryByRole('tooltip')).toBeNull()
      await user.tab()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '站内通知' }))
      await user.keyboard('{Escape}')
      expect(document.activeElement).toBe(icon)
      expect(screen.queryByRole('region', { name: '更多入口' })).toBeNull()
    } else {
      await user.keyboard('{Escape}')
      expect(document.activeElement).toBe(icon)
      expect(screen.queryByRole('tooltip')).toBeNull()
    }
  }
})

it.each(['work', 'ide'])('keeps the unread indication from public and personal inbox items on the %s More trigger', async mode => {
  const restoreDialog = mockNativeDialog()
  try {
    const publishedAt = '2026-11-25T00:00:00Z'
    const announcement = { id: 'announcement', versionId: 'v1', contentVersion: 1, title: '公告', body: '公告正文', unread: false, publishedAt }
    const personal = { id: 'personal', title: '个人奖励', body: '个人通知正文', unread: true, publishedAt }
    inboxState.query.data = { viewerId: 'writer', serverNow: publishedAt, nextBoundaryAt: null, items: [announcement], personalItems: [personal] }
    fixture(mode === 'ide' ? { open: true, tab: 'work', onSelect: vi.fn(), onToggle: vi.fn() } : undefined)
    const more = screen.getByRole('button', { name: '更多入口' })
    expect(more.querySelector('.studio-more-unread')).toBeTruthy()
    expect(more.getAttribute('aria-description')).toContain('未读')
    fireEvent.click(more)
    fireEvent.click(screen.getByRole('button', { name: '站内通知' }))
    expect(screen.queryByRole('region', { name: '更多入口' })).toBeNull()
    const dialog = screen.getByRole('dialog', { name: '通知中心' })
    fireEvent.click(within(dialog).getByRole('button', { name: /个人奖励/ }))
    const detail = await screen.findByRole('dialog', { name: '个人奖励' })
    expect(within(detail).getByText('个人通知正文')).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: '关闭', exact: true }))
    await waitFor(() => expect(inboxState.read.mutate).toHaveBeenCalledWith({ viewerId: 'writer', action: 'personal', notificationId: 'personal' }))
    personal.unread = false
    announcement.unread = true
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭通知中心' }))
    expect(document.activeElement).toBe(more)
    expect(more.querySelector('.studio-more-unread')).toBeTruthy()
    fireEvent.click(more)
    fireEvent.click(screen.getByRole('button', { name: '站内通知' }))
    fireEvent.click(screen.getByRole('button', { name: '全部已读' }))
    expect(inboxState.read.mutate).toHaveBeenCalledWith({ viewerId: 'writer', action: 'allNotifications' })
    announcement.unread = false
    fireEvent.click(screen.getByRole('button', { name: '关闭通知中心' }))
    expect(more.querySelector('.studio-more-unread')).toBeNull()
    expect(more.hasAttribute('aria-description')).toBe(false)
  } finally { cleanup(); restoreDialog() }
})

it.each([
  [100, 0, 1, false],
  [0, 1, 1, false],
  [0, 0, 0, false],
  [0, 0, 1, true],
] as const)('offers the reset shortcut for %s%% and %s Credits with %s cards: %s', async (remainingPercent, extraRemaining, availableCount, visible) => {
  Object.assign(credits.data!, {
    plan: 'free', publicBetaEnabled: false, resetCards: { availableCount },
    formalMembership: { remainingPercent, extraRemaining, walletExhausted: !remainingPercent && !extraRemaining },
  })
  const { usage } = fixture()
  await userEvent.setup().click(usage)
  const meter = within(screen.getByRole('region', { name: '额度概览' }))
  expect(Boolean(meter.queryByRole('button', { name: '使用重置卡' }))).toBe(visible)
})

it.each([
  ['提交建议', /建议内容/],
  ['问题反馈', /问题描述/],
])('opens %s from the profile help menu and retains the screenshot after closing the menu', async (action, fieldLabel) => {
  const dataUrl = 'data:image/png;base64,c2NyZWVuc2hvdA=='
  const capture = vi.spyOn(feedbackMedia, 'captureViewportScreenshot').mockResolvedValue(dataUrl)
  const submit = vi.spyOn(feedback, 'submitFeedback')
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  const view = render(<QueryClientProvider client={client}><ToastProvider><MemoryRouter initialEntries={['/studio/example']}>
    <StudioDesktopRail onOpenSettings={vi.fn()} onInvite={vi.fn()} /><CurrentPath />
  </MemoryRouter></ToastProvider></QueryClientProvider>)
  try {
    const profile = screen.getByRole('button', { name: /^个人菜单/ })
    fireEvent.click(profile)
    fireEvent.click(screen.getByRole('button', { name: '帮助' }))
    const item = screen.getByRole('button', { name: action })
    expect(item.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(item)
    expect(profile.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('region', { name: '个人菜单' })).toBeNull()
    expect(screen.getByRole('heading', { name: action })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: fieldLabel })).toHaveProperty('value', '')
    expect((await screen.findByRole('img', { name: '反馈附图' })).getAttribute('src')).toBe(dataUrl)
    expect(capture).toHaveBeenCalledOnce()
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByLabelText('当前页面').textContent).toBe('/studio/example')
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('heading', { name: action })).toBeNull()
    expect(document.activeElement).toBe(profile)
  } finally {
    view.unmount()
    client.clear()
    capture.mockRestore()
    submit.mockRestore()
  }
})
