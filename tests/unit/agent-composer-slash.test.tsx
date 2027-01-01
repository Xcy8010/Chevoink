// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { AgentComposer } from '../../src/features/studio/agent/components/AgentComposer'
import { findComposerSlashToken } from '../../src/features/studio/agent/components/composer-slash'
import { useAgentStore, type ComposerReference } from '../../src/features/studio/agent/agentStore'
import { activateComposerDraft } from '../../src/features/studio/agent/composer-drafts'
import type { AgentSkillListItem, AgentSubtaskView, CreditModelOption } from '../../shared/contracts/index'
import type { AgentGoalSnapshot } from '../../shared/contracts/agent-goal'

const mocks = vi.hoisted(() => ({ fetchSubtasks: vi.fn(), upload: vi.fn(), voiceState: 'idle' }))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ info: vi.fn() }) }))
vi.mock('../../src/features/studio/agent/hooks/useVoiceInput', () => ({ useVoiceInput: () => ({ state: mocks.voiceState, disabled: false, modelReady: true, start: vi.fn(), cancel: vi.fn(), removeModel: vi.fn() }) }))
vi.mock('../../src/features/studio/components/StyleLearningDialog', () => ({ default: () => <div role="dialog" aria-label="样章学习与写作风格" /> }))
vi.mock('../../src/features/studio/agent/agentApi', () => ({ fetchAgentSubtasks: mocks.fetchSubtasks, uploadAgentAttachment: mocks.upload }))

function props(): Parameters<typeof AgentComposer>[0] {
  return { novelId: 'n1', voiceScopeKey: 'slash:n1:a', running: false, onSend: vi.fn(), onStop: vi.fn(), creativeFreedom: 'balanced', onCreativeFreedomChange: vi.fn(), qualityMode: 'premium', modelTier: 'speed', modelOptions: [], onModelTierChange: vi.fn(), customModels: [], customModelId: null, onCustomModelChange: vi.fn(), reasoningSelections: {}, onReasoningEffortChange: vi.fn(), onOpenModelSettings: vi.fn(), referenceOptions: [] }
}
const skill = (id = 'skill'): AgentSkillListItem => ({ id, name: `技能 ${id}`, description: '说明', source: 'user', license: '', status: 'active', defaultVersion: '1', activeVersion: '1', enabled: true, phases: ['draft'], triggerLabels: [], negativeTriggerLabels: [], tokenBudget: 100, priority: 1, lastUsedAt: null, usageCount: 0, versions: [], canEdit: true, latestAudit: null })
const reference: ComposerReference = { id: 'plan:one', kind: 'plan', name: '大纲', text: '引用正文', startLine: 1, endLine: 1, offset: 0 }
const subagent: AgentSubtaskView = { id: 'helper', novelId: 'n1', parentSessionId: null, childSessionId: null, childRunId: null, name: '资料助手', role: 'research', triggerCondition: '查资料', callableBy: 'main_and_subagents', prompt: '', tokenBudget: 100, status: 'idle', enabled: true, runCount: 0, lastRunAt: null, createdAt: '', updatedAt: '' }
const activeGoal: AgentGoalSnapshot = { id: 'g1', sessionId: 's1', novelId: 'n1', objective: '继续写作', revision: 1, pendingRevision: null, status: 'active', phase: 'executing', stateVersion: 4, currentRunId: 'run1', reasonCode: null, tokenLimit: '100', tokensUsed: '1', tokensReserved: '1', creditsUsedMicros: '1', activeTimeMs: '1', activeTimeLimitMs: '100', activeSince: null, serverTime: '', createdAt: '', updatedAt: '', finishedAt: null }

function editor() { return screen.getByRole('textbox', { name: 'Agent 提示词' }) }
function caret(node: Node, offset: number) {
  editor().focus()
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}
function typeDraft(text: string, offset = text.length) {
  editor().textContent = text
  caret(editor().firstChild!, offset)
  fireEvent.input(editor())
}
function card() { return screen.getByRole('listbox', { name: '工具' }) }
function choose(label: string) { fireEvent.click(within(card()).getByRole('option', { name: new RegExp(label) })) }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.voiceState = 'idle'
  mocks.fetchSubtasks.mockResolvedValue({ items: [subagent, { ...subagent, id: 'off', name: '已关闭助手', enabled: false }] })
  activateComposerDraft('slash:n1:a')
  useAgentStore.setState({ composerDraft: '', composerReferences: [], composerAttachments: [], composerUploading: 0, composerSkillIds: [], composerSubagent: null, goalMode: false, goal: null, runId: null })
})
afterEach(() => { cleanup(); window.getSelection()?.removeAllRanges(); vi.restoreAllMocks() })

it('offers expansion only while the draft occupies multiple lines', () => {
  render(<AgentComposer {...props()} />)
  const expand = () => screen.queryByRole('button', { name: '展开输入框' })
  expect(expand()).toBeNull()
  typeDraft('第一幕')
  expect(expand()).toBeNull()
  typeDraft('第一幕\n第二幕')
  fireEvent.click(expand()!)
  typeDraft('第一幕')
  expect(screen.queryByRole('button', { name: '收起输入框' })).toBeNull()
  expect(editor().textContent).toBe('第一幕')
  expect(expand()).toBeNull()
})

it('replaces only the model label while waiting and keeps the editor and its draft mounted', () => {
  const input = props()
  const view = render(<AgentComposer {...input} />)
  typeDraft('模型切换期间的草稿')
  const draft = editor()
  view.rerender(<AgentComposer {...input} disabled modelLoading draftReadOnly={false} />)
  expect(draft.getAttribute('contenteditable')).toBe('true')
  typeDraft('等待读取模型时继续起草')
  fireEvent.keyDown(draft, { key: 'Enter' })
  const send = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
  expect(send.disabled).toBe(true)
  expect(input.onSend).not.toHaveBeenCalled()
  const loading = screen.getByRole('status', { name: '正在加载当前模型' })
  expect(loading.closest('summary')).toBe(screen.getByLabelText('模型档位'))
  expect(loading.querySelector('.skeleton-shimmer')).toBeTruthy()
  expect(fireEvent.click(screen.getByLabelText('模型档位'))).toBe(false)
  view.rerender(<AgentComposer {...input} />)
  expect(screen.queryByRole('status', { name: '正在加载当前模型' })).toBeNull()
  expect(screen.getByLabelText('模型档位').textContent).toContain('极速')
  expect(editor()).toBe(draft)
  expect(draft.textContent).toBe('等待读取模型时继续起草')
  expect(send.disabled).toBe(false)
  view.rerender(<AgentComposer {...input} disabled modelLoading />)
  expect(draft.getAttribute('contenteditable')).toBe('false')
  fireEvent.keyDown(draft, { key: 'Enter', shiftKey: true })
  expect(useAgentStore.getState().composerDraft).toBe('等待读取模型时继续起草')
})

