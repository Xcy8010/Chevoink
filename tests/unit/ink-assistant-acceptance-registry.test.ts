import { describe, expect, it, vi } from 'vitest'
import { nativeTools, toolRegistry } from '../../api/lib/ink-assistant/tool-loop.js'
import { changesData } from '../../api/lib/ink-assistant/direct-review.js'
import { fixture, target, iso } from './ink-assistant.fixture.js'
import { discover, expectedFirstTools, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const catalog = toolRegistry.map(t => t.definition.function.name)
const core = nativeTools().map(t => t.function.name)
const all = [...catalog, 'ink_find', 'ink_studio', 'ink_tools']

// Approved order and default authorization, independent of the registry
// and the model-facing directory. Only task management refines by action.
const registered = [
  ['伙伴', 'assistant_profile_get', 'read'], ['伙伴', 'assistant_profile_update', 'write'],
  ['伙伴', 'assistant_look_update', 'write'], ['伙伴', 'user_address_preference_update', 'write'], ['伙伴', 'assistant_custom_instructions_update', 'write'],
  ['伙伴', 'assistant_usage_get', 'read'], ['平台', 'platform_help', 'read'],
  ['伙伴记忆', 'assistant_memory_toggle', 'write'], ['伙伴记忆', 'assistant_memory_find', 'read'],
  ['伙伴记忆', 'assistant_memory_save', 'write'], ['伙伴记忆', 'assistant_memory_forget', 'write'],
  ['作品阅读', 'account_books_count', 'read'], ['作品阅读', 'workspace_context', 'read'],
  ['作品阅读', 'chapter_read', 'read'], ['伙伴', 'assistant_tasks', 'read'],
  ['提醒关注', 'assistant_agreements', 'read'], ['提醒关注', 'reminder_question', 'write'],
  ['提醒关注', 'reminder_time_question', 'write'], ['提醒关注', 'reminder_create', 'write'],
  ['提醒关注', 'book_watch', 'write'], ['提醒关注', 'reminder_reschedule', 'write'],
  ['提醒关注', 'agreement_cancel', 'write'], ['提醒关注', 'assistant_letter_prepare', 'confirm'], ['提醒关注', 'assistant_contact_policy', 'confirm'], ['提醒关注', 'assistant_silence', 'write'],
  ['账号资料', 'account_profile_get', 'read'], ['账号资料', 'account_profile_update', 'confirm'],
  ['账号资料', 'account_avatar_preview', 'confirm'], ['账号用量', 'account_usage_get', 'read'],
  ['创作偏好', 'writing_preferences_get', 'read'], ['创作偏好', 'writing_preferences_update', 'write'],
  ['创作偏好', 'account_settings_undo', 'write'], ['写作模型', 'writing_model_get', 'read'],
  ['写作模型', 'writing_model_change', 'confirm'], ['文笔技能', 'craft_list', 'read'],
  ['文笔技能', 'craft_toggle', 'confirm'], ['文笔技能', 'style_sample', 'confirm'],
  ['文笔技能', 'style_study', 'confirm'], ['创作区全局记忆', 'writing_memory_status', 'read'],
  ['创作区全局记忆', 'writing_memory_list', 'read'], ['创作区全局记忆', 'writing_memory_save', 'write'],
  ['创作区全局记忆', 'writing_memory_toggle', 'write'], ['创作区全局记忆', 'writing_memory_item', 'confirm'],
  ['创作区全局记忆', 'writing_memory_clear', 'confirm'], ['社区消息', 'community_read', 'read'],
  ['社区消息', 'community_unread', 'read'], ['社区消息', 'community_mark_read', 'write'],
  ['社区消息', 'community_send_preview', 'confirm'], ['社区消息', 'community_send_cancel', 'write'],
  ['提醒关注', 'book_attention_set', 'write'], ['创作进度', 'archive_restore_preview', 'confirm'],
  ['任务操作', 'ink_pending_cancel', 'write'], ['任务操作', 'studio_target_choose', 'confirm'],
  ['任务查询', 'studio_task_status', 'read'], ['任务操作', 'studio_task_manage', 'confirm'],
  ['任务操作', 'studio_delegate', 'confirm'], ['作品管理', 'novel_blank_create', 'write'], ['作品管理', 'novel_rename', 'write'],
  ['作品管理', 'novel_initialize', 'confirm'], ['网站检索', 'web_search', 'confirm'],
  ['画图封面', 'image_prepare', 'confirm'], ['画图封面', 'image_stop', 'write'],
  ['画图封面', 'cover_preview', 'confirm'], ['账号用量', 'reset_card_preview', 'confirm'],
  ['设置导航', 'settings_link', 'read'], ['创作进度', 'studio_progress', 'read'],
  ['任务操作', 'studio_withdraw', 'confirm'], ['设备设置', 'device_settings_cancel', 'write'],
  ['设备设置', 'device_settings_get', 'read'], ['设备设置', 'device_settings_apply', 'write'],
  ['对话', 'assistant_message_send', 'read'],
  ['作品阅读', 'plan_read', 'read'], ['作品计划', 'plan_save', 'write'],
  ['作品阅读', 'prose_read', 'read'], ['作品正文', 'prose_save', 'write'],
  ['作品阅读', 'setting_read', 'read'], ['作品设定', 'setting_save', 'write'],
  ['作品文件', 'novel_import', 'confirm'], ['作品文件', 'novel_export', 'read'],
  ['作品管理', 'workbench_read', 'read'], ['作品管理', 'workbench_save', 'write'],
  ['作品检索', 'project_search', 'read'], ['作品检索', 'changeset_preview', 'write'],
  ['作品管理', 'workbench_confirm', 'confirm'],
  ['创作托管', 'mission_start', 'confirm'], ['创作托管', 'mission_status', 'read'], ['创作托管', 'mission_control', 'confirm'],
  ['作品阅读', 'quality_report_get', 'read'], ['作品阅读', 'chapter_bridge_get', 'read'],
  ['作品阅读', 'skill_catalog', 'read'], ['作品阅读', 'skill_load', 'read'],
  ['作品阅读', 'platform_novel_search', 'read'], ['作品阅读', 'platform_novel_read', 'read'],
  ['创作协作', 'ink_parallel', 'write'], ['创作协作', 'ink_work', 'write'],
] as const
const actions = { watch: 'write', pause: 'confirm', resume: 'confirm', supplement: 'confirm' }

describe('assistant discovery through the actual service loop', () => {
  it('lists every registered capability with its own authorization class', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[nativeCall('ink_tools')]])
    await f.say('你能做些什么？')
    const receipt = f.model.prepare.mock.calls[1][0].messages.at(-1)!
    const data = JSON.parse(receipt.content).data
    expect(toolRegistry.map(t => [t.group, t.definition.function.name, t.kind])).toStrictEqual(registered)
    expect(data).toHaveLength(registered.length + 2)
    expect(data).toStrictEqual([...registered.map(([group, name, kind]) =>
      [group, name, name === 'studio_task_manage' ? actions : kind]),
      ['创作', 'ink_find', 'read'], ['创作', 'ink_studio', 'confirm']])
    expect(new Set(all).size).toBe(all.length)
  })

  it('binds the task action schema, discovery, cost and separate watch authorization', async () => {
    const f = fixture()
    await f.adopt()
    const name = 'studio_task_manage'
    queueTools(f, [[discover(name)]])
    await f.say('能不能只跟踪进度？')
    const draft = f.model.prepare.mock.calls[1][0]
    expect(JSON.parse(draft.messages.at(-1)!.content)).toStrictEqual({ status: 'ok',
      data: { executed: false, loaded: [[name, actions, '核验本人指令和会话权限',
        '按小墨聊天计量。watch、pause 不派发；resume、supplement 确认后可能消耗创作额度。', '不保证可撤销']] },
      disposition: '仅查询工具目录，未执行业务操作。' })
    const definition = draft.tools!.find(t => t.function.name === name)!.function
    expect(definition.parameters).toMatchObject({ type: 'object', additionalProperties: false,
      properties: { action: { type: 'string', enum: ['watch', 'pause', 'resume', 'supplement'] } }, required: ['action'] })
    expect(definition.description).toMatch(/watch.*核验.*不派发.*本人确认/u)
    const tool = toolRegistry.find(t => t.definition.function.name === name)!
    expect(tool).toMatchObject({ kind: 'confirm', source: 'workspace' })
    for (const action of Object.keys(actions)) {
      const input = { action, current: true }
      expect(tool.normalize(input)).toStrictEqual(input)
      expect(changesData(name, input)).toBe(false)
    }
    expect(tool.normalize({ current: true, action: 'status' })).toBeUndefined()
    expect(f.store.read().account.agreements).toHaveLength(0)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.review).not.toHaveBeenCalled()
  })

  it.each(all)('exposes %s by name but never accepts a supplied owner', async name => {
    const f = fixture()
    await f.adopt()
    const invalid = nativeCall(name, { owner: 'b' })
    const rounds = core.includes(name) ? [[invalid]] : [[discover(name)], [invalid]]
    queueTools(f, rounds)
    await f.say('请核对可用操作。')
    const drafts = f.model.prepare.mock.calls.map(([draft]) => draft)
    expect(drafts[0].tools).toEqual(expectedFirstTools())
    const sealed = name === 'assistant_letter_prepare'
    const definition = drafts.at(sealed ? -1 : -2)?.tools?.find(t => t.function.name === name)
    expect(definition?.function.parameters).toMatchObject({ type: 'object', additionalProperties: false })
    expect(definition?.function.description).toBeTruthy()
    if (!core.includes(name)) {
      const receipt = JSON.parse(drafts[1].messages.at(-1)!.content)
      expect(receipt.data.loaded[0][0]).toBe(name)
      expect(definition).toEqual(toolRegistry.find(t => t.definition.function.name === name)?.definition)
    }
    if (sealed) {
      // No downstream model can receive a rejected private payload.
      const row = [...f.store.read().entries.values()].at(-1)!
      expect(drafts).toHaveLength(2)
      expect(row.tools?.steps.at(-1)).toMatchObject({ name, state: 'failed' })
      expect(row.preparedLetter).toBeUndefined()
      expect(row.actionOffer).toBeUndefined()
      expect(f.store.read().account.letterDrafts).toBeUndefined()
    } else {
      const rejected = drafts.at(-1)!.messages.at(-1)!
      expect(rejected.tool_call_id).toBe(invalid.id)
      expect(JSON.parse(rejected.content).status).toBe('failed')
      if (catalog.includes(name)) expect(JSON.parse(rejected.content).data.error).toBe('invalid_arguments')
    }
    expect(f.store.read().account.version).toBe(1)
    expect(f.store.read('b').entries.size).toBe(0)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.studio.redeem).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })
})


