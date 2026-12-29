import { isHandheldUI, subscribePhone } from '@/lib/handheld'
import StudioShortcutSettings from './StudioShortcutSettings'
import { SiteAnchor } from '@/components/EmbeddedRouteLink'
import { newTabTarget } from '@/lib/web-client'
import { openSitePage } from '@/lib/site-tab'
import { CREATIVE_FREEDOM_DESCRIPTIONS, CREATIVE_FREEDOM_LABELS } from '../../../../shared/contracts/agent-window-configuration.js'
import { useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  BookOpenText,
  Bot,
  ChevronRight,
  Gauge,
  Gift,
  LoaderCircle,
  Pencil,
  RotateCcw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react'

import { ApiClientError, requestJson } from '@/app/api-client'
import { useAgentWindowConfiguration } from '../agent/useAgentWindowConfiguration'
import Button from '@/components/ui/Button'
import { useToast } from '@/components/ui/toast-context'
import { CustomModelSettingsContent } from '@/features/account/CustomModelSettingsDialog'
import { fetchReferral } from '@/features/account/credits-api'
import InviteCreditsDialog from '@/features/account/InviteCreditsDialog'
import Avatar from '@/features/community/components/Avatar'
import { isNativeApp } from '@/lib/native-app'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { useShellStore } from '@/store/useShellStore'
import { themeOptions, normalizeTheme } from '@/types/app'
import type { Novel, UpdateMyProfileRequest, User } from '../../../../shared/contracts/index.js'
import type {
  StudioBodyFont,
  StudioContentWidth,
  StudioFontSize,
  StudioLineHeight,
} from '../studio-preferences'
import { updateNovelMeta } from '../api'
import { fetchAgentSessions, updateAgentSessionSettings } from '../agent/agentApi'
import AgentOperationsCenter from '../agent/components/AgentOperationsCenter'
import VoicePackSettings from './VoicePackSettings'
import ModelAssignmentsSettings from './ModelAssignmentsSettings'
import PersonalizationSettings from './PersonalizationSettings'
import StudioUsageSettings from './StudioUsageSettings'
import StudioProfileAnalytics from './StudioProfileAnalytics'
import { membershipQuota } from '@/features/account/membership-usage'
import { useStudioCredits } from '../hooks/useStudioCredits'
import type { StudioSettingsProps as Props } from './StudioSettingsDialog'

function PhoneDictationSettings() {
  const handheld = useSyncExternalStore(subscribePhone, isHandheldUI, () => false)
  return handheld ? <StudioShortcutSettings voiceOnly/> : null
}

const FREEDOM_OPTIONS = [
  { value: 'stable', label: CREATIVE_FREEDOM_LABELS.stable },
  { value: 'balanced', label: CREATIVE_FREEDOM_LABELS.balanced },
  { value: 'bold', label: CREATIVE_FREEDOM_LABELS.bold },
] as const

type CreativeFreedom = typeof FREEDOM_OPTIONS[number]['value']

function Toggle({ checked, label, onChange }: { checked: boolean; label: string; onChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="studio-settings-toggle"
    >
      <span aria-hidden="true" />
    </button>
  )
}

function SettingsGroup({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="studio-settings-group">
      <h2>{title}</h2>
      {description ? <p className="-mt-1 mb-3 text-xs text-[var(--text-secondary)]">{description}</p> : null}
      <div className="studio-settings-card">{children}</div>
    </section>
  )
}

function SettingsRow({
  title,
  description,
  value,
  children,
}: {
  title: string
  description: string
  value?: string
  children?: ReactNode
}) {
  return (
    <div className="studio-settings-row spacious">
      <div className="studio-settings-row-copy">
        <span className="studio-settings-row-title">{title}</span>
        <p>{description}</p>
      </div>
      {value ? <span className="shrink-0 text-xs text-[var(--text-secondary)]">{value}</span> : null}
      {children}
    </div>
  )
}

function GeneralPanel(props: Props) {
  const fullscreenEnabled = useShellStore((state) => state.fullscreenEnabled)
  const setFullscreenEnabled = useShellStore((state) => state.setFullscreenEnabled)
  const currentNovel = props.novels.find((novel) => novel.id === props.novelId)

  return (
    <div className="studio-settings-groups">
      <SettingsGroup title="工作区">
        <SettingsRow title="工作模式" description="Studio 用于对话、任务与创作。Editor 用于结构、正文与预览。">
          <select aria-label="工作模式" value={props.perspective} onChange={event => props.onPerspectiveChange(event.target.value as Props['perspective'])}>
            <option value="work">Studio</option>
            <option value="ide">Editor</option>
          </select>
        </SettingsRow>
        <SettingsRow title="正文自动追踪" description="Agent 打开或写入章节时，查看器自动定位到对应内容。">
          <Toggle checked={props.autoFollow} label="正文自动追踪" onChange={props.onAutoFollowChange} />
        </SettingsRow>
        {!isNativeApp() && !isWindowsDesktopApp() ? (
          <SettingsRow title="沉浸全屏" description="进入创作时允许浏览器切换到沉浸式全屏。">
            <Toggle checked={fullscreenEnabled} label="沉浸全屏" onChange={setFullscreenEnabled} />
          </SettingsRow>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title="当前作品">
          <SettingsRow
            title={currentNovel?.displayTitle?.trim() || currentNovel?.title || '未命名作品'}
            description={`${currentNovel?.chapterCount ?? 0} 章 · ${props.chapterId ? '已打开章节' : '尚未打开章节'}`}
            value={props.perspective === 'work' ? 'Studio' : 'Editor'}
          />
          {props.onOpenImportHistory ? (
            <button type="button" onClick={props.onOpenImportHistory} className="studio-settings-row studio-settings-row-link spacious">
              <RotateCcw className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">导入记录与恢复</span>
                <span className="mt-1 block text-xs text-[var(--text-tertiary)]">查看当前作品的导入任务、完整性报告与可恢复回执</span>
              </span>
              <ChevronRight className="h-4 w-4 text-[var(--text-tertiary)]" />
            </button>
          ) : null}
      </SettingsGroup>

      <SettingsGroup title="账户与数据">
        <button type="button" onClick={() => openSitePage('/settings')} className="studio-settings-row studio-settings-row-link spacious">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">账户安全与隐私</span>
            <span className="mt-1 block text-xs text-[var(--text-tertiary)]">密码、手机号、隐私范围和客户端设置</span>
          </span>
          <ChevronRight className="h-4 w-4 text-[var(--text-tertiary)]" />
        </button>
        <SiteAnchor href="/settings?section=devices" target={isNativeApp() ? undefined : newTabTarget()} rel="noopener noreferrer" className="studio-settings-row studio-settings-row-link spacious">
          <Smartphone className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
          <span className="min-w-0 flex-1 text-sm font-medium">设备管理</span>
          <ChevronRight className="h-4 w-4 text-[var(--text-tertiary)]" />
        </SiteAnchor>
        <div className="flex flex-wrap gap-x-5 gap-y-2 py-3 text-sm text-[var(--text-secondary)]">
          <SiteAnchor href="/legal?kind=terms" target={newTabTarget()} rel="noopener noreferrer" className="rounded-sm underline-offset-4 hover:underline">用户协议</SiteAnchor>
          <SiteAnchor href="/legal?kind=privacy" target={newTabTarget()} rel="noopener noreferrer" className="rounded-sm underline-offset-4 hover:underline">隐私政策</SiteAnchor>
        </div>
      </SettingsGroup>
    </div>
  )
}

function ProfilePanel({ onOpenUsage }: { onOpenUsage: () => void }) {
  const toast = useToast()
  const sessionUser = useShellStore((state) => state.sessionUser)
  const unreadMessageCount = useShellStore((state) => state.unreadMessageCount)
  const unreadNotificationCount = useShellStore((state) => state.unreadNotificationCount)
  const syncSessionUser = useShellStore((state) => state.syncSessionUser)
  const [nickname, setNickname] = useState(sessionUser?.nickname ?? '')
  const [bio, setBio] = useState(sessionUser?.bio ?? '')
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const { data: account } = useStudioCredits()
  const referralQuery = useQuery({
    queryKey: ['credits', 'referral'],
    queryFn: fetchReferral,
    staleTime: 60_000,
    enabled: inviteOpen,
  })

  useEffect(() => {
    setNickname(sessionUser?.nickname ?? '')
    setBio(sessionUser?.bio ?? '')
  }, [sessionUser?.bio, sessionUser?.nickname])

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!nickname.trim()) {
      toast.error('请输入昵称。')
      return
    }
    setSaving(true)
    try {
      const payload = await requestJson<{ user: User }>('/api/users/me/profile', {
        method: 'PATCH',
        body: JSON.stringify({ nickname: nickname.trim(), bio: bio.trim() } satisfies UpdateMyProfileRequest),
      })
      syncSessionUser({ user: payload.user, unreadMessageCount, unreadNotificationCount })
      setEditing(false)
      toast.success('个人资料已保存')
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : '暂时无法保存个人资料。')
    } finally {
      setSaving(false)
    }
  }

  if (!sessionUser) {
    return <p className="border-y border-[var(--border-subtle)] py-10 text-center text-sm text-[var(--text-tertiary)]">登录后可以维护作者资料。</p>
  }

  const copyInviteLink = async () => {
    if (!referralQuery.data?.inviteUrl || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(referralQuery.data.inviteUrl)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error('复制失败，请在邀请窗口中手动复制。')
    }
  }

  return (
    <div className="pb-8">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <button type="button" onClick={() => setInviteOpen(true)} className="inline-flex h-9 items-center gap-2 rounded-[9px] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"><Gift className="h-3.5 w-3.5" />邀请好友</button>
        <button type="button" onClick={onOpenUsage} className="inline-flex h-9 items-center gap-2 rounded-[9px] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"><Activity className="h-3.5 w-3.5" />用量明细</button>
        <button type="button" onClick={() => setEditing((value) => !value)} className="inline-flex h-9 items-center gap-2 rounded-[9px] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"><Pencil className="h-3.5 w-3.5" />{editing ? '收起编辑' : '编辑资料'}</button>
      </div>

      <div className="studio-settings-card my-4 py-5 text-center">
        <Avatar name={sessionUser.nickname} src={sessionUser.avatarUrl} size="lg" className="mx-auto h-20 w-20" />
        <h2 className="mt-4 text-xl font-semibold tracking-[-.02em]">{sessionUser.nickname}</h2>
        <p className="mt-1 text-xs text-[var(--text-tertiary)]">{sessionUser.email || sessionUser.phone || 'Chevoink 创作者'}</p>
        {account && <p className="mt-2 text-xs text-[var(--text-secondary)]">{membershipQuota(account).planLabel}</p>}
      </div>

      {editing ? (
        <section className="studio-settings-card mb-8 py-5">
          <div className="flex items-start justify-between gap-4">
            <div><h3 className="text-sm font-semibold">公开资料</h3><p className="mt-1 text-xs text-[var(--text-tertiary)]">昵称与简介会用于个人主页及作品作者信息。</p></div>
            <button type="button" onClick={() => openSitePage('/settings')} className="h-8 shrink-0 rounded-[8px] border border-[var(--border-subtle)] px-2.5 text-xs hover:bg-[var(--surface-muted)]">更换头像</button>
          </div>
          <form onSubmit={saveProfile} className="mt-5 space-y-4">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">昵称<input value={nickname} maxLength={30} onChange={(event) => setNickname(event.target.value)} className="mt-2 h-10 w-full rounded-[9px] border border-[var(--border-strong)] bg-transparent px-3 text-sm text-[var(--text-primary)] outline-none focus:ring-2 focus:ring-[var(--focus-ring)]" /></label>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">个人简介<textarea value={bio} maxLength={200} rows={3} onChange={(event) => setBio(event.target.value)} placeholder="介绍你的创作方向与擅长题材" className="mt-2 w-full resize-y rounded-[9px] border border-[var(--border-strong)] bg-transparent px-3 py-2.5 text-sm leading-6 text-[var(--text-primary)] outline-none focus:ring-2 focus:ring-[var(--focus-ring)]" /></label>
            <div className="flex justify-end gap-2"><Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>取消</Button><Button type="submit" size="sm" disabled={saving}>{saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}保存资料</Button></div>
          </form>
        </section>
      ) : null}

      <StudioProfileAnalytics userId={sessionUser.id} novelCount={sessionUser.novelCount} />
      <InviteCreditsDialog open={inviteOpen} referral={referralQuery.data ?? null} copied={copied} onCopy={() => void copyInviteLink()} onClose={() => { setInviteOpen(false); setCopied(false) }} />
    </div>
  )
}