it('shows the selected built-in model by tier when the capability catalogue has not returned it', () => {
  const input = { ...props(), modelTier: 'ultimate' as const, modelOptions: [] }
  render(<AgentComposer {...input} />)
  expect(screen.getByLabelText('模型档位').textContent).toContain('极致')
  expect(screen.getByLabelText('模型档位').textContent).not.toContain('极速')
})

it('uses a neutral label for an unavailable dynamic built-in model', () => {
  render(<AgentComposer {...props()} modelTier={'builtin_0123456789abcdef'} modelOptions={[]} />)
  expect(screen.getByLabelText('模型档位').textContent).toContain('当前模型')
  expect(screen.getByLabelText('模型档位').textContent).not.toContain('极速')
})

it.each(['添加内容', '创作模式', '模型档位'])('closes %s only on an outside click', label => {
  render(<AgentComposer {...props()} />)
  const summary = screen.getByLabelText(label)
  if(label==='添加内容'){
    fireEvent.click(summary)
    const popup=screen.getByRole('region',{name:'添加菜单'})
    expect(document.activeElement).toBe(editor())
    fireEvent.pointerDown(popup)
    expect(summary.getAttribute('aria-expanded')).toBe('true')
    fireEvent.pointerDown(document.body)
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    return
  }
  const menu = summary.closest('details')!
  fireEvent.click(summary)
  expect(menu.open).toBe(true)
  fireEvent.click(menu.querySelector(':scope > div')!)
  expect(menu.open).toBe(true)
  fireEvent.click(editor())
  expect(menu.open).toBe(false)
})

