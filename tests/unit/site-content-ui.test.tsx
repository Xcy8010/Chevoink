// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SiteAnnouncements, SiteInformation } from '../../src/features/site-content/public'
import { dismissalIsActive, dismissalKey } from '../../src/features/site-content/public-api'
import { DOCS, getAccountDocs } from '../../src/features/account/docs-content'
import type { AnnouncementInbox, PublicSiteContent, ReadAnnouncementsRequest } from '../../shared/contracts/site-content'
import AnnouncementBell from '../../src/features/site-content/AnnouncementBell'
import { useShellStore } from '../../src/store/useShellStore'
import { mockAnimationSupport } from '../helpers/test-native-dialog'
import UpdatePrompt from '../../src/features/site-content/UpdatePrompt'
import * as nativeApp from '../../src/lib/native-app'
import StartupUpdatePrompt from '../../src/features/site-content/StartupUpdatePrompt'
import StartupPromptProvider from '../../src/features/site-content/StartupPromptProvider'
import { createBrowserStartupPrompt, STARTUP_PROMPT_KEY } from '../../src/features/site-content/startup-prompt'
const mocks=vi.hoisted(()=>({request:vi.fn()}))
vi.mock('../../src/app/api-client',()=>({requestJson:mocks.request}))
function data():PublicSiteContent {
  const now=Date.now()
  return {serverNow:new Date(now).toISOString(),nextBoundaryAt:null,settings:null,help:{},legal:{terms:null,privacy:null,registrationAvailable:false},announcements:[{id:'notice',contentVersion:1,title:'服务通知',body:'正文第一版',scope:'both',startsAt:new Date(now-60000).toISOString(),endsAt:new Date(now+600000).toISOString(),dismissal:{mode:'version'}}]}
}
function mount(element:React.ReactNode) {const client=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:Infinity}}});render(<StartupPromptProvider><QueryClientProvider client={client}>{element}</QueryClientProvider></StartupPromptProvider>);return client}
const originalShow=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'showModal')
const originalClose=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'close')
beforeEach(()=>{vi.useRealTimers();vi.clearAllMocks();sessionStorage.clear();localStorage.clear();focusManager.setFocused(true)
 vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
 useShellStore.setState({ authStatus: 'guest', sessionUser: null })
 Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:vi.fn(function(this:HTMLDialogElement){this.setAttribute('open','')})})
 Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:vi.fn(function(this:HTMLDialogElement){this.removeAttribute('open')})})
})
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals()
 if(originalShow)Object.defineProperty(HTMLDialogElement.prototype,'showModal',originalShow);else Reflect.deleteProperty(HTMLDialogElement.prototype,'showModal')
 if(originalClose)Object.defineProperty(HTMLDialogElement.prototype,'close',originalClose);else Reflect.deleteProperty(HTMLDialogElement.prototype,'close')
})
function signedInAnnouncements(withOlder = false) {
  useShellStore.setState({
    authStatus: 'authenticated', sessionUser: {
      id: 'author', nickname: '作者', avatarUrl: null, email: null, phone: null, passwordConfigured: false,
      followerCount: 0, followingCount: 0, novelCount: 0, postCount: 0, unreadMessageCount: 0, unreadNotificationCount: 0,
      createdAt: '2026-11-06T00:00:00Z', updatedAt: '2026-11-06T00:00:00Z',
    },
  })
  const site = data()
  site.announcements[0].versionId = 'notice-v1'
  if (withOlder) site.announcements.push({
    ...site.announcements[0], id: 'older', versionId: 'older-v1', title: '较早公告',
  })
  const inbox: AnnouncementInbox = { viewerId: 'author', serverNow: site.serverNow, nextBoundaryAt: null, items: site.announcements.map(item => ({
    id: item.id, contentVersion: item.contentVersion, versionId: item.versionId!, title: item.title,
    body: item.body, publishedAt: item.startsAt, unread: true,
  })) }
  const markRead = vi.fn((input: ReadAnnouncementsRequest) => {
    const items = inbox.items.filter(item => item.unread && input.action === 'one' && item.versionId === input.versionId)
    for (const item of items) item.unread = false
    return { readVersionIds: items.map(item => item.versionId) }
  })
  const respond = async (url: string, init?: RequestInit) => url.endsWith('/read')
    ? markRead(JSON.parse(String(init?.body)))
    : structuredClone(url.endsWith('/announcements') ? inbox : site)
  mocks.request.mockImplementation(respond)
  return { site, inbox, markRead, respond }
}

