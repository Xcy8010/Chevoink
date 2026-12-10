// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter, useLocation } from 'react-router-dom'
const mocks = vi.hoisted(() => ({ summary: vi.fn(), policy: vi.fn(), referral: vi.fn(), usage: vi.fn() }))
vi.mock('../../src/features/account/credits-api', () => ({ fetchCreditSummary: mocks.summary, fetchPublicCreditPolicy: mocks.policy, fetchReferral: mocks.referral, fetchCreditUsage: mocks.usage, fetchTaskCreditUsage: vi.fn() }))
vi.mock('../../src/features/account/AccountLayout', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
import AccountDestinationLink from '../../src/features/account/AccountDestinationLink'
import StudioMoreMenu from '../../src/features/studio/components/StudioMoreMenu'
import StudioMobileAccountCard from '../../src/features/studio/components/StudioMobileAccountCard'
import StudioMobileNavigation from '../../src/features/studio/components/StudioMobileNavigation'
import { planOptions } from '../../src/features/account/plan-options'
import { planOrder, plans, type PlanId } from '../../shared/membership'
import type { FeedbackKind } from '../../shared/contracts'
import { useState } from 'react'
import FeedbackDialog from '../../src/features/feedback/components/FeedbackDialog'
import * as feedbackMedia from '../../src/features/feedback/feedback-media'
import AccountUsagePage from '../../src/features/account/AccountUsagePage'
import CreditQuotaDialog from '../../src/features/account/CreditQuotaDialog'
import { getAccountDocs } from '../../src/features/account/docs-content'
const summary = (plan: PlanId, remainingPercent: number) => ({
  publicBetaEnabled: false, publicBetaRevision: 1, plan, planLabel: plans[plan].name,
  dailyAllowance: 450, totalRemaining: 448, bonusRemaining: 10, models: [],
  formalMembership: {
    subscriptionEndsAt: plan === 'free' ? null : '2026-10-27T07:00:00Z',
    periodStartedAt: '2026-09-05T07:00:00Z', resetsAt: '2026-10-05T07:00:00Z',
    awaitingFirstUse: false, remainingPercent, bonusRemaining: 10, walletExhausted: false, spendable: true,
  },
})
function mount(element: React.ReactNode, remainingPercent = 62, plan: PlanId = 'free') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const account = summary(plan, remainingPercent)
  client.setQueryData(['credits', 'summary'], account)
  client.setQueryData(['credits', 'referral'], { code: 'fixture', successfulInvites: 0, totalEarned: 0 })
  const view = render(<QueryClientProvider client={client}><MemoryRouter>{element}</MemoryRouter></QueryClientProvider>)
  return { ...view, client }
}
afterEach(cleanup)
it('IDE allowance changes with the plan and hides exact totals and beta prompts', async () => {
  const { client } = mount(<StudioMoreMenu />)
  fireEvent.click(screen.getByRole('button', { name: '更多' }))
  fireEvent.click(screen.getByRole('button', { name: '剩余用量' }))
  expect(screen.getByText('每月限额')).toBeTruthy()
  expect(screen.getByText('剩余 62%')).toBeTruthy()
  expect(screen.getByText('10 Credits')).toBeTruthy()
  expect(screen.getByRole('link', { name: '升级套餐' }).getAttribute('href')).toBe('/plan')
  expect(screen.queryByText(/公测|448|450/)).toBeNull()
  await act(async () => { client.setQueryData(['credits', 'summary'], summary('ultra', 20)) })
  await waitFor(() => expect(screen.getByText('每周限额')).toBeTruthy())
  expect(screen.getByText('剩余 20%')).toBeTruthy()
  expect(screen.getByRole('link', { name: '添加额度' }).getAttribute('href')).toBe('/packs')
})
it('mobile account disclosure uses the same percentage and links to manage usage', () => {
  const onManageUsage = vi.fn()
  mount(<StudioMobileAccountCard onManageUsage={onManageUsage} />)
  fireEvent.click(screen.getByLabelText(/账户与用量/))
  expect(screen.getByText('每月限额剩余 62%')).toBeTruthy()
  expect(screen.getByText('额度 10 Credits')).toBeTruthy()
  expect(screen.queryByText(/448|450|公测/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '管理用量' }))
  expect(onManageUsage).toHaveBeenCalledOnce()
})