describe('composer slash menu', () => {
  it('matches plus entries, wording and capability gating, within a bounded full-width card', () => {
    const input = { ...props(), goalCreationEnabled: true, skills: [skill()] }
    const view = render(<AgentComposer {...input} />)
    typeDraft('/')
    const options = within(card()).getAllByRole('option')
    const slashLabels = options.map(item => item.querySelector('.font-medium')!.textContent)
    expect(options.map(item => item.querySelector('.font-medium')?.textContent)).toEqual(['上传图片', '上传文件', '联网思考', '样章学习与写作风格', '目标', '引用作品内容', '指定子 Agent', '技能'])
    expect(card().className).toContain('left-0 right-0')
    expect(card().className).toContain('bottom-full')
    expect(card().className).toContain('60dvh')
    expect(card().className).toContain('[scrollbar-width:none]')
    fireEvent.click(screen.getByLabelText('添加内容'))
    const plus = screen.getByRole('region',{name:'添加菜单'})
    const plusLabels = within(plus).getAllByRole('button').map(item=>item.querySelector('span')?.textContent)
    for(const label of slashLabels)if(label!=='样章学习与写作风格')expect(plusLabels).toContain(label)
    expect(plusLabels).not.toContain('样章学习与写作风格')
    expect(plusLabels).not.toContain('管理技能')
    expect(plusLabels).toEqual(expect.arrayContaining(['创建技能','创建文笔']))
    expect(plusLabels).toEqual(expect.arrayContaining(['我的作品','其他站内作品','文笔']))
    fireEvent.keyDown(editor(),{key:'Escape'})
    view.rerender(<AgentComposer {...input} goalCreationEnabled={false} skills={[]} />)
    typeDraft('/')
    expect(within(card()).queryByRole('option', { name: '目标' })).toBeNull()
    expect(within(card()).queryByRole('option', { name: /^技能/ })).toBeNull()
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it.each(['https://a.test/path', '目录/文件', '/usr/local/bin', '//', '/unknown', '/goal pause', '/目标 暂停'])('leaves ordinary or goal token %s unchanged', text => {
    const input = props()
    render(<AgentComposer {...input} />)
    typeDraft(text)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(useAgentStore.getState().composerDraft).toBe(text)
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('sends the separate public query only on the current opted-in message', async () => {
    const input = props()
    const view = render(<AgentComposer {...input} />)
    typeDraft('/联网查证')
    choose('联网思考')
    expect(screen.queryByRole('textbox', { name: '公开检索词' })).toBeNull()
    const question = '月港 公告 生效日期'
    editor().append(document.createTextNode(question))
    fireEvent.input(editor())
    fireEvent.keyDown(editor(), { key:'Enter' })
    expect(input.onSend).not.toHaveBeenCalled()
    expect(within(screen.getByRole('region',{name:'公开检索确认'})).getByText(question)).toBeTruthy()
    view.rerender(<AgentComposer {...input} voiceScopeKey="slash:n1:other" />)
    expect(screen.queryByRole('button',{name:'确认公开检索并发送'})).toBeNull()
    expect(screen.queryByRole('textbox', { name: '公开检索词' })).toBeNull()
    view.rerender(<AgentComposer {...input} />)
    fireEvent.keyDown(editor(), { key:'Enter' })
    expect(input.onSend).not.toHaveBeenCalled()
    typeDraft('核对日期，并保留未公开稿件上下文。 /联网思考')
    choose('联网思考')
    editor().append(document.createTextNode(question))
    fireEvent.input(editor())
    fireEvent.keyDown(editor(), { key:'Enter' })
    const approval=screen.getByRole('region',{name:'公开检索确认'})
    expect(approval.textContent).not.toContain('未公开稿件')
    expect(input.onSend).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(approval).getByRole('button',{name:'确认公开检索并发送'})) })
    const prefix = '核对日期，并保留未公开稿件上下文。 '
    expect(input.onSend).toHaveBeenCalledExactlyOnceWith(prefix+question, [], 'balanced', 'premium', [], undefined, question,
      undefined,[{kind:'web',id:'web',offset:prefix.length,start:prefix.length,end:prefix.length+question.length}])
    expect(screen.queryByRole('textbox', { name: '公开检索词' })).toBeNull()
  })

  it.each([
    ['说明："请用 /file"', 11],
    ['说明：“请用 /file”', 11],
    ['说明：\'请用 /file\'', 11],
    ['说明：`请用 /file`', 11],
    ['```\n/file\n```', 9],
    ['~~~\n/file\n~~~', 9],
  ] as const)('preserves quoted and code prose %s with the caret inside the command', (text, offset) => {
    const input = props()
    render(<AgentComposer {...input} />)
    typeDraft(text, offset)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(useAgentStore.getState().composerDraft).toBe(text)
    expect(mocks.upload).not.toHaveBeenCalled()
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('consumes the command without swallowing a following closing delimiter', () => {
    render(<AgentComposer {...props()} />)
    const files = document.querySelector<HTMLInputElement>('input[accept=".pdf,.docx,.txt,.md,.zip,.doc"]')!
    vi.spyOn(files, 'click').mockImplementation(() => {})
    typeDraft('说明 /file）后文', 6)
    choose('上传文件')
    expect(useAgentStore.getState().composerDraft).toBe('说明 ）后文')
  })

  it('filters by Chinese and English aliases and routes keyboard selection without sending', () => {
    const input = props()
    render(<AgentComposer {...input} />)
    typeDraft('/上传')
    expect(within(card()).getAllByRole('option')).toHaveLength(2)
    const files = document.querySelector<HTMLInputElement>('input[accept=".pdf,.docx,.txt,.md,.zip,.doc"]')!
    const click = vi.spyOn(files, 'click').mockImplementation(() => {})
    fireEvent.keyDown(editor(), { key: 'ArrowDown' })
    expect(editor().getAttribute('aria-activedescendant')).toContain('-file')
    fireEvent.keyDown(editor(), { key: 'Enter', ctrlKey: true })
    fireEvent.keyDown(editor(), { key: 'Enter', metaKey: true })
    fireEvent.keyDown(editor(), { key: 'Enter', altKey: true })
    expect(input.onSend).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
    fireEvent.keyDown(editor(), { key: 'Enter' })
    expect(click).toHaveBeenCalledOnce()
    expect(useAgentStore.getState().composerDraft).toBe('')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.onSend).not.toHaveBeenCalled()
    typeDraft('/style')
    fireEvent.keyDown(editor(), { key: 'ArrowUp' })
    fireEvent.keyDown(editor(), { key: 'Enter' })
    expect(screen.getByRole('dialog', { name: '样章学习与写作风格' })).toBeTruthy()
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('wraps Up/Down, skips exhausted attachments, and does not consume a disabled click', () => {
    useAgentStore.setState({ composerAttachments: Array.from({ length: 6 }, (_, i) => ({ id: `img${i}`, kind: 'image', name: '图', url: '' })) })
    render(<AgentComposer {...props()} />)
    typeDraft('/')
    const image = within(card()).getByRole('option', { name: /上传图片/ }) as HTMLButtonElement
    expect(image.disabled).toBe(true)
    expect(editor().getAttribute('aria-activedescendant')).toContain('-file')
    fireEvent.click(image)
    expect(useAgentStore.getState().composerDraft).toBe('/')
    fireEvent.keyDown(editor(), { key: 'ArrowUp' })
    expect(editor().getAttribute('aria-activedescendant')).toContain('-subagent')
    fireEvent.keyDown(editor(), { key: 'ArrowDown' })
    expect(editor().getAttribute('aria-activedescendant')).toContain('-file')
  })

  it('never sends Enter when every filtered attachment action is disabled', () => {
    const input = props()
    useAgentStore.setState({ composerAttachments: Array.from({ length: 3 }, (_, i) => ({ id: `f${i}`, kind: 'file', name: '文', url: '' })) })
    render(<AgentComposer {...input} />)
    typeDraft('/file')
    expect((within(card()).getByRole('option') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(editor(), { key: 'Enter' })
    expect(useAgentStore.getState().composerDraft).toBe('/file')
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('consumes only the token at the caret and preserves surrounding draft, chips and caret identity', () => {
    const input = { ...props(), goalCreationEnabled: true, onGoalOpen: vi.fn() }
    useAgentStore.setState({ composerDraft: '前文 /目 后文', composerReferences: [{ ...reference, offset: 3 }, { ...reference, id: 'plan:two', name: '第二纲', offset: 6 }] })
    render(<AgentComposer {...input} />)
    const originalEditor = editor()
    const texts = Array.from(editor().childNodes).filter(node => node.nodeType === Node.TEXT_NODE)
    caret(texts[1], 2)
    fireEvent.input(editor())
    choose('目标')
    expect(useAgentStore.getState().composerDraft).toBe('前文  后文')
    expect(useAgentStore.getState().composerReferences.map(item => [item.id, item.offset])).toEqual([['plan:one', 3], ['plan:two', 4]])
    expect(editor()).toBe(originalEditor)
    expect(editor().querySelectorAll('[data-composer-reference]')).toHaveLength(2)
    expect(document.activeElement).toBe(editor())
    const selection = window.getSelection()!
    const prefix = selection.getRangeAt(0).cloneRange()
    prefix.setStart(editor(), 0)
    expect(prefix.cloneContents().querySelector('[data-composer-reference]')?.getAttribute('data-composer-reference')).toBe('plan:one')
    expect(input.onGoalOpen).toHaveBeenCalledOnce()
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('rejects a token split by an atomic reference and an expanded selection', () => {
    useAgentStore.setState({ composerDraft: '/文件', composerReferences: [{ ...reference, offset: 1 }] })
    render(<AgentComposer {...props()} />)
    const last = editor().lastChild!
    caret(last, 2)
    fireEvent.input(editor())
    expect(screen.queryByRole('listbox')).toBeNull()
    typeDraft('/')
    const range = document.createRange()
    range.selectNodeContents(editor())
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    fireEvent.click(editor())
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('keeps goal commands in the existing parser and routes creation through the same callback', () => {
    const input = { ...props(), goalCreationEnabled: true, onGoalOpen: vi.fn() }
    render(<AgentComposer {...input} />)
    typeDraft('/目')
    choose('目标')
    expect(input.onGoalOpen).toHaveBeenCalledOnce()
    expect(useAgentStore.getState().composerDraft).toBe('')
    typeDraft('/goal 完成前三章')
    expect(useAgentStore.getState().goalMode).toBe(true)
    expect(useAgentStore.getState().composerDraft).toBe('完成前三章')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('defers IME filtering until composition ends and preserves composition Enter', () => {
    const input = props()
    render(<AgentComposer {...input} />)
    typeDraft('/')
    fireEvent.compositionStart(editor())
    expect(screen.queryByRole('listbox')).toBeNull()
    typeDraft('/文件')
    fireEvent.keyDown(editor(), { key: 'Enter' })
    fireEvent.keyDown(editor(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 229 })
    expect(input.onSend).not.toHaveBeenCalled()
    expect(useAgentStore.getState().composerDraft).toBe('/文件')
    fireEvent.compositionEnd(editor())
    expect(within(card()).getAllByRole('option')).toHaveLength(1)
  })

  it('handles plaintext paste, Shift+Enter newline and Escape without accidental sends', () => {
    const input = props()
    render(<AgentComposer {...input} />)
    typeDraft('前文 ')
    fireEvent.paste(editor(), { clipboardData: { items: [], getData: () => '/文件' } })
    expect(card()).toBeTruthy()
    fireEvent.keyDown(editor(), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.click(editor())
    expect(screen.queryByRole('listbox')).toBeNull()
    typeDraft('/')
    fireEvent.keyDown(editor(), { key: 'Enter', shiftKey: true })
    expect(useAgentStore.getState().composerDraft).toBe('/\n')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('reopens a dismissed slash after deleting and retyping it, while unchanged clicks remain dismissed', () => {
    render(<AgentComposer {...props()} />)
    typeDraft('/')
    fireEvent.keyDown(editor(), { key: 'Escape' })
    fireEvent.click(editor())
    expect(screen.queryByRole('listbox')).toBeNull()
    editor().textContent = ''
    caret(editor(), 0)
    fireEvent.input(editor())
    expect(screen.queryByRole('listbox')).toBeNull()
    typeDraft('/')
    expect(card()).toBeTruthy()
    fireEvent.keyDown(editor(), { key: 'Escape' })
    fireEvent.click(editor())
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('opens reference submenu in the same card and uses the existing chip insertion workflow', () => {
    const input = { ...props(), referenceOptions: [reference] }
    render(<AgentComposer {...input} />)
    typeDraft('/引用')
    choose('引用作品内容')
    const submenu = screen.getByRole('region', { name: '工具' })
    expect(submenu.className).toContain('left-0 right-0')
    fireEvent.change(screen.getByPlaceholderText('搜索章节或计划'), { target: { value: '大纲' } })
    fireEvent.click(within(submenu).getByRole('button', { name: '计划大纲' }))
    expect(useAgentStore.getState().composerReferences).toEqual([{ ...reference, offset: 0 }])
    expect(screen.queryByRole('region', { name: '工具' })).toBeNull()
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('moves keyboard focus into reference search, reaches results by Tab and restores the consumed-token caret on Escape', async () => {
    const user = userEvent.setup()
    render(<AgentComposer {...props()} referenceOptions={[reference]} />)
    typeDraft('前文 /引用 后文', 6)
    fireEvent.keyDown(editor(), { key: 'Enter' })
    expect(document.activeElement).toBe(screen.getByPlaceholderText('搜索章节或计划'))
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '计划大纲' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: '工具' })).toBeNull()
    expect(document.activeElement).toBe(editor())
    expect(window.getSelection()?.anchorOffset).toBe(3)
    expect(useAgentStore.getState().composerDraft).toBe('前文  后文')
  })

  it('moves keyboard focus to skill choices and keeps selection reachable by Enter', async () => {
    const user = userEvent.setup()
    const input = { ...props(), skills: [skill('one')] }
    render(<AgentComposer {...input} />)
    typeDraft('/技能')
    fireEvent.keyDown(editor(), { key: 'Enter' })
    const child = within(screen.getByRole('region', { name: '工具' })).getByRole('button', { name: /技能 one/ })
    expect(document.activeElement).toBe(child)
    await user.keyboard('{Enter}')
    expect(useAgentStore.getState().composerSkillIds).toEqual(['one'])
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(editor())
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('preserves existing pinned-skill limit and routes manager through the existing callback', () => {
    const input = { ...props(), skills: ['1', '2', '3', '4'].map(id => skill(id)), onOpenSkillManager: vi.fn() }
    render(<AgentComposer {...input} />)
    typeDraft('/技能')
    choose('技能')
    const submenu = screen.getByRole('region', { name: '工具' })
    for (const id of ['1', '2', '3', '4']) fireEvent.click(within(submenu).getByRole('button', { name: new RegExp(`技能 ${id}`) }))
    expect(useAgentStore.getState().composerSkillIds).toHaveLength(3)
    expect(input.onSend).not.toHaveBeenCalled()
    fireEvent.click(within(submenu).getByRole('button', { name: /管理技能/ }))
    expect(input.onOpenSkillManager).toHaveBeenCalledOnce()
    expect(screen.queryByRole('region', { name: '工具' })).toBeNull()
  })

  it('loads subagents once, filters disabled templates, and pins without immediate execution', async () => {
    const input = props()
    render(<AgentComposer {...input} />)
    typeDraft('/agent')
    choose('指定子 Agent')
    await act(async () => {})
    expect(mocks.fetchSubtasks).toHaveBeenCalledExactlyOnceWith('n1')
    const submenu = screen.getByRole('region', { name: '工具' })
    expect(within(submenu).queryByText('已关闭助手')).toBeNull()
    fireEvent.click(within(submenu).getByRole('button', { name: /资料助手/ }))
    expect(useAgentStore.getState().composerSubagent).toEqual({ id: 'helper', name: '资料助手', novelId: 'n1' })
    expect(screen.queryByRole('region', { name: '工具' })).toBeNull()
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('moves keyboard focus from the loading card to the first loaded subagent and selects by Enter', async () => {
    const user = userEvent.setup()
    const input = props()
    render(<AgentComposer {...input} />)
    typeDraft('/agent')
    fireEvent.keyDown(editor(), { key: 'Enter' })
    await act(async () => {})
    expect(document.activeElement).toBe(within(screen.getByRole('region', { name: '工具' })).getByRole('button', { name: /资料助手/ }))
    await user.keyboard('{Enter}')
    expect(useAgentStore.getState().composerSubagent?.id).toBe('helper')
    expect(document.activeElement).toBe(editor())
    expect(input.onSend).not.toHaveBeenCalled()
  })

  it('keeps focus outside when the user leaves a loading subagent card before the response arrives', async () => {
    const user = userEvent.setup()
    let resolve!: (result: { items: AgentSubtaskView[] }) => void
    mocks.fetchSubtasks.mockReturnValueOnce(new Promise<{ items: AgentSubtaskView[] }>(done => { resolve = done }))
    render(<><button type="button">外部操作</button><AgentComposer {...props()} /></>)
    typeDraft('/agent')
    fireEvent.keyDown(editor(), { key: 'Enter' })
    expect(document.activeElement).toBe(screen.getByRole('region', { name: '工具' }))
    await user.tab({ shift: true })
    const outside = screen.getByRole('button', { name: '外部操作' })
    expect(document.activeElement).toBe(outside)
    await act(async () => resolve({ items: [subagent] }))
    expect(screen.getByRole('button', { name: /资料助手/ })).toBeTruthy()
    expect(document.activeElement).toBe(outside)
    expect(mocks.fetchSubtasks).toHaveBeenCalledOnce()
  })

  it('clears nested state on outside dismissal so the next plus menu starts collapsed', () => {
    render(<AgentComposer {...props()} referenceOptions={[reference]} skills={[skill()]} />)
    typeDraft('/引用')
    choose('引用作品内容')
    fireEvent.change(screen.getByPlaceholderText('搜索章节或计划'), { target: { value: '旧搜索' } })
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('region', { name: '工具' })).toBeNull()
    fireEvent.click(screen.getByLabelText('添加内容'))
    expect(screen.queryByPlaceholderText('搜索章节或计划')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /引用作品内容/ }))
    expect(screen.queryByPlaceholderText('搜索章节或计划')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('searchbox',{name:'搜索作品内容'}))
    expect(useAgentStore.getState().composerDraft).not.toContain('旧搜索')
    fireEvent.pointerDown(screen.getByRole('button',{name:/选择章节/}))
    expect(screen.getByRole('button',{name:/选择章节/})).toBeTruthy()
  })

  it('dismisses on outside pointer, Escape from submenu search, edit locks and scope A→B→A', () => {
    const input = { ...props(), referenceOptions: [reference] }
    const view = render(<AgentComposer {...input} />)
    typeDraft('/')
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.click(editor())
    expect(screen.queryByRole('listbox')).toBeNull()
    typeDraft('/引用')
    choose('引用作品内容')
    fireEvent.keyDown(screen.getByPlaceholderText('搜索章节或计划'), { key: 'Escape' })
    expect(screen.queryByRole('region', { name: '工具' })).toBeNull()
    typeDraft('/')
    view.rerender(<AgentComposer {...input} disabled />)
    expect(screen.queryByRole('listbox')).toBeNull()
    view.rerender(<AgentComposer {...input} />)
    expect(screen.queryByRole('listbox')).toBeNull()
    typeDraft('/文件')
    view.rerender(<AgentComposer {...input} voiceScopeKey="slash:n1:b" />)
    expect(useAgentStore.getState().composerDraft).toBe('')
    expect(screen.queryByRole('listbox')).toBeNull()
    view.rerender(<AgentComposer {...input} />)
    expect(useAgentStore.getState().composerDraft).toBe('/文件')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.queryByRole('region', { name: '工具' })).toBeNull()
  })
})

describe('local goal draft mode exit', () => {
  it('exits while goal is running and server busy, preserves the live goal and queues an ordinary draft', async () => {
    const attachment = { id: 'f1', kind: 'file' as const, name: '资料', url: '' }
    useAgentStore.setState({ composerDraft: '普通补充', composerReferences: [reference], composerAttachments: [attachment], goalMode: true, goal: activeGoal, runId: 'run1' })
    const input = { ...props(), running: true, goalActive: true, goalBusy: true, onSend: vi.fn().mockResolvedValue(undefined), onGoalSubmit: vi.fn(), onGoalCommand: vi.fn() }
    render(<AgentComposer {...input} />)
    fireEvent.click(screen.getByRole('button', { name: '取消目标模式' }))
    expect(useAgentStore.getState()).toMatchObject({ goalMode: false, goal: activeGoal, runId: 'run1', composerDraft: '普通补充', composerReferences: [reference], composerAttachments: [attachment] })
    expect(document.querySelector('.agent-composer-goal')).toBeNull()
    expect(screen.queryByRole('button', { name: '取消目标模式' })).toBeNull()
    expect(input.onSend).not.toHaveBeenCalled()
    expect(input.onGoalSubmit).not.toHaveBeenCalled()
    expect(input.onGoalCommand).not.toHaveBeenCalled()
    expect(input.onStop).not.toHaveBeenCalled()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '发送到当前任务' })))
    expect(input.onSend).toHaveBeenCalledOnce()
    expect(input.onSend.mock.calls[0][0]).toContain('普通补充')
    expect(input.onSend.mock.calls[0][1]).toEqual([attachment])
    expect(useAgentStore.getState().goal).toBe(activeGoal)
    expect(useAgentStore.getState().runId).toBe('run1')
    expect(input.onGoalSubmit).not.toHaveBeenCalled()
  })

  it('restores local goal draft mode A→B→A independently of an active goal', () => {
    useAgentStore.setState({ composerDraft: 'A 草稿', goalMode: true, goal: activeGoal, runId: 'run1' })
    const input = { ...props(), running: true, goalActive: true }
    const view = render(<AgentComposer {...input} />)
    fireEvent.click(screen.getByRole('button', { name: '取消目标模式' }))
    view.rerender(<AgentComposer {...input} voiceScopeKey="slash:n1:b" />)
    act(() => useAgentStore.getState().setGoalMode(true))
    view.rerender(<AgentComposer {...input} />)
    expect(useAgentStore.getState().goalMode).toBe(false)
    expect(useAgentStore.getState().composerDraft).toBe('A 草稿')
    expect(screen.queryByRole('button', { name: '取消目标模式' })).toBeNull()
    view.rerender(<AgentComposer {...input} voiceScopeKey="slash:n1:b" />)
    expect(useAgentStore.getState().goalMode).toBe(true)
    expect(screen.getByRole('button', { name: '取消目标模式' })).toBeTruthy()
    expect(useAgentStore.getState().goal).toBe(activeGoal)
    expect(input.onStop).not.toHaveBeenCalled()
  })
})

it('detects complete caret tokens while reserving exact goal aliases', () => {
  expect(findComposerSlashToken('前 /文件 后', 4)).toEqual({ start: 2, end: 5, query: '文' })
  expect(findComposerSlashToken('/goal', 2)).toBeNull()
  expect(findComposerSlashToken('/目标', 2)).toBeNull()
  expect(findComposerSlashToken('path/file', 9)).toBeNull()
  const longPrefix = '长段落'.repeat(14000)
  const longDraft = `${longPrefix} /file`
  expect(findComposerSlashToken(longDraft, longDraft.length)).toEqual({ start: longPrefix.length + 1, end: longDraft.length, query: 'file' })
  const quotedDraft = `${longPrefix} “引用 /file”`
  expect(findComposerSlashToken(quotedDraft, quotedDraft.length - 1)).toBeNull()
})

it('shows precise prices on whole-card hover and focus while preserving selection and thinking editing', () => {
  const input = props()
  input.modelOptions = [{ tier: 'speed', label: '极速', available: true, selectedByDefault: true, multiplier: 0.125, baseMultiplier: 1.5,
    reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high', visionEnabled: true,
    activity: { name: '晚间优惠', revision: 1, timezone: 'Asia/Shanghai', asOf: '2026-11-06T12:00:00Z', nextSwitchAt: null, rules: [] } }]
  render(<AgentComposer {...input} />)
  const row = screen.getByLabelText('极速模型卡片')
  expect(screen.queryByLabelText('极速价格与能力详情')).toBeNull()
  expect(row.querySelector('s')).toBeNull(); expect(row.querySelectorAll('button')).toHaveLength(1)
  expect(row.textContent).toContain('晚间优惠')
  expect(row.textContent).toContain('0.125x')
  const menu = row.closest('details')!
  fireEvent.click(menu.querySelector(':scope > summary')!)
  expect(menu.open).toBe(true)
  fireEvent.mouseEnter(row)
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).parentElement).toBe(document.body)
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).toMatch(/思考强度\s*高/)
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).not.toContain('图片输入')
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).not.toContain('基础价格')
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).not.toContain('当前价格')
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).not.toContain('当前计价')
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: '极速模型详情' })).toBeNull()
  const chooseModel = within(row).getByRole('button', { name: /极速.*晚间优惠/, hidden: true })
  expect(document.activeElement).toBe(chooseModel)
  act(() => chooseModel.blur())
  act(() => chooseModel.focus())
  expect(screen.getByRole('dialog', { name: '极速模型详情' })).toBeTruthy()
  expect(input.onModelTierChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('编辑极速思考模式'))
  expect(input.onModelTierChange).not.toHaveBeenCalled()
  expect(input.onReasoningEffortChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '设置极速思考强度为低' }))
  expect(input.onReasoningEffortChange).toHaveBeenCalledWith('tier:speed', 'low')
  expect(input.onModelTierChange).not.toHaveBeenCalled()
  fireEvent.click(chooseModel)
  expect(input.onModelTierChange).toHaveBeenCalledExactlyOnceWith('speed')
  expect(menu.open).toBe(false)
  expect(screen.queryByRole('dialog', { name: '极速模型详情' })).toBeNull()
})

describe('composer next-prompt completion', () => {
  const suggestion = '按刚才的风格再写一章'
  const defaultPlaceholder = '告诉我要做什么，我会自主完成…'
  const offer = () => screen.queryByRole('button', { name: '补全建议：' + suggestion })

  it('keeps the preview out of the draft and accepts only a plain focused Tab', async () => {
    const input = { ...props(), nextPrompt: suggestion }
    const view = render(<AgentComposer {...input} />)
    expect(offer()?.textContent).toBe('Tab')
    const preview = screen.getByText(suggestion)
    expect(preview.closest('button')).toBeNull()
    fireEvent.click(preview)
    expect(editor().textContent).toBe('')
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true)

    expect(fireEvent.keyDown(editor(), { key: 'Tab' })).toBe(true)
    editor().focus()
    expect(fireEvent.keyDown(editor(), { key: 'Tab', shiftKey: true })).toBe(true)
    expect(fireEvent.keyDown(editor(), { key: 'Tab', repeat: true })).toBe(true)
    fireEvent.compositionStart(editor())
    expect(offer()).toBeNull()
    expect(fireEvent.keyDown(editor(), { key: 'Tab' })).toBe(true)
    fireEvent.compositionEnd(editor())
    expect(fireEvent.keyDown(editor(), { key: 'Tab' })).toBe(false)

    expect(editor().textContent).toBe(suggestion)
    expect(window.getSelection()?.anchorOffset).toBe(suggestion.length)
    expect(input.onSend).not.toHaveBeenCalled()
    expect(offer()).toBeNull()
    expect(fireEvent.keyDown(editor(), { key: 'Tab' })).toBe(true)

    await act(async () => fireEvent.keyDown(editor(), { key: 'Enter' }))
    expect(input.onSend).toHaveBeenCalledWith(suggestion, [], 'balanced', 'premium', [])
    view.rerender(<AgentComposer {...input} nextPrompt={undefined} />)
    expect(screen.getByText(defaultPlaceholder)).toBeTruthy()
  })

  it('hides the suggestion while typing, then restores tap acceptance when the draft is cleared', () => {
    const input = { ...props(), nextPrompt: suggestion }
    const view = render(<AgentComposer {...input} running />)
    expect(screen.getByText(defaultPlaceholder)).toBeTruthy()
    expect(offer()).toBeNull()
    view.rerender(<AgentComposer {...input} />)
    expect(offer()).toBeTruthy()
    typeDraft('我想换个写法')
    expect(screen.queryByText(suggestion)).toBeNull()
    expect(editor().hasAttribute('aria-describedby')).toBe(false)
    expect(fireEvent.keyDown(editor(), { key: 'Tab' })).toBe(true)
    expect(editor().textContent).toBe('我想换个写法')
    expect(useAgentStore.getState().composerDraft).toBe('我想换个写法')

    editor().replaceChildren(document.createElement('br'))
    fireEvent.input(editor())
    fireEvent.click(offer()!)
    expect(editor().textContent).toBe(suggestion)
    expect(input.onSend).not.toHaveBeenCalled()
  })
})

it('unlocks a member model and shows its activity price while retaining the mounted draft', async () => {
  const locked: CreditModelOption = { tier: 'ultimate', label: '会员创作模型', multiplier: 2,
    available: false, membershipOnly: true, planRestricted: true, selectedByDefault: false,
    reasoningEfforts: ['high'], defaultReasoningEffort: 'high', visionEnabled: false, publicFeatures: ['自定义标签'] }
  const onModelTierChange = vi.fn()
  const onSend = vi.fn(async () => {})
  const input = { ...props(), onModelTierChange, onSend }
  const view = render(<AgentComposer {...input} modelOptions={[locked]} />)
  typeDraft('升级前保留的草稿')
  const draft = editor()
  const modelButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /会员创作模型.*仅限会员/, hidden: true })
  const card = screen.getByLabelText('会员创作模型模型卡片')
  expect(modelButton().disabled).toBe(true)
  const lock = within(modelButton()).getByRole('img', { name: '当前套餐不可用', hidden: true })
  const multiplier = within(modelButton()).getByText('2x')
  expect(lock.parentElement).toBe(modelButton().lastElementChild)
  expect(lock.parentElement?.previousElementSibling?.contains(multiplier)).toBe(true)
  fireEvent.mouseEnter(card)
  expect(screen.getByText('自定义标签')).toBeTruthy()
  fireEvent.click(modelButton())
  expect(onModelTierChange).not.toHaveBeenCalled()
  fireEvent.mouseEnter(card)

  view.rerender(<AgentComposer {...input} modelOptions={[{ ...locked,
    available: true, planRestricted: false, multiplier: 0.75, baseMultiplier: 2,
    activity: { name: '套餐专享', revision: 1, timezone: 'UTC', asOf: new Date().toISOString(), nextSwitchAt: null, rules: [] },
  }]} />)
  expect(screen.getByLabelText('会员创作模型模型卡片')).toBe(card)
  expect(modelButton().disabled).toBe(false)
  expect(within(modelButton()).getByText('0.75x')).toBeTruthy()
  expect(within(modelButton()).getByText('套餐专享')).toBeTruthy()
  expect(within(modelButton()).queryByRole('img', { name: '当前套餐不可用', hidden: true })).toBeNull()
  expect(screen.getByText('自定义标签')).toBeTruthy()
  expect(editor()).toBe(draft)
  expect(draft.textContent).toBe('升级前保留的草稿')
  fireEvent.click(modelButton())
  expect(onModelTierChange).toHaveBeenCalledWith('ultimate')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送' })) })
  expect(onSend.mock.calls).toHaveLength(1)
})