function mountStudioAnnouncements() {
  return mount(<><SiteAnnouncements scope="studio" /><AnnouncementBell placement="studio" /></>)
}

it('automatically opens after workspace readiness and marks only the displayed version read', async ({ onTestFinished }) => {
  onTestFinished(mockAnimationSupport())
  const { inbox, markRead } = signedInAnnouncements(true)
  const view = render(<QueryClientProvider client={new QueryClient()}><SiteAnnouncements scope="studio" ready={false}/></QueryClientProvider>)
  await waitFor(() => expect(mocks.request).toHaveBeenCalled())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(markRead).not.toHaveBeenCalled()
  view.unmount()
  mountStudioAnnouncements()
  const dialog = await screen.findByRole('dialog', { name: '服务通知' })
  expect(within(dialog).getByAltText('启创墨域 Chevoink 最新公告')).toBeTruthy()
  expect(dialog.querySelector('time')?.dateTime).toBe(inbox.items[0].publishedAt)
  expect(markRead).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  expect(dialog.dataset.phase).toBe('closing')
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  expect(markRead).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(markRead).toHaveBeenCalledExactlyOnceWith({ viewerId: 'author', action: 'one', versionId: 'notice-v1' }))
  expect(inbox.items[1].unread).toBe(true)
  expect(screen.getByRole('button', { name: '未读通知' })).toBeTruthy()
})

it('waits for the inbox before choosing a notice and skips a version already read elsewhere', async () => {
  const { inbox, respond, markRead } = signedInAnnouncements(true)
  inbox.items[0].unread = false
  let release: (() => void) | undefined
  mocks.request.mockImplementationOnce(respond).mockImplementationOnce((url: string) => new Promise(resolve => {
    release = () => resolve(respond(url))
  })).mockImplementation(respond)
  mountStudioAnnouncements()
  await waitFor(() => expect(release).toBeDefined())
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => release!())
  const dialog = await screen.findByRole('dialog', { name: '较早公告' })
  expect(within(dialog).getByAltText('启创墨域 Chevoink 公告')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(markRead).toHaveBeenCalledExactlyOnceWith({ viewerId: 'author', action: 'one', versionId: 'older-v1' }))
})

it('clears the last unread indicator on dismissal and restores it if the receipt fails', async () => {
  const { respond } = signedInAnnouncements()
  let rejectReceipt: ((reason: Error) => void) | undefined
  mocks.request.mockImplementation((url: string, init?: RequestInit) => url.endsWith('/read')
    ? new Promise((_resolve, reject) => { rejectReceipt = reject })
    : respond(url, init))
  mountStudioAnnouncements()
  const notice = await screen.findByRole('dialog', { name: '服务通知' })
  expect(screen.getByRole('button', { name: '未读通知' })).toBeTruthy()
  fireEvent.click(within(notice).getByRole('button', { name: '关闭' }))
  const bell = await screen.findByRole('button', { name: '通知中心' })
  expect(bell.querySelector('.site-announcement-bell-dot')).toBeNull()
  await act(async () => rejectReceipt!(new Error('offline')))
  expect(await screen.findByRole('button', { name: '未读通知' })).toBeTruthy()
})