function CurrentRoute() {
  const location = useLocation()
  return <output aria-label="当前网址">{location.pathname + location.search}</output>
}
it.each(['ChevoinkApp/1.0.18', 'ChevoinkDesktop/1.0.0'])('opens packs in the existing %s window', userAgent => {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  mount(<><AccountDestinationLink href="/packs">添加额度</AccountDestinationLink><CurrentRoute /></>)
  const link = screen.getByRole('link', { name: '添加额度' })
  expect(link.getAttribute('target')).toBeNull()
  fireEvent.click(link)
  expect(screen.getByLabelText('当前网址').textContent).toBe('/packs')
  expect(open).not.toHaveBeenCalled()
})
it.each([
  ['free', '获取Plus', '/plan?select=plus'],
  ['plus', '获取Pro69', '/plan?select=pro69'],
  ['pro69', '获取Pro149', '/plan?select=pro149'],
  ['pro149', '获取Pro299', '/plan?select=pro299'],
  ['pro299', '获取Ultra', '/plan?select=ultra'],
  ['ultra', '获取额度', '/packs'],
] as const)('opens the mobile %s offer in the current route', (plan, label, href) => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  mount(<><StudioMobileAccountCard /><CurrentRoute /></>, 62, plan)
  fireEvent.click(screen.getByLabelText(/账户与用量/))
  const action = screen.getByRole('link', { name: label })
  expect(action.getAttribute('href')).toBe(href)
  expect(action.classList.contains('bg-blue-600')).toBe(true)
  expect(screen.queryByRole('link', { name: '升级订阅套餐' })).toBeNull()
  expect(action.getAttribute('target')).toBeNull()
  fireEvent.click(action)
  expect(screen.getByLabelText('当前网址').textContent).toBe(href)
  expect(open).not.toHaveBeenCalled()
})

it('places manage usage before invite and personal profile directly below the creative account', () => {
  const onManageUsage = vi.fn()
  const onOpenProfile = vi.fn()
  mount(<StudioMobileAccountCard onManageUsage={onManageUsage} onOpenProfile={onOpenProfile} />)
  const menu = screen.getByLabelText(/账户与用量/)
  fireEvent.click(menu)
  const manage = screen.getByRole('button', { name: '管理用量' })
  const invite = screen.getByRole('button', { name: '邀请好友' })
  expect(manage.nextElementSibling).toBe(invite)
  const profile = screen.getByRole('button', { name: '个人资料' })
  expect(screen.getByRole('link', { name: '创作账号' }).nextElementSibling).toBe(profile)
  fireEvent.click(profile)
  expect(onOpenProfile).toHaveBeenCalledOnce()
  expect(menu.parentElement).toHaveProperty('open', false)
  fireEvent.click(menu)
  fireEvent.click(invite)
  expect(screen.getByRole('dialog', { name: '邀请好友，继续创作' })).toBeTruthy()
  expect(menu.parentElement).toHaveProperty('open', false)
})

it.each([
  ['提交建议', 'suggestion'],
  ['问题反馈', 'bug'],
] as const)('opens mobile help action %s and captures the screen after the drawer closes', async (title, expectedKind) => {
  const dataUrl = 'data:image/png;base64,c2NyZWVuc2hvdA=='
  const capture = vi.spyOn(feedbackMedia, 'captureViewportScreenshot').mockResolvedValue(dataUrl)
  const open = vi.fn<(kind: FeedbackKind) => void>()
  function Surface() {
    const [kind, setKind] = useState<FeedbackKind | null>(null)
    const [requested, requestFeedback] = useState<FeedbackKind | null>(null)
    return <>
      <StudioMobileNavigation open={!requested} onClose={() => {}} onClosed={() => setKind(requested)}
        onCreateNovel={() => {}} onOpenSettings={() => {}}
        accountCard={<StudioMobileAccountCard onFeedback={kind => { open(kind); requestFeedback(kind) }} />}>
        {() => null}
      </StudioMobileNavigation>
      <FeedbackDialog open={kind !== null} kind={kind ?? 'bug'} source="studio-mobile" onClose={() => setKind(null)} />
    </>
  }
  try {
    mount(<Surface />)
    fireEvent.click(screen.getByLabelText(/账户与用量/))
    fireEvent.click(screen.getByRole('button', { name: '帮助' }))
    expect(screen.getByRole('link', { name: '用户指南' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: title }))
    expect(open).toHaveBeenCalledExactlyOnceWith(expectedKind)
    expect(document.getElementById('studio-mobile-navigation')).toBeTruthy()
    expect(capture).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: title })).toBeTruthy()
    expect(document.getElementById('studio-mobile-navigation')).toBeNull()
    expect((await screen.findByRole('img', { name: '反馈附图' })).getAttribute('src')).toBe(dataUrl)
    expect(capture).toHaveBeenCalledOnce()
  } finally {
    capture.mockRestore()
  }
})

