import { useShortcuts, shortcutLabel } from '../studio-shortcuts'
import { isNativeAndroidTablet } from '@/lib/handheld'
import { useContext, useEffect, useId, useRef, useState } from 'react'
import { Archive, Bell, BookOpen, Bot, CircleUserRound, Crosshair, Ellipsis, Gift, NotebookText, PanelLeftClose, PanelLeftOpen, Settings, Sparkles, UserRound } from 'lucide-react'
import { NavLink } from 'react-router-dom'
import { AnnouncementInboxControl } from '@/features/site-content/AnnouncementBell'
import { ReleaseInboxControl } from '@/features/site-content/ReleaseInbox'
import { StudioRailContext } from '@/components/layout/studio-rail-context'
import { DesktopDestinationLinks } from '@/components/layout/DesktopNavigation'
import AccountDestinationLink from '@/features/account/AccountDestinationLink'
import { membershipQuota } from '@/features/account/membership-usage'
import FeedbackDialog from '@/features/feedback/components/FeedbackDialog'
import type { FeedbackKind } from '../../../../shared/contracts'
import { useStudioCredits } from '../hooks/useStudioCredits'
import { useAgentStore } from '../agent/agentStore'
import IdeNavigationRail, { type IdeRailProps } from './IdeNavigationRail'
import StudioAccountLinks from './StudioAccountLinks'
import StudioPersonalizationIcon from './StudioPersonalizationIcon'
import type { StudioSettingsSection } from './StudioSettingsDialog'
import { RailAccount, RailCard } from './RailAccount'
import './studio-desktop-shell.css'

type Props = {
  ide?: IdeRailProps
  sidebarToggle?: { open: boolean; onToggle: () => void; disabled: boolean }
  onOpenSettings: (section: StudioSettingsSection, trigger: HTMLButtonElement | null) => void
  onInvite: () => void
}

