import ComposerTray from './ComposerTray'
import { useShortcuts } from '../../studio-shortcuts'
import { useComposerHeight } from '../../use-composer-height'
import { requestStudioPhoneVerification } from '@/features/account/studio-phone-access'
import { StudioPresence } from '@/features/studio/components/StudioPresence'
import { useStudioPresence } from '@/features/studio/components/use-studio-presence'
import { CREATIVE_FREEDOM_DESCRIPTIONS, CREATIVE_FREEDOM_LABELS } from '../../../../../shared/contracts/agent-window-configuration.js'
import { composerTaskApprovals, approvalLabel } from '../../../../../shared/agent-approval.js'
import { readNextPromptText } from '../../../../../shared/contracts/agent-next-prompt.js'
import { TIER_LABELS } from '../../../account/ledger-label'
import { PUBLIC_WEB_QUESTION_LIMIT } from '../../../../../shared/contracts/public-web-research.js'
import { ModelActivityBadge, ModelPriceDetails, ModelPriceSummary, ModelSelectionIndicator } from '../../components/ModelPriceDetails'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import { ArrowUp, Bot, BookOpenText, Check, ChevronDown, ChevronRight, Feather, FileText, Globe2, Image, LoaderCircle, Maximize2, Mic, Minimize2, Play, Plus, Rocket, Scale, Settings2, Square, Target, Wrench, X } from 'lucide-react'
import { ReasoningSlider } from './ReasoningSlider'
import StyleLearningDialog from '../../components/StyleLearningDialog'
import { SubagentPicker } from './SubagentPicker'
import { cn } from '@/lib/utils'
import { useToast } from '@/components/ui/toast-context'
import { AgentMobileModelSheet } from './AgentMobileModelSheet'
import { GoalModeChip } from './GoalModeChip'

import {
  AGENT_FILE_ACCEPT,
  MAX_AGENT_FILE_COUNT,
  MAX_AGENT_IMAGE_COUNT,
  MAX_AGENT_RUN_PROMPT_CHARS,
  type AgentAttachmentMeta,
} from '../../../../../shared/contracts/agent-attachments.js'
import type {
  AgentSkillListItem,
  CreditModelOption,
  CreditModelTier,
  CustomModelView,
  CreativeFreedom,
  ModelReasoningEffort,
  StoryCompilerMode,
} from '../../../../../shared/contracts/index.js'
import { prepareAgentImage, readFileAsDataUrl, validateAgentFile } from '../agent-attachments'
import { uploadAgentAttachment } from '../agentApi'
import { getChapterContent } from '../../api'
import { useAgentStore, type ComposerReference } from '../agentStore'
import { activateComposerDraft, captureComposerSubmission, sameComposerDraftScope, updateComposerDraft } from '../composer-drafts'
import { useVoiceInput } from '../hooks/useVoiceInput'
import { AgentVoiceInputBar } from './AgentVoiceInputBar'
import { insertVoiceTranscript } from '../voice-insertion'
import {
  buildComposerPrompt,
  COMPOSER_REFERENCE_MIME,
  formatReferenceLineLabel,
  normalizeComposerReferences,
  parseComposerReferenceTransfer,
  referenceKindLabel,
} from '../composer-content'
import { parseGoalCommand } from '../goal-command'
import { findComposerSlashToken, type ComposerSlashToken } from './composer-slash'
import { revealComposerCaret } from './composer-caret'

/**
 * Agent 输入区：
 * - Agent 默认最大权限（无模式切换），Enter 发送、Shift+Enter 换行；运行中主按钮切换为停止
 * - 图片（≤6 张）/文件（≤3 个）附件按钮：选件即传，预览可删，随提示词发送
 */

