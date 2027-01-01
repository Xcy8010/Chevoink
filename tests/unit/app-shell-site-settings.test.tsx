// @vitest-environment jsdom
import { SiteInformation } from '../../src/features/site-content/public'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useContext, useState } from 'react'
import { StudioRailContext } from '../../src/components/layout/studio-rail-context'
import { StudioSkeleton } from '../../src/components/ui/Skeleton'
import { Link, MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AppShell from '../../src/components/layout/AppShell'
import LegalPage from '../../src/features/site-content/LegalPage'
import FeedbackDialog from '../../src/features/feedback/components/FeedbackDialog'
import { useShellStore } from '../../src/store/useShellStore'
import type { PublicSiteContent } from '../../shared/contracts/site-content'
const mocks=vi.hoisted(()=>({request:vi.fn()}))
vi.mock('../../src/app/api-client',()=>({requestJson:mocks.request}))
vi.mock('../../src/components/ui/toast-context',()=>({useToast:()=>({error:vi.fn()})}))
vi.mock('../../src/features/search/api',()=>({getHotSearchKeywords:async()=>({keywords:['玄幻']})}))
vi.mock('../../src/components/layout/QuickCreateSheet',()=>({default:()=>null}))
vi.mock('../../src/components/ui/AppImage',()=>({default:({src,alt}:{src:string;alt:string})=><img src={src} alt={alt}/>}))
vi.mock('../../src/features/community/components/Avatar',()=>({default:()=> <span>头像</span>}))
vi.mock('../../src/features/feedback/feedback-media',()=>({
  FEEDBACK_CAPTURE_IGNORE_ATTR: 'data-feedback-capture-ignore',
  captureViewportScreenshot: async () => null,
  prepareFeedbackImage: vi.fn(),
}))
function data():PublicSiteContent{return{serverNow:new Date().toISOString(),nextBoundaryAt:null,announcements:[],help:{},legal:{terms:null,privacy:null,registrationAvailable:false},settings:{name:'配置后的站点',logoUrl:'https://example.com/published-logo.png',footer:'Footer',about:'About',docsLabel:'Docs',contact:{label:'Support',url:'https://example.com/contact',details:''},navigation:[{label:'精选分类',url:'/discover'},{label:'官方支持',url:'https://example.com/support'}]}}}
function Probe(){const location=useLocation();return <output data-testid="current-route">{location.pathname}</output>}
function mount(content?: React.ReactNode, entries: NonNullable<React.ComponentProps<typeof MemoryRouter>['initialEntries']> = ['/']){const client=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:Infinity}}});render(<QueryClientProvider client={client}><MemoryRouter initialEntries={entries}><AppShell title="首页" description="页面说明"><Probe/><SiteInformation/>{content}</AppShell></MemoryRouter></QueryClientProvider>);return client}
beforeEach(()=>{vi.clearAllMocks();useShellStore.setState({authStatus:'guest',sessionUser:null,quickCreateOpen:false});vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.spyOn(window,'scrollTo').mockImplementation(()=>{});Object.defineProperty(HTMLElement.prototype,'scrollTo',{configurable:true,value:vi.fn()});mocks.request.mockResolvedValue(data())})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()})

it.each([
  ['Android ChevoinkApp/1.1.1', '/studio', false],
  ['Android Mobile', '/community', false],
  ['iPad', '/messages', false],
  ['Mozilla/5.0 (Windows NT 10.0)', '/community', true],
] as const)('keeps the offline row and its layout reservation together on %s', (agent, path, desktop) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  mount(undefined, [path])
  const shell = document.querySelector('[data-app-shell]')!
  function check(visible: boolean) {
    expect(!!screen.queryByText(/当前无网络连接/)).toBe(visible)
    expect(shell.hasAttribute('data-site-offline')).toBe(visible)
  }
  try {
    check(desktop)
    online.mockReturnValue(true)
    fireEvent(window, new Event('online'))
    check(false)
    online.mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    check(desktop)
  } finally {
    // The query client also observes these browser events.
    online.mockRestore()
    fireEvent(window, new Event('online'))
  }
})

