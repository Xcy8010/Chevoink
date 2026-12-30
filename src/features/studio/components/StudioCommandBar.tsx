import { TabletStudioStatus } from './TabletStudioStatus'
import StudioNovelSubmenu from './StudioNovelSubmenu'
import { ImportDestinationChoices, type ImportDestination } from './ImportDestinationMenu'
import { openSitePage } from '@/lib/site-tab'
import { StudioPresence } from '@/features/studio/components/StudioPresence'
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { commands, globalCommandIds, canDispatch, shortcutChord, shortcutLabel, useShortcuts, type Command } from '../studio-shortcuts'
import { useNavigate } from 'react-router-dom'

import FeedbackDialog from '@/features/feedback/components/FeedbackDialog'
import { cn } from '@/lib/utils'
import { isNativeAndroidTablet } from '@/lib/handheld'
import { DesktopCaptionHost } from '@/lib/desktop-caption'
import type { FeedbackKind, Novel } from '../../../../shared/contracts/index.js'
import { DesktopHistory } from '@/components/layout/DesktopNavigation'
import { StudioPerspectiveMenu } from './StudioSidebarHeader'
import WorkspaceNovelSwitcher from './WorkspaceNovelSwitcher'
import { studioInert } from './use-studio-presence'
import StudioDocumentPicker, { type DocumentKind, type DocumentPickerData } from './StudioDocumentPicker'

type Props = {
  onSettings?: () => void
  onChat?: () => void
  workspaceSidebarOpen?: boolean
  onWorkspaceSidebarToggle?: () => void
  sidebarToggleInRail?: boolean
  onNativeTabletActiveChange?: (active: boolean) => void
  workspaceControls?: boolean
  switchingWork?: boolean
  surfaceOpen?: boolean
  onDismissTransient?: () => void
  historyBlocked?: boolean
  perspective: 'work' | 'ide'
  perspectiveSwitchEnabled: boolean
  onPerspectiveChange: (value: 'work' | 'ide') => void
  currentNovelId: string
  novelTitle: string
  novelOptions: Novel[]
  novelsLoading?: boolean
  switchingNovel?: boolean
  onSelectNovel: (novelId: string) => void
  onCreateNovel: () => void
  onPublish: () => void
  onOpenCover: () => void
  onOpenMeta: () => void
  documents: DocumentPickerData
  onOpenChapterSettings: (id: string) => void
  onOpenPlanSettings: (id: string) => void
  onExport: () => void
  /** 入口始终展示；服务端开关关闭时由导入弹窗给出未开放提示，不在菜单层隐藏 */
  onImport: (destination: ImportDestination) => void
  onDeleteNovel: () => void
  /** 顶部「作品」菜单的结构操作 */
  onCreateVolume?: () => void
  onCreateChapter?: () => void
  onCreatePlan?: () => void
  previewHref?: string
  detailPreviewHref?: string
  published?: boolean
  /** 作品状态：驱动「完结作品/继续连载」按钮文案与图标 */
  novelStatus?: Novel['status']
  /** 完结 ↔ 继续连载切换（确认弹窗由宿主处理） */
  onToggleNovelCompletion?: () => void
}

type StudioMenuKey = 'novel' | 'view' | 'design' | 'publish' | 'export' | 'help'

/** 参考 Codex 顶栏：菜单名最多两个字，点击展开操作卡片。任务「更多」按钮归 Agent 面板顶栏，不在此列 */
const STUDIO_MENUS: { key: StudioMenuKey; label: string }[] = [
  { key: 'novel', label: '作品' },
  { key: 'view', label: '查看' },
  { key: 'design', label: '设计' },
  { key: 'publish', label: '发布' },
  { key: 'export', label: '导出' },
  { key: 'help', label: '帮助' },
]

type NovelPicker = DocumentKind | 'import'

const dropdownClass = 'studio-floating-menu absolute left-0 top-[calc(100%+7px)] z-50 rounded-[12px] border border-[var(--border-subtle)] p-1 shadow-[0_18px_50px_rgba(15,23,42,.18)] [--studio-motion-origin:top_left]'