it('account usage shows only the plan period and reward credits, including when the plan allowance is exhausted', () => {
  mount(<AccountUsagePage />, 0)
  const quota = within(screen.getByRole('region', { name: '套餐限额' }))
  expect(quota.getByRole('meter', { name: '每月限额剩余' }).getAttribute('aria-valuenow')).toBe('0')
  expect(quota.getByText('剩余 0%')).toBeTruthy()
  expect(quota.getByText('10 Credits')).toBeTruthy()
  expect(quota.queryByText(/当前可用|448|450|公测/)).toBeNull()
  expect(screen.getByRole('link', { name: '购买额度包' }).getAttribute('href')).toBe('/packs')
})
it('places the account tier first, recommends only the next tier and expands without duplicates', () => {
  planOrder.forEach((id,index)=>{
    const short=planOptions(id,false), full=planOptions(id,true)
    expect(short.groups[0]).toContain(id)
    expect(short.groups.length).toBe(id === 'ultra' ? 1 : id.startsWith('pro') ? 2 : 3)
    expect(full.groups.length).toBe(4)
    expect(full.groups.flat()).toEqual([...planOrder])
    expect(full.groups.find(g => g.includes('pro69'))).toEqual(['pro69','pro149','pro299'])
    expect(short.next).toBe(planOrder.at(index+1))
    expect(full.groups.flat().sort()).toEqual([...planOrder].sort())
    if (short.next) expect(short.groups.flat()).toContain(short.next)
  })
  expect(planOptions(null,false).groups.flat()).not.toContain('ultra')
  const formal=JSON.stringify(getAccountDocs(false,{},true))
  expect(formal).toContain('从该次请求发起时刻起算七天')
  expect(formal).not.toMatch(/公测|每日额度|\d+\s*Credits/i)
})
it('publishes the same paid term rules in the formal plan and billing guides', () => {
  const docs = getAccountDocs(false, {}, true)
  const plans = docs.find(doc => doc.key === 'plan')?.sections.find(section => section.id === 'beta')
  const credits = docs.find(doc => doc.key === 'credits')
  const billing = credits?.sections.find(section => section.id === 'billing')
  expect(plans?.bullets).toEqual(billing?.bullets)
  expect(plans?.bullets?.map(rule => rule.split('。')[0])).toEqual(['新购与到期后重购', '升级', '同档续费', '降档'])
  expect(plans?.bullets?.find(rule => rule.startsWith('升级。'))).toContain('按新套餐全价收费')
  expect(plans?.paragraphs?.join()).toContain('下月同日与满 30 天中较晚的时间')
  expect(credits?.sections.find(section => section.id === 'reset')?.paragraphs?.join()).toContain('Free 额度按自然月更新')
})

it('conditions runtime docs without rewriting historical beta launch notes', () => {
  const stopped = getAccountDocs(false), active = getAccountDocs(true)
  expect(stopped.find(doc => doc.key === 'credits')?.sections.some(section => section.id === 'reset')).toBe(false)
  expect(active.find(doc => doc.key === 'credits')?.sections.some(section => section.id === 'reset')).toBe(true)
  expect(stopped.find(doc => doc.key === 'plan')?.sections[0].heading).toBe('免费版套餐')
  expect(JSON.stringify(stopped.filter(doc => doc.key !== 'changelog'))).not.toMatch(/公测结束后|等待每日 15:00 的额度重置/)
  expect(stopped.find(doc => doc.key === 'changelog')).toEqual(active.find(doc => doc.key === 'changelog'))
})
it('quota warning displays a scheduled reset only when the server supplies a known time', () => {
  const props = { open: true, onInvite: vi.fn(), onClose: vi.fn() }
  const view = render(<CreditQuotaDialog {...props} />)
  expect(screen.queryByText(/下次重置/)).toBeNull()
  view.rerender(<CreditQuotaDialog {...props} resetsAt="invalid" />)
  expect(screen.queryByText(/下次重置/)).toBeNull()
  view.rerender(<CreditQuotaDialog {...props} resetsAt="2026-10-05T07:00:00Z" />)
  expect(screen.getByText(/下次重置.*15:00/)).toBeTruthy()
})