it('tracks late safe-area padding without using the scaled rotation bounds', () => {
  let inset = 0
  let notify: (() => void) | undefined
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-site-header') ? 57 + inset : 0
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private update: () => void) {}
    observe(el: Element, options?: ResizeObserverOptions) {
      if (el.hasAttribute('data-site-header') && options?.box === 'border-box') notify = this.update
    }
    disconnect() {}
  })
  mount(undefined, ['/community'])
  const content = document.querySelector<HTMLElement>('.app-main-content')!
  for (const top of [0, 38, 24, 0]) {
    act(() => { inset = top; notify?.() })
    expect(content.style.getPropertyValue('--app-header-height')).toBe(`${57 + top}px`)
    expect(document.querySelector<HTMLElement>('[data-app-shell]')!.style.getPropertyValue('--app-header-visible-height')).toBe(`${57 + top}px`)
  }
})

function StudioEntry() {
  const railRef = useContext(StudioRailContext)
  const { pathname } = useLocation()
  const [ready, setReady] = useState(false)
  if (!pathname.startsWith('/studio')) return null
  if (ready) return <aside ref={railRef} aria-label="创作区活动栏"><Link to="/">退出创作区</Link></aside>
  return <><StudioSkeleton /><button onClick={() => setReady(true)}>完成创作区加载</button></>
}

it('keeps the original site rail during studio loading and hands off to exactly one workspace rail', () => {
  useShellStore.setState({ authStatus: 'checking' })
  mount(<StudioEntry />)
  const rail = screen.getByLabelText('站点侧栏')
  fireEvent.click(within(rail).getByRole('button', { name: '展开侧边栏' }))
  const entry = within(rail).getByRole('link', { name: '创作区' })
  fireEvent.click(entry)
  expect(screen.getByLabelText('站点侧栏')).toBe(rail)
  expect(rail.getAttribute('data-expanded')).toBe('true')
  expect(entry.getAttribute('aria-current')).toBe('page')
  expect(rail.querySelector('.skeleton-shimmer')).toBeNull()
  expect(document.querySelector('[data-studio-skeleton="desktop"]')).toBeTruthy()
  fireEvent.click(within(rail).getByRole('link', { name: '首页' }))
  expect(screen.getByLabelText('站点侧栏')).toBe(rail)
  fireEvent.click(entry)
  fireEvent.click(screen.getByText('完成创作区加载'))
  expect(screen.queryByLabelText('站点侧栏')).toBeNull()
  expect(screen.getAllByLabelText('创作区活动栏')).toHaveLength(1)
  fireEvent.click(screen.getByText('退出创作区'))
  expect(screen.getByLabelText('站点侧栏')).toBeTruthy()
})

it('keeps the native landscape navigation expanded through Studio handoff and return', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.23')
  vi.stubGlobal('screen', { width: 1280, height: 820 })
  vi.stubGlobal('innerWidth', 1280)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  useShellStore.setState({ authStatus: 'checking' })
  mount(<StudioEntry />)
  const site = screen.getByLabelText('站点侧栏')
  const shell = site.closest('[data-app-shell]')!
  fireEvent.click(within(site).getByRole('button', { name: '展开侧边栏' }))
  fireEvent.click(within(site).getByRole('link', { name: '创作区' }))
  expect(screen.getByLabelText('站点侧栏')).toBe(site)
  fireEvent.click(screen.getByText('完成创作区加载'))
  expect(screen.queryByLabelText('站点侧栏')).toBeNull()
  expect(shell.hasAttribute('data-tablet-rail-expanded')).toBe(true)
  fireEvent.click(screen.getByText('退出创作区'))
  const restored = screen.getByLabelText('站点侧栏')
  expect(restored.getAttribute('data-expanded')).toBe('true')
  fireEvent.click(within(restored).getByRole('button', { name: '收起侧边栏' }))
  expect(shell.hasAttribute('data-tablet-rail-expanded')).toBe(false)
})