it('returns the authorized security navigation link without reading private fields', async () => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[discover('settings_link')], [nativeCall('settings_link', { page: 'security' })]])
  const result = await f.say('打开设置页面')
  expect(result.links).toContainEqual({ kind: 'settings', page: 'security' })
  expect(f.studio.account).not.toHaveBeenCalled()
})

it('queries only the writing memory switch and preserves the companion preference', async () => {
  const f = fixture()
  const globalMemory = vi.fn(async () => ({ enabled: false, text: '跨作品记忆已关闭。' }))
  Object.assign(f.studio, { globalMemory })
  await f.adopt()
  queueTools(f, [[discover('writing_memory_status')], [nativeCall('writing_memory_status')]])
  await f.say('跨作品记忆还开着吗？')
  expect(globalMemory).toHaveBeenCalledWith('a', { command: { action: 'status' } }, f.state.now)
  const result = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!
  expect(JSON.parse(result.content)).toMatchObject({ status: 'ok', data: { enabled: false } })
  expect(f.store.read().account.assistantMemoryDisabled).not.toBe(true)
})

it('previews withdrawal of an isolated queued request only and never recalls a finished job', async () => {
  for (const phase of ['queued', 'done'] as const) {
    const f = fixture()
    await f.adopt()
    const id = crypto.randomUUID()
    await f.store.locked('a', tx => tx.save({
      turn: { id, at: iso(-10), message: '整理大纲', reply: { text: '任务' } },
      epoch: 0, version: 1, fingerprint: id, phase, scope: target.novelId,
      delivery: { mode: 'delegate', target, queueId: crypto.randomUUID(), prompt: '整理大纲', sender: '小墨' },
    }))
    queueTools(f, [[discover('studio_withdraw')], [nativeCall('studio_withdraw')]])
    await f.say('撤回队列里的那项任务', target.novelId)
    const proposed = Array.from(f.store.read().entries.values()).at(-1)?.actionOffer?.action
    expect(proposed).toEqual(phase === 'queued' ? { kind: 'withdraw', deliveryId: id } : undefined)
    expect(f.studio.withdraw).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  }
})

