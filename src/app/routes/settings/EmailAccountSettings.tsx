import { SiteLink } from '@/components/EmbeddedRouteLink'
import { newTabTarget } from '@/lib/web-client'
import { useState, type ReactNode } from 'react'
import { KeyRound, Mail, Smartphone } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'

import { useToast } from '@/components/ui/toast-context'
import { requiresLegacyEmailBinding } from '@/features/account/account-access'
import { IdentityVerificationForm, PasswordVerificationForm } from '@/features/account/AccountVerificationForms'
import { AccountDialog } from '@/features/account/VerificationCodeField'
import { useStudioPresence } from '@/features/studio/components/use-studio-presence'
import type { User } from '../../../../shared/contracts'
import { maskPhoneNumber } from './privacy'
import { emailPasswordCaption, SectionTitle, SettingsGroup, SettingsRow } from './settings-row'

type AccountDialogKind = 'email' | 'phone' | 'password'

export default function EmailAccountSettings({ user, children }: { user: User; children?: ReactNode }) {
  const [params, setParams] = useSearchParams()
  const [saving, setSaving] = useState(false)
  const toast = useToast()
  const section = params.get('section')
  const allowedSection = (section === 'email' && !user.emailVerified) || (section === 'phone' && !user.phoneVerified) || section === 'password'
  const dialog = allowedSection && !requiresLegacyEmailBinding(user) ? section : null
  const { rendered: shownDialog } = useStudioPresence<AccountDialogKind>(dialog)
  const hasPassword = user.hasPassword ?? user.passwordConfigured
  const savedEmail = user.email?.trim()
  const reservedAdminEmail = user.role === 'admin' && !user.emailVerified && savedEmail?.toLowerCase() === 'admin@chevoink.local'
  const initialEmail = reservedAdminEmail ? undefined : savedEmail

  function open(next: AccountDialogKind | null) {
    setParams(current => {
      const params = new URLSearchParams(current)
      if (next) params.set('section', next)
      else params.delete('section')
      return params
    }, { replace: true })
  }

  const title = shownDialog === 'email' ? (initialEmail ? '验证邮箱' : '绑定邮箱')
    : shownDialog === 'phone' ? '验证手机号'
      : hasPassword ? '修改登录密码' : '设置登录密码'

  return (
    <section id="account-security">
      <SectionTitle>账号安全</SectionTitle>
      <SettingsGroup>
        <SettingsRow icon={<Mail className="h-[18px] w-[18px]" />} title="邮箱"
          caption={reservedAdminEmail ? `${savedEmail} · 系统预留地址` : savedEmail || '可用邮箱登录和找回密码'}
          value={user.emailVerified ? '已验证' : initialEmail ? '待验证' : '待绑定'}
          chevron={user.emailVerified ? 'none' : 'right'} onClick={user.emailVerified ? undefined : () => open('email')} />
        <SettingsRow icon={<Smartphone className="h-[18px] w-[18px]" />} title="手机号"
          caption={user.phone ? maskPhoneNumber(user.phone) : user.studioPhoneVerificationExempt ? '绑定后可用手机号登录' : '验证后可使用小墨的创作功能'}
          value={user.phoneVerified ? '已验证' : '未验证'}
          chevron={user.phoneVerified ? 'none' : 'right'} onClick={user.phoneVerified ? undefined : () => open('phone')} />
        <SettingsRow icon={<KeyRound className="h-[18px] w-[18px]" />} title="登录密码"
          searchKeywords="修改密码 设置密码 更改密码"
          caption={emailPasswordCaption}
          value={hasPassword ? '已设置' : '未设置'}
          chevron="right" onClick={() => open('password')} />
        {children}
      </SettingsGroup>
      {shownDialog && <AccountDialog key={shownDialog} open={Boolean(dialog)} title={title}
        description={shownDialog === 'email' && reservedAdminEmail ? '请填写可接收验证码的邮箱。' : undefined}
        onClose={() => { if (!saving) open(null) }}>
        {shownDialog === 'password'
          ? <PasswordVerificationForm user={user} onSaved={() => { open(null); toast.success('登录密码已保存') }} onSaving={setSaving} />
          : <IdentityVerificationForm kind={shownDialog} initialValue={shownDialog === 'email' ? initialEmail : undefined}
              submitLabel="验证并保存" onSaved={() => open(null)} onSaving={setSaving} />}
        {shownDialog === 'email' && <SiteLink className="mt-4 inline-block rounded text-sm text-[var(--color-brand)] underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2"
          to="/account/docs?doc=faq#doc-security" target={newTabTarget()} rel="noreferrer">帮助</SiteLink>}
      </AccountDialog>}
    </section>
  )
}
