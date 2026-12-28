import type { Prisma } from '@prisma/client'
import { expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { readableAssets, sourceKey, type Source } from '../../api/lib/ink-assistant/catalog-access.js'
import { readLibrary } from '../../api/lib/ink-assistant/library.js'
import type { LibraryQuery } from '../../api/lib/ink-assistant/catalog-query.js'
import type { TaskHistoryView } from '../../api/lib/ink-assistant/task-history-query.js'

async function isolated(check: (db: Prisma.TransactionClient) => Promise<void>) {
  const rollback = new Error('discard task history')
  await prisma.$transaction(async db => {
    await db.$executeRaw`SET LOCAL search_path TO pg_temp, pg_catalog`
    await db.$executeRaw`CREATE TEMP TABLE agent_personalizations (user_id text, tool_rules jsonb) ON COMMIT DROP`
    await db.$executeRaw`CREATE TEMP TABLE novels (id text, author_id text, status text, title text) ON COMMIT DROP`
    await db.$executeRaw`CREATE TEMP TABLE agent_sessions (id text, user_id text, novel_id text, status text, title text,
      spawned_from_run_id text) ON COMMIT DROP`
    await db.$executeRaw`CREATE TEMP TABLE agent_runs (id text, user_id text, novel_id text, session_id text, task_root_id text,
      status text, error_message text, updated_at timestamp DEFAULT now()) ON COMMIT DROP`
    await db.$executeRaw`CREATE TEMP TABLE agent_messages (id text, run_id text, session_id text, role text, parts jsonb,
      created_at timestamp DEFAULT now()) ON COMMIT DROP`
    await db.$executeRaw`CREATE TEMP TABLE agent_run_events (id text, run_id text, type text, seq int, payload jsonb,
      created_at timestamp DEFAULT now()) ON COMMIT DROP`
    await db.$executeRaw`CREATE TEMP TABLE agent_artifacts (id text, run_id text, artifact_type text, content text,
      metadata jsonb, updated_at timestamp DEFAULT now()) ON COMMIT DROP`
    await db.$executeRaw`CREATE TEMP TABLE agent_child_execution_grants (child_run_id text, kind text) ON COMMIT DROP`
    await db.$executeRaw`CREATE TEMP TABLE agent_goal_executions (run_id text, trigger text) ON COMMIT DROP`
    await db.$executeRaw`INSERT INTO novels VALUES ('b','a','draft','夜航'), ('n','a','draft','白昼'), ('bad','o','draft','不应出现')`
    await db.$executeRaw`INSERT INTO agent_sessions VALUES ('s','a','b','active','起点',null), ('t','a','n','active','起点',null),
      ('o','o','bad','active','不应出现',null), ('child','a','b','active','不应出现','r')`
    await db.$executeRaw`INSERT INTO agent_runs (id,user_id,novel_id,session_id,status) VALUES ('r','a','b','s','completed'),
      ('r2','a','n','t','completed'), ('bad','o','bad','o','completed'), ('sub','a','b','child','completed'),
      ('embedded','a','b','s','completed'), ('auto','a','b','s','completed')`
    await db.$executeRaw`INSERT INTO agent_child_execution_grants VALUES ('embedded','inline')`
    await db.$executeRaw`INSERT INTO agent_goal_executions VALUES ('auto','goal_auto')`
    await check(db)
    throw rollback
  }, { timeout: 20000 }).catch(error => { if (error !== rollback) throw error })
}

function read(db: Prisma.TransactionClient, view: TaskHistoryView, query: Partial<LibraryQuery> = {}) {
  return readLibrary(db, 'a', { page: 1, taskHistory: { view }, ...query }, async () => [])
}

it('pages the visible author history across works, pins original text and rechecks the same source', () =>
  isolated(async db => {
    await db.$executeRaw`INSERT INTO agent_messages SELECT 'm'||i, 'r','s','user',
      jsonb_build_array(jsonb_build_object('type','text','text','指令'||i)), timestamp '2024-05-01' + interval '1 minute' * i
      FROM generate_series(1,7) AS i`
    await db.$executeRaw`INSERT INTO agent_messages (id,run_id,session_id,role,parts) VALUES
      ('second','r2','t','user','[{"type":"text","text":"只匹配%_符号"}]'),
      ('foreign','bad','o','user','[{"type":"text","text":"不应出现"}]'),
      ('mismatch','r','t','user','[{"type":"text","text":"不应出现"}]'),
      ('hidden','r','s','system','[{"type":"text","text":"不应出现"}]'),
      ('sub','sub','child','user','[{"type":"text","text":"不应出现"}]'),
      ('goal','auto','s','user','[{"type":"text","text":"不应出现"}]'),
      ('inline','embedded','s','user','[{"type":"text","text":"不应出现"}]'),
      ('live-author','auto','s','user','[{"type":"text","text":"中途补充"}]')`
    const first = await read(db, 'instructions')
    expect(first.facts.任务历史).toMatchObject({ 总数: 9, 总页数: 2 })
    expect(JSON.stringify(first.facts)).toContain('中途补充')
    expect(JSON.stringify(first.facts)).not.toMatch(/不应出现|指令1/)
    const literal = await read(db, 'instructions', { keyword: '%_' })
    expect(literal.facts.任务历史).toMatchObject({ 总数: 1, 本页: [{ 作品: '白昼', 摘录: '只匹配%_符号' }] })
    const scope = { novelId: 'b', session: 's' }
    const older = await read(db, 'instructions', { ...scope, page: 2 })
    expect(older.facts.任务历史).toMatchObject({ 总数: 8, 总页数: 2 })
    const query: LibraryQuery = { page: 1, ...scope, taskHistory: { view: 'instructions', item: 1, pins: older.pins } }
    const original = await read(db, 'instructions', query)
    expect(original.facts.任务历史).toMatchObject({ 本页: [{ 内容: { 原文: '指令1' } }] })
    const refs = original.dependencies.filter((ref): ref is Source => 'asset' in ref)
    const sessions = new Map([['s', 'b']])
    expect(await readableAssets(db, 'a', refs, sessions)).toEqual(new Set(refs.map(sourceKey)))
    expect((await readableAssets(db, 'o', refs, sessions)).size).toBe(0)
    await db.$executeRaw`UPDATE agent_messages SET parts = '[{"type":"text","text":"新内容"}]' WHERE id = 'm1'`
    expect((await readableAssets(db, 'a', refs, sessions)).size).toBe(0)
    expect((await read(db, 'instructions', query)).changed).toBe(true)
    await db.$executeRaw`UPDATE agent_sessions SET status = 'archived' WHERE id = 's'`
    expect((await read(db, 'instructions', scope)).facts.任务历史).toMatchObject({ 本页: [] })
  }))

it('rechecks the resource behind a historical tool display without leaking the private diff through keyword search', () =>
  isolated(async db => {
    await db.$executeRaw`INSERT INTO agent_messages (id,run_id,session_id,role,parts) VALUES ('draft','r','s','assistant',
      '[{"type":"tool-call","toolName":"chapter_edit_range","status":"success","summary":"蓝色木箱",
        "display":{"kind":"chapterDiff","before":"蓝色木箱","after":"红色木箱","appliedDirectly":true}},
        {"type":"tool-call","toolName":"plan_save","status":"success","summary":"一封信",
        "display":{"kind":"planDiff","before":"一封信","after":"两封信"}}]')`
    const original = await read(db, 'changes')
    const refs = original.dependencies.filter((ref): ref is Source => 'asset' in ref)
    const active = new Map([['s', 'b']])
    expect(original.readTools).toEqual(expect.arrayContaining(['chapter_read', 'plan_read']))
    expect(JSON.stringify(original.facts)).toMatch(/红色木箱/)
    expect((await readableAssets(db, 'a', refs, active)).size).toBe(2)

    await db.$executeRaw`INSERT INTO agent_personalizations VALUES ('a',
      '[{"toolName":"chapter_read","permission":"deny"},{"toolName":"plan_read","permission":"ask"}]')`
    expect((await readableAssets(db, 'a', refs, active)).size).toBe(0)
    const limited = await read(db, 'changes')
    expect(limited.facts.任务历史).toMatchObject({ 总数: 2 })
    expect(JSON.stringify(limited.facts)).not.toMatch(/蓝色木箱|红色木箱|一封信|两封信/)
    expect(limited.readTools).not.toContain('chapter_read')
    const masked = limited.dependencies.filter((ref): ref is Source => 'asset' in ref)
    expect((await readableAssets(db, 'a', masked, active)).size).toBe(2)
    for (const keyword of ['蓝色木箱', '红色木箱', '一封信', '两封信']) {
      expect((await read(db, 'messages', { keyword })).facts.任务历史).toMatchObject({ 本页: [] })
    }
    expect((await read(db, 'changes', { taskHistory: { view: 'changes', item: 1, pins: original.pins } })).changed).toBe(true)
    await db.$executeRaw`UPDATE agent_personalizations SET tool_rules = '[{"toolName":"task_context_read","permission":"deny"}]'`
    expect((await read(db, 'messages')).restricted).toContain('权限')
    expect((await readableAssets(db, 'a', masked, active)).size).toBe(0)
  }))

it('keeps hidden text and raw tool fields out of keyword hits, counts, indices and original references', () =>
  isolated(async db => {
    await db.$executeRaw`INSERT INTO agent_messages (id,run_id,session_id,role,parts,created_at) VALUES
      ('private','r','s','user','[{"type":"text","text":"潮汐，动态码是5742"}]', timestamp '2024-05-01'),
      ('visible','r2','t','user','[{"type":"text","text":"潮汐的回声"}]', timestamp '2024-05-02'),
      ('receipt','r','s','assistant','[{"type":"tool-call","toolName":"chapter_edit_range","status":"success",
        "summary":"修改结尾","display":{"kind":"chapterDiff","before":"潮汐，已购 56789","after":"帆落下"}}]', timestamp '2024-05-03')`
    const missing = await read(db, 'messages', { keyword: '完全不存在' })
    for (const keyword of ['5742', '56789', '动态码', '已购']) {
      const result = await read(db, 'messages', { keyword })
      expect(result.facts).toEqual(missing.facts)
      expect(result.dependencies).toEqual([])
      expect(result.pins).toEqual([])
    }
    const page = await read(db, 'messages', { keyword: '潮汐' })
    expect(page.facts.任务历史).toMatchObject({ 总数: 1, 本页: [{ 序号: 1, 作品: '白昼', 摘录: '潮汐的回声' }] })
    const original = await read(db, 'messages', { keyword: '潮汐', taskHistory: { view: 'messages', item: 1, pins: page.pins } })
    expect(original.facts.任务历史).toMatchObject({ 本页: [{ 内容: { 原文: '潮汐的回声' } }] })
    expect(JSON.stringify((await read(db, 'messages')).facts)).not.toMatch(/5742|56789|动态码|已购/u)
  }))

it('projects visible results, changes, pending confirmations, the latest checklist and sanitized failures', () =>
  isolated(async db => {
    await db.$executeRaw`UPDATE agent_runs SET status = 'awaiting_approval' WHERE id = 'r'`
    await db.$executeRaw`UPDATE agent_runs SET status = 'failed', error_message = 'Claude HTTP 500 请求超时' WHERE id = 'r2'`
    await db.$executeRaw`INSERT INTO agent_messages (id,run_id,session_id,role,parts,created_at) VALUES ('a','r','s','assistant',
      '[{"type":"reasoning","text":"不应出现"},{"type":"text","text":"作者可见"},
      {"type":"tool-call","toolName":"task_respond","status":"success","summary":"不应出现"},
      {"type":"tool-call","toolName":"chapter_edit_range","status":"success","summary":"调整收尾","args":{"token":"不应出现"},
        "snapshot":{"before":"不应出现"},"display":{"kind":"chapterDiff","before":"船靠岸","after":"帆落下","appliedDirectly":true}},
      {"type":"tool-call","toolName":"account_credits","status":"success","summary":"余量3333","display":{"kind":"markdown","markdown":"不应出现"}},
      {"type":"tool-call","toolName":"todo_write","status":"success","display":{"kind":"todoList","items":[{"content":"旧待办","status":"pending"}]}},
      {"type":"tool-call","toolName":"ask_user","status":"running","display":{"kind":"question","question":"哪个结局？","options":[{"label":"结尾甲"}]}}]',
      timestamp '2024-05-01')`
    await db.$executeRaw`INSERT INTO agent_artifacts (id,run_id,artifact_type,content,metadata) VALUES
      ('a1','r','chapterPlan','[{"content":"新待办","status":"pending"}]','{"todoList":true}')`
    await db.$executeRaw`INSERT INTO agent_run_events (id,run_id,type,seq,payload) VALUES
      ('ask','r','permission.ask',1,'{"toolName":"chapter_delete","callId":"del","args":{"token":"不应出现"}}')`
    const changes = JSON.stringify((await read(db, 'changes')).facts)
    expect(changes).toContain('帆落下')
    expect(changes).not.toMatch(/不应出现|token|snapshot/)
    const tools = await read(db, 'tools')
    expect(tools.facts.任务历史).toMatchObject({ 总数: 4 })
    expect(JSON.stringify(tools.facts)).not.toMatch(/不应出现|3333|callId|token/)
    expect((await read(db, 'tools', { keyword: '不应出现' })).facts.任务历史).toMatchObject({ 本页: [] })
    const pending = await read(db, 'pending')
    expect(pending.facts.任务历史).toMatchObject({ 总数: 2 })
    expect(JSON.stringify(pending.facts)).toContain('结尾甲')
    await db.$executeRaw`INSERT INTO agent_run_events (id,run_id,type,seq,payload) VALUES
      ('answer','r','permission.resolved',2,'{"callId":"del","approved":false}')`
    expect((await read(db, 'pending')).facts.任务历史).toMatchObject({ 总数: 1 })
    const todos = JSON.stringify((await read(db, 'todos')).facts)
    expect(todos).toContain('新待办')
    expect(todos).not.toContain('旧待办')
    const failures = JSON.stringify((await read(db, 'failures')).facts)
    expect(failures).toContain('超时')
    expect(failures).not.toMatch(/Claude|500/)
  }))