it('remembers a closed version and checks the new version in a new tab', async () => {
  const current = data()
  mocks.request.mockResolvedValue(current)
  const client = mount(<SiteAnnouncements scope="studio" />)
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(localStorage.getItem('site-announcement-dismissals')).toContain(dismissalKey('notice', 1))
  const next = { ...current, announcements: [{ ...current.announcements[0], contentVersion: 2, body: '正文第二版' }] }
  await act(async () => client.setQueryData(['site-content', 'public'], next))
  expect(screen.queryByRole('dialog')).toBeNull()
  cleanup()
  sessionStorage.clear()
  mocks.request.mockResolvedValue(next)
  render(<StartupPromptProvider><QueryClientProvider client={client}><SiteAnnouncements scope="studio" /></QueryClientProvider></StartupPromptProvider>)
  expect(within(await screen.findByRole('dialog')).getByText('正文第二版')).toBeTruthy()
})
it('honors scope and expiration while keeping a failed public fetch non-blocking',async()=>{
  const current=data();current.announcements[0].scope='home';mocks.request.mockResolvedValue(current)
  mount(<SiteAnnouncements scope="studio"/>)
  await act(async()=>{await Promise.resolve()})
  expect(screen.queryByText('服务通知')).toBeNull()
  cleanup();mocks.request.mockRejectedValue(new Error('offline'))
  mount(<SiteAnnouncements scope="studio"/>)
  await act(async()=>{await Promise.resolve()})
  expect(screen.queryByRole('dialog')).toBeNull();expect(screen.queryByRole('alert')).toBeNull()
})
it('keeps session dismissals out of persistent storage and honors TTL end exclusively',async()=>{
  const current=data();current.announcements[0].dismissal={mode:'session'};mocks.request.mockResolvedValue(current)
  mount(<SiteAnnouncements scope="home"/>)
  const dialog = await screen.findByRole('dialog', { name: '服务通知' })
  expect(screen.queryByLabelText('站点公告')).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(sessionStorage.getItem('site-announcement-dismissals')).toContain('notice:1')
  expect(localStorage.getItem('site-announcement-dismissals')).toBeNull()
  expect(dismissalIsActive(1000,{mode:'ttl',seconds:60},60999)).toBe(true)
  expect(dismissalIsActive(1000,{mode:'ttl',seconds:60},61000)).toBe(false)
})