it('keeps the welcome attachment menu inside the conversation and scrollable', () => {
  render(<div data-agent-body><AgentComposer {...props()} welcome /></div>)
  const trigger=screen.getByLabelText('添加内容')
  const glass=trigger.closest('.agent-composer-glass')!
  vi.spyOn(glass, 'getBoundingClientRect').mockReturnValue({ top: 300 } as DOMRect)
  vi.spyOn(glass.closest('[data-agent-body]')!, 'getBoundingClientRect').mockReturnValue({ top: 70 } as DOMRect)
  fireEvent.click(trigger)
  const card=screen.getByRole('region',{name:'添加菜单'})
  expect(card.parentElement).toBe(glass)
  expect(card.style.maxHeight).toBe('218px')
  expect(card.classList.contains('overflow-y-auto')).toBe(true)
})

it('keeps viewer excerpts outside the editable draft and sends the edited copy once', async () => {
  const onSend = vi.fn()
  const input = { ...props(), onSend, nextPrompt: '下一步' }
  useAgentStore.setState({ composerReferences: [{ ...reference, excerpt: true }] })
  render(<AgentComposer {...input} />)
  expect(editor().textContent).toBe('')
  expect(screen.queryByText('下一步')).toBeNull()
  fireEvent.keyDown(editor(), { key: 'Backspace' })
  typeDraft('帮我看看')
  fireEvent.click(screen.getByLabelText('管理所选文本'))
  fireEvent.click(screen.getByLabelText('编辑选文 1'))
  fireEvent.change(screen.getByLabelText('编辑所选文本'), { target: { value: '更新的摘录' } })
  fireEvent.click(screen.getByLabelText('保存选文'))
  expect(editor().textContent).toBe('帮我看看')
  fireEvent.click(screen.getByLabelText('管理所选文本'))
  fireEvent.keyDown(editor(), { key: 'Enter' })
  await vi.waitFor(() => expect(onSend).toHaveBeenCalledOnce())
  expect(onSend.mock.calls[0][0]).toBe('[用户引用 1｜计划：大纲 L1；引用副本已由用户编辑，位置仍指原选文；选文字符数：5]\n更新的摘录\n[/用户引用 1]\n\n帮我看看')
})

