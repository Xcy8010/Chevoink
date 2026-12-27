// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import AuthPage from '../../src/app/routes/AuthPage'
import AppRouter, { AppRoutes } from '../../src/app/AppRouter'
import { requestSessionSignIn } from '../../src/app/session-activity'
import { ApiClientError } from '../../src/app/api-client'
import { requestStudioPhoneVerification } from '../../src/features/account/studio-phone-access'
import AuthPromptDialog from '../../src/components/ui/AuthPromptDialog'
import { useShellStore } from '../../src/store/useShellStore'
import type { AuthSessionPayload, User } from '../../shared/contracts'

const mocks = vi.hoisted(() => ({ home: vi.fn(), requestJson: vi.fn(), hydrateReadingSync: vi.fn(), toastError: vi.fn(), toastSuccess: vi.fn() }))
vi.mock('../../src/app/api-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/app/api-client')>(),
  requestJson: mocks.requestJson,
}))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ error: mocks.toastError, success: mocks.toastSuccess }) }))
vi.mock('../../src/components/layout/AppShell', () => ({ default: () => null }))
vi.mock('../../src/features/home/reading-sync', () => ({ hydrateReadingSync: mocks.hydrateReadingSync }))
vi.mock('../../src/app/route-config', async () => {
  const { Link } = await import('react-router-dom')
  const { default: EmailAccountSettings } = await import('../../src/app/routes/settings/EmailAccountSettings')
  const { default: LegalPage } = await import('../../src/features/site-content/LegalPage')
  const { useShellStore: useFixtureShellStore } = await import('../../src/store/useShellStore')
  function Home() { mocks.home(); return <p>首页内容</p> }
  function AccountSettings() {
    const user = useFixtureShellStore(state => state.sessionUser)
    return user && <EmailAccountSettings user={user} />
  }
  return {
    appRoutes: [
      { path: '/', useShell: false, element: <Home /> },
      { path: '/welcome', useShell: false, element: <p>欢迎页内容</p> },
      { path: '/appeal', useShell: false, element: <p>独立申诉页</p> },
      { path: '/report', useShell: false, element: <p>公众举报页</p> },
      { path: '/me', useShell: false, element: <><p>个人中心内容</p><Link to="/studio/novel/n1">进入创作区</Link><Link to="/administrator">普通页面</Link><Link to="/login">登录</Link><Link to="/register">注册</Link></> },
      { path: '/settings', useShell: false, element: <AccountSettings /> },
      { path: '/studio/novel/:novelId', useShell: false, element: <><p>创作内容</p><Link to="/me">返回个人中心</Link></> },
      { path: '/admin', useShell: false, element: <button type="button">管理操作</button> },
      { path: '/admin/app-releases', useShell: false, element: <button type="button">管理操作</button> },
      { path: '/administrator', useShell: false, element: <p>普通页面内容</p> },
      { path: '/account/docs', useShell: false, element: <p>帮助内容</p> },
      { path: '/legal', useShell: false, element: <LegalPage /> },
    ],
  }
})

const published = { terms: { id: 'terms-1' }, privacy: { id: 'privacy-1' }, registrationAvailable: true }
const unavailable = { terms: null, privacy: null, registrationAvailable: false }
const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
const legacyUser = {
  id: 'viewer',
  nickname: '读者',
  email: 'reader@example.com',
  emailAuthEnabled: true,
  emailVerified: false,
  phoneVerified: false,
  accountSetupStep: null,
} as User
const phoneOnlyUser: User = { ...legacyUser, email: null, phone: '+8613800000000', phoneVerified: true, role: 'admin' }

function mount(mode: 'login' | 'register', legal: typeof published | typeof unavailable = published) {
  mocks.requestJson.mockImplementation(async (path) => {
    if (path === '/api/auth/options') return { emailAuthEnabled: false }
    if (path === '/api/auth/legal-policies') return { legal }
    throw new Error('synthetic form submission')
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={client}><MemoryRouter><AuthPage mode={mode} onClose={vi.fn()} /></MemoryRouter></QueryClientProvider>)
}

function mountApp(path: string, user?: User) {
  if (user) useShellStore.setState({ authStatus: 'authenticated', sessionUser: user })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  window.history.replaceState(null, '', path)
  render(<AppRouter><QueryClientProvider client={client}><AppRoutes /></QueryClientProvider></AppRouter>)
}

it.each([
  { emailAuthEnabled: true, label: '服务条款', input: '邮箱或手机号', entered: 'a', title: '合成服务条款', browserBack: false },
  { emailAuthEnabled: true, label: '隐私政策', input: '邮箱或手机号', entered: 'local@example.test', title: '合成隐私政策', browserBack: true },
  { emailAuthEnabled: false, label: '隐私政策', input: '手机号', entered: '13800000000', title: '合成隐私政策', browserBack: false },
])('returns from $label without opening a tab, dropping the identifier, or focusing the mobile keyboard (email auth $emailAuthEnabled)', async ({ emailAuthEnabled, label, input, entered, title, browserBack }) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Android')
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const policy = (id: string, title: string) => ({ id, contentVersion: 1, payload: { title, effectiveAt: '2026-01-01T00:00:00Z', body: '验收用合成政策' } })
  mocks.requestJson.mockImplementation(async (path) => {
    if (path === '/api/auth/options') return { emailAuthEnabled }
    if (path === '/api/auth/legal-policies') return { legal: { registrationAvailable: true, terms: policy('terms', '合成服务条款'), privacy: policy('privacy', '合成隐私政策') } }
    if (path === '/api/site-content') return { settings: null }
    throw new Error('unexpected auth operation: ' + path)
  })
  mountApp('/register?redirect=%2Fwelcome')
  const heading = await screen.findByRole('heading', { name: /创建|注册/ })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  const formDialog = screen.getByRole('dialog')
  const dialog = within(formDialog)
  const field = emailAuthEnabled ? dialog.getByLabelText(input) : dialog.getByPlaceholderText(input)
  fireEvent.change(field, { target: { value: entered } })
  const policyLink = await dialog.findByRole('link', { name: label })
  expect(policyLink.getAttribute('target')).toBeNull()
  fireEvent.click(policyLink)
  expect(await screen.findByRole('heading', { name: title })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(window.location.pathname).toBe('/legal')
  if (browserBack) window.history.back()
  else fireEvent.click(screen.getByRole('button', { name: '返回' }))
  const returnedDialog = await screen.findByRole('dialog')
  expect(returnedDialog).toBe(formDialog)
  const returned = within(returnedDialog)
  expect((emailAuthEnabled ? returned.getByLabelText(input) : returned.getByPlaceholderText(input))).toHaveProperty('value', entered)
  expect(window.location.pathname + window.location.search).toBe('/register?redirect=%2Fwelcome')
  expect(open).not.toHaveBeenCalled()
  expect(mocks.requestJson.mock.calls.some(([path]) => path.endsWith('/send-code') || path === '/api/auth/captcha')).toBe(false)
})

function submitEmailBinding(dialog: HTMLElement, email: string) {
  const fields = within(dialog)
  fireEvent.change(fields.getByRole('textbox', { name: '邮箱' }), { target: { value: email } })
  fireEvent.change(fields.getByRole('textbox', { name: '验证码' }), { target: { value: '123456' } })
  fireEvent.click(fields.getByRole('button', { name: '验证并绑定' }))
}

it.each([true, false])('opens real sign-in after expiry and returns to the private location only for its owner (same=%s)', async same => {
  const owner = { ...legacyUser, emailVerified: true, phoneVerified: true }
  const path = '/studio/novel/n1?chapter=preview#cursor'
  mocks.requestJson.mockImplementation(async path => path === '/api/auth/options' ? { emailAuthEnabled: true } : { legal: published })
  mountApp(path, owner)
  expect(await screen.findByText('创作内容')).toBeTruthy()
  const savedFor: string[] = []
  window.addEventListener('chevoink:session-expired', () => savedFor.push(useShellStore.getState().sessionUser!.id), { once: true })
  act(requestSessionSignIn)
  expect(await screen.findByRole('dialog', { name: '登录启创墨域' })).toBeTruthy()
  expect(new URLSearchParams(window.location.search).get('redirect')).toBe(path)
  expect(savedFor).toEqual([owner.id])
  expect(screen.queryByText('创作内容')).toBeNull()
  act(() => useShellStore.getState().setAuthenticated({ user: same ? owner : { ...owner, id: 'another-verified-account' } }))
  await waitFor(() => expect(window.location.pathname + window.location.search + window.location.hash).toBe(same ? path : '/'))
})

it.each([['/appeal', '独立申诉页'], ['/report', '公众举报页']])('keeps the public governance route available when the ordinary session expires (%s)', async (path, label) => {
  mountApp(path, { ...legacyUser, emailVerified: true, phoneVerified: true })
  expect(await screen.findByText(label)).toBeTruthy()
  act(requestSessionSignIn)
  expect(useShellStore.getState().authStatus).toBe('guest')
  expect(window.location.pathname).toBe(path)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText(label)).toBeTruthy()
})