function AppearancePanel() {
  const theme = useShellStore((state) => state.theme)
  const setTheme = useShellStore((state) => state.setTheme)
  const appearance = useShellStore((state) => state.studioAppearance)
  const setAppearance = useShellStore((state) => state.setStudioAppearance)

  return (
    <div className="studio-settings-groups">
      <SettingsGroup title="主题">
        <div className="studio-settings-row">
          <label htmlFor="studio-settings-theme">颜色模式</label>
          <select id="studio-settings-theme" value={theme} onChange={event => setTheme(normalizeTheme(event.target.value))}>
            {themeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
      </SettingsGroup>

      <SettingsGroup title="正文排版">
        <div className="studio-settings-row">
          <label htmlFor="studio-settings-font">正文字体</label>
          <select id="studio-settings-font" value={appearance.bodyFont} onChange={event => setAppearance({ bodyFont: event.target.value as StudioBodyFont })}>
            <option value="sans">系统</option>
            <option value="serif">宋体</option>
          </select>
        </div>
        <div className="studio-settings-row">
          <label htmlFor="studio-settings-font-size">正文字号</label>
          <select id="studio-settings-font-size" value={appearance.fontSize} onChange={event => setAppearance({ fontSize: Number(event.target.value) as StudioFontSize })}>
            {[15, 16, 18].map(size => <option key={size} value={size}>{size}px</option>)}
          </select>
        </div>
        <div className="studio-settings-row">
          <label htmlFor="studio-settings-line-height">行间距</label>
          <select id="studio-settings-line-height" value={appearance.lineHeight} onChange={event => setAppearance({ lineHeight: Number(event.target.value) as StudioLineHeight })}>
            {[1.65, 1.8, 2].map(height => <option key={height} value={height}>{height}</option>)}
          </select>
        </div>
        <div className="studio-settings-row">
          <label htmlFor="studio-settings-editor-width">编辑器宽度</label>
          <select id="studio-settings-editor-width" value={appearance.contentWidth} onChange={event => setAppearance({ contentWidth: Number(event.target.value) as StudioContentWidth })}>
            <option value={720}>专注</option>
            <option value={880}>均衡</option>
            <option value={1040}>宽屏</option>
          </select>
        </div>
      </SettingsGroup>

      <SettingsGroup title="辅助功能">
        <SettingsRow title="减少动态效果" description="关闭创作区过场、扫光与布局动画，降低视觉干扰。">
          <Toggle checked={appearance.reducedMotion} label="减少动态效果" onChange={(reducedMotion) => setAppearance({ reducedMotion })} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="排版预览">
        <div className="py-5">
          <article className="mx-auto" style={{ maxWidth: Math.min(appearance.contentWidth, 720), fontFamily: 'var(--studio-body-font)', fontSize: appearance.fontSize, lineHeight: appearance.lineHeight }}>
            <p className="text-base font-semibold">第1章 初入江湖</p>
            <p className="mt-3 text-[var(--text-secondary)]">清晨的雾气还未散尽，青石板路上已经响起了脚步声。好的排版不会抢走内容的注意力，只会让作者更容易看清句子的节奏。</p>
          </article>
        </div>
      </SettingsGroup>
    </div>
  )
}

function WritingPanel(props: Props) {
  const preferences = useAgentWindowConfiguration(props.novelId, props.sessionId, props.draftScopeKey)
  const creativeFreedom = preferences.configuration.creativeFreedom

  function updateFreedom(value: CreativeFreedom) {
    void preferences.update({ creativeFreedom: value }).catch(() => {})
  }

  return (
    <div className="studio-settings-groups">
      <SettingsGroup title={`当前窗口的创作模式（${preferences.title || props.taskTitle || '新任务'}）`}>
        {preferences.error ? <p role="alert" className="py-2 text-xs text-rose-500">{preferences.error}</p> : null}
        <div className="studio-settings-row spacious">
          <div className="studio-settings-row-copy">
            <label htmlFor="studio-settings-creation-mode">创作模式</label>
            <p>{CREATIVE_FREEDOM_DESCRIPTIONS[creativeFreedom]}</p>
          </div>
          <select id="studio-settings-creation-mode" value={creativeFreedom} disabled={preferences.loading} onChange={event => updateFreedom(event.target.value as CreativeFreedom)}>
            {FREEDOM_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
      </SettingsGroup>

      <SettingsGroup title="正文协作">
        <SettingsRow title="正文自动追踪" description="Agent 写作、修订或打开章节时自动跟随到对应正文。">
          <Toggle checked={props.autoFollow} label="正文自动追踪" onChange={props.onAutoFollowChange} />
        </SettingsRow>
        <SettingsRow title="当前工作模式" description="切换后立即回到对应创作界面。">
          <select aria-label="当前工作模式" value={props.perspective} onChange={event => props.onPerspectiveChange(event.target.value as Props['perspective'])}>
            <option value="work">Studio</option>
            <option value="ide">Editor</option>
          </select>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="质量与评测" description="连续性检查、人类感质量门和真实运行对比均由 Agent 操作中心执行。">
        <button type="button" onClick={() => props.onSectionChange('operations')} className="studio-settings-row studio-settings-row-link spacious">
          <Gauge className="h-4 w-4 text-[var(--text-secondary)]" />
          <span className="min-w-0 flex-1"><span className="block text-sm font-medium">打开 Agent 评测与运行管理</span><span className="mt-1 block text-xs text-[var(--text-tertiary)]">查看版本、权限、子 Agent、定时任务和评测结果</span></span>
          <ChevronRight className="h-4 w-4 text-[var(--text-tertiary)]" />
        </button>
      </SettingsGroup>
    </div>
  )
}

function ArchivesPanel({ novels }: { novels: Novel[] }) {
  const queryClient = useQueryClient()
  const tasksQuery = useQuery({
    queryKey: ['agent', 'sessions', 'archives'],
    queryFn: () => fetchAgentSessions(undefined, { includeArchived: true }),
    staleTime: 10_000,
  })
  const archivedNovels = novels.filter((novel) => novel.status === 'archived')
  const archivedTasks = (tasksQuery.data?.items ?? []).filter((task) => task.status === 'archived')

  async function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['community', 'me'], refetchType: 'none' })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['studio', 'my-novels'] }),
      queryClient.invalidateQueries({ queryKey: ['agent', 'sessions'] }),
    ])
  }

  const empty = (label: string) => <p className="py-10 text-center text-xs text-[var(--text-tertiary)]">{label}</p>

  return (
    <div className="studio-settings-groups">
      <SettingsGroup title="已归档作品" description="恢复后会重新出现在创作区项目列表。">
        <div className="divide-y divide-[var(--border-subtle)]">
          {archivedNovels.map((novel) => (
            <div key={novel.id} className="flex items-center gap-3 py-3.5">
              <BookOpenText className="h-4 w-4 text-[var(--text-secondary)]" />
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{novel.displayTitle?.trim() || novel.title || '未命名作品'}</p><p className="mt-1 text-xs text-[var(--text-tertiary)]">{novel.chapterCount} 章</p></div>
              <button type="button" onClick={() => void updateNovelMeta(novel.id, { status: 'draft' }).then(refresh)} className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] px-2.5 text-xs hover:bg-[var(--surface-muted)]"><RotateCcw className="h-3.5 w-3.5" />恢复</button>
            </div>
          ))}
          {archivedNovels.length === 0 ? empty('没有已归档作品') : null}
        </div>
      </SettingsGroup>

      <SettingsGroup title="已归档任务" description="恢复任务不会改变所属作品或历史消息。">
        <div className="divide-y divide-[var(--border-subtle)]">
          {archivedTasks.map((task) => (
            <div key={task.id} className="flex items-center gap-3 py-3.5">
              <Bot className="h-4 w-4 text-[var(--text-secondary)]" />
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{task.title}</p><p className="mt-1 truncate text-xs text-[var(--text-tertiary)]">{task.novelTitle ?? '所属作品'}</p></div>
              <button type="button" onClick={() => void updateAgentSessionSettings(task.id, { status: 'active' }).then(refresh)} className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] px-2.5 text-xs hover:bg-[var(--surface-muted)]"><RotateCcw className="h-3.5 w-3.5" />恢复</button>
            </div>
          ))}
          {archivedTasks.length === 0 ? empty('没有已归档任务') : null}
        </div>
      </SettingsGroup>
    </div>
  )
}