it('clears only excerpt cards and preserves inline references and typed text', () => {
  useAgentStore.setState({ composerDraft: '草稿', composerReferences: [reference, { ...reference, id: 'excerpt', excerpt: true }] })
  render(<AgentComposer {...props()} />)
  fireEvent.click(screen.getByLabelText('管理所选文本'))
  fireEvent.click(screen.getByText('全部移除'))
  expect(useAgentStore.getState().composerReferences).toEqual([reference])
  expect(useAgentStore.getState().composerDraft).toBe('草稿')
  expect(editor().querySelectorAll('[data-composer-reference]')).toHaveLength(1)
})

it('keeps the authored draft and three files when expanded references exceed the existing admission limit; sends corrected input only once', async () => {
  const input = props()
  const files = Array.from({ length: 3 }, (_, i) => ({ id: `file-${i}`, kind: 'file' as const, name: `fake-${i}.docx`, url: `/api/uploads/agent-attachments/owner/fake-${i}.docx` }))
  const long = { ...reference, text: '字'.repeat(20_001) }
  useAgentStore.setState({ composerDraft: '请阅读附件并参考计划', composerReferences: [long], composerAttachments: files })
  render(<AgentComposer {...input} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name:'发送' })) })
  expect(input.onSend).not.toHaveBeenCalled()
  expect(screen.getByText(/消息和引用内容合计超过/)).toBeTruthy()
  expect(useAgentStore.getState().composerDraft).toBe('请阅读附件并参考计划')
  expect(useAgentStore.getState().composerReferences).toEqual([long])
  expect(useAgentStore.getState().composerAttachments).toEqual(files)
  act(() => useAgentStore.setState({ composerReferences: [reference] }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name:'发送' })) })
  expect(input.onSend).toHaveBeenCalledOnce()
  expect(vi.mocked(input.onSend).mock.calls[0][0]).toContain(reference.text)
  expect(vi.mocked(input.onSend).mock.calls[0][1]).toEqual(files)
})
it('keeps category search outside the draft and inserts a creation marker at the original selection', async()=>{
  const input=props()
  render(<AgentComposer {...input}/>)
  typeDraft('甲😊乙',3)
  fireEvent.click(screen.getByLabelText('添加内容'))
  fireEvent.click(screen.getByText('引用作品内容'))
  const search=screen.getByRole('searchbox',{name:'搜索作品内容'})
  fireEvent.compositionStart(search)
  fireEvent.change(search,{target:{value:'开头'}})
  fireEvent.keyDown(search,{key:'Enter',keyCode:229})
  expect(input.onSend).not.toHaveBeenCalled()
  fireEvent.compositionEnd(search)
  expect(useAgentStore.getState().composerDraft).toBe('甲😊乙')
  fireEvent.keyDown(search,{key:'Escape'})
  expect((search as HTMLInputElement).value).toBe('')
  fireEvent.keyDown(search,{key:'Escape'})
  fireEvent.click(screen.getByText('创建文笔'))
  expect(editor().querySelectorAll('[data-kind=create_style]')).toHaveLength(1)
  expect(useAgentStore.getState().composerDraft).toBe('甲😊乙')
  fireEvent.click(screen.getByLabelText('添加内容'))
  fireEvent.click(screen.getByText('引用作品内容'))
  const second=screen.getByRole('searchbox',{name:'搜索作品内容'})
  fireEvent.change(second,{target:{value:'检索'}})
  for(const key of ['Backspace','Delete','z'])expect(fireEvent.keyDown(second,{key,ctrlKey:key==='z'})).toBe(true)
  expect(editor().querySelector('[data-kind=create_style]')).not.toBeNull()
  expect(useAgentStore.getState().composerDraft).toBe('甲😊乙')
  fireEvent.keyDown(second,{key:'Escape'})
  fireEvent.keyDown(second,{key:'Escape'})
  fireEvent.keyDown(editor(),{key:'Backspace'})
  expect(editor().querySelector('[data-kind=create_style]')).toBeNull()
  fireEvent.keyDown(editor(),{key:'z',ctrlKey:true})
  expect(editor().querySelector('[data-kind=create_style]')).not.toBeNull()
  await act(async()=>fireEvent.keyDown(editor(),{key:'Enter'}))
  expect(input.onSend).toHaveBeenCalledWith('甲😊乙',[],'balanced','premium',[],undefined,undefined,undefined,
    [expect.objectContaining({kind:'create_style',id:'create_style',offset:3})])
})