async function requestLoginCode(identifier: string) {
  const login = await screen.findByRole('dialog', { name: '登录启创墨域' })
  const fields = within(login)
  fireEvent.click(fields.getByRole('button', { name: '验证码登录' }))
  fireEvent.change(fields.getByLabelText('邮箱或手机号'), { target: { value: identifier } })
  fireEvent.click(fields.getByRole('button', { name: '获取验证码' }))
  return login
}

async function submitAuthCaptcha(dialog: HTMLElement) {
  const fields = within(dialog)
  await fields.findByAltText('图形验证码')
  fireEvent.change(fields.getByRole('textbox', { name: '图中的数字和字母' }), { target: { value: 'AB12' } })
  fireEvent.click(fields.getByRole('button', { name: '确认并发送' }))
}

function expectNoLoginCodeReceipt(login: HTMLElement) {
  expect(within(login).getByRole('button', { name: '获取验证码' })).toBeTruthy()
  expect(within(login).queryByText('请求已提交，请查看收件箱或短信。')).toBeNull()
  expect(within(login).queryByRole('button', { name: /后重发/ })).toBeNull()
  expect(screen.queryByRole('dialog', { name: '完成人机验证' })).toBeNull()
  expect(mocks.toastSuccess).not.toHaveBeenCalled()
  expect(mocks.toastError).not.toHaveBeenCalled()
}

it.each(['取消', '前往创建'] as const)('offers email registration and handles %s for an unused login address', async action => {
  mocks.requestJson.mockImplementation(async (path, init) => {
    if (path === '/api/auth/options') return { emailAuthEnabled: true }
    if (path === '/api/auth/legal-policies') return { legal: published }
    if (path === '/api/auth/login/code-check') {
      if (JSON.parse(init.body).intent === 'register') return { ok: true, next: 'register' }
      throw new ApiClientError('当前邮箱未创建账户。', 404, undefined, 'AUTH_EMAIL_NOT_REGISTERED')
    }
    if (path === '/api/auth/captcha') return { captchaId: 'captcha-register', imageBase64: 'data:image/png;base64,AA==' }
    if (path === '/api/auth/email/send-code') return { ok: true, expireInSeconds: 300, cooldownSeconds: 60 }
    throw new Error('unexpected path ' + path)
  })
  const email = 'Author@example.test'
  mountApp('/login?redirect=%2Fme&ref=author')
  const login = await requestLoginCode(email)
  const prompt = await screen.findByRole('dialog', { name: '当前邮箱未创建账户，是否前往创建？' })
  expect(within(prompt).getByRole('button', { name: '取消' })).toBeTruthy()
  expect(within(prompt).getByRole('button', { name: '前往创建' })).toBeTruthy()
  expectNoLoginCodeReceipt(login)
  expect(mocks.requestJson).toHaveBeenCalledWith('/api/auth/login/code-check', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ identifier: email }),
  }))
  expect(mocks.requestJson.mock.calls.filter(([path]) => path === '/api/auth/captcha' || path.endsWith('/send-code'))).toHaveLength(0)

  fireEvent.click(within(prompt).getByRole('button', { name: action }))
  if (action === '取消') {
    expect(window.location.pathname).toBe('/login')
    expect(screen.queryByRole('dialog', { name: '当前邮箱未创建账户，是否前往创建？' })).toBeNull()
    expect(within(login).getByLabelText<HTMLInputElement>('邮箱或手机号').value).toBe(email)
    return
  }

  const register = await screen.findByRole('dialog', { name: '创建账户' })
  expect(within(register).getByLabelText<HTMLInputElement>('邮箱或手机号').value).toBe(email)
  expect(window.location.pathname).toBe('/register')
  expect(new URLSearchParams(window.location.search).get('ref')).toBe('AUTHOR')
  expect(window.location.search).not.toContain('Author')
  expect(screen.queryByRole('dialog', { name: '完成人机验证' })).toBeNull()
  expect(mocks.requestJson.mock.calls.filter(([path]) => path === '/api/auth/captcha' || path.endsWith('/send-code'))).toHaveLength(0)
  fireEvent.click(within(register).getByRole('button', { name: '获取验证码' }))
  const registrationCaptcha = await screen.findByRole('dialog', { name: '完成人机验证' })
  await submitAuthCaptcha(registrationCaptcha)
  expect(await within(register).findByRole('button', { name: /后重发/ })).toBeTruthy()
  expect(mocks.requestJson).toHaveBeenCalledWith('/api/auth/email/send-code', {
    method: 'POST', body: JSON.stringify({ email, purpose: 'register', captchaId: 'captcha-register', captchaAnswer: 'AB12' }),
  })
})

it.each(['前往登录', '去注册'] as const)('returns to login or opens email registration via %s for an unbound phone', async action => {
  mocks.requestJson.mockImplementation(async path => {
    if (path === '/api/auth/options') return { emailAuthEnabled: true }
    if (path === '/api/auth/legal-policies') return { legal: published }
    if (path === '/api/auth/login/code-check') throw new ApiClientError('当前手机号未绑定任何账号。', 404, undefined, 'AUTH_PHONE_NOT_BOUND')
    throw new Error('unexpected path ' + path)
  })
  mountApp('/login')
  const phone = '13912345678'
  const login = await requestLoginCode(phone)
  const prompt = await screen.findByRole('dialog', {
    name: '当前手机号未绑定任何账号。您可以登录已有账号进行绑定，如果还没有账号，请先注册。',
  })
  expect(within(prompt).getByRole('button', { name: '前往登录' })).toBeTruthy()
  expect(within(prompt).getByRole('button', { name: '去注册' })).toBeTruthy()
  expectNoLoginCodeReceipt(login)

  fireEvent.click(within(prompt).getByRole('button', { name: action }))
  if (action === '前往登录') {
    expect(window.location.pathname).toBe('/login')
    expect(within(login).getByLabelText<HTMLInputElement>('邮箱或手机号').value).toBe(phone)
    expect(prompt.isConnected).toBe(false)
  } else {
    const register = await screen.findByRole('dialog', { name: '创建账户' })
    expect(within(register).getByLabelText<HTMLInputElement>('邮箱或手机号').value).toBe(phone)
    expect(screen.queryByRole('dialog', { name: '完成人机验证' })).toBeNull()
    expect(window.location.pathname).toBe('/register')
  }
  expect(mocks.requestJson).toHaveBeenCalledWith('/api/auth/login/code-check', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ identifier: '+86' + phone }),
  }))
  expect(mocks.requestJson.mock.calls.filter(([path]) => path === '/api/auth/captcha' || path.endsWith('/send-code'))).toHaveLength(0)
})