it.each([
  ['writing_model_get', { task: 'main', scope: 'global' }],
  ['writing_model_change', { task: 'main', scope: 'session', effort: 'high' }],
  ['craft_list', { shelf: 'skill' }],
  ['craft_toggle', { shelf: 'skill', name: '近岸', enable: true }],
  ['style_sample', { orders: [1, 2] }],
  ['style_study', { name: '近岸' }],
  ['writing_memory_list', {}],
  ['writing_memory_save', { text: '偏好短句' }],
  ['writing_memory_toggle', { enabled: false }],
  ['writing_memory_item', { operation: 'delete', keyword: '短句' }],
  ['writing_memory_clear', {}],
  ['community_unread', {}],
  ['community_mark_read', { area: 'inbox', target: 'all' }],
  ['community_send_preview', { destination: 'post', content: '偏好短句' }],
  ['community_send_cancel', {}],
] as const)('propagates the missing integration or stale subject for %s', async (name, args) => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[discover(name)], [nativeCall(name, args)]], '已经完成了。')
  const result = await f.act({ kind: 'chat', text: '近岸，偏好短句', novelId: target.novelId, sessionId: target.sessionId })
  const receipt = JSON.parse(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content)
  expect(receipt).toMatchObject({ status: 'failed', data: { reason: expect.any(String) } })
  expect(result.text).not.toContain('已经完成了')
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.store.read().account.version).toBe(1)
})

it('projects only requested preferences, then refuses stale library contents', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValue({ facts: { 创作区个性化: { 详略: '简明' } } })
  f.studio.library.mockResolvedValue({ facts: { title: '失效资料' }, changed: true, dependencies: [] })
  queueTools(f, [[discover('writing_preferences_get')], [nativeCall('writing_preferences_get', { fields: ['detail'] })]])
  await f.say('查看写作助手的回复详略')
  expect(f.studio.account.mock.calls[0][1]).toMatchObject({ preferenceFields: ['detail'] })
  expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('简明')
  queueTools(f, [[nativeCall('ink_find', { area: 'books' })]])
  await f.say('查看旧目录')
  const evidence = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
  expect(JSON.parse(evidence).status).toBe('failed')
  expect(evidence).not.toContain('失效资料')
})