it.each(['Mozilla/5.0 (Linux; Android 15; Tablet) ChevoinkApp/1.0.20', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)'])(
  'keeps mobile Enter in the draft and sends the exact multiline prompt only on click (%s)', async ua => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua)
    const onSend = vi.fn().mockResolvedValue(undefined)
    render(<AgentComposer {...props()} onSend={onSend} />)
    typeDraft('第一行第二行', 3)
    const field = editor()
    expect(field.getAttribute('enterkeyhint')).toBe('enter')
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    expect(useAgentStore.getState().composerDraft).toBe('第一行第二行')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(useAgentStore.getState().composerDraft).toBe('第一行\n第二行')
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    expect(useAgentStore.getState().composerDraft).toBe('第一行\n\n第二行')
    expect(document.activeElement).toBe(field)
    expect(onSend).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送' })) })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend.mock.calls[0][0]).toBe('第一行\n\n第二行')
  },
)

it.each(['insertLineBreak', 'insertParagraph'])('handles a mobile IME %s without keydown once', inputType => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android')
  const input = props()
  render(<AgentComposer {...input} />)
  typeDraft('第一行第二行', 3)
  const insert = () => fireEvent(editor(), new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }))
  fireEvent.compositionStart(editor())
  expect(insert()).toBe(true)
  fireEvent.compositionEnd(editor())
  expect(useAgentStore.getState().composerDraft).toBe('第一行第二行')
  expect(insert()).toBe(false)
  expect(useAgentStore.getState().composerDraft).toBe('第一行\n第二行')
  expect(input.onSend).not.toHaveBeenCalled()
})