it.each([
  ['author@example.test', '/api/auth/email/send-code'],
  ['13912345678', '/api/auth/sms/send-code'],
])('starts the ordinary login code cooldown for a registered identifier (%s)', async (identifier, sendPath) => {
  mocks.requestJson.mockImplementation(async path => {
    if (path === '/api/auth/options') return { emailAuthEnabled: true }
    if (path === '/api/auth/legal-policies') return { legal: published }
    if (path === '/api/auth/login/code-check') return { ok: true }
    if (path === '/api/auth/captcha') return { captchaId: 'captcha-login', imageBase64: 'data:image/png;base64,AA==' }
    if (path === sendPath) return { ok: true, expireInSeconds: 300, cooldownSeconds: 60 }
    throw new Error('unexpected path ' + path)
  })
  mountApp('/login')
  const login = await requestLoginCode(identifier)
  const captcha = await screen.findByRole('dialog', { name: '完成人机验证' })
  expect(mocks.requestJson.mock.calls.filter(([path]) => path === sendPath)).toHaveLength(0)
  await submitAuthCaptcha(captcha)
  expect(await within(login).findByRole('button', { name: /后重发/ })).toBeTruthy()
  expect(mocks.toastSuccess).toHaveBeenCalledWith('验证码请求已提交，请查收。')
})

it.each(['Author@example.test', '13912345678', 'x', '  x  '])('prefills login after returning from registration with %s', async identifier => {
  mocks.requestJson.mockImplementation(async path => {
    if (path === '/api/auth/options') return { emailAuthEnabled: true }
    if (path === '/api/auth/legal-policies') return { legal: published }
    throw new Error('unexpected path ' + path)
  })
  mountApp('/register?redirect=%2Fwelcome&ref=AUTHOR')
  const register = await screen.findByRole('dialog', { name: '创建账户' })
  fireEvent.change(within(register).getByLabelText('邮箱或手机号'), { target: { value: identifier } })
  fireEvent.click(within(register).getByRole('link', { name: '返回登录' }))

  const login = await screen.findByRole('dialog', { name: '登录启创墨域' })
  expect(within(login).getByLabelText<HTMLInputElement>('邮箱或手机号').value).toBe(identifier)
  expect(window.location.pathname).toBe('/login')
  expect(new URLSearchParams(window.location.search).get('redirect')).toBe('/welcome')
  expect(new URLSearchParams(window.location.search).get('ref')).toBe('AUTHOR')
  expect(window.location.href).not.toContain(identifier)
  expect(screen.queryByRole('dialog', { name: '完成人机验证' })).toBeNull()
  expect(mocks.requestJson.mock.calls.some(([path]) => path === '/api/auth/captcha' || path.endsWith('/send-code'))).toBe(false)
})

it.each([
  ['x', '还没有账户？点击创建！', '创建账户'],
  ['x', '找回密码', '找回密码'],
  ['arbitrary@example.test', '找回密码', '找回密码'],
  ['13912345678', '找回密码', '找回密码'],
])('carries %s verbatim from login via %s', async (identifier, linkName, nextTitle) => {
  mocks.requestJson.mockImplementation(async path => {
    if (path === '/api/auth/options') return { emailAuthEnabled: true }
    if (path === '/api/auth/legal-policies') return { legal: published }
    throw new Error('unexpected path ' + path)
  })
  mountApp('/login?redirect=%2Fme&ref=AUTHOR')
  const login = await screen.findByRole('dialog', { name: '登录启创墨域' })
  fireEvent.change(within(login).getByLabelText('邮箱或手机号'), { target: { value: identifier } })
  fireEvent.click(within(login).getByRole('link', { name: linkName }))
  const dialog = await screen.findByRole('dialog', { name: nextTitle })
  expect(within(dialog).getByLabelText<HTMLInputElement>('邮箱或手机号').value).toBe(identifier)
  const send = within(dialog).getByRole<HTMLButtonElement>('button', { name: '获取验证码' })
  expect(send.disabled).toBe(identifier.length === 1)
  expect(screen.queryByRole('dialog', { name: '完成人机验证' })).toBeNull()
  expect(mocks.requestJson.mock.calls.some(([path]) => path === '/api/auth/captcha' || path.endsWith('/send-code'))).toBe(false)
  expect(new URLSearchParams(window.location.search).get('redirect')).toBe('/me')
})

it.each([
  ['member@example.test', '/api/auth/email', { email: 'member@example.test' }],
  ['19900008742', '/api/auth/sms', { phone: '+8619900008742' }],
])('signs in with a login code from the creation dialog for %s', async (identifier, prefix, identity) => {
  const session: AuthSessionPayload = {
    user: { ...legacyUser, emailVerified: true, phoneVerified: true },
    tokens: { accessToken: 'access', refreshToken: 'refresh', expiresInSeconds: 3600 },
  }
  mocks.requestJson.mockImplementation(async path => {
    if (path === '/api/auth/options') return { emailAuthEnabled: true }
    if (path === '/api/auth/legal-policies') return { legal: unavailable }
    if (path === '/api/auth/login/code-check') return { ok: true, next: 'login' }
    if (path === '/api/auth/captcha') return { captchaId: 'captcha-inline', imageBase64: 'data:image/png;base64,AA==' }
    if (path === prefix + '/send-code') return { ok: true, expireInSeconds: 300, cooldownSeconds: 60 }
    if (path === prefix + '/login') return session
    throw new Error('unexpected path ' + path)
  })
  mountApp('/register?redirect=%2Fme')
  const dialog = await screen.findByRole('dialog', { name: '创建账户' })
  fireEvent.change(within(dialog).getByLabelText('邮箱或手机号'), { target: { value: identifier } })
  fireEvent.click(within(dialog).getByRole('button', { name: '获取验证码' }))
  const firstPrompt = await screen.findByRole('dialog', { name: '此账号已存在，继续登录？' })
  expect(mocks.requestJson.mock.calls.some(([path]) => path === '/api/auth/captcha' || path.endsWith('/send-code'))).toBe(false)
  fireEvent.click(within(firstPrompt).getByRole('button', { name: '取消' }))
  expect(within(dialog).getByLabelText<HTMLInputElement>('邮箱或手机号').value).toBe(identifier)
  fireEvent.click(within(dialog).getByRole('button', { name: '获取验证码' }))
  const prompt = await screen.findByRole('dialog', { name: '此账号已存在，继续登录？' })
  fireEvent.click(within(prompt).getByRole('button', { name: '继续登录' }))
  const login = await screen.findByRole('dialog', { name: '登录启创墨域' })
  expect(login).toBe(dialog)
  expect(window.location.pathname).toBe('/register')
  expect(within(login).queryByRole('checkbox')).toBeNull()
  const captcha = await screen.findByRole('dialog', { name: '完成人机验证' })
  expect(mocks.requestJson.mock.calls.some(([path]) => path.endsWith('/send-code'))).toBe(false)
  await submitAuthCaptcha(captcha)
  expect(await within(login).findByRole('button', { name: /后重发/ })).toBeTruthy()
  expect(mocks.requestJson).toHaveBeenCalledWith(prefix + '/send-code', {
    method: 'POST', body: JSON.stringify({ ...identity, purpose: 'login', captchaId: 'captcha-inline', captchaAnswer: 'AB12' }),
  })
  expect(mocks.requestJson.mock.calls.some(([path]) => path.endsWith('/login'))).toBe(false)
  fireEvent.change(within(login).getByLabelText('验证码'), { target: { value: '123456' } })
  fireEvent.click(within(login).getByRole('button', { name: '登录', exact: true }))
  await waitFor(() => expect(window.location.pathname).toBe('/me'))
  expect(mocks.requestJson).toHaveBeenCalledWith(prefix + '/login', {
    method: 'POST', body: JSON.stringify({ ...identity, code: '123456' }),
  })
  expect(mocks.requestJson.mock.calls.some(([path]) => path.endsWith('/register'))).toBe(false)
})