it('hides the mobile bottom bar and its reserved space on either policy, returning to settings or the public home', async () => {
  mount(<LegalPage />, ['/settings', { pathname: '/legal', search: '?kind=privacy', state: { fromSettings: true } }])
  expect(screen.queryByRole('heading', { name: '首页' })).toBeNull()
  expect(document.querySelector('.app-bottom-nav')?.classList.contains('hidden')).toBe(true)
  expect(document.querySelector('.app-main-content')?.classList.contains('mobile:pb-[calc(24px+var(--safe-bottom))]')).toBe(true)
  expect(await screen.findByRole('heading', { name: '隐私政策' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '返回' }))
  expect(screen.getByTestId('current-route').textContent).toBe('/settings')
  cleanup()
  mount(<LegalPage />, ['/legal?kind=terms'])
  expect(await screen.findByRole('heading', { name: '用户协议' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '返回' }))
  expect(screen.getByTestId('current-route').textContent).toBe('/')
})
it('keeps configured links without a redundant brand entry under More, with search and theme in the header', async () => {
  mount()
  fireEvent.click(screen.getByRole('button', { name: '更多入口' }))
  await within(screen.getByRole('navigation', { name: '站点导航' })).findByRole('link', { name: '精选分类' })
  const navigation = screen.getByRole('navigation', {name: '站点导航'})
  const more = screen.getByRole('region', {name: '更多入口'})
  expect(within(more).queryByRole('img')).toBeNull()
  expect(more.querySelector('a[href="/"]')).toBeNull()
  expect(within(more).getByRole('link', {name: 'Agent 与定时'}).getAttribute('href')).toBe('/studio?panel=operations')
  expect(within(screen.getByRole('navigation', {name: '桌面工作区导航'})).getByRole('link', {name: '消息'}).previousElementSibling?.className).toBe('studio-rail-divider')
  expect(screen.getByRole('banner').contains(screen.getByRole('textbox', {name: '搜索作品、作者、讨论'}))).toBe(true)
  expect(navigation.closest('[data-studio-surface=menu]')).toBe(more)
  expect(within(screen.getByRole('banner')).queryByRole('link', { name: '消息' })).toBeNull()
  expect(within(screen.getByRole('navigation', {name: '桌面工作区导航'})).getByRole('link', {name: '消息'}).getAttribute('href')).toBe('/messages')
  expect(screen.queryByLabelText('站点导航菜单')).toBeNull()
  const discover = within(navigation).getByRole('link', {name: '精选分类'})
  expect(discover.getAttribute('href')).toBe('/discover')
  const external = within(navigation).getByRole('link', {name: '官方支持'})
  expect(external.getAttribute('href')).toBe('https://example.com/support')
  expect(external.getAttribute('target')).toBe('_blank')
  expect(external.getAttribute('rel')).toBe('noopener noreferrer')
  fireEvent.click(discover)
  expect(screen.getByTestId('current-route').textContent).toBe('/discover')
  expect(screen.queryByRole('region', { name: '更多入口' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '更多入口' }))
  expect(within(screen.getByRole('navigation', { name: '站点导航' })).getByRole('link', { name: '精选分类' }).getAttribute('aria-current')).toBe('page')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '更多入口' }))
  expect(screen.getAllByRole('link').some(link => link.getAttribute('href') === '/messages')).toBe(true)
  expect(screen.queryByText('管理员')).toBeNull()
  const bell = screen.getByRole('button', {name: '通知中心'})
  const theme = screen.getByRole('button', {name: '切换主题'})
  expect(bell.nextElementSibling?.contains(theme)).toBe(true)
  expect(screen.queryByRole('combobox', { name: '切换主题' })).toBeNull()
  fireEvent.click(theme)
  const items = screen.getAllByRole('menuitemradio')
  expect(items.map(item => item.textContent)).toEqual(['跟随系统', '浅色', '深色'])
  const index = items.indexOf(document.activeElement as HTMLElement)
  expect(index).toBeGreaterThanOrEqual(0)
  fireEvent.keyDown(items[index], { key: 'ArrowDown' })
  expect(document.activeElement).toBe(items[(index + 1) % 3])
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(document.activeElement).toBe(theme)
  expect(screen.queryByRole('menu')).toBeNull()
  const bar = document.querySelector('.app-bottom-nav')!
  expect(Array.from(bar.querySelectorAll('a, button'), node => node.getAttribute('aria-label') ?? node.textContent)).toEqual(['发现', '消息', '进入创作区', '社区', '我的'])
  expect(bar.querySelectorAll('a .sr-only')).toHaveLength(4)
  expect(bar.querySelector('a')?.getAttribute('href')).toBe('/')
  expect(bar.querySelector('.app-bottom-create svg')).toBeTruthy()
  expect(within(screen.getByRole('navigation', {name: '首页与发现'})).getByText('发现').getAttribute('href')).toBe('/discover')
})