export default function StudioSettingsPanels(props: Props) {
  const currentNovel = props.novels.find(novel => novel.id === props.novelId)
  return <>
    {props.section === 'general' ? <GeneralPanel {...props} /> : null}
    {props.section === 'profile' ? <ProfilePanel onOpenUsage={() => props.onSectionChange('usage')} /> : null}
    {props.section === 'usage' ? <StudioUsageSettings /> : null}
    {props.section === 'personalization' ? <PersonalizationSettings /> : null}
    {props.section === 'appearance' ? <AppearancePanel /> : null}
    {props.section === 'models' ? <div className="studio-settings-card py-5"><CustomModelSettingsContent active /></div> : null}
    {props.section === 'model-assignments' ? <ModelAssignmentsSettings novelId={props.novelId} novelTitle={currentNovel?.displayTitle?.trim() || currentNovel?.title?.trim() || '未命名作品'} /> : null}
    {props.section === 'shortcuts' && <StudioShortcutSettings />}
    {props.section === 'language-packs' ? <div className="studio-settings-card py-5"><VoicePackSettings /><PhoneDictationSettings /></div> : null}
    {props.section === 'writing' ? <WritingPanel {...props} /> : null}
    {props.section === 'operations' ? <AgentOperationsCenter embedded open onClose={props.onClose} novelId={props.novelId} sessionId={props.sessionId} chapterId={props.chapterId} runIds={props.runIds ?? []} onSelectSession={props.onSelectSession} onTaskForked={props.onTaskForked} onTaskArchived={props.onTaskArchived} /> : null}
    {props.section === 'archives' ? <ArchivesPanel novels={props.novels} /> : null}
  </>
}