function expectNewPasswordHint(dialog: HTMLElement, label: string) {
  const fields = within(dialog)
  const password = fields.getByLabelText(label) as HTMLInputElement
  const hint = fields.getByText('6 至 128 个字符')
  expect(password.getAttribute('aria-describedby')).toBe(hint.id)
  expect([password.minLength, password.maxLength]).toEqual([6, 128])
}

beforeEach(() => {
  mocks.requestJson.mockReset()
  mocks.toastError.mockReset()
  mocks.toastSuccess.mockReset()
  mocks.hydrateReadingSync.mockReset().mockResolvedValue(false)
  useShellStore.getState().setGuest()
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
})
afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
  if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  window.history.replaceState(null, '', '/')
})

it.each(['login', 'register'] as const)('aligns policy consent on %s and submits only after checking the current policies', async (mode) => {
  mount(mode)
  const registering = mode === 'register'
  const checkbox = await screen.findByRole('checkbox', { name: /我已阅读并同意/ }) as HTMLInputElement
  expect(checkbox.parentElement?.classList.contains('justify-center')).toBe(!registering)
  expect(checkbox.parentElement?.classList.contains('items-center')).toBe(true)
  expect(screen.getByRole('link', { name: '服务条款' }).getAttribute('href')).toBe('/legal?kind=terms')
  expect(screen.getByRole('link', { name: '隐私政策' }).getAttribute('href')).toBe('/legal?kind=privacy')

  const submit = screen.getByRole('button', { name: registering ? '完成注册' : '登录', exact: true }) as HTMLButtonElement
  const form = submit.closest('form')!
  fireEvent.change(screen.getByPlaceholderText('手机号'), { target: { value: '13800000000' } })
  fireEvent.change(screen.getByPlaceholderText(registering ? '6 位验证码' : '密码'), { target: { value: '123456' } })
  expect(checkbox.checked).toBe(false)
  expect(submit.disabled).toBe(true)
  fireEvent.submit(form)
  expect(mocks.requestJson.mock.calls.every(([, init]) => !init?.method)).toBe(true)

  fireEvent.click(checkbox)
  expect(checkbox.checked).toBe(true)
  expect(submit.disabled).toBe(false)
  fireEvent.submit(form)
  const expected = registering
    ? { phone: '+8613800000000', code: '123456', legalConsent: { termsVersionId: 'terms-1', privacyVersionId: 'privacy-1' } }
    : { phone: '+8613800000000', password: '123456' }
  await waitFor(() => expect(mocks.requestJson).toHaveBeenLastCalledWith(
    registering ? '/api/auth/sms/register' : '/api/auth/login',
    { method: 'POST', body: JSON.stringify(expected) },
  ))
})

it('keeps existing account password login available when policies are unpublished', async () => {
  mount('login', unavailable)
  await waitFor(() => expect((screen.getByRole('button', { name: '登录', exact: true }) as HTMLButtonElement).disabled).toBe(false))
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('registers by email with the current legal versions and preserves the referral', async () => {
  mocks.requestJson.mockImplementation(async (path) => {
    if (path === '/api/auth/options') return { emailAuthEnabled: true }
    if (path === '/api/auth/legal-policies') return { legal: published }
    throw new Error('synthetic registration')
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/register?ref=abc']}>
    <AuthPage mode="register" onClose={vi.fn()} />
  </MemoryRouter></QueryClientProvider>)
  const submit = await screen.findByRole('button', { name: '注册', exact: true }) as HTMLButtonElement
  expect(submit.disabled).toBe(true)
  expect(screen.getByText('新账户使用邮箱注册。')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: '邮箱或手机号' }), { target: { value: 'reader@example.com' } })
  fireEvent.change(screen.getByRole('textbox', { name: '验证码' }), { target: { value: '123456' } })
  fireEvent.click(await screen.findByRole('checkbox', { name: /我已阅读并同意/ }))
  fireEvent.submit(submit.closest('form')!)
  await waitFor(() => expect(mocks.requestJson).toHaveBeenLastCalledWith('/api/auth/email/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'reader@example.com', code: '123456', legalConsent: { termsVersionId: 'terms-1', privacyVersionId: 'privacy-1' }, referralCode: 'ABC' }),
  }))
  expect((await screen.findByRole('alert')).textContent).toBe('暂时无法完成，请稍后重试。')
  expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith('暂时无法完成，请稍后重试。')
  expect(mocks.toastSuccess).not.toHaveBeenCalled()
})

it('opens the signup code help without requesting a verification code', async () => {
  mocks.requestJson.mockImplementation(async path => path === '/api/auth/options' ? { emailAuthEnabled: true } : { legal: published })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={client}><MemoryRouter><AuthPage mode="register" onClose={vi.fn()} /></MemoryRouter></QueryClientProvider>)
  const trigger = await screen.findByRole('button', { name: '收不到验证码' })
  const registration = screen.getByRole('dialog', { name: '创建账户' })
  trigger.focus()
  fireEvent.click(trigger)
  const help = screen.getByRole('dialog', { name: '收不到验证码' })
  expect(within(help).getByText('chevoink@chevolink.com')).toBeTruthy()
  expect(mocks.requestJson.mock.calls.every(([path]) => !path.includes('send-code'))).toBe(true)
  fireEvent.click(within(help).getByRole('button', { name: '知道了' }))
  expect(screen.queryByRole('dialog', { name: '收不到验证码' })).toBeNull()
  expect(screen.getByRole('dialog', { name: '创建账户' })).toBe(registration)
  expect(document.activeElement).toBe(trigger)
})