export default function StudioDesktopRail({ ide, sidebarToggle, onOpenSettings, onInvite }: Props) {
  const railRef = useContext(StudioRailContext)
  const credits = useStudioCredits(60_000)
  const autoFollow = useAgentStore(state => state.autoFollow)
  const setAutoFollow = useAgentStore(state => state.setAutoFollow)
  const summary = credits.data
  const quota = membershipQuota(summary)
  const { percent } = quota
  const balanceStatus = credits.isError ? '额度暂时无法读取' : '正在读取额度'
  const [panel, setPanel] = useState<'usage' | 'profile' | 'more' | 'settings' | null>(null)
  const [hint, setHint] = useState<HTMLElement | null>(null)
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind | null>(null)
  const activeTrigger = useRef<HTMLButtonElement | null>(null)
  const cardId = useId()
  const hintId = useId()

  useEffect(() => {
    if (!panel) return
    const card = document.getElementById(cardId + '-' + panel)
    const outside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !card?.contains(event.target) && !activeTrigger.current?.contains(event.target)) setPanel(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setPanel(null)
      activeTrigger.current?.focus()
      setHint(null)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [panel, cardId])

  useEffect(() => {
    if (!hint || panel) return
    hint.setAttribute('aria-describedby', hintId)
    return () => hint.removeAttribute('aria-describedby')
  }, [hint, panel, hintId])

  function showHint(target: EventTarget | null) {
    const button = target instanceof Element ? target.closest<HTMLElement>('.studio-rail-button') : null
    // WebView synthesizes mouseover and focus on a tap just before navigation.
    // Skip the one-frame tooltip and its layout reads, but retain keyboard hints.
    if (sidebarToggle && !button?.matches(':focus-visible') && !window.matchMedia?.('(any-hover: hover)').matches) return
    setHint(button)
  }

  function toggle(next: NonNullable<typeof panel>, button: HTMLButtonElement) {
    activeTrigger.current = button
    setHint(null)
    setPanel(panel === next ? null : next)
  }

  const shortcuts = useShortcuts()
  const showShortcutHints = !isNativeAndroidTablet()
  const settingsKey = showShortcutHints ? shortcuts.key('settings') : ''
  function openSettings(section: StudioSettingsSection, trigger = activeTrigger.current) {
    setPanel(null)
    setHint(null)
    onOpenSettings(section, trigger)
  }

  const navigateFromRail = () => {
    setPanel(null)
  }

  const hintBox = hint?.getBoundingClientRect()
  const creditHint = hint?.classList.contains('studio-credit-button')
  const ideTools = ide && <IdeNavigationRail {...ide} hideToggle={Boolean(sidebarToggle)} onSelect={tab => { navigateFromRail(); ide.onSelect(tab) }}
    onToggle={() => { navigateFromRail(); ide.onToggle() }} />
  return <><AnnouncementInboxControl placement="studio-rail">{inbox => <ReleaseInboxControl>{releases => <aside ref={railRef}
    className={sidebarToggle ? 'studio-desktop-rail tablet-workspace-rail' : 'studio-desktop-rail'} aria-label="创作区活动栏"
    onMouseOver={event => showHint(event.target)}
    onMouseOut={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setHint(null) }}
    onFocus={event => showHint(event.target)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setHint(null) }}
    onKeyDown={event => {
      if (event.key === 'Escape' && hint && !panel) { event.preventDefault(); setHint(null) }
    }}>
    {hint && hintBox && !panel && <div id={hintId} role="tooltip" className="studio-rail-tip"
      style={{ left: hint.closest('aside')!.getBoundingClientRect().right + 3, top: hintBox.top + hintBox.height / 2 }}>
      {creditHint ? summary ? <span>{percent === null ? quota.menuLabel : quota.label + '剩余 ' + percent + '%'}</span> : balanceStatus : hint.getAttribute('aria-label')}
    </div>}
    <nav className="studio-rail-navigation studio-rail-links" aria-label={ide ? 'Editor 工作区导航' : '桌面工作区导航'}>
      {sidebarToggle && <button type="button" className="studio-rail-button studio-tablet-rail-toggle"
        aria-label={sidebarToggle.open ? '折叠左侧栏' : '展开左侧栏'} aria-expanded={sidebarToggle.open}
        title={[sidebarToggle.open ? '折叠左侧栏' : '展开左侧栏', showShortcutHints && shortcutLabel(shortcuts.key('sidebar'))].filter(Boolean).join('  ')}
        disabled={sidebarToggle.disabled} onClick={() => { navigateFromRail(); sidebarToggle.onToggle() }}>
        {sidebarToggle.open ? <PanelLeftClose /> : <PanelLeftOpen />}
        <span className="rail-caption">{sidebarToggle.open ? '折叠左侧栏' : '展开左侧栏'}</span>
      </button>}
      <DesktopDestinationLinks compact onSelect={navigateFromRail} />
      {!sidebarToggle && ideTools}
      <button type="button" className="studio-rail-button" aria-label="更多入口"
        aria-description={inbox.hasUnread && releases.hasUnread ? '有未读站内通知和更新日志' : inbox.hasUnread ? '有未读站内通知' : releases.hasUnread ? '有未读更新日志' : undefined}
        aria-expanded={panel === 'more'} aria-controls={panel === 'more' ? cardId + '-more' : undefined}
        onClick={event => toggle('more', event.currentTarget)}><Ellipsis />
        {sidebarToggle && <span className="rail-caption">更多</span>}
        {(inbox.hasUnread || releases.hasUnread) && <span aria-hidden="true" className="studio-more-unread" />}
      </button>
      <RailCard open={panel === 'more'} alignTop id={cardId + '-more'} label="更多入口" className="studio-rail-menu">
        <button type="button" aria-haspopup="dialog" aria-description={inbox.hasUnread ? '有未读通知' : undefined}
          onClick={() => {
            if (!activeTrigger.current) return
            inbox.open(activeTrigger.current)
            setPanel(null)
            setHint(null)
          }}><Bell />站内通知{inbox.hasUnread && <span aria-hidden="true" className="studio-inbox-item-dot" />}</button>
        <button type="button" aria-haspopup="dialog" aria-description={releases.hasUnread?'有未读更新日志':undefined} onClick={()=>{
          if(!activeTrigger.current)return
          releases.open(activeTrigger.current)
          setPanel(null);setHint(null)
        }}><NotebookText/>更新日志{releases.hasUnread&&<span aria-hidden="true" className="studio-inbox-item-dot"/>}</button>
        <button type="button" role="switch" aria-label="正文追踪" aria-checked={autoFollow}
          onClick={() => setAutoFollow(!autoFollow)}><Crosshair />正文追踪
          <span aria-hidden="true" className="ml-auto text-xs text-[var(--text-tertiary)]">{autoFollow ? '已开启' : '已关闭'}</span>
        </button>
        <button type="button" onClick={() => openSettings('operations')}><Bot />Agent 与定时</button>
        <NavLink to="/me" onClick={navigateFromRail}><BookOpen />个人书架</NavLink>
        <button type="button" onClick={() => openSettings('archives')}><Archive />归档内容</button>
        {ide && <><div className="studio-card-divider" /><IdeNavigationRail {...ide} more onSelect={tab => { navigateFromRail(); ide.onSelect(tab) }} /></>}
      </RailCard>
      <span aria-hidden="true" className="studio-rail-divider" />
      <DesktopDestinationLinks compact messagesOnly onSelect={navigateFromRail} />
      <button type="button" className="studio-rail-button" aria-label="设置"
        aria-expanded={panel === 'settings'} aria-controls={panel === 'settings' ? cardId + '-settings' : undefined}
        onClick={event => toggle('settings', event.currentTarget)}><Settings />{sidebarToggle && <span className="rail-caption">设置</span>}</button>
      <RailCard open={panel === 'settings'} id={cardId + '-settings'} label="设置入口" className="studio-rail-menu">
        <button type="button" onClick={() => openSettings('general')}><Settings />创作区设置</button>
        <NavLink to="/settings" onClick={navigateFromRail}><UserRound />账号设置</NavLink>
      </RailCard>
      {/* A tablet keeps the shared destinations in the same slots in both perspectives. */}
      {sidebarToggle && ideTools}
    </nav>
    <RailAccount credits={credits} cardId={cardId} panel={panel} toggle={toggle}
      navigateFromRail={navigateFromRail} onManage={() => openSettings('usage')}>
        <AccountDestinationLink href="/plan" onClick={navigateFromRail}><Sparkles aria-hidden />升级订阅套餐</AccountDestinationLink>
        <button type="button" onClick={() => openSettings('personalization')}>
          <StudioPersonalizationIcon />个性化
        </button>
        <button type="button" onClick={() => openSettings('profile')}><CircleUserRound />个人资料</button>
        <button type="button" onClick={() => openSettings('general')}><Settings />创作区设置{settingsKey && <span aria-hidden="true" className="ml-auto text-xs text-[var(--text-secondary)]">{shortcutLabel(settingsKey)}</span>}</button>
        <div className="studio-card-divider" />
        <button type="button" onClick={() => { setPanel(null); onInvite() }}><Gift />邀请好友</button>
        <StudioAccountLinks onOpen={() => setPanel(null)} onFeedback={setFeedbackKind} />
    </RailAccount>
  </aside>}</ReleaseInboxControl>}</AnnouncementInboxControl>
    {feedbackKind && <FeedbackDialog open kind={feedbackKind} source={ide ? 'studio-ide' : 'studio-work'}
      onClose={() => { setFeedbackKind(null); activeTrigger.current?.focus() }} />}
  </>
}