it.each([false, true])('respects a session-policy opt-out after a new session (checked=%s)', async checked => {
  const { site, inbox } = signedInAnnouncements()
  site.announcements[0].dismissal = { mode: 'session' }
  const client = mountStudioAnnouncements()
  const dialog = await screen.findByRole('dialog', { name: '服务通知' })
  const optOut = within(dialog).getByRole('checkbox', { name: '不再提醒' }) as HTMLInputElement
  expect(optOut.checked).toBe(false)
  if (checked) fireEvent.click(optOut)
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  await screen.findByRole('button', { name: '通知中心' })
  await waitFor(() => expect(inbox.items[0].unread).toBe(false))
  expect(sessionStorage.getItem('site-announcement-dismissals') !== null).toBe(!checked)
  expect(localStorage.getItem('site-announcement-dismissals') !== null).toBe(checked)

  cleanup()
  sessionStorage.clear()
  render(<StartupPromptProvider><QueryClientProvider client={client}><SiteAnnouncements scope="studio" /></QueryClientProvider></StartupPromptProvider>)
  if (!checked) expect(await screen.findByRole('dialog', { name: '服务通知' })).toBeTruthy()
  else {
    expect(screen.queryByRole('dialog')).toBeNull()
    site.announcements[0] = { ...site.announcements[0], contentVersion: 2, versionId: 'notice-v2' }
    await act(async () => client.invalidateQueries({ queryKey: ['site-content', 'public'] }))
    expect(await screen.findByRole('dialog', { name: '服务通知' })).toBeTruthy()
  }
})
it('refreshes at the next server boundary and again on focus',async()=>{
  vi.useFakeTimers();const current=data();current.nextBoundaryAt=new Date(Date.now()+1000).toISOString();mocks.request.mockResolvedValue(current)
  await act(async()=>{mount(<SiteAnnouncements scope="home"/>);await Promise.resolve()})
  const initialCalls=mocks.request.mock.calls.length
  await act(async()=>{await vi.advanceTimersByTimeAsync(1200)})
  expect(mocks.request.mock.calls.length).toBeGreaterThan(initialCalls)
  const boundaryCalls=mocks.request.mock.calls.length
  await act(async()=>{focusManager.setFocused(false);focusManager.setFocused(true);await Promise.resolve()})
  expect(mocks.request.mock.calls.length).toBeGreaterThan(boundaryCalls)
})
it('shows configured public identity, navigation, docs and a real contact link',async()=>{
  const current=data();current.settings={name:'配置站点',logoUrl:'/logo.png',about:'关于文字',footer:'页脚文字',docsLabel:'使用文档',contact:{label:'联系支持',url:'https://example.com/support',details:'工作日联系支持'},navigation:[{label:'发现作品',url:'/discover'}]};mocks.request.mockResolvedValue(current)
  mount(<SiteInformation/>);await screen.findByText('配置站点')
  expect(screen.getByRole('link',{name:'联系支持'}).getAttribute('href')).toBe('https://example.com/support')
  expect(screen.getByRole('link',{name:'使用文档'}).getAttribute('href')).toBe('/account/docs')
  expect(screen.getByRole('link',{name:'发现作品'}).getAttribute('href')).toBe('/discover')
})
it('reuses help keys/groups/section identity while preserving current policy-derived facts',()=>{
  const original=DOCS.find(doc=>doc.key==='quick-start')!
  const override={title:'新帮助标题',summary:'新帮助简介',sections:original.sections.map(section=>({...section,paragraphs:['管理员编辑的段落']}))}
  const docs=getAccountDocs(false,{'quick-start':override})
  const doc=docs.find(item=>item.key==='quick-start')!
  expect(doc).toMatchObject({key:original.key,group:original.group,title:'新帮助标题'})
  expect(doc.sections.map(section=>section.id)).toEqual(original.sections.map(section=>section.id))
  expect(doc.sections.find(section=>section.id==='register')!.paragraphs!.join('')).toContain('免费版套餐')
  expect(doc.sections.find(section=>section.id==='first-chapter')!.paragraphs).toEqual(['管理员编辑的段落'])
  expect(docs.find(item=>item.key==='credits')!.sections.some(section=>section.id==='reset')).toBe(false)
})
it('supports an unlimited publication and Escape, then restores focus to the workspace', async () => {
  const current = data()
  current.announcements[0].endsAt = null
  mocks.request.mockResolvedValue(current)
  mount(<><button data-studio-content-focus>创作内容</button><SiteAnnouncements scope="studio" /></>)
  const dialog = await screen.findByRole('dialog')
  expect(document.activeElement).toBe(dialog)
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '创作内容' }))
})
it('removes an open modal when the published version expires without opening another notice',async()=>{
 const current=data();mocks.request.mockResolvedValue(current);const client=mount(<SiteAnnouncements scope="studio"/>)
 expect(await screen.findByRole('dialog')).toBeTruthy()
 const now=Date.now()
 await act(async()=>client.setQueryData(['site-content','public'],{...current,serverNow:new Date(now).toISOString(),announcements:[{...current.announcements[0],endsAt:new Date(now-1).toISOString()}]}))
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
 expect(screen.queryByLabelText('站点公告')).toBeNull()
 expect(document.body.style.overflow).toBe('')
})
it('persists a TTL close across remounts and makes the exact expiry boundary visible again',async()=>{
 const start=Date.now(),clock=vi.spyOn(Date,'now').mockReturnValue(start),current=data()
 current.announcements[0].dismissal={mode:'ttl',seconds:60};mocks.request.mockResolvedValue(current)
 mount(<SiteAnnouncements scope="studio"/>);fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button',{name:'关闭'}))
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull())
 expect(localStorage.getItem('site-announcement-dismissals')).toContain('notice:1');cleanup()
 sessionStorage.clear()
 clock.mockReturnValue(start+59999);mocks.request.mockResolvedValue({...current,serverNow:new Date(start+59999).toISOString()})
 const client=mount(<SiteAnnouncements scope="studio"/>);await waitFor(()=>expect(client.getQueryData(['site-content','public'])).toBeDefined())
 expect(screen.queryByRole('dialog')).toBeNull();cleanup()
 clock.mockReturnValue(start+60000);mocks.request.mockResolvedValue({...current,serverNow:new Date(start+60000).toISOString()})
 mount(<SiteAnnouncements scope="studio"/>);expect(await screen.findByRole('dialog')).toBeTruthy()
})
it('keeps a close effective in the current view even when browser storage is unavailable',async()=>{
 mocks.request.mockResolvedValue(data());mount(<SiteAnnouncements scope="home"/>)
 const dialog = await screen.findByRole('dialog', { name: '服务通知' })
 vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw Error('storage unavailable')})
 fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
 await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
 expect(screen.queryByLabelText('站点公告')).toBeNull()
})