it.each(['/admin', '/admin/', '/AdMiN/app-releases'])('leaves administrative controls available at %s', path => {
  mountApp(path, { ...phoneOnlyUser, accountSetupStep: 1 })
  const action = screen.getByRole('button', { name: '管理操作' })
  action.focus()
  expect(document.activeElement).toBe(action)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each([
  { path: '/account/docs?doc=faq#doc-security', content: '帮助内容' },
  { path: '/legal?kind=terms', content: '用户协议' },
])('keeps $path available to accounts awaiting binding', ({ path, content }) => {
  mocks.requestJson.mockImplementation(async request => request === '/api/auth/legal-policies' ? { legal: unavailable } : { settings: null })
  mountApp(path, phoneOnlyUser)
  expect(screen.getByText(content)).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each(['/login', '/register'])('redirects a signed-in session at %s and still requires email binding', async path => {
  mountApp(path, phoneOnlyUser)
  expect(await screen.findByText('个人中心内容')).toBeTruthy()
  expect(window.location.pathname).toBe('/me')
  expect(window.history.state.idx).toBe(0)
  expect(screen.getAllByRole('dialog')).toEqual([screen.getByRole('dialog', { name: '请先绑定邮箱' })])
  expect(mocks.requestJson).not.toHaveBeenCalled()
  expect(mocks.toastSuccess).not.toHaveBeenCalled()
})

it.each(['login', 'register'])('never mounts Home when the session remounts during %s from Welcome', async mode => {
  const target = '/welcome?from=header#explore'
  mocks.home.mockClear()
  mountApp('/' + mode + '?redirect=' + encodeURIComponent(target), { ...legacyUser, emailVerified: true })
  expect(await screen.findByText('欢迎页内容')).toBeTruthy()
  await waitFor(() => expect(location.pathname + location.search + location.hash).toBe(target))
  expect(mocks.home).not.toHaveBeenCalled()
})

it('returns a restored session to its full destination and still requires studio phone verification', async () => {
  const target = '/studio/novel/n1?panel=draft#chapter-2'
  act(() => useShellStore.setState({ authStatus: 'checking' }))
  mountApp('/login?redirect=' + encodeURIComponent(target))
  expect(mocks.requestJson).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => useShellStore.getState().syncSessionUser({ user: { ...legacyUser, emailVerified: true, studioPhoneVerificationRequired: true } }))
  expect(await screen.findByRole('dialog', { name: '欢迎来到创作区' })).toBeTruthy()
  expect(window.location.pathname + window.location.search + window.location.hash).toBe(target)
  expect(screen.getByText('创作内容')).toBeTruthy()
  expect(mocks.toastSuccess).not.toHaveBeenCalled()
})

it.each([
  'https://external.invalid/path',
  '//external.invalid/path',
  String.raw`/\external.invalid/path`,
  '/.//external.invalid/path',
  '/login',
  '/REGISTER///?redirect=%2Fme#login',
  '/community/../login',
  '/%6cogin',
])('falls back to the personal center for the return target %s', async target => {
  mountApp('/login?redirect=' + encodeURIComponent(target), { ...legacyUser, emailVerified: true })
  expect(await screen.findByText('个人中心内容')).toBeTruthy()
  expect(window.location.pathname + window.location.search + window.location.hash).toBe('/me')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each([
  { emailAuthEnabled: true, registered: false, endpoint: '/api/auth/login' },
  { emailAuthEnabled: false, registered: false, endpoint: '/api/auth/login' },
  { emailAuthEnabled: true, registered: true, endpoint: '/api/auth/email/register' },
  { emailAuthEnabled: false, registered: true, endpoint: '/api/auth/sms/register' },
])('returns after $endpoint with one success toast and no confirmation dialog (email auth $emailAuthEnabled)', async ({
  emailAuthEnabled, registered, endpoint,
}) => {
  const target = '/administrator?tab=recent#latest'
  mocks.requestJson.mockImplementation(async path => {
    if (path === '/api/auth/options') return { emailAuthEnabled }
    if (path === '/api/auth/legal-policies') return { legal: published }
    if (path === endpoint) return {
      user: { ...legacyUser, emailAuthEnabled, emailVerified: true },
      tokens: { accessToken: 'access', refreshToken: 'refresh', expiresInSeconds: 3600 },
    }
    throw new Error('unexpected auth operation')
  })
  mountApp((registered ? '/register' : '/login') + '?redirect=' + encodeURIComponent(target))
  const form = await screen.findByRole('dialog', { name: registered ? '创建账户' : '登录启创墨域' })
  const fields = within(form)
  const identifier = emailAuthEnabled
    ? fields.getByLabelText('邮箱或手机号')
    : fields.getByPlaceholderText('手机号')
  fireEvent.change(identifier, { target: { value: emailAuthEnabled ? 'reader@example.com' : '13800000000' } })
  const credential = registered ? fields.getByPlaceholderText('6 位验证码')
    : emailAuthEnabled ? fields.getByLabelText('登录密码') : fields.getByPlaceholderText('密码')
  fireEvent.change(credential, { target: { value: '123456' } })
  if (registered || !emailAuthEnabled) fireEvent.click(await fields.findByRole('checkbox', { name: /我已阅读并同意/ }))
  fireEvent.click(fields.getByRole('button', { name: registered ? emailAuthEnabled ? '注册' : '完成注册' : '登录', exact: true }))

  expect(await screen.findByText('普通页面内容')).toBeTruthy()
  expect(window.location.pathname + window.location.search + window.location.hash).toBe(target)
  expect(window.history.state.idx).toBe(0)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith(registered ? '注册成功。你可以稍后完善个人资料。' : '登录成功。')
})

it.each([['登录', '登录启创墨域'], ['注册', '创建账户']])('opens %s over the page that launched it', async (linkName, title) => {
  mocks.requestJson.mockImplementation(async request => request === '/api/auth/options' ? { emailAuthEnabled: true } : { legal: published })
  mountApp('/me')
  const background = screen.getByText('个人中心内容')
  fireEvent.click(screen.getByRole('link', { name: linkName }))
  const dialog = await screen.findByRole('dialog', { name: title })
  expect(screen.getByText('个人中心内容')).toBe(background)
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  expect(window.location.pathname).toBe('/me')
  expect(screen.getByText('个人中心内容')).toBe(background)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('forwards the current route including its fragment from the login prompt', () => {
  const close = vi.fn()
  function Destination() {
    const location = useLocation()
    return <output>{location.pathname + location.search}</output>
  }
  const target = '/reader/story?mode=scroll#paragraph-3'
  render(<MemoryRouter initialEntries={[target]}>
    <Destination />
    <AuthPromptDialog open onClose={close} />
  </MemoryRouter>)
  const prompt = screen.getByRole('dialog', { name: '登录后继续' })
  expect(prompt.getAttribute('aria-describedby')).toBe(within(prompt).getByText(/登录或注册后/).id)
  fireEvent.click(within(prompt).getByRole('button', { name: '去登录' }))
  expect(screen.getByText('/login?redirect=' + encodeURIComponent(target))).toBeTruthy()
  expect(close).toHaveBeenCalledTimes(1)
})

it('restores reading progress after an existing user without email logs in', async () => {
  mocks.requestJson.mockImplementation(async request => {
    if (request === '/api/auth/options') return { emailAuthEnabled: true }
    if (request === '/api/auth/legal-policies') return { legal: published }
    if (request === '/api/auth/login') return {
      user: phoneOnlyUser,
      tokens: { accessToken: 'access', refreshToken: 'refresh', expiresInSeconds: 3600 },
    }
    throw new Error('unexpected auth operation')
  })
  mountApp('/login')
  const login = await screen.findByRole('dialog', { name: '登录启创墨域' })
  expect(within(login).getByRole('link', { name: '找回密码' })).toBeTruthy()
  fireEvent.change(within(login).getByPlaceholderText('请输入您的邮箱或手机号'), { target: { value: '13800000000' } })
  fireEvent.change(within(login).getByPlaceholderText('请输入您的密码'), { target: { value: '123456' } })
  fireEvent.click(within(login).getByRole('button', { name: '登录', exact: true }))
  expect(await screen.findByText('个人中心内容')).toBeTruthy()
  expect(screen.getAllByRole('dialog')).toEqual([screen.getByRole('dialog', { name: '请先绑定邮箱' })])
  expect(mocks.hydrateReadingSync).toHaveBeenCalledTimes(1)
})

it('keeps password recovery available before email verification', async () => {
  mocks.requestJson.mockImplementation(async path => path === '/api/auth/options' ? { emailAuthEnabled: true } : { legal: published })
  mountApp('/login?recovery=1', phoneOnlyUser)
  const recovery = await screen.findByRole('dialog', { name: '找回密码' })
  expect(screen.getAllByRole('dialog')).toEqual([recovery])
  expect(screen.getByText('首页内容')).toBeTruthy()
  expect(within(recovery).getByRole('textbox', { name: '验证码' })).toBeTruthy()
  expectNewPasswordHint(recovery, '新登录密码')
})

it('changes a configured password with the current password and keeps the renewed session', async () => {
  const user = { ...legacyUser, emailVerified: true, passwordConfigured: true }
  const tokens = { accessToken: 'fresh-access', refreshToken: 'fresh-refresh', expiresInSeconds: 3600 }
  mocks.requestJson.mockRejectedValueOnce(new ApiClientError('当前密码不正确。', 403)).mockResolvedValueOnce({ user, tokens })
  mountApp('/settings?section=password', user)
  const dialog = screen.getByRole('dialog', { name: '修改登录密码' })
  const fields = within(dialog)
  expect(fields.queryByRole('combobox')).toBeNull()
  expect(fields.queryByRole('button', { name: '获取验证码' })).toBeNull()
  const current = fields.getByLabelText('当前密码')
  expect(document.activeElement).toBe(current)
  expect(current.getAttribute('autocomplete')).toBe('current-password')
  expectNewPasswordHint(dialog, '新登录密码')
  fireEvent.change(current, { target: { value: 'incorrect' } })
  fireEvent.change(fields.getByLabelText('新登录密码'), { target: { value: 'new-password' } })
  fireEvent.change(fields.getByLabelText('再次输入新密码'), { target: { value: 'mismatch' } })
  fireEvent.click(fields.getByRole('button', { name: '更新密码' }))
  expect(fields.getByRole('alert').textContent).toBe('两次输入的密码不一致。')
  expect(mocks.requestJson).not.toHaveBeenCalled()
  fireEvent.change(fields.getByLabelText('再次输入新密码'), { target: { value: 'new-password' } })
  fireEvent.click(fields.getByRole('button', { name: '更新密码' }))
  await waitFor(() => expect(fields.getByRole('alert').textContent).toBe('当前密码不正确。'))
  fireEvent.change(current, { target: { value: 'old-password' } })
  fireEvent.click(fields.getByRole('button', { name: '更新密码' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(mocks.requestJson).toHaveBeenLastCalledWith('/api/auth/account/password', {
    method: 'POST', body: JSON.stringify({ oldPassword: 'old-password', password: 'new-password' }),
  })
  expect(useShellStore.getState().authTokens).toEqual(tokens)
})

it('shows verified recovery channels on demand and submits only the selected proof', async () => {
  const user = { ...phoneOnlyUser, email: legacyUser.email, emailVerified: true, passwordConfigured: true }
  mountApp('/settings?section=password', user)
  const fields = within(screen.getByRole('dialog', { name: '修改登录密码' }))
  fireEvent.click(fields.getByRole('button', { name: '忘记密码？' }))
  expect(fields.queryByLabelText('当前密码')).toBeNull()
  expect(fields.getAllByRole('option').map(option => option.textContent)).toEqual(['已验证邮箱', '已验证手机号'])
  fireEvent.click(fields.getByRole('button', { name: '使用当前密码' }))
  expect(fields.queryByRole('combobox')).toBeNull()
  fireEvent.click(fields.getByRole('button', { name: '忘记密码？' }))
  fireEvent.change(fields.getByRole('combobox'), { target: { value: 'sms' } })
  fireEvent.change(fields.getByLabelText('验证码'), { target: { value: '123456' } })
  fireEvent.change(fields.getByLabelText('新登录密码'), { target: { value: 'new-password' } })
  fireEvent.change(fields.getByLabelText('再次输入新密码'), { target: { value: 'new-password' } })
  expect(mocks.requestJson).not.toHaveBeenCalled()
  mocks.requestJson.mockResolvedValueOnce({ user })
  fireEvent.click(fields.getByRole('button', { name: '更新密码' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(mocks.requestJson).toHaveBeenCalledExactlyOnceWith('/api/auth/account/password', {
    method: 'POST', body: JSON.stringify({ channel: 'sms', code: '123456', password: 'new-password' }),
  })
})

it('sets a first password in Settings with a verified contact', () => {
  mountApp('/settings?section=password', { ...legacyUser, emailVerified: true, passwordConfigured: false })
  const fields = within(screen.getByRole('dialog', { name: '设置登录密码' }))
  expect(fields.queryByLabelText('当前密码')).toBeNull()
  expect(fields.queryByRole('button', { name: '忘记密码？' })).toBeNull()
  expect(fields.getAllByRole('option').map(option => option.textContent)).toEqual(['已验证邮箱'])
  expect(fields.getByRole('textbox', { name: '验证码' })).toBeTruthy()
  expect(fields.getByRole('button', { name: '获取验证码' })).toBeTruthy()
})

it.each([
  { caseName: 'no saved contact', user: { ...legacyUser, email: null, phone: null } },
  { caseName: 'a saved but unverified email', user: { ...phoneOnlyUser, email: legacyUser.email, requiresEmailBinding: true } },
  { caseName: 'email auth disabled', user: { ...phoneOnlyUser, emailAuthEnabled: false } },
])('lets a signed-in account with $caseName browse', ({ user }) => {
  mountApp('/me', user)
  expect(screen.getByText('个人中心内容')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: '普通页面' }))
  expect(screen.getByText('普通页面内容')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(mocks.requestJson).not.toHaveBeenCalled()
})

it('opens required binding when the existing phone-only session is restored', () => {
  mountApp('/me')
  const background = screen.getByText('个人中心内容')
  act(() => useShellStore.setState({ authStatus: 'checking' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => useShellStore.getState().syncSessionUser({ user: { ...phoneOnlyUser, role: 'user' } }))
  expect(screen.getByRole('dialog', { name: '请先绑定邮箱' })).toBeTruthy()
  expect(screen.getByText('个人中心内容')).toBe(background)
})

it('binds a signed-in phone-only administrator over the original main-site page', async () => {
  const email = 'bound@example.com'
  mocks.requestJson.mockResolvedValue({ user: { ...phoneOnlyUser, email, emailVerified: true } })
  mountApp('/me', phoneOnlyUser)
  const background = screen.getByText('个人中心内容')
  const notice = screen.getByRole('dialog', { name: '请先绑定邮箱' })
  expect(notice.hasAttribute('open')).toBe(true)
  expect(fireEvent(notice, new Event('cancel', { cancelable: true }))).toBe(false)
  fireEvent.click(within(notice).getByRole('button', { name: '前往绑定' }))

  const form = screen.getByRole('dialog', { name: '绑定邮箱', exact: true })
  expect(form.hasAttribute('open')).toBe(true)
  expect(fireEvent(form, new Event('cancel', { cancelable: true }))).toBe(false)
  const fields = within(form)
  expect(fields.queryByRole('button', { name: '关闭' })).toBeNull()
  expect(fields.queryByRole('button', { name: '跳过此步' })).toBeNull()
  expect(fields.queryByRole('link', { name: '找回密码' })).toBeNull()
  expect(fields.queryByRole('button', { name: '找回密码' })).toBeNull()
  expect(fields.getByRole('link', { name: '帮助' }).getAttribute('href')).toBe('/account/docs?doc=faq#doc-security')
  expect(fields.getByRole('button', { name: '退出登录' })).toBeTruthy()
  const emailInput = fields.getByRole('textbox', { name: '邮箱' }) as HTMLInputElement
  expect(emailInput.value).toBe('')
  expect(document.activeElement).toBe(emailInput)
  expect(screen.getByText('个人中心内容')).toBe(background)

  submitEmailBinding(form, email)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(mocks.requestJson).toHaveBeenCalledExactlyOnceWith('/api/auth/account/email', {
    method: 'POST', body: JSON.stringify({ email, code: '123456' }),
  })
  expect(window.location.pathname).toBe('/me')
  expect(screen.getByText('个人中心内容')).toBe(background)
  expect(mocks.hydrateReadingSync).toHaveBeenCalledTimes(1)
})

it('keeps the required binding prompt above the settings deep link', () => {
  mountApp('/settings?section=email', phoneOnlyUser)
  expect(screen.getByRole('heading', { name: '账号安全' })).toBeTruthy()
  expect(screen.getAllByRole('dialog')).toEqual([screen.getByRole('dialog', { name: '请先绑定邮箱' })])
})

it('requires the studio phone step after required email binding when phone proof is still needed', async () => {
  const unverified = { ...phoneOnlyUser, phoneVerified: false, studioPhoneVerificationRequired: true }
  const email = 'bound@example.com'
  mocks.requestJson.mockResolvedValue({ user: { ...unverified, email, emailVerified: true } })
  mountApp('/studio/novel/n1', unverified)
  expect(screen.queryByText('创作内容')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '前往绑定' }))
  submitEmailBinding(screen.getByRole('dialog', { name: '绑定邮箱' }), email)
  expect(await screen.findByRole('dialog', { name: '欢迎来到创作区' })).toBeTruthy()
  expect(screen.getByText('创作内容')).toBeTruthy()
})

it('allows signing out from mandatory email binding', async () => {
  mocks.requestJson.mockImplementation(async path => {
    if (path === '/api/auth/logout') return { ok: true }
    return path === '/api/auth/options' ? { emailAuthEnabled: true } : { legal: published }
  })
  mountApp('/me', phoneOnlyUser)
  fireEvent.click(screen.getByRole('button', { name: '前往绑定' }))
  fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
  expect(await screen.findByRole('dialog', { name: '登录启创墨域' })).toBeTruthy()
  expect(mocks.requestJson).toHaveBeenCalledWith('/api/auth/logout', { method: 'POST', body: '{}' })
  expect(useShellStore.getState().authStatus).toBe('guest')
})

it('verifies a stored email on request from account settings', async () => {
  const verified = { ...legacyUser, emailVerified: true }
  mocks.requestJson.mockImplementation(async path => {
    if (path === '/api/auth/captcha') return { captchaId: 'captcha-1', imageBase64: 'data:image/png;base64,AA==' }
    if (path === '/api/auth/email/send-code') return { ok: true, expireInSeconds: 300, cooldownSeconds: 60 }
    if (path === '/api/auth/account/email') return { user: verified }
    throw new Error('unexpected auth operation')
  })
  mountApp('/settings', legacyUser)
  const background = screen.getByRole('heading', { name: '账号安全' })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /邮箱.*待验证/ }))
  const dialog = screen.getByRole('dialog', { name: '验证邮箱', exact: true })
  expect(dialog.hasAttribute('open')).toBe(true)
  expect(screen.getByRole('heading', { name: '账号安全' })).toBe(background)
  const help = within(dialog).getByRole('link', { name: '帮助' })
  expect(help.getAttribute('href')).toBe('/account/docs?doc=faq#doc-security')
  expect(help.getAttribute('target')).toBe('_blank')
  expect(within(dialog).queryByRole('link', { name: '找回密码' })).toBeNull()
  expect(within(dialog).queryByRole('button', { name: '找回密码' })).toBeNull()
  const email = within(dialog).getByRole('textbox', { name: '邮箱' }) as HTMLInputElement
  expect(email.value).toBe(legacyUser.email)
  expect(document.activeElement).toBe(email)
  fireEvent.change(email, { target: { value: 'updated@example.com' } })
  expect(email.value).toBe('updated@example.com')
  fireEvent.change(email, { target: { value: legacyUser.email } })

  const send = within(dialog).getByRole('button', { name: '获取验证码' })
  send.focus()
  fireEvent.click(send)
  const captcha = screen.getByRole('dialog', { name: '完成人机验证' })
  const answer = within(captcha).getByRole('textbox', { name: '图中的数字和字母' })
  expect(document.activeElement).toBe(answer)
  fireEvent(captcha, new Event('cancel', { cancelable: true }))
  expect(screen.queryByRole('dialog', { name: '完成人机验证' })).toBeNull()
  expect(document.activeElement).toBe(send)
  expect(screen.getByRole('dialog', { name: '验证邮箱', exact: true })).toBe(dialog)

  fireEvent.click(send)
  const reopened = screen.getByRole('dialog', { name: '完成人机验证' })
  await within(reopened).findByRole('img', { name: '图形验证码' })
  fireEvent.change(within(reopened).getByRole('textbox', { name: '图中的数字和字母' }), { target: { value: 'AB12' } })
  fireEvent.click(within(reopened).getByRole('button', { name: '确认并发送' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '完成人机验证' })).toBeNull())
  expect(mocks.requestJson).toHaveBeenCalledWith('/api/auth/email/send-code', {
    method: 'POST', body: JSON.stringify({ email: legacyUser.email, purpose: 'bind', captchaId: 'captcha-1', captchaAnswer: 'AB12' }),
  })
  fireEvent.change(within(dialog).getByRole('textbox', { name: '验证码' }), { target: { value: '123456' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '验证并保存' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(mocks.requestJson).toHaveBeenCalledWith('/api/auth/account/email', {
    method: 'POST', body: JSON.stringify({ email: legacyUser.email, code: '123456' }),
  })
  expect(screen.getByRole('heading', { name: '账号安全' })).toBe(background)
})

it('explains Studio verification to an administrator and distinguishes the reserved email', () => {
  mountApp('/settings', {
    ...legacyUser, role: 'admin', email: 'admin@chevoink.local', phone: null,
    studioPhoneVerificationRequired: false,
  })
  const phone = screen.getByRole('button', { name: /手机号.*未验证/ })
  expect(phone.textContent).toContain('验证后可使用墨域写作助手')
  expect(screen.queryByText('创作区需要已验证的手机号')).toBeNull()
  fireEvent.click(phone)
  const binding = screen.getByRole('dialog', { name: '验证手机号' })
  fireEvent.click(within(binding).getByRole('button', { name: '关闭' }))

  const email = screen.getByRole('button', { name: /邮箱.*系统预留地址.*待绑定/ })
  fireEvent.click(email)
  const dialog = screen.getByRole('dialog', { name: '绑定邮箱' })
  expect((within(dialog).getByRole('textbox', { name: '邮箱' }) as HTMLInputElement).value).toBe('')
  expect(useShellStore.getState().sessionUser?.emailVerified).toBe(false)
  expect(useShellStore.getState().sessionUser?.phoneVerified).toBe(false)
  expect(mocks.requestJson).not.toHaveBeenCalled()
})

it('suppresses both Studio phone reminders for an exempt superadmin without a verified phone', () => {
  mountApp('/studio/novel/n1', {
    ...legacyUser, role: 'admin', emailVerified: true, phoneVerified: false,
    studioPhoneVerificationRequired: false, studioPhoneVerificationExempt: true, accountSetupStep: null,
  })
  expect(screen.getByText('创作内容')).toBeTruthy()
  expect(requestStudioPhoneVerification()).toBe(false)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the three-step onboarding for an administrator entering Studio', () => {
  mountApp('/studio/novel/n1', { ...legacyUser, role: 'admin', accountSetupStep: 1, studioPhoneVerificationRequired: false })
  expect(screen.getByText('创作内容')).toBeTruthy()
  const setup = screen.getByRole('dialog', { name: '验证手机号' })
  expect(within(setup).getByRole('button', { name: '跳过此步' })).toBeTruthy()
  expect(useShellStore.getState().sessionUser?.phoneVerified).toBe(false)
  expect(mocks.requestJson).not.toHaveBeenCalled()
})

it.each([
  { account: 'an ordinary admin', role: 'admin', emailAuthEnabled: true },
  { account: 'an ordinary user', role: 'user', emailAuthEnabled: true },
  { account: 'a user with email auth disabled', role: 'user', emailAuthEnabled: false },
] as const)('keeps the server-required studio phone check for $account', ({ role, emailAuthEnabled }) => {
  mountApp('/studio/novel/n1', { ...legacyUser, role, emailAuthEnabled, studioPhoneVerificationRequired: true })
  expect(screen.getByRole('dialog', { name: '欢迎来到创作区' })).toBeTruthy()
  expect(screen.getByText('创作内容')).toBeTruthy()
})

it('sets the onboarding password with a matching pair and advances with the returned session', async () => {
  const user: User = { ...legacyUser, emailVerified: true, passwordConfigured: false, accountSetupStep: 2 }
  let complete!: (result: AuthSessionPayload) => void
  mocks.requestJson.mockRejectedValueOnce(new Error('synthetic failure'))
    .mockImplementationOnce(() => new Promise<AuthSessionPayload>(resolve => { complete = resolve }))
  mountApp('/me', user)
  const dialog = screen.getByRole('dialog', { name: '设置登录密码' })
  const password = within(dialog).getByLabelText('输入登录密码') as HTMLInputElement
  const confirmation = within(dialog).getByLabelText('确认登录密码') as HTMLInputElement
  expect([...dialog.querySelectorAll('input')]).toEqual([password, confirmation])
  expect([password.type, confirmation.type]).toEqual(['password', 'password'])
  expect(within(dialog).getByText('设置后可使用密码登录。')).toBeTruthy()
  expect(within(dialog).queryByRole('button', { name: '获取验证码' })).toBeNull()
  expectNewPasswordHint(dialog, '输入登录密码')

  fireEvent.change(password, { target: { value: 'synthetic-password' } })
  fireEvent.change(confirmation, { target: { value: 'different-password' } })
  const submit = within(dialog).getByRole('button', { name: '设置密码' }) as HTMLButtonElement
  fireEvent.click(submit)
  expect(within(dialog).getByRole('alert').textContent).toContain('两次输入的密码不一致')
  expect(mocks.requestJson).not.toHaveBeenCalled()

  fireEvent.change(confirmation, { target: { value: password.value } })
  const skip = within(dialog).getByRole('button', { name: '跳过此步' }) as HTMLButtonElement
  fireEvent.click(submit)
  expect((await within(dialog).findByRole('alert')).textContent).toContain('暂时无法保存密码')
  expect(submit.disabled).toBe(false)
  expect(skip.disabled).toBe(false)

  fireEvent.click(submit)
  expect(submit.disabled).toBe(true)
  expect(skip.disabled).toBe(true)
  const back = within(dialog).getByRole('button', { name: '返回上一步' }) as HTMLButtonElement
  expect(back.disabled).toBe(true)
  fireEvent.submit(submit.form!)
  fireEvent.click(skip)
  fireEvent.click(back)
  const expectedCall = ['/api/auth/account/setup/password', {
    method: 'POST', body: JSON.stringify({ password: 'synthetic-password' }),
  }]
  expect(mocks.requestJson.mock.calls).toEqual([expectedCall, expectedCall])

  const tokens = { accessToken: 'new-access', refreshToken: 'new-refresh', expiresInSeconds: 3600 }
  const configured: User = { ...user, accountSetupStep: 3, passwordConfigured: true }
  await act(async () => complete({ user: configured, tokens }))
  expect(screen.getByRole('dialog', { name: '完善个人资料' })).toBe(dialog)
  expect(within(dialog).getByText('添加昵称、头像和封面，也可稍后在设置中完善。')).toBeTruthy()
  expect(useShellStore.getState().authTokens).toEqual(tokens)
  expect(mocks.requestJson).toHaveBeenCalledTimes(2)

  mocks.requestJson.mockResolvedValueOnce({ user: { ...configured, accountSetupStep: 2 } })
  fireEvent.click(within(dialog).getByRole('button', { name: '返回上一步' }))
  expect(await screen.findByRole('dialog', { name: '设置登录密码' })).toBe(dialog)
  expect(dialog.querySelector('[data-step-direction]')?.getAttribute('data-step-direction')).toBe('back')
  expect(document.activeElement).toBe(within(dialog).getByRole('heading', { name: '设置登录密码' }))
  expect(within(dialog).getByText('已设置登录密码')).toBeTruthy()
  expect(within(dialog).queryByLabelText('输入登录密码')).toBeNull()
  expect(mocks.requestJson).toHaveBeenLastCalledWith('/api/auth/account/setup/back', {
    method: 'POST', body: JSON.stringify({ step: 3 }),
  })

  mocks.requestJson.mockResolvedValueOnce({ user: configured })
  fireEvent.click(within(dialog).getByRole('button', { name: '继续' }))
  expect(await screen.findByRole('dialog', { name: '完善个人资料' })).toBe(dialog)
  expect(dialog.querySelector('[data-step-direction]')?.getAttribute('data-step-direction')).toBe('forward')
  expect(mocks.requestJson).toHaveBeenLastCalledWith('/api/auth/account/setup', {
    method: 'POST', body: JSON.stringify({ step: 2, skip: false }),
  })
  expect(useShellStore.getState().authTokens).toEqual(tokens)
})

it('allows each setup skip and uses the legacy phone check when the server flag is missing', async () => {
  const user: User = { ...legacyUser, email: null, accountSetupStep: 1 }
  const steps = [2, 3, null] as const
  mocks.requestJson.mockImplementation(async (path, init) => {
    if (path === '/api/auth/account/phone') return { user: { ...user, accountSetupStep: null, phoneVerified: true } }
    if (path !== '/api/auth/account/setup') throw new Error('unexpected auth operation')
    const { step, skip } = JSON.parse(init.body) as { step: number; skip: boolean }
    expect(skip).toBe(true)
    return { user: { ...user, accountSetupStep: steps[step - 1] } }
  })
  mountApp('/me', user)
  const setup = await screen.findByRole('dialog', { name: '验证手机号' })
  for (const [index, heading] of ['验证手机号', '设置登录密码', '完善个人资料'].entries()) {
    expect(await screen.findByRole('dialog', { name: heading })).toBe(setup)
    expect(screen.getByText('个人中心内容')).toBeTruthy()
    const progress = within(setup).getByRole('progressbar', { name: '账户设置进度' })
    expect(progress.getAttribute('aria-valuenow')).toBe(String(index + 1))
    expect(progress.getAttribute('aria-valuemax')).toBe('3')
    expect(progress.textContent).toBe(`${index + 1}/3`)
    expect(within(setup).queryByRole('button', { name: '退出登录' })).toBeNull()
    expect(Boolean(within(setup).queryByRole('button', { name: '返回上一步' }))).toBe(index > 0)
    const skip = within(setup).getByRole('button', { name: '跳过此步' })
    fireEvent.click(skip)
  }
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  fireEvent.click(screen.getByRole('link', { name: '进入创作区' }))
  const firstReminder = await screen.findByRole('dialog', { name: '欢迎来到创作区' })
  expect(document.activeElement).toBe(within(firstReminder).getByRole('heading', { name: '欢迎来到创作区' }))
  fireEvent.click(within(firstReminder).getByRole('button', { name: '稍后再说' }))
  fireEvent.click(screen.getByRole('link', { name: '返回个人中心' }))
  fireEvent.click(screen.getByRole('link', { name: '进入创作区' }))
  const phoneGate = await screen.findByRole('dialog', { name: '欢迎来到创作区' })
  expect(screen.getByText('创作内容')).toBeTruthy()
  fireEvent.click(within(phoneGate).getByRole('checkbox', { name: '不再提醒' }))
  fireEvent.click(within(phoneGate).getByRole('button', { name: '稍后再说' }))
  expect(window.location.pathname).toBe('/studio/novel/n1')
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: '返回个人中心' }))
  fireEvent.click(screen.getByRole('link', { name: '进入创作区' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => { expect(requestStudioPhoneVerification()).toBe(true) })
  const blocked = await screen.findByRole('dialog', { name: '验证手机号后即可使用墨域写作助手' })
  fireEvent.click(within(blocked).getByRole('button', { name: '验证手机号' }))
  const verification = await screen.findByRole('dialog', { name: '验证手机号' })
  fireEvent.change(within(verification).getByRole('textbox', { name: '手机号' }), { target: { value: '13800000000' } })
  fireEvent.change(within(verification).getByRole('textbox', { name: '验证码' }), { target: { value: '123456' } })
  fireEvent.click(within(verification).getByRole('button', { name: '完成验证' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByText('创作内容')).toBeTruthy()
  expect(mocks.requestJson).toHaveBeenCalledWith('/api/auth/account/phone', {
    method: 'POST', body: JSON.stringify({ phone: '+8613800000000', code: '123456' }),
  })
})