it('keeps the mobile search wide on focus and still responds to scroll direction', async () => {
  vi.stubGlobal('innerWidth', 390)
  mount()
  const header = screen.getByRole('banner')
  const scroll = document.querySelector<HTMLElement>('[data-app-main-scroll]')!
  Object.defineProperties(scroll, { scrollHeight: { value: 3000 }, clientHeight: { value: 800 } })
  const scrollTo = (top: number) => {
    scroll.scrollTop = top
    fireEvent.scroll(scroll)
  }
  scrollTo(300)
  await waitFor(() => expect(header.dataset.hidden).toBe('true'))
  const input = screen.getByRole('textbox', {name: '搜索作品、作者、讨论'})
  act(() => input.focus())
  await screen.findByText('玄幻')
  expect(header.dataset.hidden).toBe('true')
  expect(document.activeElement).toBe(input)

  scrollTo(200)
  await waitFor(() => expect(header.dataset.hidden).toBe('false'))
  scrollTo(450)
  await waitFor(() => expect(header.dataset.hidden).toBe('true'))
  expect(document.activeElement).toBe(input)
})
it('updates published navigation without reintroducing a brand shortcut',async()=>{
 const current=data();current.settings=null;mocks.request.mockResolvedValue(current)
 const client=mount();await act(async()=>{await Promise.resolve()})
 fireEvent.click(screen.getByRole('button', { name: '更多入口' }))
 expect(screen.getByRole('region',{name:'更多入口'}).querySelector('a[href="/"]')).toBeNull()
 expect(screen.getAllByRole('navigation',{name:'站点导航'}).every(nav=>within(nav).queryByRole('link',{name:'精选分类'})===null)).toBe(true)
 const published=data();published.settings!.name='新发布站点';mocks.request.mockResolvedValue(published)
 await act(async()=>{client.setQueryData(['site-content','public'],published)})
 const nav = screen.getByRole('navigation', { name: '站点导航' })
 expect(await within(nav).findByRole('link', { name: '精选分类' })).toBeTruthy()
 expect(nav.querySelector('a[href="/"]')).toBeNull()
})
it('uses the same ordered published custom links in More and the footer and hides omitted entries',async()=>{
 const client=mount();fireEvent.click(screen.getByRole('button', { name: '更多入口' }))
  await within(screen.getByRole('navigation', { name: '站点导航' })).findByRole('link', { name: '精选分类' })
 const expected=['精选分类','官方支持']
 for(const nav of screen.getAllByRole('navigation',{name:'站点导航'}))expect(within(nav).getAllByRole('link').slice(1).map(link=>link.textContent)).toEqual(expected)
 const footer=screen.getByRole('contentinfo');expect(within(footer).getAllByRole('link').slice(0,2).map(link=>link.textContent)).toEqual(expected)
 const hidden=data();hidden.settings!.navigation=[];mocks.request.mockResolvedValue(hidden)
 await act(async()=>{client.setQueryData(['site-content','public'],hidden)})
 await waitFor(()=>expect(screen.queryAllByRole('link',{name:'官方支持'})).toHaveLength(0))
 for(const nav of screen.getAllByRole('navigation',{name:'站点导航'}))expect(within(nav).queryAllByRole('link').map(link=>link.getAttribute('href'))).toEqual(['/me'])
})