it('allows later Web versions after startup but defers while reading an announcement or editing', async () => {
  mocks.request.mockResolvedValue(data())
  mount(<><SiteAnnouncements scope="home" /><textarea aria-label="草稿" /></>)
  const allowed = () => document.dispatchEvent(new Event('chevoink:before-release-notice', { cancelable: true }))
  const dialog = await screen.findByRole('dialog', { name: '服务通知' })
  expect(allowed()).toBe(false)
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(allowed()).toBe(true)
  const editor = screen.getByLabelText('草稿')
  editor.focus()
  expect(allowed()).toBe(false)
  editor.blur()
  expect(allowed()).toBe(true)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  expect(allowed()).toBe(false)
})

it('does not repeat an automatic announcement when switching to studio or reloading the tab', async () => {
  const { markRead } = signedInAnnouncements(true)
  mount(<SiteAnnouncements scope="home" />)
  const dialog = await screen.findByRole('dialog', { name: '服务通知' })
  expect(sessionStorage.getItem(STARTUP_PROMPT_KEY)).toBe('1')
  cleanup()
  mount(<SiteAnnouncements scope="studio" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(markRead).not.toHaveBeenCalled()
  expect(dialog.hasAttribute('open')).toBe(false)
})

it('releases a copied tab scope without reopening an already claimed tab on reload', async () => {
  const held = new Set<string>()
  const request = async (name: string, _options: LockOptions, operation: LockGrantedCallback) => {
    if (held.has(name)) return operation(null)
    held.add(name)
    try { return await operation({ name, mode: 'exclusive' }) }
    finally { held.delete(name) }
  }
  vi.stubGlobal('navigator', { userAgent: 'Chrome', locks: { request } })
  const original = createBrowserStartupPrompt()
  original.start()
  expect(original.claim('announcement')).toBe(true)
  const copy = createBrowserStartupPrompt()
  copy.start()
  expect(copy.claim('announcement')).toBe(true)
  expect(original.claim('announcement')).toBe(false)
  window.dispatchEvent(new Event('pagehide'))
  await waitFor(() => expect(held.size).toBe(0))
  const refreshed = createBrowserStartupPrompt()
  refreshed.start()
  expect(refreshed.claim('announcement')).toBe(false)
  window.dispatchEvent(new Event('pagehide'))
})

it('displays the Android update instead of the home announcement and lets the user continue on the installed version', async () => {
  const { markRead } = signedInAnnouncements(true)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.19')
  const fetchUpdate = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
    latestVersionName: '1.0.20',
    url: 'https://chevoink.chevolink.com/download/chevoink-v1.0.20.apk',
    mandatory: false,
  }) })
  vi.stubGlobal('fetch', fetchUpdate)
  mount(<><SiteAnnouncements scope="home" /><StartupUpdatePrompt /></>)
  const update = await screen.findByRole('dialog', { name: '发现新版本 1.0.20' })
  expect(screen.getAllByRole('dialog')).toEqual([update])
  expect(fetchUpdate).toHaveBeenCalledTimes(1)
  fireEvent.click(within(update).getByRole('button', { name: '稍后再说' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(markRead).not.toHaveBeenCalled()
})

it('waits for an existing modal to close and keeps focus in an active editor', async () => {
  mocks.request.mockResolvedValue(data())
  const { getByRole } = render(<>
    <dialog open aria-label="当前弹窗">已有弹窗</dialog>
    <input aria-label="任务输入" />
    <button>继续阅读</button>
  </>)
  const existing = getByRole('dialog', { name: '当前弹窗' })
  const input = getByRole('textbox', { name: '任务输入' })
  mount(<SiteAnnouncements scope="home" />)
  await waitFor(() => expect(mocks.request).toHaveBeenCalled())
  expect(screen.queryByRole('dialog', { name: '服务通知' })).toBeNull()
  act(() => {
    input.focus()
    existing.removeAttribute('open')
  })
  expect(document.activeElement).toBe(input)
  expect(screen.queryByRole('dialog', { name: '服务通知' })).toBeNull()
  act(() => getByRole('button', { name: '继续阅读' }).focus())
  expect(await screen.findByRole('dialog', { name: '服务通知' })).toBeTruthy()
})

it('waits before presenting a manual update from settings when another modal is active', async () => {
  const { getByRole } = render(<>
    <button>检查更新</button>
    <dialog open aria-label="当前弹窗">已有弹窗</dialog>
  </>)
  const existing = getByRole('dialog', { name: '当前弹窗' })
  const invoker = getByRole('button', { name: '检查更新' }) as HTMLButtonElement
  render(<UpdatePrompt offer={{ platform: 'android', manifest: { latestVersionName: '1.0.20' } }}
    invoker={invoker} onDismiss={() => {}} />)
  const title = await screen.findByText('发现新版本 1.0.20')
  expect(title.closest('dialog')?.open).toBe(false)
  expect(screen.getAllByRole('dialog')).toEqual([existing])
  act(() => existing.removeAttribute('open'))
  expect(await screen.findByRole('dialog', { name: '发现新版本 1.0.20' })).toBeTruthy()
})

it('cycles Tab inside the centered dialog without reaching background controls',async()=>{
  mocks.request.mockResolvedValue(data())
  mount(<SiteAnnouncements scope="home"/>)
  const dialog = await screen.findByRole('dialog', { name: '服务通知' })
  await waitFor(() => expect(document.body.style.overflow).toBe('hidden'))
  const focusable = dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  last.focus()
  fireEvent.keyDown(last, { key: 'Tab' })
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(last)
})

const mandatoryManifest = {
  latestVersionName: '1.0.22',
  url: 'https://chevoink.chevolink.com/download/chevoink-v1.0.22.apk',
  mandatory: true,
  notes: '新功能',
}

it('enforces a verified Android update over an existing editor despite consumed startup budget, and preserves retry after download', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.21')
  sessionStorage.setItem(STARTUP_PROMPT_KEY, '1')
  let resolveManifest!: (value: unknown) => void
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { resolveManifest = resolve })))
  let back!: () => void
  const remove = vi.fn()
  const addListener = vi.fn(async (_event: string, callback: () => void) => { back = callback; return { remove } })
  vi.stubGlobal('Capacitor', { Plugins: { App: { addListener } } })
  const download = vi.spyOn(nativeApp, 'openExternalUrl').mockImplementationOnce(() => { throw Error('browser unavailable') }).mockImplementation(() => {})
  const view = render(<><dialog open aria-label="已有编辑器"><input aria-label="正在输入" defaultValue="保留草稿"/></dialog>
    <StartupPromptProvider><StartupUpdatePrompt /></StartupPromptProvider></>)
  const existing = screen.getByRole('textbox', { name: '正在输入' })
  existing.focus()
  await waitFor(() => expect(resolveManifest).toBeDefined())
  expect(screen.queryByRole('dialog', { name: '重要更新 1.0.22' })).toBeNull()
  await act(async () => resolveManifest({ ok: true, json: async () => mandatoryManifest }))
  const update = await screen.findByRole('dialog', { name: '重要更新 1.0.22' })
  const action = within(update).getByRole('button', { name: '立即更新' })
  expect(within(update).getAllByRole('button')).toEqual([action])
  expect(within(update).getByAltText('启创墨域 Chevoink 版本更新')).toBeTruthy()
  expect(within(update).getByText('需要更新启创墨域。当前版本已不再支持，请安装最新版后继续使用。')).toBeTruthy()
  expect(within(update).queryByText('新功能')).toBeNull()
  expect(download).not.toHaveBeenCalled()
  await waitFor(() => expect(addListener).toHaveBeenCalledWith('backButton', expect.any(Function)))
  const cancel = new Event('cancel', { cancelable: true })
  fireEvent(update, cancel); expect(cancel.defaultPrevented).toBe(true)
  fireEvent.keyDown(action, { key: 'Escape' })
  fireEvent.click(update, { clientX: -1, clientY: -1 })
  act(() => back())
  expect(update.getAttribute('open')).not.toBeNull()
  expect(update.dataset.phase).toBe('open')
  fireEvent.click(action)
  expect(download).toHaveBeenCalledExactlyOnceWith(mandatoryManifest.url)
  expect(within(update).getByRole('alert').textContent).toContain('暂时无法打开下载')
  expect((action as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(action)
  expect(download).toHaveBeenCalledTimes(2)
  window.dispatchEvent(new Event('focus'))
  document.dispatchEvent(new Event('visibilitychange'))
  expect(update.getAttribute('open')).not.toBeNull()
  expect(update.dataset.phase).toBe('open')
  expect((existing as HTMLInputElement).value).toBe('保留草稿')
  view.unmount()
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(1))
})