it('dismisses the Android keyboard immediately and does not restore focus after the send button', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15; Tablet) ChevoinkApp/1.0.20')
  let finish!: () => void
  const onSend = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  render(<AgentComposer {...props()} onSend={onSend} />)
  typeDraft('继续写作')
  const field = editor()
  expect(document.activeElement).toBe(field)
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  expect(onSend).toHaveBeenCalledTimes(1)
  expect(document.activeElement).not.toBe(field)
  await act(async () => { finish() })
  expect(document.activeElement).not.toBe(field)
  expect(useAgentStore.getState().composerDraft).toBe('')
})

it('preserves a failed Android send draft and lets the author refocus manually', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15; Tablet)')
  const onSend = vi.fn().mockRejectedValue(new Error('fixture failed'))
  render(<AgentComposer {...props()} onSend={onSend} />)
  typeDraft('保留草稿')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送' })) })
  expect(onSend).toHaveBeenCalledTimes(1)
  expect(useAgentStore.getState().composerDraft).toBe('保留草稿')
  expect(document.activeElement).not.toBe(editor())
  editor().focus()
  expect(document.activeElement).toBe(editor())
})

it('retains existing desktop keyboard focus after sending', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
  const onSend = vi.fn().mockResolvedValue(undefined)
  render(<AgentComposer {...props()} onSend={onSend} />)
  typeDraft('桌面继续写')
  await act(async () => { fireEvent.keyDown(editor(), { key: 'Enter' }) })
  expect(onSend).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(editor())
})