it('puts the configured support link directly below My Creations in both sidebar account menus', async () => {
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: {
    id: 'fixture-author', nickname: '测试作者', avatarUrl: null, email: null, phone: null, passwordConfigured: false,
    followerCount: 0, followingCount: 0, novelCount: 0, postCount: 0, unreadMessageCount: 0, unreadNotificationCount: 0,
    createdAt: '2026-11-07T00:00:00Z', updatedAt: '2026-11-07T00:00:00Z',
  } })
  mount()
  fireEvent.click(screen.getByRole('button', { name: '更多入口' }))
  await within(screen.getByRole('navigation', { name: '站点导航' })).findByRole('link', { name: '精选分类' })
  const assertLink = (link: HTMLElement) => {
    expect(link.previousElementSibling?.textContent?.trim()).toBe('我的创作')
    expect(link.getAttribute('href')).toBe('https://example.com/contact')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  }
  fireEvent.click(screen.getByRole('button', { name: '个人菜单，测试作者' }))
  const profile = screen.getByRole('region', { name: '个人菜单' })
  expect(within(profile).queryByText('应用版本')).toBeNull()
  expect(profile.querySelector('a[href="/version"]')).toBeNull()
  assertLink(screen.getByRole('link', { name: '联系客服' }))
  fireEvent.click(screen.getByRole('button', { name: '个人菜单，测试作者' }))
  fireEvent.click(screen.getByRole('button', { name: '展开侧边栏' }))
  fireEvent.click(screen.getByRole('button', { name: '个人菜单，测试作者' }))
  const links = screen.getAllByRole('link', { name: '联系客服' })
  expect(links).toHaveLength(1)
  links.forEach(assertLink)
})

it.each([['bug', '问题反馈'], ['suggestion', '提交建议']] as const)(
  'opens customer support from the %s feedback form without submitting feedback',
  async (kind, title) => {
    mocks.request.mockResolvedValue({ ...data(), settings: null })
    mount(<FeedbackDialog open kind={kind} source="studio-work" onClose={vi.fn()} />)
    expect(screen.getByRole('heading', { name: title })).toBeTruthy()
    const link = screen.getByRole('link', { name: '联系客服' })
    expect(link.getAttribute('href')).toBe('https://work.weixin.qq.com/kfid/kfc79a6e1508b365a61')
    expect(link.getAttribute('target')).toBe('_blank')
    await act(async () => { fireEvent.click(link) })
    expect(mocks.request.mock.calls.some(([url]) => url === '/api/feedback')).toBe(false)
  },
)

it('uses pocket presentation for native tablet portrait and small windows without reacting to keyboard height', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Android 15 Tablet ChevoinkApp/1.0.0')
  const orientation = Object.assign(new EventTarget(), { type: 'portrait-primary' })
  vi.stubGlobal('screen', {orientation, width: 1024, height: 1366})
  vi.stubGlobal('innerWidth', 1024)
  vi.stubGlobal('innerHeight', 1366)
  vi.stubGlobal('matchMedia', (query: string) => ({matches: query.includes('max-width:767px') && window.innerWidth < 768, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  mount(<><StudioSkeleton/><Link to="/">leave tablet Studio</Link></>, ['/studio'])
  const root = document.documentElement
  const mobile = document.querySelector('[data-studio-skeleton=mobile]')!
  const desktop = document.querySelector('[data-studio-skeleton=desktop]')!
  expect(root.hasAttribute('data-studio-pocket')).toBe(true)
  expect(mobile.classList.contains('flex')).toBe(true)
  expect(desktop.classList.contains('hidden')).toBe(true)
  act(() => { vi.stubGlobal('innerHeight', 480); window.dispatchEvent(new Event('resize')) })
  expect(root.hasAttribute('data-studio-pocket')).toBe(true)
  act(() => {
    orientation.type = 'landscape-primary'
    vi.stubGlobal('innerWidth', 1366)
    vi.stubGlobal('innerHeight', 1024)
    orientation.dispatchEvent(new Event('change'))
  })
  expect(root.hasAttribute('data-studio-pocket')).toBe(false)
  expect(desktop.classList.contains('flex')).toBe(true)
  act(() => { vi.stubGlobal('innerWidth', 800); window.dispatchEvent(new Event('resize')) })
  expect(root.hasAttribute('data-studio-pocket')).toBe(true)
  fireEvent.click(screen.getByText('leave tablet Studio'))
  expect(root.hasAttribute('data-studio-pocket')).toBe(false)
})

it('does not apply native tablet pocket styling to a desktop or web tablet at the same width', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Android 15 Tablet')
  vi.stubGlobal('innerWidth', 1024)
  vi.stubGlobal('innerHeight', 1366)
  mount(<StudioSkeleton />, ['/studio'])
  expect(document.documentElement.hasAttribute('data-studio-pocket')).toBe(false)
  expect(document.querySelector('[data-studio-skeleton=desktop]')?.classList.contains('flex')).toBe(true)
})