export default function StudioCommandBar(props: Props) {
  const captionHost = useContext(DesktopCaptionHost)
  const [openMenu, setOpenMenu] = useState<StudioMenuKey | null>(null)
  const [picker, setPicker] = useState<NovelPicker | null>(null)
  const [focusPicker,setFocusPicker] = useState(false)
  const pickerId = useId()
  const pickerTrigger = useRef<HTMLButtonElement | null>(null)
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!openMenu) return
    const close = (event: MouseEvent) => { if (!menuRef.current?.contains(event.target as Node)) { setOpenMenu(null); setPicker(null) } }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [openMenu])
  const navigate = useNavigate()
  const bindings = useShortcuts()
  const showShortcutHints = !isNativeAndroidTablet()
  const hide = useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const hidePicker = useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const hoverKey = useRef<StudioMenuKey|null>(null)
  const keep = () => clearTimeout(hide.current)
  const leave = () => {
    keep()
    hide.current = setTimeout(()=>{ setOpenMenu(null); setPicker(null); hoverKey.current=null },155)
  }
  const clearPicker = () => {
    clearTimeout(hidePicker.current)
    hidePicker.current = setTimeout(()=>setPicker(null),145)
  }
  useEffect(()=>()=>{clearTimeout(hide.current);clearTimeout(hidePicker.current)},[])
  const item = 'flex min-h-8 rounded-lg w-full items-center gap-2 px-2.5 text-left text-[13px] text-[var(--text-primary)] transition hover:bg-[var(--surface-muted)]'
  const toggleMenu = (key: StudioMenuKey) => {
    setPicker(null)
    const hovered = hoverKey.current === key
    hoverKey.current = null
    setOpenMenu(current => current === key && !hovered ? null : key)
  }
  const closeMenu = () => {
    keep()
    hoverKey.current=null
    menuRef.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus({ preventScroll: true })
    setPicker(null)
    setOpenMenu(null)
  }
  const triggerClass = (active: boolean) => cn('inline-flex h-8 items-center justify-center rounded-[8px] px-2 text-sm font-medium transition-colors', active ? 'bg-[var(--surface-muted)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]')
  const hint = (id:Command) => showShortcutHints && bindings.key(id) && <span aria-hidden="true" className="ml-auto whitespace-nowrap pl-3 text-xs text-[var(--text-secondary)]">{shortcutLabel(bindings.key(id))}</span>
  const pickerButton = (kind: NovelPicker, label: string) => (
    <button type="button" data-picker={kind}
      onPointerEnter={event=>{
        if(event.pointerType!=='mouse') return
        clearTimeout(hidePicker.current)
        setFocusPicker(false)
        pickerTrigger.current=event.currentTarget
        setPicker(kind)
      }}
      onPointerLeave={event=>{if(event.pointerType==='mouse') clearPicker()}}
      aria-controls={picker === kind ? pickerId : undefined} aria-expanded={picker === kind}
      className={cn(item, picker === kind && 'bg-[var(--surface-muted)]')}
      onClick={event => { setFocusPicker(true); pickerTrigger.current = event.currentTarget; setPicker(picker === kind && focusPicker ? null : kind) }}
      onKeyDown={event => {
        if (event.key !== 'ArrowRight') return
        event.preventDefault()
        setFocusPicker(true)
        pickerTrigger.current = event.currentTarget
        setPicker(kind)
      }}>
      <span className="flex flex-1 items-center">{label}{hint(kind==='import'?'importMenu':kind==='chapter'?'chapters':'plans')}</span>
      <ChevronRight aria-hidden="true" className="ml-auto h-3.5 w-3.5 text-[var(--text-tertiary)]" />
    </button>
  )
  const renderDropdown = (key: StudioMenuKey, widthClass: string, children: ReactNode) => (
    <StudioPresence kind="menu">{openMenu === key ? <div className={cn(dropdownClass, widthClass)} onPointerOver={e=>{
      if((e.target as Element).closest('.studio-document-picker')) clearTimeout(hidePicker.current)
    }} onPointerOut={e=>{
      if((e.target as Element).closest('.studio-document-picker') && !(e.relatedTarget instanceof Element && e.relatedTarget.closest('.studio-document-picker'))) clearPicker()
    }}>
      {key === 'novel' ? <>
        <div className="studio-novel-actions overflow-y-auto overscroll-contain">{children}</div>
        <StudioPresence kind="menu">{picker === 'import' ? (
          <StudioNovelSubmenu autoFocus={focusPicker} id={pickerId} trigger={pickerTrigger.current} label="导入位置" width="w-64">
            <ImportDestinationChoices hint={destination=>hint(destination==='new'?'importNew':'importHere')} className={cn(item, 'rounded-lg')} onChoose={destination => { closeMenu(); props.onImport(destination) }} />
          </StudioNovelSubmenu>
        ) : picker && <StudioDocumentPicker autoFocus={focusPicker} key={picker} id={pickerId} kind={picker} data={props.documents} trigger={pickerTrigger.current}
          onSelect={id => {
            closeMenu()
            if (picker === 'chapter') props.onOpenChapterSettings(id)
            else props.onOpenPlanSettings(id)
          }} />}</StudioPresence>
      </> : children}
    </div> : null}</StudioPresence>
  )
  const publishLabel = props.published ? '更新发布' : '发布'
  const novelCompleted = props.novelStatus === 'completed'
  const completionLabel = novelCompleted ? '继续连载' : '完结作品'
  const actions: Partial<Record<Command,()=>void>> = {
    remove:props.onDeleteNovel, settings:props.onSettings, chat:props.onChat, sidebar:props.onWorkspaceSidebarToggle,
    novel:props.switchingNovel?undefined:props.onCreateNovel, volume:props.onCreateVolume, chapter:props.onCreateChapter,
    plan:props.onCreatePlan, meta:props.onOpenMeta, publish:props.onPublish, cover:props.onOpenCover, export:props.onExport,
    complete:props.novelStatus ? props.onToggleNovelCompletion : undefined,
    importHere:()=>props.onImport('current'), importNew:()=>props.onImport('new'),
    workPage:props.detailPreviewHref?()=>navigate(props.detailPreviewHref!):undefined,
    read:props.previewHref?()=>navigate(props.previewHref!):undefined,
    suggestion:()=>setFeedbackKind('suggestion'), bug:()=>setFeedbackKind('bug'), docs:()=>openSitePage('/account/docs'),
  }
  useEffect(()=>{
    function handle(event:KeyboardEvent) {
      if(event.isComposing) return
      if(event.key==='Escape' && openMenu && !event.defaultPrevented){
        if(picker) setPicker(null)
        else closeMenu()
        return
      }
      if(props.switchingWork || props.surfaceOpen || feedbackKind || !canDispatch(event)) return
      const chord=shortcutChord(event)
      const id=chord && globalCommandIds.find(id=>bindings.key(id)===chord)
      if(!id || id==='search' || id==='dictation') return
      if(id.endsWith('Menu') && id!=='importMenu'){
        event.preventDefault()
        keep()
        const key = STUDIO_MENUS.find(item=>item.key+'Menu'===id)?.key
        if(key){
          toggleMenu(key)
          menuRef.current?.querySelector<HTMLButtonElement>('[data-menu='+key+']')?.focus()
        }
        return
      }
      if(id==='chapters'||id==='plans'||id==='importMenu'){
        event.preventDefault()
        keep()
        const kind=id==='importMenu'?'import':id==='chapters'?'chapter':'plan'
        setOpenMenu('novel')
        requestAnimationFrame(()=>{
          const trigger=menuRef.current?.querySelector<HTMLButtonElement>('[data-picker='+kind+']')
          if(trigger){setFocusPicker(true);pickerTrigger.current=trigger;setPicker(kind)}
        })
      } else if(actions[id]) {
        event.preventDefault()
        if(openMenu) closeMenu()
        actions[id]()
      }
    }
    window.addEventListener('keydown',handle)
    return ()=>window.removeEventListener('keydown',handle)
  })
  function action(id:Command, label:string=commands[id][1]) {
    return <button type="button" className={item} disabled={!actions[id]} onClick={()=>{closeMenu(); actions[id]?.()}}>{label}{hint(id)}</button>
  }
  const publish = action('publish',publishLabel)
  const completion = actions.complete && action('complete',completionLabel)
  const divider = <div className="mx-2 my-1 border-t border-[var(--border-subtle)]"/>
  function renderStudioMenuBody(key: StudioMenuKey) {
    switch(key){
      case 'novel': return <>
        {action('novel')}{props.onCreateVolume && action('volume')}{action('chapter')}{action('plan')}
        {divider}{action('meta')}{pickerButton('chapter','章节设置')}{pickerButton('plan','计划设置')}
        {publish}{completion}{pickerButton('import','一键导入')}{action('export')}{divider}
        <button type="button" className={cn(item,'text-rose-600')} onClick={()=>{closeMenu();props.onDeleteNovel()}}>删除作品{hint('remove')}</button>
      </>
      case 'view':return <>{actions.workPage && action('workPage')}{actions.read && action('read')}</>
      case 'design':return action('cover')
      case 'publish':return <>{publish}{completion}</>
      case 'export':return action('export')
      case 'help':return <>{action('suggestion')}{action('bug')}{action('docs')}</>
    }
  }

  const bar = (
    <div ref={element => { if (element) element.inert = Boolean(props.switchingWork) }} data-studio-command-bar={props.perspective} className="flex h-[52px] shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-default)] px-3">
      {props.onWorkspaceSidebarToggle && !props.sidebarToggleInRail ? <button
        type="button"
        disabled={props.surfaceOpen}
        onClick={props.onWorkspaceSidebarToggle}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
        aria-label={props.workspaceSidebarOpen ? '折叠左侧栏' : '展开左侧栏'}
        title={[props.workspaceSidebarOpen ? '折叠左侧栏' : '展开左侧栏',showShortcutHints && shortcutLabel(bindings.key('sidebar'))].filter(Boolean).join('  ')}
      >{props.workspaceSidebarOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}</button> : null}
      <DesktopHistory onDismiss={props.onDismissTransient} blocked={props.historyBlocked} showShortcutHints={showShortcutHints} />
      <div className="h-4 w-px shrink-0 bg-[var(--border-subtle)]" />
      {/* 任务标题与其「更多」按钮已移至 Agent 面板顶栏：它只作用于当前任务，与顶栏全局菜单无关 */}
      <div ref={menuRef} {...studioInert(Boolean(props.surfaceOpen))} onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (picker && (event.key === 'Escape' || (event.key === 'ArrowLeft' && !(event.target instanceof HTMLInputElement)))) {
          event.preventDefault()
          setPicker(null)
          pickerTrigger.current?.focus({ preventScroll: true })
          return
        }
        if (event.key === 'Escape' && openMenu) {
          event.preventDefault()
          closeMenu()
        }
      }} className="flex shrink-0 items-center gap-0.5">
        <div className="hidden items-center gap-0.5 md:flex">
          {STUDIO_MENUS.map(({ key, label }) => (
            <div key={key} className="relative" onPointerEnter={event=>{
              if(event.pointerType!=='mouse'||props.surfaceOpen) return
              keep()
              hoverKey.current=key
              if(openMenu!==key){setPicker(null);setOpenMenu(key)}
            }} onPointerLeave={event=>{if(event.pointerType==='mouse')leave()}}>
              <button type="button" data-menu={key} title={!showShortcutHints||key==='help'?undefined:shortcutLabel(bindings.key(`${key}Menu`)) || undefined} onClick={() => toggleMenu(key)} className={triggerClass(openMenu === key)} aria-expanded={openMenu === key}>{label}</button>
              {renderDropdown(key, 'w-64', renderStudioMenuBody(key))}
            </div>
          ))}
        </div>
      </div>
      {!props.surfaceOpen && props.workspaceControls !== false && props.perspectiveSwitchEnabled && <>
        <StudioPerspectiveMenu perspective={props.perspective} enabled onChange={props.onPerspectiveChange} />
        <div className="h-4 w-px shrink-0 bg-[var(--border-subtle)]" />
      </>}
      {!props.surfaceOpen && props.workspaceControls !== false ? <div className="w-fit min-w-0 max-w-[220px] shrink-0">
        <WorkspaceNovelSwitcher compactTrigger currentNovelId={props.currentNovelId} currentNovelTitle={props.novelTitle} novels={props.novelOptions} busy={props.switchingNovel} loading={props.novelsLoading} onSelectNovel={props.onSelectNovel} onCreateNovel={props.onCreateNovel} />
      </div> : null}
      {!captionHost && <TabletStudioStatus onActiveChange={props.onNativeTabletActiveChange} />}
    </div>
  )
  return <>{captionHost ? createPortal(bar, captionHost) : <header data-surface-open={props.surfaceOpen || undefined} className="studio-web-caption" aria-label="创作区菜单栏"><div className="desktop-commands">{bar}</div></header>}
    <FeedbackDialog open={feedbackKind !== null} kind={feedbackKind ?? 'suggestion'} source={`studio-${props.perspective}`} onClose={() => setFeedbackKind(null)} />
  </>
}