it('allows an unavailable manifest to recover on the native online event without a lock before verification', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.21')
  const fetchUpdate = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({ ok: true, json: async () => mandatoryManifest })
  vi.stubGlobal('fetch', fetchUpdate)
  mount(<StartupUpdatePrompt />)
  await waitFor(() => expect(fetchUpdate).toHaveBeenCalledTimes(1))
  await act(async () => {})
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => window.dispatchEvent(new Event('online')))
  expect(await screen.findByRole('dialog', { name: '重要更新 1.0.22' })).toBeTruthy()
  expect(fetchUpdate).toHaveBeenCalledTimes(2)
})

it.each([
  ['installed current version', 'Android ChevoinkApp/1.0.22', mandatoryManifest, true],
  ['ordinary Android browser', 'Android Chrome/143.0.0.0', mandatoryManifest, false],
  ['untrusted package URL', 'Android ChevoinkApp/1.0.21', { ...mandatoryManifest, url: 'https://example.test/wrong.apk' }, true],
])('never locks %s using mandatory manifest data without a verified newer native package', async (_scenario, ua, manifest, check) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua as string)
  const fetchUpdate = vi.fn().mockResolvedValue({ ok: true, json: async () => manifest })
  vi.stubGlobal('fetch', fetchUpdate)
  mount(<StartupUpdatePrompt />)
  if (check) await waitFor(() => expect(fetchUpdate).toHaveBeenCalledTimes(1))
  await act(async () => {})
  expect(screen.queryByRole('dialog')).toBeNull()
  if (!check) expect(fetchUpdate).not.toHaveBeenCalled()
})