function formatAttachmentSize(size?: number): string {
  if (!size || size <= 0) {
    return ''
  }
  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))}KB`
  }
  return `${(size / (1024 * 1024)).toFixed(1)}MB`
}

type AgentComposerProps = {
  welcome?: boolean
  centered?: boolean
  novelId: string
  voiceScopeKey?: string
  voiceDisabled?: boolean
  running: boolean
  stopping?: boolean
  disabled?: boolean
  draftReadOnly?: boolean
  /** 可返回 Promise：启动失败时抛错，输入框保留草稿与附件 */
  onSend: (prompt: string, attachments: AgentAttachmentMeta[], creativeFreedom: CreativeFreedom, qualityMode: StoryCompilerMode, pinnedSkillIds: string[], pinnedSubagentId?: string, publicWebQuestion?: string, taskApprovalTools?: string[]) => Promise<void> | void
  onStop: () => void
  onContinue?: () => Promise<void>
  continueLabel?: string
  nextPrompt?: string
  creativeFreedom: CreativeFreedom
  onCreativeFreedomChange: (value: CreativeFreedom) => void
  qualityMode: StoryCompilerMode
  modelTier: CreditModelTier
  modelLoading?: boolean
  modelLabelOverride?: string
  modelOptions: CreditModelOption[]
  onModelTierChange: (value: CreditModelTier) => void
  customModels: CustomModelView[]
  customModelId: string | null
  onCustomModelChange: (modelId: string) => void
  reasoningSelections: Record<string, ModelReasoningEffort>
  onReasoningEffortChange: (modelKey: string, effort: ModelReasoningEffort) => void
  onOpenModelSettings: () => void
  referenceOptions: Array<Omit<ComposerReference, 'offset'>>
  /** 当前作品已启用的技能：供作者在“+”菜单里手动指定本轮要用哪个。 */
  skills?: AgentSkillListItem[]
  /** 打开技能区：作者在菜单里发现要新建/导入/启用技能时直达。 */
  onOpenSkillManager?: () => void
  /** Server capability for creating a new persistent goal. Existing goals remain controllable when false. */
  goalCreationEnabled?: boolean
  goalActive?: boolean
  goalBusy?: boolean
  onGoalOpen?: () => void
  onGoalSubmit?: (objective: string, attachments: AgentAttachmentMeta[], creativeFreedom: CreativeFreedom, qualityMode: StoryCompilerMode, pinnedSkillIds: string[], pinnedSubagentId?: string) => Promise<void> | void
  onGoalCommand?: (action: 'edit' | 'pause' | 'resume' | 'clear') => Promise<void> | void
}

type ParsedComposerContent = {
  draft: string
  references: ComposerReference[]
}

const CREATIVE_MODES: Array<{ value: CreativeFreedom; label: string; description: string; icon: typeof Feather }> = [
  { value: 'stable', label: CREATIVE_FREEDOM_LABELS.stable, description: CREATIVE_FREEDOM_DESCRIPTIONS.stable, icon: Scale },
  { value: 'balanced', label: CREATIVE_FREEDOM_LABELS.balanced, description: CREATIVE_FREEDOM_DESCRIPTIONS.balanced, icon: Feather },
  { value: 'bold', label: CREATIVE_FREEDOM_LABELS.bold, description: CREATIVE_FREEDOM_DESCRIPTIONS.bold, icon: Rocket },
]

const REASONING_ORDER: ModelReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** 与技能区保持一致的阶段中文名 */
const SKILL_PHASE_LABELS: Record<string, string> = {
  research: '调研', plan: '规划', scene: '场景', draft: '正文', critique: '审阅', revision: '修订', commit: '落库',
}
/** 手动指定上限：与后端 startAgentLoopRunSchema 一致 */
const MAX_PINNED_SKILLS = 3

function skillSourceLabel(source: AgentSkillListItem['source']): string | null {
  if (source === 'user') return '自建'
  if (source === 'agent') return 'Agent'
  if (source === 'third_party') return '导入'
  return null
}

function skillHintLine(skill: AgentSkillListItem): string {
  const phases = skill.phases.map((phase) => SKILL_PHASE_LABELS[phase] ?? phase).join('/')
  const triggers = skill.triggerLabels.slice(0, 2).join('、')
  return [phases, triggers ? `适用：${triggers}` : skill.description].filter(Boolean).join(' · ')
}

function orderedReasoningEfforts(efforts: ModelReasoningEffort[]) {
  return [...new Set(efforts)].sort((left, right) => REASONING_ORDER.indexOf(left) - REASONING_ORDER.indexOf(right))
}

function referenceLineLabel(reference: ComposerReference): string {
  return formatReferenceLineLabel(reference)
}

function composerSignature(draft: string, references: ComposerReference[]): string {
  return JSON.stringify({
    draft,
    references: references.map(({ id, offset }) => ({ id, offset })),
  })
}

function isComposerBlank(text: string): boolean {
  return !text.replace(/[\u200B\uFEFF]/g, '').trim()
}

function createReferenceNode(reference: ComposerReference): HTMLSpanElement {
  const chip = document.createElement('span')
  chip.dataset.composerReference = reference.id
  chip.contentEditable = 'false'
  chip.title = reference.kind === 'memory' ? `${reference.name} · 记忆卡片` : `${reference.name} · 第 ${referenceLineLabel(reference)} 行`
  chip.className = 'group mx-0.5 inline-flex h-7 max-w-[min(18rem,75vw)] select-none items-center rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-2 align-middle text-[11px] leading-none text-[var(--text-primary)]'

  const remove = document.createElement('button')
  remove.type = 'button'
  remove.tabIndex = -1
  remove.dataset.removeComposerReference = reference.id
  remove.setAttribute('aria-label', `移除引用 ${reference.name}`)
  remove.className = 'mr-1 inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-secondary)]'

  const fileIcon = document.createElement('span')
  fileIcon.className = 'block text-[10px] font-semibold text-sky-500 group-hover:hidden'
  fileIcon.textContent = reference.kind === 'catalog' ? '目' : reference.kind === 'plan' ? '计' : reference.kind === 'memory' ? '忆' : '章'
  const removeIcon = document.createElement('span')
  removeIcon.className = 'hidden text-sm leading-none group-hover:block'
  removeIcon.textContent = '×'
  remove.append(fileIcon, removeIcon)

  const name = document.createElement('span')
  name.className = 'max-w-40 truncate'
  name.textContent = reference.name
  const lines = document.createElement('span')
  lines.className = 'ml-1 shrink-0 text-[var(--text-tertiary)]'
  lines.textContent = reference.kind === 'memory' ? '卡片' : referenceLineLabel(reference)
  chip.setAttribute('aria-label', reference.kind === 'memory'
    ? `记忆引用：${reference.name}`
    : `${referenceKindLabel(reference)}引用：${reference.name}，第 ${referenceLineLabel(reference)} 行`)
  chip.append(remove, name, lines)
  return chip
}

function readComposerContent(root: HTMLDivElement, knownReferences: ComposerReference[]): ParsedComposerContent {
  const referenceMap = new Map(knownReferences.map((reference) => [reference.id, reference]))
  const references: ComposerReference[] = knownReferences.filter(item => item.excerpt)
  let draft = ''
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      draft += node.textContent ?? ''
      continue
    }
    if (!(node instanceof HTMLElement)) continue
    const referenceId = node.dataset.composerReference
    if (referenceId) {
      const reference = referenceMap.get(referenceId)
      if (reference) references.push({ ...reference, offset: draft.length })
      continue
    }
    if (node.tagName === 'BR') {
      if (node.hasAttribute('data-caret-tail') || (node === root.firstChild && node === root.lastChild)) continue
      draft += '\n'
      continue
    }
    draft += node.textContent ?? ''
  }
  return { draft, references }
}

function writeComposerContent(root: HTMLDivElement, draft: string, references: ComposerReference[]): void {
  root.replaceChildren()
  const ordered = references.filter(item => !item.excerpt).sort((left, right) => left.offset - right.offset)
  let cursor = 0
  for (const reference of ordered) {
    const offset = Math.max(cursor, Math.min(draft.length, reference.offset))
    if (offset > cursor) root.append(document.createTextNode(draft.slice(cursor, offset)))
    root.append(createReferenceNode(reference))
    cursor = offset
  }
  if (cursor < draft.length) root.append(document.createTextNode(draft.slice(cursor)))
  ensureTrailingCaret(root)
}

// A final newline needs a rendering position for the caret on its empty line.
// The BR is presentation only and is never serialized as part of the draft.
function ensureTrailingCaret(root: HTMLDivElement) {
  let end = root.lastChild
  while (end?.nodeType === Node.TEXT_NODE && !end.textContent) end = end.previousSibling
  if (end?.nodeType !== Node.TEXT_NODE || !end.textContent?.endsWith('\n')) return
  const br = document.createElement('br')
  br.setAttribute('data-caret-tail', '')
  root.append(br)
}

function insertPlainText(root: HTMLDivElement, value: string): void {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || !root.contains(selection.anchorNode)) {
    root.append(document.createTextNode(value))
    ensureTrailingCaret(root)
    return
  }
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const text = document.createTextNode(value)
  range.insertNode(text)
  ensureTrailingCaret(root)
  range.setStart(text, text.length)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

export function AgentComposer({
  welcome = false,
  centered = false,
  novelId,
  voiceScopeKey,
  voiceDisabled = false,
  running,
  stopping = false,
  disabled = false,
  draftReadOnly = disabled,
  onSend,
  onStop,
  onContinue,
  continueLabel = '继续运行',
  nextPrompt,
  creativeFreedom,
  onCreativeFreedomChange,
  qualityMode,
  modelTier,
  modelLoading = false,
  modelLabelOverride,
  modelOptions,
  onModelTierChange,
  customModels,
  customModelId,
  onCustomModelChange,
  reasoningSelections,
  onReasoningEffortChange,
  onOpenModelSettings,
  referenceOptions,
  skills = [],
  onOpenSkillManager,
  goalCreationEnabled = false,
  goalActive = false,
  onGoalOpen,
  onGoalSubmit,
  onGoalCommand,
}: AgentComposerProps) {
  useLayoutEffect(() => { activateComposerDraft(voiceScopeKey) }, [voiceScopeKey])
  // 草稿与附件存在全局 store：面板在沉浸/普通视图间重挂载时不丢失未发送内容
  const prompt = useAgentStore((state) => state.composerDraft)
  const attachments = useAgentStore((state) => state.composerAttachments)
  const addAttachment = useAgentStore((state) => state.addComposerAttachment)
  const removeAttachment = useAgentStore((state) => state.removeComposerAttachment)
  const storedReferences = useAgentStore((state) => state.composerReferences)
  const references = useMemo(() => normalizeComposerReferences(storedReferences), [storedReferences])
  const setComposerContent = useAgentStore((state) => state.setComposerContent)
  const addComposerReference = useAgentStore((state) => state.addComposerReference)
  const uploading = useAgentStore((state) => state.composerUploading)
  const bumpUploading = useAgentStore((state) => state.bumpComposerUploading)
  // 手动指定的技能同样提升到全局：面板重挂载后选中态不丢
  const pinnedSkillIds = useAgentStore((state) => state.composerSkillIds)
  const pinnedSubagent = useAgentStore((state) => state.composerSubagent)
  const goalMode = useAgentStore((state) => state.goalMode)
  const setGoalMode = useAgentStore((state) => state.setGoalMode)
  const toggleComposerSkill = useAgentStore((state) => state.toggleComposerSkill)
  const canUseGoalEntry = goalCreationEnabled || goalActive
  // 启动中（建会话 + 启动 run 的网络往返）：成功后才清空草稿，避免内容“瞬间消失”观感
  const [sending, setSending] = useState(false)
  const [publicSearchDraft, setPublicSearchDraft] = useState<{ scope: string; query: string } | null>(null)
  const publicSearchInput = useRef<HTMLInputElement | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [attachError, setAttachError] = useState<string | null>(null)
  const [referencePickerOpen, setReferencePickerOpen] = useState(false)
  const [referenceSearch, setReferenceSearch] = useState('')
  const [skillPickerOpen, setSkillPickerOpen] = useState(false)
  const [subagentPickerOpen, setSubagentPickerOpen] = useState(false)
  const [slashToken, setSlashToken] = useState<ComposerSlashToken | null>(null)
  const [slashSubmenu, setSlashSubmenu] = useState<string | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const slashListId = useId()
  const nextPromptId = useId()
  const toolbarMenuGroup = useId()
  const [composing, setComposing] = useState(false)
  const slashSignature = useRef('')
  const dismissedSlash = useRef<string | null>(null)
  const composingRef = useRef(false)
  const slashCardRef = useRef<HTMLDivElement | null>(null)
  const slashReturnCaret = useRef<{ offset: number; preceding: string[] } | null>(null)
  const [mobileModelsOpen, setMobileModelsOpen] = useState(false)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [modelFlyoutRight, setModelFlyoutRight] = useState(false)
  const desktopModelPopover = typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'
  const [mobileModelSheetOpen, setMobileModelSheetOpen] = useState(false)
  const openSettingsAfterSheet = useRef(false)
  const { info: voiceNotice } = useToast()
  const editorRef = useRef<HTMLDivElement | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const creativeModeRef = useRef<HTMLDetailsElement | null>(null)
  const attachmentMenuRef = useRef<HTMLDetailsElement | null>(null)
  const modelMenuRef = useRef<HTMLDetailsElement | null>(null)
  const modelCardRef = useRef<HTMLDivElement | null>(null)
  const voiceBookmark = useRef<{ scope: string; signature: string; offset: number; preceding: string[] } | null>(null)
  const [pendingVoice, setPendingVoice] = useState<{ scope: string; text: string } | null>(null)
  const voiceUndo = useRef<{ scope: string; after: string; draft: string; references: ComposerReference[] } | null>(null)
  const caretAfterDraft = useRef<number | null>(null)
  const slashCaretReferences = useRef<string[] | null>(null)
  const scope = voiceScopeKey ?? ''
  const [expandedScope, setExpandedScope] = useState<string | null>(null)
  const [draftWraps, setDraftWraps] = useState(false)
  const [textWraps, setTextWraps] = useState(false)
  const taskGrants = composerTaskApprovals(prompt)
  const blankDraft = isComposerBlank(prompt)
  const hardBreak = prompt.includes('\n')
  const multiline = hardBreak || (!blankDraft && textWraps)
  const expanded = expandedScope === scope && multiline
  useLayoutEffect(() => {
    if (!multiline) setExpandedScope(null)
  }, [multiline])
  const inlineRuler = useRef<HTMLSpanElement | null>(null)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const ruler = inlineRuler.current
    const glass = ruler?.parentElement
    const toolbar = toolbarRef.current
    if (!glass || !ruler || !toolbar || !centered) return
    const [leftControls, rightControls] = Array.from(toolbar.children)
    const measure = () => {
      // Fit the real draft between the controls, including custom model names.
      const controlsWidth = leftControls.getBoundingClientRect().width + rightControls.getBoundingClientRect().width
      setDraftWraps(ruler.getBoundingClientRect().width + controlsWidth > glass.clientWidth)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    for (const element of [ruler, glass, leftControls, rightControls]) observer?.observe(element)
    return () => observer?.disconnect()
  }, [centered])
  useLayoutEffect(() => {
    const card = modelCardRef.current
    const anchor = modelMenuRef.current
    if (!desktopModelPopover || !card || !anchor) return
    card.setAttribute('popover', 'manual')
    if (!modelMenuOpen || !anchor.open) return

    const place = () => {
      const rect = anchor.getBoundingClientRect()
      const viewport = window.visualViewport
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth
      const cardWidth = card.offsetWidth || 248
      const left = Math.max(viewportLeft + 8, Math.min(rect.right - cardWidth, viewportLeft + viewportWidth - cardWidth - 8))
      card.style.setProperty('--composer-model-left', left + 'px')
      card.style.setProperty('--composer-model-bottom', window.innerHeight - rect.top + 8 + 'px')
      // Keep the original left flyout unless it would leave the viewport.
      setModelFlyoutRight(left - viewportLeft < 248)
    }
    card.showPopover()
    place()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    const pane = anchor.closest('[data-work-conversation]') ?? toolbarRef.current
    if (pane) observer?.observe(pane)
    observer?.observe(anchor)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    window.visualViewport?.addEventListener('resize', place)
    window.visualViewport?.addEventListener('scroll', place)
    return () => {
      card.hidePopover()
      observer?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.visualViewport?.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('scroll', place)
    }
  }, [desktopModelPopover, modelMenuOpen])
  useEffect(() => {
    const closeOutside = (event: globalThis.MouseEvent) => {
      if (!(event.target instanceof Node)) return
      for (const { current } of [attachmentMenuRef, creativeModeRef, modelMenuRef]) {
        if (current?.open && !current.contains(event.target)) current.open = false
      }
    }
    document.addEventListener('click', closeOutside, true)
    return () => document.removeEventListener('click', closeOutside, true)
  }, [])
  const publicSearch = publicSearchDraft && sameComposerDraftScope(publicSearchDraft.scope, scope) ? publicSearchDraft : null
  const voice = useVoiceInput({
    scopeKey: scope,
    disabled: !scope || voiceDisabled || disabled || modelLoading || running || sending || uploading > 0,
    onNotice: voiceNotice,
    onTranscript: (text) => {
      const bookmark = voiceBookmark.current
      if (!bookmark || bookmark.scope !== scope || !text.trim()) return
      const current = useAgentStore.getState()
      if (composerSignature(current.composerDraft, current.composerReferences) !== bookmark.signature) {
        setPendingVoice({ scope, text })
        return
      }
      applyVoiceText(text, bookmark.offset, bookmark.preceding)
    },
  })
  const voiceActive = voice.state === 'checking' ? !!voice.checkingRequested : voice.state !== 'idle'
  const modelSheet = useStudioPresence(mobileModelSheetOpen && !disabled && !voiceActive ? true : null)
  useEffect(() => {
    if (!modelSheet.rendered && openSettingsAfterSheet.current) {
      openSettingsAfterSheet.current = false
      onOpenModelSettings()
    }
  }, [modelSheet.rendered, onOpenModelSettings])
  const editorLocked = draftReadOnly || voiceActive || sending

  useEffect(() => {
    voiceBookmark.current = null
    voiceUndo.current = null
    caretAfterDraft.current = null
    slashCaretReferences.current = null
    setPendingVoice(null)
    setMobileModelSheetOpen(false)
    setSlashToken(null)
    setSlashSubmenu(null)
    setReferencePickerOpen(false)
    setReferenceSearch('')
    setSkillPickerOpen(false)
    setSubagentPickerOpen(false)
    attachmentMenuRef.current?.removeAttribute('open')
    dismissedSlash.current = null
    slashReturnCaret.current = null
    composingRef.current = false
    setComposing(false)
  }, [scope, novelId])

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (!slashToken && !slashSubmenu) return
      const target = event.target as Node
      if (editorRef.current?.contains(target) || slashCardRef.current?.contains(target)) return
      const current = editorRef.current ? readComposerContent(editorRef.current, references) : null
      if (slashToken && current) dismissedSlash.current = `${slashToken.start}:${slashToken.end}:${current.draft}`
      setSlashToken(null)
      setSlashSubmenu(null)
      setReferencePickerOpen(false)
      setReferenceSearch('')
      setSkillPickerOpen(false)
      setSubagentPickerOpen(false)
      slashReturnCaret.current = null
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [slashToken, slashSubmenu, references])

  useEffect(() => {
    if (disabled || sending || voiceActive) { setSlashToken(null); setSlashSubmenu(null) }
  }, [disabled, sending, voiceActive])


  function applyVoiceText(text: string, offset?: number, preceding?: string[]) {
    const current = useAgentStore.getState()
    const result = insertVoiceTranscript(current.composerDraft, current.composerReferences, text, offset, preceding)
    voiceUndo.current = { scope, after: composerSignature(result.draft, result.references), draft: current.composerDraft, references: current.composerReferences }
    caretAfterDraft.current = result.caret
    setComposerContent(result.draft, result.references)
    setPendingVoice(null)
  }

  function captureVoiceBookmark() {
    const editor = editorRef.current
    const content = editor ? readComposerContent(editor, references) : { draft: prompt, references }
    let offset = content.draft.length
    let preceding = content.references.map((reference) => reference.id)
    const selection = window.getSelection()
    if (editor && selection?.rangeCount && editor.contains(selection.getRangeAt(0).endContainer)) {
      const range = selection.getRangeAt(0).cloneRange()
      range.setStart(editor, 0)
      const prefix = document.createElement('div')
      prefix.append(range.cloneContents())
      const parsed = readComposerContent(prefix, references)
      offset = parsed.draft.length
      preceding = parsed.references.map((reference) => reference.id)
    }
    voiceBookmark.current = { scope, signature: composerSignature(content.draft, content.references), offset, preceding }
    setComposerContent(content.draft, content.references)
    for (const menu of [attachmentMenuRef, modelMenuRef, creativeModeRef]) menu.current?.removeAttribute('open')
  }

  const imageAttachments = attachments.filter((attachment) => attachment.kind === 'image')
  const imageCount = imageAttachments.length
  const fileCount = attachments.filter((attachment) => attachment.kind === 'file').length
  const imageFull = imageCount >= MAX_AGENT_IMAGE_COUNT
  const fileFull = fileCount >= MAX_AGENT_FILE_COUNT

  const canSend =
    !disabled && !modelLoading && !sending && !voiceActive && !pendingVoice && uploading === 0 && (!publicSearch || Boolean(publicSearch.query.trim()))
    && (!isComposerBlank(prompt) || references.length > 0)
  const continueLock = useRef(false)
  const submitting = sending && !continueLock.current
  const showContinue = !submitting && !publicSearch && Boolean(onContinue) && isComposerBlank(prompt) && references.length === 0 && attachments.length === 0
  const canContinue = showContinue && !running && !disabled && !modelLoading && !sending && !voiceActive && !pendingVoice && uploading === 0
  const excerpts = references.filter(item => item.excerpt)
  const showPlaceholder = !composing && (submitting || (blankDraft && !hardBreak && references.length === excerpts.length))
  const offeredNextPrompt = showPlaceholder && !references.length && !running && !stopping && !disabled && !sending && !voiceActive &&
    !pendingVoice && !showContinue && !goalMode && !goalActive && uploading === 0 && attachments.length === 0
    ? (nextPrompt?.includes('始终允许') ? undefined : readNextPromptText(nextPrompt)) : undefined
  const sendLock = useRef(new Set<string>())
  const currentScope = useRef(scope)
  const focusAfterSend = useRef<string | null>(null)
  currentScope.current = scope
  useLayoutEffect(() => { setSending([...sendLock.current].some(owner => sameComposerDraftScope(owner, scope))) }, [scope])
  useLayoutEffect(() => {
    if (sending || focusAfterSend.current === null) return
    const owner = focusAfterSend.current
    focusAfterSend.current = null
    if (sameComposerDraftScope(scope, owner)) editorRef.current?.focus({ preventScroll: true })
  }, [scope, sending])
  async function handleContinue() {
    if (!canContinue || !onContinue || continueLock.current) return
    if (requestStudioPhoneVerification()) return
    continueLock.current = true
    setSending(true)
    try { await onContinue() } finally { continueLock.current = false; setSending(false) }
  }
  const activeBuiltInModel = modelOptions.find((item) => item.tier === modelTier)
  const activeCustomModel = modelTier === 'custom' ? customModels.find((item) => item.id === customModelId) : undefined
  const activeModelKey = modelTier === 'custom' && activeCustomModel ? `custom:${activeCustomModel.id}` : `tier:${modelTier}`
  const activeModelLabel = modelLabelOverride ?? activeCustomModel?.displayName ?? activeBuiltInModel?.label ?? TIER_LABELS[modelTier] ?? '当前模型'
  const activeReasoningEfforts = orderedReasoningEfforts(activeCustomModel?.reasoningEfforts ?? activeBuiltInModel?.reasoningEfforts ?? ['high'])
  const [styleLearningOpen, setStyleLearningOpen] = useState(false)
  const storedActiveEffort = reasoningSelections[activeModelKey]
  const activeReasoningEffort = storedActiveEffort && activeReasoningEfforts.includes(storedActiveEffort)
    ? storedActiveEffort
    : activeCustomModel?.defaultReasoningEffort ?? activeBuiltInModel?.defaultReasoningEffort ?? 'high'
  const maximumReasoningSelected = activeReasoningEfforts.length > 1 && storedActiveEffort === activeReasoningEfforts.at(-1)

  useLayoutEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    const current = readComposerContent(editor, references)
    const domReferenceIds = Array.from(editor.querySelectorAll<HTMLElement>('[data-composer-reference]'))
      .map((node) => node.dataset.composerReference)
      .filter(Boolean)
    const inline = references.filter(item => !item.excerpt)
    const desiredReferenceIds = inline.map((reference) => reference.id)
    if (
      composerSignature(current.draft, current.references.filter(item => !item.excerpt)) !== composerSignature(prompt, inline)
      || JSON.stringify(domReferenceIds) !== JSON.stringify(desiredReferenceIds)
    ) {
      writeComposerContent(editor, prompt, references)
    }
  }, [prompt, references])

  // The control follows the text lines, including soft wraps, not the editor's minimum height.
  useLayoutEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    const measure = () => {
      const range = document.createRange()
      range.selectNodeContents(editor)
      const lines = Array.from(range.getClientRects?.() ?? [])
      const lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 28
      setTextWraps(lines.some(rect => rect.top - lines[0].top > lineHeight / 2))
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(editor)
    return () => observer?.disconnect()
  }, [prompt, references, draftWraps])

  useLayoutEffect(() => {
    const editor = editorRef.current
    if (voiceActive || caretAfterDraft.current === null || !editor) return
    const offset = caretAfterDraft.current
    caretAfterDraft.current = null
    const preceding = slashCaretReferences.current
    slashCaretReferences.current = null
    restoreEditorCaret(offset, preceding)
  }, [prompt, references, voiceActive])

  function restoreEditorCaret(offset: number, preceding: string[] | null = null) {
    const editor = editorRef.current
    if (!editor) return
    let remaining = offset
    editor.focus()
    const range = document.createRange()
    range.selectNodeContents(editor)
    range.collapse(false)
    for (const node of Array.from(editor.childNodes)) {
      if (preceding && node instanceof HTMLElement && node.dataset.composerReference) {
        if (remaining === 0 && !preceding.includes(node.dataset.composerReference)) break
        range.setStartAfter(node)
        range.collapse(true)
        continue
      }
      if (node.nodeType !== Node.TEXT_NODE) continue
      const length = node.textContent?.length ?? 0
      if (remaining < length || (!preceding && remaining === length)) { range.setStart(node, remaining); range.collapse(true); break }
      remaining -= length
      range.setStartAfter(node)
      range.collapse(true)
    }
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  const syncComposerFromDom = (composing = false): ParsedComposerContent => {
    const editor = editorRef.current
    if (!editor) return { draft: prompt, references }
    const next = readComposerContent(editor, references)
    if (!goalMode && canUseGoalEntry) {
      const command = parseGoalCommand(next.draft, composing)
      if (command.kind === 'enable') {
        setGoalMode(true)
        setComposerContent(command.body, next.references)
        return { draft: command.body, references: next.references }
      }
    }
    setComposerContent(next.draft, next.references)
    return next
  }

  const uploadOne = async (kind: 'image' | 'file', name: string, dataUrl: string) => {
    const origin = scope
    if (origin) updateComposerDraft(origin, draft => ({ ...draft, composerUploading: draft.composerUploading + 1 }))
    else bumpUploading(1)
    try {
      const meta = await uploadAgentAttachment({ kind, name, dataUrl })
      if (origin) updateComposerDraft(origin, draft => ({ ...draft, composerAttachments: [...draft.composerAttachments, meta] }))
      else addAttachment(meta)
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : '附件上传失败，请重试。')
    } finally {
      if (origin) updateComposerDraft(origin, draft => ({ ...draft, composerUploading: Math.max(0, draft.composerUploading - 1) }))
      else bumpUploading(-1)
    }
  }

  const processIncomingFiles = async (files: File[]) => {
    if (files.length === 0) return
    setAttachError(null)
    let remainingImages = MAX_AGENT_IMAGE_COUNT - imageCount
    let remainingFiles = MAX_AGENT_FILE_COUNT - fileCount
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        if (remainingImages <= 0) {
          setAttachError(`最多添加 ${MAX_AGENT_IMAGE_COUNT} 张参考图，超出的已忽略。`)
          continue
        }
        remainingImages -= 1
        try {
          const dataUrl = await prepareAgentImage(file)
          await uploadOne('image', file.name || `粘贴图片-${Date.now()}.png`, dataUrl)
        } catch (error) {
          setAttachError(error instanceof Error ? error.message : '图片处理失败，请重试。')
        }
        continue
      }

      if (remainingFiles <= 0) {
        setAttachError(`最多添加 ${MAX_AGENT_FILE_COUNT} 个文件，超出的已忽略。`)
        continue
      }
      const invalid = validateAgentFile(file)
      if (invalid) {
        setAttachError(invalid)
        continue
      }
      remainingFiles -= 1
      try {
        await uploadOne('file', file.name, await readFileAsDataUrl(file))
      } catch (error) {
        setAttachError(error instanceof Error ? error.message : '文件读取失败，请重试。')
      }
    }
  }

  const handlePickImages = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) {
      return
    }
    await processIncomingFiles(files)
  }

  const handlePickFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) {
      return
    }
    await processIncomingFiles(files)
  }

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (editorLocked) { event.preventDefault(); return }
    const files = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file))
    if (files.length > 0) {
      event.preventDefault()
      void processIncomingFiles(files)
      return
    }
    event.preventDefault()
    insertPlainText(event.currentTarget, event.clipboardData.getData('text/plain'))
    syncComposerFromDom()
    refreshSlashToken()
  }

  const attachReference = async (input: Omit<ComposerReference, 'offset'>) => {
    let reference = input
    if (reference.kind === 'chapter' && !reference.text) {
      const chapterId = reference.id.replace(/^chapter:/, '')
      bumpUploading(1)
      try {
        const chapter = await getChapterContent(novelId, chapterId)
        reference = {
          ...reference,
          text: chapter.content,
          endLine: Math.max(1, chapter.content.split('\n').length),
        }
      } catch (error) {
        setAttachError(error instanceof Error ? error.message : '章节引用读取失败，请重试。')
        return
      } finally {
        if (scope) updateComposerDraft(scope, draft => ({ ...draft, composerUploading: Math.max(0, draft.composerUploading - 1) }))
        else bumpUploading(-1)
      }
    }
    if (scope) updateComposerDraft(scope, draft => ({ ...draft, composerReferences: [...draft.composerReferences.filter(item => item.id !== reference.id), { ...reference, offset: draft.composerDraft.length }] }))
    else addComposerReference({ ...reference, offset: prompt.length })
    if (currentScope.current === scope) window.requestAnimationFrame(() => editorRef.current?.focus())
  }

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragActive(false)
    if (editorLocked) return
    const transferredReference = parseComposerReferenceTransfer(event.dataTransfer.getData(COMPOSER_REFERENCE_MIME))
    if (transferredReference) {
      await attachReference(transferredReference)
      return
    }
    const files = Array.from(event.dataTransfer.files)
    if (files.length > 0) void processIncomingFiles(files)
  }

  const filteredReferenceOptions = referenceOptions.filter((reference) => {
    const keyword = referenceSearch.trim().toLocaleLowerCase('zh-CN')
    return !keyword || reference.name.toLocaleLowerCase('zh-CN').includes(keyword)
  })

  // 技能可能被在技能区关闭或删除：只信当前可用列表，避免发送陈旧 id
  const pinnedSkills = pinnedSkillIds
    .map((skillId) => skills.find((skill) => skill.id === skillId))
    .filter((skill): skill is AgentSkillListItem => Boolean(skill))

  const handleSend = async () => {
    if (disabled || sending || modelLoading) return
    const current = syncComposerFromDom()
    if ((isComposerBlank(current.draft) && current.references.length === 0) || [...sendLock.current].some(owner => sameComposerDraftScope(owner, scope)) || voiceActive || pendingVoice || uploading > 0) {
      return
    }
    if (requestStudioPhoneVerification()) return
    const effectivePrompt = buildComposerPrompt(current.draft, current.references)
    const submittedGrants = composerTaskApprovals(current.draft)
    if (pinnedSubagent && pinnedSubagent.novelId !== novelId) {
      setAttachError('指定的子 Agent 不属于当前作品，请取消后重新选择。')
      return
    }
    const parsedCommand = parseGoalCommand(current.draft)
    // Existing goal controls remain available when goal creation is closed.
    const command = !canUseGoalEntry && parsedCommand.kind === 'enable'
      ? { kind: 'ordinary' as const }
      : parsedCommand
    if (command.kind === 'invalid') {
      setAttachError(command.message)
      return
    }

    const submitGoal = command.kind !== 'control' && canUseGoalEntry && (goalMode || command.kind === 'enable') ? onGoalSubmit : undefined
    if (command.kind !== 'control' && !submitGoal) {
      if (effectivePrompt.length > MAX_AGENT_RUN_PROMPT_CHARS) {
        setAttachError(`消息和引用内容合计超过 ${MAX_AGENT_RUN_PROMPT_CHARS.toLocaleString('zh-CN')} 字，请拆成几条消息发送。原内容仍在草稿中。`)
        return
      }
      if (imageCount > MAX_AGENT_IMAGE_COUNT || fileCount > MAX_AGENT_FILE_COUNT) {
        setAttachError('本条消息的附件数量已超过上限，请分开发送。原附件仍在草稿中。')
        return
      }
    }
    if (publicSearch && (!publicSearch.query.trim() || submitGoal || command.kind === 'control' || goalActive || pinnedSubagent)) {
      setAttachError('联网查证需要填写公开检索词，并作为普通主 Agent 请求发送。')
      return
    }
    const objective = submitGoal && (command.kind === 'enable'
      ? command.body.trim() && buildComposerPrompt(command.body, current.references.map(reference => ({
        ...reference, offset: Math.max(0, reference.offset - (current.draft.length - command.body.length)),
      }))).trim()
      : effectivePrompt.trim())
    if (objective === '') {
      onGoalOpen?.()
      setGoalMode(true)
      return
    }
    const pending = attachments
    const pinned = pinnedSkills.map((skill) => skill.id)
    const sendingScope = scope
    sendLock.current.add(sendingScope)
    setSending(true)
    const clearSubmittedDraft = captureComposerSubmission(sendingScope)
    try {
      if (command.kind === 'control') {
        await onGoalCommand?.(command.action)
        if (command.action === 'clear' && sameComposerDraftScope(currentScope.current, sendingScope)) setGoalMode(false)
      } else if (submitGoal && objective) {
        if (pinnedSubagent) await submitGoal(objective, pending, creativeFreedom, qualityMode, pinned, pinnedSubagent.id)
        else await submitGoal(objective, pending, creativeFreedom, qualityMode, pinned)
        if (sameComposerDraftScope(currentScope.current, sendingScope)) setGoalMode(false)
      } else if (submittedGrants.length) {
        await onSend(effectivePrompt, pending, creativeFreedom, qualityMode, pinned, pinnedSubagent?.id, publicSearch?.query.trim(), submittedGrants)
        if (publicSearch) setPublicSearchDraft(draft => draft === publicSearch ? null : draft)
      } else if (publicSearch) {
        await onSend(effectivePrompt, pending, creativeFreedom, qualityMode, pinned, undefined, publicSearch.query.trim())
        setPublicSearchDraft(draft => draft === publicSearch ? null : draft)
      } else if (pinnedSubagent) await onSend(effectivePrompt, pending, creativeFreedom, qualityMode, pinned, pinnedSubagent.id)
      else await onSend(effectivePrompt, pending, creativeFreedom, qualityMode, pinned)
      clearSubmittedDraft()
      setExpandedScope(owner => owner === sendingScope ? null : owner)
      if (sameComposerDraftScope(currentScope.current, sendingScope)) setAttachError(null)
    } catch {
      // The submitted draft stays available when delivery fails.
    } finally {
      sendLock.current.delete(sendingScope)
      if (sameComposerDraftScope(currentScope.current, sendingScope)) {
        focusAfterSend.current = sendingScope
        setSending(false)
      }
    }
  }

  function acceptNextPrompt() {
    const editor = editorRef.current
    if (!offeredNextPrompt || composingRef.current || !editor) return
    const current = readComposerContent(editor, references)
    if (!isComposerBlank(current.draft) || current.references.length > 0) return
    caretAfterDraft.current = offeredNextPrompt.length
    setComposerContent(offeredNextPrompt, [])
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editorLocked) { event.preventDefault(); return }
    if (event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229) return
    if (expanded && !slashVisible && event.key === 'Escape') {
      event.preventDefault()
      setExpandedScope(null)
      return
    }
    if (offeredNextPrompt && event.key === 'Tab' && !event.repeat && !event.defaultPrevented &&
      !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && document.activeElement === event.currentTarget) {
      event.preventDefault()
      acceptNextPrompt()
      return
    }
    if (slashVisible && event.key === 'Escape') {
      event.preventDefault()
      if (slashToken) dismissedSlash.current = `${slashToken.start}:${slashToken.end}:${prompt}`
      dismissSlashMenu()
      return
    }
    if (slashVisible && !slashSubmenu && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      const tool = matchingTools.find(tool => tool.id === activeSlashTool)
      if (tool && !event.ctrlKey && !event.metaKey && !event.altKey) selectTool(tool, true)
      return
    }
    if (slashVisible && !slashSubmenu && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const count = matchingTools.filter(tool => !tool.disabled).length
        setSlashIndex(index => count ? (index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count : 0)
        return
      }
    }
    if (slashVisible && slashSubmenu && event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); return }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
      const undo = voiceUndo.current
      if (undo?.scope === scope && undo.after === composerSignature(useAgentStore.getState().composerDraft, useAgentStore.getState().composerReferences)) {
        event.preventDefault()
        setComposerContent(undo.draft, undo.references)
        voiceUndo.current = null
        return
      }
    }
    if (event.key === 'Backspace' && !prompt && references.length > excerpts.length) {
      event.preventDefault()
      const lastInline = references.filter(item => !item.excerpt).at(-1)
      setComposerContent('', references.filter(item => item !== lastInline))
      return
    }
    if (event.key === 'Enter' && (event.shiftKey || (modEnter && !event.ctrlKey && !event.metaKey))) {
      event.preventDefault()
      insertPlainText(event.currentTarget, '\n')
      syncComposerFromDom()
      refreshSlashToken()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void handleSend()
    }
  }

  const { modEnter } = useShortcuts()
  const handleEditorClick = (event: MouseEvent<HTMLDivElement>) => {
    if (voiceActive) return
    const removeButton = (event.target as HTMLElement).closest<HTMLElement>('[data-remove-composer-reference]')
    if (!removeButton) { refreshSlashToken(); return }
    event.preventDefault()
    removeButton.closest<HTMLElement>('[data-composer-reference]')?.remove()
    syncComposerFromDom()
    editorRef.current?.focus()
  }

  const tools = [
    { id: 'image', label: '上传图片', hint: 'PNG、JPG、WebP，最多 6 张', aliases: 'image photo', icon: Image, disabled: imageFull, action: () => { imageInputRef.current?.click(); closeToolMenus() } },
    { id: 'file', label: '上传文件', hint: 'TXT、Markdown、Word、PDF、ZIP', aliases: 'file upload', icon: FileText, disabled: fileFull, action: () => { fileInputRef.current?.click(); closeToolMenus() } },
    { id: 'public-web', label: '联网查证', aliases: 'web search', icon: Globe2,
      disabled: disabled || sending || voiceActive || goalMode || goalActive || Boolean(pinnedSubagent),
      action: () => {
        closeToolMenus()
        setPublicSearchDraft(publicSearch ?? { scope, query: '' })
        requestAnimationFrame(() => publicSearchInput.current?.focus())
      } },
    { id: 'style', label: '样章学习与写作风格', hint: '查看文件、学习依据和自动使用的规则', aliases: 'style', icon: BookOpenText, action: () => { closeToolMenus(); if (!requestStudioPhoneVerification()) setStyleLearningOpen(true) } },
    ...(canUseGoalEntry ? [{ id: 'goal', label: '目标', aliases: 'goal', icon: Target, disabled: disabled || sending, action: () => { closeToolMenus(); onGoalOpen?.() } }] : []),
    { id: 'reference', label: '引用作品内容', hint: '点选目录、计划或章节，也可从作品树拖入。', aliases: 'reference chapter', icon: BookOpenText, expanded: referencePickerOpen, action: () => setReferencePickerOpen(value => !value) },
    { id: 'subagent', label: '指定子 Agent', hint: '选择后随需求发送，不立即执行', aliases: 'subagent agent', icon: Bot, disabled: disabled || sending || voiceActive, expanded: subagentPickerOpen, action: () => setSubagentPickerOpen(value => !value) },
    ...(skills.length > 0 || onOpenSkillManager ? [{ id: 'skill', label: '技能', hint: '不选时由 Agent 自动判断；点选后本轮必定调用。', aliases: 'skill', icon: Wrench, expanded: skillPickerOpen, action: () => setSkillPickerOpen(value => !value) }] : []),
  ]
  const matchingTools = tools.filter(tool => !slashToken?.query || `${tool.label} ${tool.aliases}`.toLocaleLowerCase('zh-CN').includes(slashToken.query))
  const slashVisible = !disabled && !sending && !voiceActive && (Boolean(slashToken) && matchingTools.length > 0 || slashSubmenu !== null)
  const enabledSlashTools = matchingTools.filter(tool => !tool.disabled)
  const activeSlashTool = enabledSlashTools[slashIndex % Math.max(1, enabledSlashTools.length)]?.id

  useEffect(() => {
    if (slashToken) document.getElementById(`${slashListId}-${activeSlashTool}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [slashIndex, slashToken, slashListId, activeSlashTool])

  useLayoutEffect(() => {
    const card = slashCardRef.current
    if (!slashSubmenu || !card) return
    let focused = false
    const focusChild = (initial = false) => {
      if (focused) return
      if (!initial && document.activeElement !== card && !card.contains(document.activeElement)) { focused = true; return }
      const child = card.querySelector<HTMLElement>('[data-slash-submenu] input:not(:disabled), [data-slash-submenu] button:not(:disabled)')
      if (child) { child.focus(); focused = true }
    }
    focusChild(true)
    if (!focused) card.focus()
    const observer = new MutationObserver(() => focusChild())
    observer.observe(card, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [slashSubmenu])

  function dismissSlashMenu() {
    const bookmark = slashReturnCaret.current
    closeToolMenus()
    if (bookmark) restoreEditorCaret(bookmark.offset, bookmark.preceding)
    else editorRef.current?.focus()
  }

  function closeToolMenus() {
    attachmentMenuRef.current?.removeAttribute('open')
    setSlashToken(null)
    setSlashSubmenu(null)
    setReferencePickerOpen(false)
    setReferenceSearch('')
    setSkillPickerOpen(false)
    setSubagentPickerOpen(false)
    slashReturnCaret.current = null
  }

  function refreshSlashToken(composing = false) {
    const editor = editorRef.current
    const selection = window.getSelection()
    if (composing || composingRef.current || disabled || sending || voiceActive || !editor || !selection?.isCollapsed || !selection.rangeCount || !editor.contains(selection.anchorNode)) {
      setSlashToken(null)
      return
    }
    const range = selection.getRangeAt(0).cloneRange()
    range.setStart(editor, 0)
    const prefix = document.createElement('div')
    prefix.append(range.cloneContents())
    const content = readComposerContent(editor, references)
    const token = findComposerSlashToken(content.draft, readComposerContent(prefix, references).draft.length)
    // An atomic reference chip must never become part of the command token.
    const validToken = token && !content.references.some(reference => reference.offset > token.start && reference.offset < token.end) ? token : null
    const key = validToken ? `${validToken.start}:${validToken.end}:${content.draft}` : null
    if (key !== dismissedSlash.current) dismissedSlash.current = null
    setSlashToken(key === dismissedSlash.current ? null : validToken)
    slashSignature.current = composerSignature(content.draft, content.references)
    slashReturnCaret.current = null
    setSlashSubmenu(null)
    setSlashIndex(0)
    if (validToken) attachmentMenuRef.current?.removeAttribute('open')
  }

  function selectTool(tool: (typeof tools)[number], fromSlash: boolean) {
    if (tool.disabled || disabled || sending || voiceActive) return
    if (fromSlash && slashToken) {
      const editor = editorRef.current
      if (!editor) return
      const content = readComposerContent(editor, references)
      if (composerSignature(content.draft, content.references) !== slashSignature.current) { closeToolMenus(); return }
      const { start, end } = slashToken
      const draft = content.draft.slice(0, start) + content.draft.slice(end)
      const nextReferences = content.references.map(reference => ({ ...reference, offset: reference.offset >= end ? reference.offset - (end - start) : reference.offset }))
      caretAfterDraft.current = start
      slashCaretReferences.current = content.references.filter(reference => reference.offset <= start).map(reference => reference.id)
      slashReturnCaret.current = { offset: start, preceding: slashCaretReferences.current }
      setComposerContent(draft, nextReferences)
      setSlashToken(null)
      setReferencePickerOpen(false)
      setSkillPickerOpen(false)
      setSubagentPickerOpen(false)
      if (['reference', 'skill', 'subagent'].includes(tool.id)) setSlashSubmenu(tool.id)
    }
    tool.action()
  }

  function renderToolMenu(fromSlash: boolean) {
    if (!fromSlash && slashVisible) return null
    const entries = fromSlash ? slashSubmenu ? tools.filter(tool => tool.id === slashSubmenu) : matchingTools : tools
    return entries.map(tool => <div key={tool.id}>
      <button
        type="button"
        id={fromSlash ? `${slashListId}-${tool.id}` : undefined}
        role={fromSlash && !slashSubmenu ? 'option' : undefined}
        aria-selected={fromSlash && !slashSubmenu ? activeSlashTool === tool.id : undefined}
        aria-expanded={tool.expanded}
        disabled={tool.disabled}
        onMouseDown={event => { if (fromSlash) event.preventDefault() }}
        onClick={() => selectTool(tool, fromSlash)}
        className={cn('flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-muted)] disabled:opacity-40', fromSlash && !slashSubmenu && activeSlashTool === tool.id && 'bg-[var(--surface-muted)]')}
      >
        <tool.icon className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" />
        <span className="min-w-0 flex-1"><span className="block font-medium">{tool.label}{tool.id === 'skill' && pinnedSkills.length > 0 ? `（已选 ${pinnedSkills.length}/${MAX_PINNED_SKILLS}）` : ''}</span>{tool.hint ? <span className="mt-0.5 block text-[10px] leading-4 text-[var(--text-tertiary)]">{tool.hint}</span> : null}</span>
        {tool.expanded !== undefined ? <ChevronDown className={cn('h-3.5 w-3.5 shrink-0', tool.expanded && 'rotate-180')} /> : null}
      </button>
      {tool.id === 'reference' && (!fromSlash || slashSubmenu) ? <div data-slash-submenu>
              {referencePickerOpen ? (
                <div className="border-t border-[var(--border-subtle)] px-2 pb-2 pt-2">
                  <input
                    value={referenceSearch}
                    onChange={(event) => setReferenceSearch(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); dismissSlashMenu() }; event.stopPropagation() }}
                    placeholder="搜索章节或计划"
                    className="h-8 w-full border border-[var(--border-subtle)] bg-[var(--surface-default)] px-2.5 text-[11px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] focus:border-[var(--border-strong)]"
                  />
                  <div className="mt-1 max-h-52 overflow-y-auto [scrollbar-width:thin]">
                    {filteredReferenceOptions.length > 0 ? filteredReferenceOptions.map((reference) => (
                      <button
                        key={reference.id}
                        type="button"
                        onClick={() => {
                          void attachReference(reference)
                          closeToolMenus()
                          setReferencePickerOpen(false)
                          setReferenceSearch('')
                        }}
                        className="flex w-full items-center gap-2 px-2 py-2 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                      >
                        <span className="w-6 shrink-0 text-[10px] text-[var(--text-tertiary)]">{reference.kind === 'chapter' ? '章节' : reference.kind === 'plan' ? '计划' : '目录'}</span>
                        <span className="min-w-0 flex-1 truncate">{reference.name}</span>
                      </button>
                    )) : <p className="px-2 py-4 text-center text-[11px] text-[var(--text-tertiary)]">没有匹配的作品内容</p>}
                  </div>
                </div>
              ) : null}

      </div> : null}
      {tool.id === 'subagent' && (!fromSlash || slashSubmenu) ? <div data-slash-submenu>
              <SubagentPicker hideTrigger open={subagentPickerOpen} onOpenChange={setSubagentPickerOpen} key={novelId} novelId={novelId} selectedId={pinnedSubagent?.id} disabled={disabled || sending || voiceActive} onSelect={item => {
                useAgentStore.setState({ composerSubagent: { id: item.id, name: item.name, novelId } })
                closeToolMenus()
                editorRef.current?.focus()
              }} />

      </div> : null}
      {tool.id === 'skill' && (!fromSlash || slashSubmenu) ? <div data-slash-submenu>
                  {skillPickerOpen ? (
                    <div className="border-t border-[var(--border-subtle)] px-2 pb-2 pt-1">
                      <div className="max-h-52 overflow-y-auto [scrollbar-width:thin]">
                        {skills.length > 0 ? skills.map((skill) => {
                          const picked = pinnedSkillIds.includes(skill.id)
                          const sourceLabel = skillSourceLabel(skill.source)
                          return (
                            <button
                              key={skill.id}
                              type="button"
                              onClick={() => toggleComposerSkill(skill.id)}
                              aria-pressed={picked}
                              className="flex w-full items-start gap-2 px-2 py-2 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                            >
                              <span className={cn('mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border', picked ? 'border-transparent bg-[var(--surface-contrast)] text-[var(--text-contrast)]' : 'border-[var(--border-strong)]')}>
                                {picked ? <Check className="h-2.5 w-2.5" /> : null}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5">
                                  <span className="truncate font-medium">{skill.name}</span>
                                  {sourceLabel ? <span className="shrink-0 rounded-[4px] border border-[var(--border-subtle)] px-1 text-[9px] leading-4 text-[var(--text-tertiary)]">{sourceLabel}</span> : null}
                                </span>
                                <span className="mt-0.5 block truncate text-[10px] leading-4 text-[var(--text-tertiary)]">{skillHintLine(skill)}</span>
                              </span>
                            </button>
                          )
                        }) : <p className="px-2 py-4 text-center text-[11px] text-[var(--text-tertiary)]">当前作品还没有启用的技能</p>}
                      </div>
                      {onOpenSkillManager ? (
                        <button
                          type="button"
                          onClick={() => {
                            closeToolMenus()
                            setSkillPickerOpen(false)
                            onOpenSkillManager()
                          }}
                          className="mt-1 flex w-full items-center gap-1.5 border-t border-[var(--border-subtle)] px-2 pt-2 text-left text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                        >
                          <Settings2 className="h-3.5 w-3.5" />
                          <span>管理技能（新建、导入、启用）</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
      </div> : null}
    </div>)
  }

  const compact = centered && !expanded && (!hardBreak && (blankDraft || !draftWraps)) && !attachments.length && !references.length && !pinnedSkills.length && !pinnedSubagent && !goalMode && !publicSearch && !attachError && !voiceActive && !pendingVoice && !uploading
  const composerRef = useComposerHeight<HTMLDivElement>(expanded ? 'expanded' : compact ? 'inline' : multiline ? 'multiline' : 'standard')
  // A manually inserted newline/paste does not trigger the native caret-scroll
  // behavior. Measure after React has committed the new field size, and track
  // native selection movements too, not just the end of the draft.
  useLayoutEffect(() => {
    if (editorRef.current) revealComposerCaret(editorRef.current)
  }, [prompt, references, expanded, compact, composing])
  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    let frame = 0
    const reveal = () => {
      if (document.activeElement !== editor || frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        revealComposerCaret(editor)
      })
    }
    document.addEventListener('selectionchange', reveal)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal)
    observer?.observe(editor)
    return () => {
      document.removeEventListener('selectionchange', reveal)
      observer?.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
  useLayoutEffect(() => {
    const menu = attachmentMenuRef.current
    const body = menu?.closest('[data-agent-body]')
    if (!welcome || !menu || !body) return
    const measure = () => {
      if (!menu.open) return
      const top = Math.max(0, body.getBoundingClientRect().top)
      const room = menu.getBoundingClientRect().top - top - 16
      menu.style.setProperty('--attachment-room', Math.max(0, room) + 'px')
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(body)
    if (composerRef.current) observer?.observe(composerRef.current)
    menu.addEventListener('toggle', measure)
    measure()
    return () => {
      observer?.disconnect()
      menu.removeEventListener('toggle', measure)
      menu.style.removeProperty('--attachment-room')
    }
  }, [welcome, composerRef])

  function openToolbarMenu(event: MouseEvent<HTMLElement>, disabledMenu = false) {
    if (disabledMenu) { event.preventDefault(); return }
    for (const { current } of [attachmentMenuRef, creativeModeRef, modelMenuRef]) {
      if (current && current !== event.currentTarget.parentElement) current.open = false
    }
    setSlashToken(null)
    setSlashSubmenu(null)
  }
  const activeCreativeMode = CREATIVE_MODES.find(mode => mode.value === creativeFreedom)
  const CreativeModeIcon = activeCreativeMode?.icon ?? Feather
  return <div className="agent-composer-halo relative z-[80]">
    <div
      ref={composerRef}
      data-composer-inline={compact || undefined}
      data-composer-expanded={expanded || undefined}
      onDragEnter={(event) => { event.preventDefault(); setDragActive(true) }}
      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDragActive(true) }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false) }}
      onDrop={(event) => void handleDrop(event)}
      className={`agent-composer-glass ${goalMode ? 'agent-composer-goal' : ''} relative rounded-[20px] border bg-[var(--studio-composer-bg,var(--surface-default))] p-2.5 shadow-sm transition-colors ${dragActive ? 'border-[var(--text-primary)]' : 'border-[var(--border-subtle)]'}`}
    >
      <StudioPresence kind="menu">{slashVisible ? <div
        ref={slashCardRef}
        tabIndex={-1}
        id={slashListId}
        role={slashSubmenu ? 'region' : 'listbox'}
        aria-label="工具"
        onKeyDown={event => { if (!event.nativeEvent.isComposing && event.key === 'Escape') { event.preventDefault(); dismissSlashMenu() } }}
        className="absolute bottom-full left-0 right-0 z-50 mb-2 [--studio-motion-origin:bottom_center] max-h-[min(32rem,60dvh)] overflow-y-auto overscroll-contain rounded-[12px] border border-[var(--border-subtle)] studio-popover-glass py-1 shadow-[0_14px_34px_rgba(15,23,42,0.16)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&_*]:[scrollbar-width:none] [&_*::-webkit-scrollbar]:hidden"
      >{renderToolMenu(true)}</div> : null}</StudioPresence>
      {dragActive ? <div className="pointer-events-none absolute inset-1 z-20 flex items-center justify-center rounded-[16px] bg-[var(--surface-default)]/95 text-xs font-medium text-[var(--text-primary)]">松开即可添加引用、图片或文件</div> : null}
      {publicSearch ? <div className="mb-2 flex items-center gap-2 rounded-md border border-[var(--border-subtle)] px-2">
        <Globe2 aria-hidden className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
        <input ref={publicSearchInput} aria-label="公开检索词" placeholder="公开检索词" value={publicSearch.query}
          maxLength={PUBLIC_WEB_QUESTION_LIMIT} disabled={disabled || sending}
          onChange={event => setPublicSearchDraft({ scope, query: event.target.value })}
          className="min-w-0 flex-1 bg-transparent py-2 text-xs text-[var(--text-primary)]" />
        <button type="button" aria-label="取消联网查证" disabled={sending} onClick={() => { setPublicSearchDraft(null); editorRef.current?.focus() }}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-[var(--surface-muted)]"><X className="h-4 w-4" /></button>
      </div> : null}
      {pinnedSubagent ? <div className="mb-2 flex items-center gap-2 px-1 text-[11px] text-[var(--text-primary)]"><span className="min-w-0 truncate">本轮子 Agent：{pinnedSubagent.name}</span><button type="button" disabled={sending || voiceActive} onClick={() => useAgentStore.setState({ composerSubagent: null })} aria-label="取消指定子 Agent" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-[var(--surface-muted)]"><X className="h-3.5 w-3.5" /></button></div> : null}
      {pinnedSkills.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
          {pinnedSkills.map((skill) => (
            <span
              key={skill.id}
              title={`本轮指定技能：${skill.name}`}
              className="inline-flex max-w-[min(16rem,70vw)] items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
            >
              <Wrench className="h-3 w-3 shrink-0 text-[var(--text-tertiary)]" />
              <span className="truncate">{skill.name}</span>
              <button
                type="button"
                disabled={voiceActive}
                onClick={() => toggleComposerSkill(skill.id)}
                aria-label={`取消指定技能 ${skill.name}`}
                className="shrink-0 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {!submitting && (attachments.length > 0 || uploading > 0 || excerpts.length > 0) && (
        <ComposerTray key={scope} excerpts={excerpts} locked={editorLocked}
          onChange={next => {
            voiceUndo.current = null
            setComposerContent(prompt, [...next, ...references.filter(item => !item.excerpt)])
          }}>
          {attachments.map((attachment) =>
            attachment.kind === 'image' ? (
              <div key={attachment.id} className="group relative size-[var(--tray-size)] shrink-0">
                <img
                  src={attachment.url}
                  alt={attachment.name}
                  className="size-[var(--tray-size)] rounded-lg border border-[var(--border-subtle)] object-cover"
                />
                {imageCount > 1 && <span className="pointer-events-none absolute bottom-0.5 left-0.5 rounded bg-black/70 px-1 text-[11px] text-white">
                  图{imageAttachments.indexOf(attachment) + 1}
                </span>}
                <button
                  type="button"
                  disabled={editorLocked}
                  onClick={() => removeAttachment(attachment.id)}
                  aria-label={`移除图片 ${attachment.name}`}
                  className="absolute -right-1.5 -top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--surface-contrast)] text-[var(--text-contrast)] opacity-85 transition-opacity hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <div
                key={attachment.id}
                className="flex h-[var(--tray-size)] shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-2 py-1.5 text-[11px] text-[var(--text-primary)]"
              >
                <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span className="max-w-32 truncate" title={attachment.name}>
                  {attachment.name}
                </span>
                <span className="shrink-0 text-[var(--text-secondary)]">
                  {formatAttachmentSize(attachment.size)}
                </span>
                <button
                  type="button"
                  disabled={voiceActive}
                  onClick={() => removeAttachment(attachment.id)}
                  aria-label={`移除文件 ${attachment.name}`}
                  className="shrink-0 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ),
          )}
          {uploading > 0 && (
            <div className="flex size-[var(--tray-size)] shrink-0 items-center justify-center rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--surface-muted)] text-[var(--text-secondary)]">
              <LoaderCircle className="h-4 w-4 animate-spin" />
            </div>
          )}
        </ComposerTray>
      )}
      {attachError && (
        <p className="mb-1.5 px-1 text-[11px] text-red-500">{attachError}</p>
      )}
      {taskGrants.length > 0 && !goalMode && <p role="status" className="mb-1 px-1.5 text-[13px] leading-5 text-[var(--text-secondary)]">当前任务始终允许 · {taskGrants.map(approvalLabel).join("、")}</p>}
      {centered && <span ref={inlineRuler} aria-hidden="true" className="agent-inline-ruler">{prompt}</span>}
      <div data-composer-field className="relative min-h-12">
        {multiline && <button type="button" aria-label={expanded ? '收起输入框' : '展开输入框'} aria-expanded={expanded}
          className="agent-composer-expand" onMouseDown={event => event.preventDefault()}
          onClick={() => { setExpandedScope(expanded ? null : scope); editorRef.current?.focus({ preventScroll: true }) }}>
          {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        </button>}
        {showPlaceholder && !offeredNextPrompt ? (
          <span data-composer-placeholder className="pointer-events-none absolute inset-x-1.5 top-1 truncate text-base leading-7 text-[var(--text-secondary)]">
            {welcome ? '有什么需要小墨帮你完成的吗？' : '告诉我要做什么，我会自主完成…'}
          </span>
        ) : null}
        <div
          ref={editorRef}
          data-agent-composer-editor
          role="textbox"
          aria-label="Agent 提示词"
          aria-describedby={offeredNextPrompt ? nextPromptId : undefined}
          aria-keyshortcuts={offeredNextPrompt ? 'Tab' : undefined}
          aria-multiline="true"
          aria-haspopup="listbox"
          aria-expanded={slashVisible}
          aria-controls={slashVisible ? slashListId : undefined}
          aria-activedescendant={slashVisible && !slashSubmenu && activeSlashTool ? `${slashListId}-${activeSlashTool}` : undefined}
          contentEditable={!editorLocked}
          aria-readonly={editorLocked}
          hidden={submitting}
          suppressContentEditableWarning
          onInput={(event) => { if (editorLocked) return; const composing = (event.nativeEvent as InputEvent).isComposing || composingRef.current; syncComposerFromDom(composing); refreshSlashToken(composing) }}
          onCompositionStart={() => { composingRef.current = true; setComposing(true); setSlashToken(null); setSlashSubmenu(null) }}
          onCompositionEnd={() => { composingRef.current = false; setComposing(false); if (!editorLocked) { syncComposerFromDom(); refreshSlashToken() } }}
          onKeyUp={event => { if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) refreshSlashToken(event.nativeEvent.isComposing) }}
          onClick={handleEditorClick}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          className="max-h-40 min-h-12 w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent px-1.5 py-1 text-base leading-7 text-[var(--text-primary)] focus:outline-none data-[disabled=true]:opacity-50"
          data-disabled={editorLocked}
        />
        {offeredNextPrompt ? (
          <div
            id={nextPromptId}
            title={offeredNextPrompt}
            className="pointer-events-none absolute left-1.5 top-1 inline-flex min-h-7 max-w-[calc(100%-0.75rem)] items-center gap-2 text-base leading-7 text-[var(--text-tertiary)]"
          >
            <span className="truncate">{offeredNextPrompt}</span>
            <button type="button" aria-label={'补全建议：' + offeredNextPrompt} onMouseDown={event => event.preventDefault()} onClick={acceptNextPrompt}
              className="pointer-events-auto shrink-0 rounded border border-[var(--border-strong)] px-1.5 font-sans text-[10px] leading-4 hover:text-[var(--text-secondary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">Tab</button>
          </div>
        ) : null}
      </div>
      {pendingVoice?.scope === scope ? <div className="px-1.5 py-2 text-xs text-[var(--text-secondary)]" role="status">草稿已变化，转写文字尚未插入。<div className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap">{pendingVoice.text}</div><button type="button" disabled={disabled || running || sending || voiceActive} className="mr-3 min-h-11 underline disabled:opacity-50" onClick={() => { if (!disabled && !running && !sending && !voiceActive) applyVoiceText(pendingVoice.text) }}>插入到末尾</button><button type="button" className="min-h-11" onClick={() => setPendingVoice(null)}>放弃</button></div> : null}
      {voiceActive ? <AgentVoiceInputBar voice={voice} /> : null}
      {styleLearningOpen ? <StyleLearningDialog key={novelId} novelId={novelId} model={modelTier === 'basic' || modelLoading || (modelTier === 'custom' && !customModelId) ? undefined : { modelTier, customModelId: modelTier === 'custom' ? customModelId : null, reasoningEffort: activeReasoningEffort }} onClose={() => setStyleLearningOpen(false)} /> : null}
      {modelSheet.rendered ? <AgentMobileModelSheet phase={modelSheet.phase}
        modelOptions={modelOptions} customModels={customModels} modelTier={modelTier} customModelId={customModelId}
        activeModelLabel={activeModelLabel} activeReasoningEffort={activeReasoningEffort} activeReasoningEfforts={activeReasoningEfforts}
        onTier={onModelTierChange} onCustom={id => { onCustomModelChange(id); onModelTierChange('custom') }}
        onReasoning={effort => onReasoningEffortChange(activeModelKey, effort)}
        onSettings={() => { openSettingsAfterSheet.current = true; setMobileModelSheetOpen(false) }} onClose={() => setMobileModelSheetOpen(false)}
      /> : null}
      <div ref={toolbarRef} data-composer-toolbar className={cn('mt-1.5 flex items-center justify-between gap-1', voiceActive && 'hidden')}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            className="hidden"
            onChange={(event) => void handlePickImages(event)}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept={AGENT_FILE_ACCEPT}
            multiple
            className="hidden"
            onChange={(event) => void handlePickFiles(event)}
          />
          <details data-studio-disclosure data-composer-toolbar-menu name={toolbarMenuGroup} ref={attachmentMenuRef} className="group/attach relative" data-disabled={disabled || undefined}>
            <summary
              onClick={event => openToolbarMenu(event, disabled)}
              className={cn('flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-full transition-colors hover:bg-[var(--surface-muted)] group-data-[disabled=true]/attach:pointer-events-none group-data-[disabled=true]/attach:opacity-40 [&::-webkit-details-marker]:hidden',
                disabled || modelLoading ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]')}
              aria-label="添加内容"
              title="添加图片、文件、作品引用，或指定本轮技能与子 Agent"
            >
              <Plus className="h-[22px] w-[22px] transition-transform group-open/attach:rotate-45" />
            </summary>
            <div style={welcome ? { maxHeight: 'min(32rem, 40dvh, var(--attachment-room, 32dvh))' } : undefined} className={cn(welcome && 'scrollbar-none', "absolute bottom-full left-0 z-50 mb-2 max-h-[min(32rem,60dvh)] w-64 overflow-y-auto overscroll-contain rounded-[12px] border border-[var(--border-subtle)] studio-popover-glass py-1 shadow-[0_14px_34px_rgba(15,23,42,0.16)]")}>
              {renderToolMenu(false)}
            </div>
          </details>
          <details data-studio-disclosure data-composer-toolbar-menu name={toolbarMenuGroup} ref={creativeModeRef} className="group/mode relative" data-disabled={disabled || undefined}>
            <summary
              onClick={event => openToolbarMenu(event, disabled)}
              aria-label="创作模式"
              title={activeCreativeMode?.description}
              data-composer-mode-label={!centered ? true : undefined}
              className={cn('flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-full transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] group-data-[disabled=true]/mode:pointer-events-none group-data-[disabled=true]/mode:opacity-45 [&::-webkit-details-marker]:hidden', creativeFreedom === 'bold' ? 'text-orange-600 dark:text-orange-400' : 'text-[var(--text-secondary)]')}
            >
              <CreativeModeIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              {!centered && <span className="agent-composer-mode-name hidden whitespace-nowrap text-xs">{activeCreativeMode?.label}</span>}
            </summary>
            <div className="absolute bottom-full left-0 z-50 mb-2 max-h-[60dvh] w-64 overflow-y-auto overscroll-contain rounded-[12px] border border-[var(--border-subtle)] studio-popover-glass shadow-[0_14px_34px_rgba(15,23,42,0.16)] motion-safe:origin-bottom-left">
              {CREATIVE_MODES.map((mode) => (
                <button
                  key={mode.value}
                  type="button"
                  title={mode.description}
                  onClick={() => {
                    onCreativeFreedomChange(mode.value)
                    creativeModeRef.current?.removeAttribute('open')
                  }}
                  aria-pressed={mode.value === creativeFreedom}
                  className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors ${mode.value === creativeFreedom ? 'bg-[var(--surface-muted)]' : 'hover:bg-[var(--surface-muted)]'}`}
                >
                  <mode.icon className={cn('mt-0.5 h-4 w-4 shrink-0', mode.value === 'bold' ? 'text-orange-600 dark:text-orange-400' : 'text-[var(--text-secondary)]')} />
                  <span className="min-w-0"><span className={cn('block text-xs font-medium', mode.value === 'bold' ? 'text-orange-600 dark:text-orange-400' : 'text-[var(--text-primary)]')}>{mode.label}</span><span className="mt-0.5 block text-[11px] leading-4 text-[var(--text-secondary)]">{mode.description}</span></span>
                </button>
              ))}
            </div>
          </details>
          {canUseGoalEntry ? <GoalModeChip active={goalActive} draft={goalMode} busy={sending || voiceActive || disabled} onOpen={() => onGoalOpen?.()} onCancel={() => setGoalMode(false)} /> : null}
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-1">
          <details data-studio-disclosure data-composer-toolbar-menu name={toolbarMenuGroup} ref={modelMenuRef} className="group/model relative z-[120] ml-auto min-w-0" data-disabled={(disabled || modelLoading) || undefined} onToggle={event => {
            const open = event.currentTarget.open
            setModelMenuOpen(open)
            if (!open) setMobileModelsOpen(false)
          }}>
            <summary
              onClick={(event) => {
                openToolbarMenu(event, disabled || modelLoading)
                if (event.defaultPrevented) return
                if (window.innerWidth < 768) {
                  event.preventDefault()
                  editorRef.current?.blur()
                  modelMenuRef.current?.removeAttribute('open')
                  setMobileModelSheetOpen(true)
                }
              }}
              aria-label="模型档位"
              aria-disabled={disabled || modelLoading}
              title={modelLoading ? '正在加载当前模型' : `${activeModelLabel} · ${activeReasoningEffort}`}
              className="flex h-8 cursor-pointer list-none items-center gap-1 rounded-full px-2 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] group-data-[disabled=true]/model:pointer-events-none group-data-[disabled=true]/model:opacity-45 [&::-webkit-details-marker]:hidden"
            >
              {modelLoading ? <span role="status" aria-label="正在加载当前模型" className="studio-pending inline-flex h-4 items-center gap-1">
                <span aria-hidden="true" className="skeleton-shimmer h-2.5 w-7 rounded" />
                <span aria-hidden="true" className="skeleton-shimmer h-2 w-4 rounded" />
              </span> : <>
                <span className="min-w-0 max-w-24 truncate text-[var(--text-primary)]">{activeModelLabel}</span>
                <span data-composer-effort={maximumReasoningSelected ? 'maximum' : 'standard'} className={cn('shrink-0 text-xs',
                  maximumReasoningSelected ? 'text-violet-700 dark:text-violet-400' : 'text-[var(--text-tertiary)]')}>{activeReasoningEffort}</span>
              </>}
              <ChevronDown className="h-3 w-3 shrink-0 transition-transform group-open/model:rotate-180" />
            </summary>
            <div ref={modelCardRef} data-composer-model-card data-model-flyout-right={modelFlyoutRight || undefined}
              className="absolute bottom-full right-0 z-[140] mb-2 w-[248px] overflow-visible border-0 bg-transparent p-0 text-inherit motion-safe:origin-bottom-right">
              <div className={cn('rounded-[14px] border border-[var(--border-subtle)] studio-popover-glass [--model-menu-padding:0.375rem] p-[var(--model-menu-padding)] shadow-[0_18px_46px_rgba(15,23,42,0.18)]', mobileModelsOpen && 'mobile:invisible mobile:pointer-events-none')}>
              <div className="group/models relative">
                <button type="button" onClick={() => setMobileModelsOpen(true)} className="flex h-9 w-full items-center justify-between rounded-[9px] px-2.5 text-xs hover:bg-[var(--surface-muted)]"><span className="font-medium text-[var(--text-primary)]">模型</span><span className="inline-flex max-w-36 items-center gap-1 truncate text-[var(--text-secondary)]">{activeModelLabel}<ChevronRight className="h-3 w-3" /></span></button>
                <div data-composer-model-options className={cn('invisible absolute right-[calc(100%-1px)] z-[150] w-60 translate-x-1 rounded-[14px] border border-[var(--border-subtle)] studio-popover-glass p-1.5 opacity-0 shadow-[0_18px_46px_rgba(15,23,42,0.2)] transition-[opacity,transform,visibility] duration-150 ease-out group-hover/models:visible group-hover/models:translate-x-0 group-hover/models:opacity-100 group-focus-within/models:visible group-focus-within/models:translate-x-0 group-focus-within/models:opacity-100 group-has-[[data-model-price-open]]/models:visible group-has-[[data-model-price-open]]/models:translate-x-0 group-has-[[data-model-price-open]]/models:opacity-100 mobile:left-0 mobile:right-0 mobile:w-auto mobile:translate-x-0 mobile:overflow-y-auto mobile:max-h-72 mobile:transition-none mobile:pointer-events-auto', centered ? 'top-[calc(-1px-var(--model-menu-padding))] max-h-[min(26rem,45dvh)] overflow-y-auto overscroll-contain mobile:top-0' : 'bottom-0', mobileModelsOpen ? 'mobile:visible mobile:opacity-100' : 'mobile:hidden')}>
                  <button type="button" onClick={(event) => { event.currentTarget.blur(); setMobileModelsOpen(false) }} className="mb-1 hidden h-8 w-full items-center gap-1.5 rounded-[8px] px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] mobile:flex" aria-label="返回模型菜单"><ChevronRight className="h-3.5 w-3.5 rotate-180" />返回</button>
                  <p className="px-2 pb-1 pt-1 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--text-tertiary)]">内置模型</p>
                  {modelOptions.filter(option => option.available || option.planRestricted).map(option => {
                    const modelKey = 'tier:' + option.tier
                    const selectedEffort = reasoningSelections[modelKey]
                    return <ModelPriceDetails key={option.tier} model={option}
                      reasoningEffort={selectedEffort && option.reasoningEfforts.includes(selectedEffort) ? selectedEffort : option.defaultReasoningEffort}
                      onReasoningChange={option.available ? effort => onReasoningEffortChange(modelKey, effort) : undefined}
                      className={cn('rounded-[8px]', option.available && 'hover:bg-[var(--surface-muted)]', option.available && option.tier === modelTier && 'bg-[var(--surface-muted)] font-medium')}>
                      <button type="button" disabled={!option.available} onClick={() => { onModelTierChange(option.tier); modelMenuRef.current?.removeAttribute('open'); setMobileModelsOpen(false) }}
                        className="flex min-h-9 w-full items-center gap-2 px-2.5 py-1 text-left text-xs disabled:cursor-not-allowed disabled:opacity-55">
                        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"><span className="min-w-0 truncate">{option.label}</span><ModelActivityBadge model={option} /></span>
                        <span className="shrink-0 text-right text-[10px] text-[var(--text-tertiary)]"><ModelPriceSummary model={option} /></span>
                        <ModelSelectionIndicator selected={option.available && option.tier === modelTier} planRestricted={option.planRestricted} />
                      </button>
                    </ModelPriceDetails>
                  })}
                  {customModels.some((model) => model.enabled) ? <><div className="mx-2 my-1 border-t border-[var(--border-subtle)]" /><p className="px-2 pb-1 pt-1 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--text-tertiary)]">自定义模型</p>{customModels.filter((model) => model.enabled).map((model) => <button key={model.id} type="button" onClick={() => { onCustomModelChange(model.id); onModelTierChange('custom'); modelMenuRef.current?.removeAttribute('open'); setMobileModelsOpen(false) }} className={cn('flex h-9 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-xs hover:bg-[var(--surface-muted)]', modelTier === 'custom' && model.id === customModelId && 'bg-[var(--surface-muted)] font-medium')}><span className="min-w-0 flex-1 truncate">{model.displayName}</span><span className="text-[10px] text-[var(--text-tertiary)]">BYOK</span>{modelTier === 'custom' && model.id === customModelId ? <Check className="h-3.5 w-3.5" /> : null}</button>)}</> : null}
                </div>
              </div>
              <div className="flex h-9 items-center justify-between rounded-[9px] px-2.5 text-xs"><span className="font-medium text-[var(--text-primary)]">速度</span><span className="text-[var(--text-secondary)]">标准</span></div>
              <details className="agent-reasoning-disclosure group/advanced rounded-[10px] open:bg-[var(--surface-muted)]/65">
                <summary className="flex h-9 cursor-pointer list-none items-center justify-between rounded-[9px] px-2.5 text-xs hover:bg-[var(--surface-muted)] [&::-webkit-details-marker]:hidden"><span className="font-medium text-[var(--text-primary)]">高级</span><ChevronDown className="h-3.5 w-3.5 text-[var(--text-tertiary)] transition-transform group-open/advanced:rotate-180" /></summary>
                <div className="px-3 pb-3 pt-1">
                  <ReasoningSlider efforts={activeReasoningEfforts} value={activeReasoningEffort} modelLabel={activeModelLabel} onChange={effort => onReasoningEffortChange(activeModelKey, effort)} />
                </div>
              </details>
              <div className="mx-2 my-1 border-t border-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => { modelMenuRef.current?.removeAttribute('open'); onOpenModelSettings() }}
                className="flex h-9 w-full items-center gap-2 rounded-[9px] px-2.5 text-left text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-muted)]"
              >
                <Settings2 className="h-4 w-4 text-[var(--text-tertiary)]" /> 配置自定义模型
              </button>
              </div>
            </div>
          </details>
        <button type="button" disabled={voice.disabled} onPointerDown={captureVoiceBookmark} onClick={(event) => { if (requestStudioPhoneVerification()) return; if (event.detail === 0 || !voiceBookmark.current || voiceBookmark.current.scope !== scope) captureVoiceBookmark(); void voice.start() }} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] focus-visible:outline focus-visible:outline-2 disabled:opacity-35 mobile:h-11 mobile:w-11" aria-label="语音输入" title="语音输入 · 本机离线转写"><Mic className="h-5 w-5" /></button>
        {running && !canSend && !sending ? (
          <button
            type="button"
            onClick={onStop}
            disabled={stopping}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-contrast)] text-[var(--text-contrast)] transition-opacity hover:opacity-85 mobile:h-11 mobile:w-11"
            aria-label={stopping ? '正在停止运行' : '停止运行'}
            title="停止运行"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void (showContinue && !running ? handleContinue() : handleSend())}
            disabled={showContinue && !running ? !canContinue : !canSend}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-contrast)] text-[var(--text-contrast)] transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-35 mobile:h-11 mobile:w-11"
            aria-label={running ? '发送到当前任务' : showContinue ? sending ? '正在继续运行' : continueLabel : '发送'}
            title={running ? '发送到当前任务' : showContinue ? sending ? '正在继续运行' : continueLabel : '发送'}
          >
            {submitting ? <LoaderCircle className="h-5 w-5 animate-spin" /> : showContinue && !running ? <Play className="h-5 w-5 fill-current" /> : <ArrowUp className="h-5 w-5" />}
          </button>
        )}
        </div>
      </div>
    </div>
  </div>
}
