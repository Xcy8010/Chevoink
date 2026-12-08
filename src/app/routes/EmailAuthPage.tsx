import { useEffect, useId, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, Lock, Mail, Smartphone } from 'lucide-react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'

import { ApiClientError } from '@/app/api-client'
import Button from '@/components/ui/Button'
import TextInput from '@/components/ui/TextInput'
import { useToast } from '@/components/ui/toast-context'
import { authError, authSuccessMessage, emailAddress, mainlandPhone, postAuth, type CaptchaAnswer, type CodeReceipt } from '@/features/account/auth-api'
import VerificationCodeField, { AccountDialog } from '@/features/account/VerificationCodeField'
import { completeInteractiveSignIn } from '@/features/account/complete-interactive-sign-in'
import { useRegistrationPolicies } from '@/features/site-content/public-api'
import { cn } from '@/lib/utils'
import { useShellStore } from '@/store/useShellStore'
import type { AuthSessionPayload } from '../../../shared/contracts'

type AuthMode = 'login' | 'register' | 'recovery'
type LoginMethod = 'password' | 'code'

export default function EmailAuthPage({ mode, onClose, redirectPath }: { mode: AuthMode; onClose: () => void; redirectPath: string }) {
  const navigate = useNavigate()
  const location = useLocation()
  const { state } = location
  const [searchParams] = useSearchParams()
  const queryClient = useQueryClient()
  const toast = useToast()
  const setGuest = useShellStore(state => state.setGuest)
  const isAuthenticated = useShellStore(state => state.authStatus === 'authenticated')
  const [method, setMethod] = useState<LoginMethod>('password')
  const [identifier, setIdentifier] = useState(() =>
    typeof state?.authIdentifier === 'string' ? state.authIdentifier : '',
  )
  const [existingAccountPrompt, setExistingAccountPrompt] = useState(false)
  const [inlineLogin, setInlineLogin] = useState(false)
  const [missingAccount, setMissingAccount] = useState<{ email?: string }>()
  const [password, setPassword] = useState('')
  const [passwordFocused, setPasswordFocused] = useState(false)
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [acceptedPolicy, setAcceptedPolicy] = useState('')
  const [codeHelpOpen, setCodeHelpOpen] = useState(false)
  const identityId = useId()
  const passwordId = useId()
  const isRegister = mode === 'register' && !inlineLogin
  const isRecovery = mode === 'recovery'
  const usesCode = mode !== 'login' || method === 'code'
  const usesPassword = isRecovery || !usesCode
  const email = emailAddress(identifier)
  const phone = mainlandPhone(identifier)
  const showPhoneIcon = /^\+?[\d -]+$/.test(identifier.trim())
  const previewLogin = import.meta.env.MODE === 'account-preview' && mode === 'login' && method === 'password'
  const target = previewLogin ? identifier.trim() : email || phone
  const policyQuery = useRegistrationPolicies()
  const policy = policyQuery.data?.legal
  const consentKey = policy?.terms && policy.privacy ? policy.terms.id + ':' + policy.privacy.id : ''
  const legalConsent = consentKey && acceptedPolicy === consentKey && policy?.registrationAvailable && policy.terms && policy.privacy
    ? { termsVersionId: policy.terms.id, privacyVersionId: policy.privacy.id }
    : undefined
  const referralCode = searchParams.get('ref')?.trim().toUpperCase()
  const authQuery = new URLSearchParams({ redirect: redirectPath })
  if (referralCode) authQuery.set('ref', referralCode)
  const enteredIdentityState = { ...state, authIdentifier: identifier }
  const loginPath = '/login?' + authQuery.toString()
  const registerPath = '/register?' + authQuery.toString()

  useEffect(() => {
    if (typeof state?.authIdentifier !== 'string') return
    const { authIdentifier: _authIdentifier, ...remainingState } = state
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: remainingState })
  }, [location.hash, location.pathname, location.search, navigate, state])

  function switchMethod(nextMethod: LoginMethod) {
    setMethod(nextMethod)
    setCode('')
    setError('')
  }

  function showMissingAccount(error: unknown) {
    if (!(error instanceof ApiClientError)
      || error.code !== (email ? 'AUTH_EMAIL_NOT_REGISTERED' : 'AUTH_PHONE_NOT_BOUND')) return false
    setMissingAccount(email ? { email } : {})
    return true
  }

  async function checkLoginCodeTarget(signal: AbortSignal) {
    try {
      await postAuth('/login/code-check', { identifier: target }, signal)
      return true
    } catch (error) {
      if (signal.aborted || showMissingAccount(error)) return false
      throw error
    }
  }

  async function checkRegistrationCodeTarget(signal: AbortSignal) {
    try {
      const result = await postAuth<{ next: 'login' | 'register' }>('/login/code-check', { identifier: target, intent: 'register' }, signal)
      if (signal.aborted) return false
      if (result.next === 'login') {
        setExistingAccountPrompt(true)
        return false
      }
      if (policy?.registrationAvailable !== true) {
        toast.error('当前暂不可创建账户，请稍后再试。')
        return false
      }
      return result.next === 'register'
    } catch (error) {
      if (signal.aborted) return false
      if (error instanceof ApiClientError && error.code === 'AUTH_PHONE_NOT_BOUND') {
        toast.error('当前手机号未绑定任何账号，请使用邮箱创建账户。')
        return false
      }
      throw error
    }
  }

  function switchInlineLogin(enabled: boolean) {
    setExistingAccountPrompt(false)
    setInlineLogin(enabled)
    setCode('')
    setError('')
  }

  async function sendCode(captcha: CaptchaAnswer): Promise<CodeReceipt | undefined> {
    if (isRecovery) return postAuth('/reset/send-code', { identifier: target, ...captcha })
    if (isRegister) return postAuth('/email/send-code', { email, purpose: 'register', ...captcha })
    try {
      return email
        ? await postAuth('/email/send-code', { email, purpose: 'login', ...captcha })
        : await postAuth('/sms/send-code', { phone, purpose: 'login', ...captcha })
    } catch (error) {
      if (showMissingAccount(error)) return undefined
      throw error
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || (isRegister && !legalConsent)) return
    if (isRegister ? !email : !target) {
      const message = isRegister ? '请输入有效的邮箱地址。' : '请输入有效的邮箱地址或手机号。'
      setError(message)
      toast.error(message)
      return
    }
    if (isRecovery && password !== passwordConfirm) {
      setError('两次输入的密码不一致。')
      toast.error('两次输入的密码不一致。')
      return
    }
    setSubmitting(true)
    setError('')
    try {
      if (isRecovery) {
        await postAuth('/reset', { identifier: target, code, password })
        if (isAuthenticated) {
          setGuest()
          queryClient.clear()
        }
        toast.success('登录密码已重置。')
        navigate(loginPath, { replace: true, state: enteredIdentityState })
        return
      }
      let result: AuthSessionPayload
      if (isRegister) result = await postAuth('/email/register', { email, code, legalConsent, referralCode })
      else if (!usesCode) result = await postAuth('/login', { identifier: target, password })
      else if (email) result = await postAuth('/email/login', { email, code })
      else result = await postAuth('/sms/login', { phone, code })
      await completeInteractiveSignIn(queryClient, result, redirectPath)
      if (!result.user.accountSetupStep) toast.success(authSuccessMessage(isRegister))
    } catch (error) {
      const message = authError(error, '暂时无法完成，请稍后重试。')
      setError(message)
      toast.error(message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AccountDialog
      title={isRegister ? '创建账户' : isRecovery ? '找回密码' : '登录启创墨域'}
      mascotPose={usesPassword && passwordFocused ? 'privacy' : 'welcome'}
      onClose={() => { if (!submitting) onClose() }}
    >
      {mode === 'login' && <div className="mb-6 flex gap-5 border-b border-[var(--border-subtle)]" aria-label="登录方式">
        {(['password', 'code'] as const).map(item => (
          <button key={item} type="button" aria-pressed={item === method} disabled={submitting}
            className={cn('border-b-2 px-1 pb-2.5 text-sm focus-visible:outline focus-visible:outline-2', item === method ? 'border-[var(--color-brand)] font-semibold' : 'border-transparent text-[var(--text-secondary)]')}
            onClick={() => switchMethod(item)}>
            {item === 'password' ? '密码登录' : '验证码登录'}
          </button>
        ))}
      </div>}
      <form className="space-y-4" onSubmit={event => void submit(event)}>
        <div className="space-y-1.5">
          <label className="block text-sm font-medium" htmlFor={identityId}>{previewLogin ? '模拟账号' : '邮箱或手机号'}</label>
          <TextInput
            wrapperAs="span"
            id={identityId}
            type="text"
            autoComplete="username"
            placeholder={previewLogin ? '任意输入一个模拟账号' : '请输入您的邮箱或手机号'}
            readOnly={inlineLogin}
            leading={
              <span aria-hidden="true" className={cn(
                'relative block size-4 shrink-0',
                !identifier.trim() && 'account-identifier-cycle',
              )}>
                <Mail className={cn('absolute inset-0 size-4 motion-safe:transition-opacity', showPhoneIcon && 'opacity-0')} />
                <Smartphone className={cn('absolute inset-0 size-4 motion-safe:transition-opacity', !showPhoneIcon && 'opacity-0')} />
              </span>
            }
            value={identifier}
            onChange={event => { setIdentifier(event.target.value); setCode(''); setError('') }}
            required
            disabled={submitting}
            maxLength={254}
          />
          {isRegister && <p className="text-xs text-[var(--text-secondary)]">新账户使用邮箱注册。</p>}
        </div>
        {usesCode && <VerificationCodeField
          key={(inlineLogin ? 'inline-login' : mode) + ':' + method + ':' + target}
          value={code}
          onChange={setCode}
          canSend={Boolean(target)}
          disabled={submitting}
          onSend={sendCode}
          onBeforeCaptcha={isRegister ? checkRegistrationCodeTarget : isRecovery ? undefined : checkLoginCodeTarget}
          initialCaptchaOpen={inlineLogin}
        />}
        {usesPassword && <div className="space-y-1.5">
          <label className="block text-sm font-medium" htmlFor={passwordId}>{isRecovery ? '新登录密码' : '登录密码'}</label>
          <TextInput
            wrapperAs="span"
            id={passwordId}
            type={passwordVisible ? 'text' : 'password'}
            autoComplete={isRecovery ? 'new-password' : 'current-password'}
            aria-describedby={isRecovery ? `${passwordId}-hint` : undefined}
            placeholder={previewLogin ? '任意输入一个模拟密码' : isRecovery ? '请输入新密码' : '请输入您的密码'}
            leading={<Lock aria-hidden="true" className="h-4 w-4 shrink-0" />}
            trailing={<button type="button" aria-label={passwordVisible ? '隐藏密码' : '显示密码'} onClick={() => setPasswordVisible(value => !value)} className="rounded p-1 focus-visible:outline focus-visible:outline-2">
              {passwordVisible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>}
            value={password}
            onChange={event => setPassword(event.target.value)}
            onFocus={() => setPasswordFocused(true)}
            onBlur={() => setPasswordFocused(false)}
            required
            disabled={submitting}
            minLength={isRecovery ? 6 : undefined}
            maxLength={isRecovery ? 128 : 1024}
          />
          {isRecovery && <p id={`${passwordId}-hint`} className="text-xs text-[var(--text-secondary)]">6 至 128 个字符</p>}
        </div>}
        {isRecovery && <label className="block space-y-1.5 text-sm font-medium">
          <span>再次输入新密码</span>
          <TextInput wrapperAs="span" type="password" autoComplete="new-password" placeholder="请再次输入新密码" value={passwordConfirm}
            onChange={event => setPasswordConfirm(event.target.value)} onFocus={() => setPasswordFocused(true)} onBlur={() => setPasswordFocused(false)}
            required disabled={submitting} minLength={6} maxLength={128} />
        </label>}
        {isRegister && (policy?.registrationAvailable && consentKey ? (
          <div className="flex items-start gap-2.5 text-left text-sm leading-6">
            <input type="checkbox" id="email-auth-policy" className="mt-1 size-4 shrink-0" checked={Boolean(legalConsent)}
              onChange={event => setAcceptedPolicy(event.target.checked ? consentKey : '')} aria-labelledby="email-auth-policy-label" />
            <span id="email-auth-policy-label"><label htmlFor="email-auth-policy">我已阅读并同意</label>{' '}
              <Link className="underline underline-offset-2" to="/legal?kind=terms" target="_blank">服务条款</Link> 与{' '}
              <Link className="underline underline-offset-2" to="/legal?kind=privacy" target="_blank">隐私政策</Link>
            </span>
          </div>
        ) : <p role="status" className="text-sm leading-6 text-[var(--text-secondary)]">
          {policyQuery.isLoading ? '正在读取注册政策…' : '正式服务条款与隐私政策尚未生效，暂时无法注册。'}
        </p>)}
        {error && <p role="alert" className="text-sm leading-6 text-[var(--color-danger,#dc2626)]">{error}</p>}
        <Button type="submit" variant="primary" disabled={submitting || (isRegister && !legalConsent)} className="w-full" size="lg">
          {submitting ? '提交中…' : isRegister ? '注册' : isRecovery ? '重置密码' : '登录'}
        </Button>
      </form>
      <nav className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm text-[var(--color-brand)]" aria-label="账户操作">
        {isRegister && <button type="button" onClick={() => setCodeHelpOpen(true)}
          className="rounded text-blue-600 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 dark:text-blue-400">收不到验证码</button>}
        {inlineLogin
          ? <button type="button" disabled={submitting} onClick={() => switchInlineLogin(false)}>返回创建账户</button>
          : <Link state={enteredIdentityState} to={mode === 'login' ? registerPath : loginPath}>
            {mode === 'login' ? '还没有账户？点击创建！' : '返回登录'}
          </Link>}
        {(mode === 'login' || inlineLogin) && <Link state={enteredIdentityState} to={loginPath + '&recovery=1'}>找回密码</Link>}
      </nav>
      {existingAccountPrompt && <AccountDialog title="此账号已存在，继续登录？" onClose={() => setExistingAccountPrompt(false)}>
        <div className="flex gap-3">
          <Button type="button" variant="secondary" className="flex-1" onClick={() => setExistingAccountPrompt(false)}>取消</Button>
          <Button type="button" variant="primary" className="flex-1" onClick={() => switchInlineLogin(true)}>继续登录</Button>
        </div>
      </AccountDialog>}
      {missingAccount && <AccountDialog
        title={missingAccount.email ? '当前邮箱未创建账户，是否前往创建？' : '当前手机号未绑定任何账号。您可以登录已有账号进行绑定，如果还没有账号，请先注册。'}
        onClose={() => setMissingAccount(undefined)}
      >
        <div className="flex gap-3">
          <Button type="button" variant="secondary" className="flex-1" onClick={() => setMissingAccount(undefined)}>
            {missingAccount.email ? '取消' : '前往登录'}
          </Button>
          <Button type="button" variant="primary" className="flex-1" onClick={() => {
            setMissingAccount(undefined)
            if (inlineLogin) switchInlineLogin(false)
            navigate(registerPath, { state: enteredIdentityState })
          }}>
            {missingAccount.email ? '前往创建' : '去注册'}
          </Button>
        </div>
      </AccountDialog>}
      {codeHelpOpen && <AccountDialog title="收不到验证码" onClose={() => setCodeHelpOpen(false)}>
        <ol className="list-decimal space-y-3 pl-5 text-sm leading-6 text-[var(--text-secondary)]">
          <li>核对邮箱拼写和后缀，确认收件箱能够接收新邮件。</li>
          <li>检查垃圾邮件、广告邮件和企业邮箱隔离区。发件人为 <span className="whitespace-nowrap font-medium text-[var(--text-primary)]">chevoink@chevolink.com</span>，主题为「【启创墨域】邮箱验证码」。</li>
          <li>等待片刻，倒计时结束后再发送一次。企业或学校邮箱可能有拦截规则，可以联系邮箱管理员。</li>
        </ol>
        <p className="mt-4 text-sm leading-6 text-[var(--text-secondary)]">可使用有效的常见邮箱地址，例如 QQ 邮箱、网易邮箱、Outlook 或 Gmail。邮件能否送达取决于邮箱服务商及所在组织的过滤规则。</p>
        <Button variant="primary" className="mt-5 w-full" onClick={() => setCodeHelpOpen(false)}>知道了</Button>
      </AccountDialog>}
    </AccountDialog>
  )
}