it('refreshes only on a real native foreground transition and does not revive optional prompts or repeat a confirmed mandatory check', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.21')
  let hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const response = (manifest: typeof mandatoryManifest) => ({ ok: true, json: async () => manifest })
  const fetchUpdate = vi.fn()
    .mockResolvedValueOnce(response({ ...mandatoryManifest, latestVersionName: '1.0.21', url: 'https://chevoink.chevolink.com/download/chevoink-v1.0.21.apk' }))
    .mockResolvedValueOnce(response({ ...mandatoryManifest, mandatory: false }))
    .mockResolvedValueOnce(response(mandatoryManifest))
  vi.stubGlobal('fetch', fetchUpdate)
  mount(<StartupUpdatePrompt />)
  await waitFor(() => expect(fetchUpdate).toHaveBeenCalledTimes(1))
  await act(async () => {})
  const visibility = (value: boolean) => act(() => { hidden = value; document.dispatchEvent(new Event('visibilitychange')) })
  visibility(false)
  expect(fetchUpdate).toHaveBeenCalledTimes(1)
  visibility(true); visibility(false)
  await waitFor(() => expect(fetchUpdate).toHaveBeenCalledTimes(2))
  await act(async () => {})
  expect(screen.queryByRole('dialog')).toBeNull()
  visibility(false)
  expect(fetchUpdate).toHaveBeenCalledTimes(2)
  visibility(true); visibility(false)
  expect(await screen.findByRole('dialog', { name: '重要更新 1.0.22' })).toBeTruthy()
  visibility(true); visibility(false)
  await act(async () => {})
  expect(fetchUpdate).toHaveBeenCalledTimes(3)
  expect(screen.getByRole('dialog', { name: '重要更新 1.0.22' })).toBeTruthy()
})
