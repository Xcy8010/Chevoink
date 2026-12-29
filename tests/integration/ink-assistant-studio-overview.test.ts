import type { Prisma } from '@prisma/client'
import { expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { studioOverview, type StudioOverviewRequest, type StudioOverviewState } from '../../api/lib/ink-assistant/studio-overview.js'

type Db = Prisma.TransactionClient
const now = Date.parse('2026-12-28T02:00:00Z')
function ask(db: Db, prompt: string, req: Omit<StudioOverviewRequest, 'page'>) {
  return studioOverview(db, 'a', { ...req, page: 1 }, now).then(result => {
    expect(result.text, prompt).toBeTruthy()
    return result
  })
}
function restore(db: Db, prompt: string, state: StudioOverviewState | undefined, index: number) {
  const binding = state?.bindings?.[index - 1]
  if (!binding) throw new Error('Missing archive selection')
  return ask(db, prompt, { area: 'archive', view: binding.sessionId ? 'sessions' : 'books', binding, restore: true })
}

async function isolated(test: (tx: Db) => Promise<void>) {
  const discard = new Error('discard archive and progress fixtures')
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL search_path TO pg_temp, pg_catalog`
    await tx.$executeRaw`CREATE TEMP TABLE agent_personalizations(user_id text, tool_rules jsonb) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE novels(id text,author_id text,title text,display_title text,status text,
      created_at timestamp(3) DEFAULT '2026-01-01',updated_at timestamp(3) DEFAULT '2026-12-01',
      published_at timestamp(3) DEFAULT '2026-01-01',visibility text DEFAULT 'private') ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_sessions(id text,user_id text,novel_id text,title text,status text,
      spawned_from_run_id text,created_at timestamp(3) DEFAULT '2026-01-01',updated_at timestamp(3) DEFAULT '2026-12-01') ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_runs(id text,user_id text,novel_id text,session_id text,status text,
      created_at timestamp(3) DEFAULT '2026-01-01',updated_at timestamp(3) DEFAULT '2026-12-01') ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_child_execution_grants(child_run_id text,kind text) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE chapters(id text,author_id text,novel_id text,volume_id text,order_index int,title text,
      word_count int,created_at timestamp(3),updated_at timestamp(3),archived_at timestamp(3)) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE volumes(id text,novel_id text,archived_at timestamp(3)) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_artifacts(run_id text, artifact_type text,metadata jsonb,content text) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_queued_requests(user_id text,session_id text,status text,
      priority int,sequence int,updated_at timestamp(3)) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO novels(id,author_id,title,display_title,status) VALUES ('b','a','夜航',null,'draft'),
      ('c','a','白昼',null,'draft'),('f','a','原书名','旧船','archived'),('g','a','旧船',null,'archived'),
      ('enemy','o','旧船',null,'archived'), ('outsider','o','别人的书',null,'draft')`
    await tx.$executeRaw`INSERT INTO agent_sessions(id,user_id,novel_id,title,status,spawned_from_run_id) VALUES
      ('s','a','b','起点','active',null),('t','a','c','停笔','active',null),('wait','a','b','排队任务','active',null),
      ('p','a','b','归程','archived',null),('q','a','c','归程','archived',null),('child','a','b','子任务','archived','r'),
      ('bad','o','outsider','旁人的任务','archived',null),('mix','a','enemy','跨作者错误关联','archived',null)`
    await tx.$executeRaw`INSERT INTO agent_runs(id,user_id,novel_id,session_id,status) VALUES
      ('r','a','b','s','completed'),('pause','a','c','t','paused'),('archived','a','b','p','failed')`
    await tx.$executeRaw`INSERT INTO agent_queued_requests VALUES ('a','wait','held',0,1,'2026-12-01')`
    await tx.$executeRaw`INSERT INTO volumes VALUES ('v','b',null),('w','c',null),('closed','b','2026-01-02')`
    await tx.$executeRaw`INSERT INTO chapters VALUES
      ('first','a','b','v',1,'旧章节',9000,'2026-01-01','2026-12-27 16:15',null),
      ('second','a','b','v',2,'当天新章',350,'2026-12-27 16:00','2026-12-27 16:00',null),
      ('third','a','b','v',3,'待补纲',140,'2026-12-27 15:59','2026-12-27 15:59',null),
      ('idle','a','c','w',1,'老街',88,'2026-04-01','2026-05-01',null),
      ('gone','a','b','v',4,'已隐藏',88888,'2026-12-27 17:00','2026-12-27 17:00','2026-12-28'),
      ('bad','o','b','v',5,'不匹配',77777,'2026-12-27 17:00','2026-12-27 17:00',null),
      ('closed','a','b','closed',6,'归档卷',66666,'2026-12-27 17:00','2026-12-27 17:00',null)`
    await tx.$executeRaw`INSERT INTO agent_artifacts VALUES
      ('r','chapterPlan','{"savedAsPlan":true,"planKind":"detail","target":{"kind":"chapter","chapterId":"first"}}','细纲一'),
      ('r','chapterPlan','{"savedAsPlan":true,"planKind":"detail","target":{"kind":"future","targetOrderIndex":2}}','细纲二'),
      ('r','chapterPlan','{"savedAsPlan":true,"planKind":"outline","target":{"kind":"future","targetOrderIndex":3}}','大纲')`
    await test(tx)
    throw discard
  }, { timeout: 20000 }).catch(error => { if (error !== discard) throw error })
}

it('restores one pinned draft without changing publication, other authors or a similarly titled book', () =>
  isolated(async db => {
    const listing = await ask(db, '我的归档有哪些？', { area: 'archive', view: 'all' })
    expect(listing.text).toContain('4 条')
    expect(listing.text).not.toMatch(/旁人的任务|跨作者|子任务|原书名/)
    const pick = await ask(db, '请恢复归档作品《旧船》', { area: 'archive', view: 'books', book: '旧船' })
    expect(pick.changed).toBeUndefined()
    expect(pick.state?.bindings).toHaveLength(2)
    const selected = await restore(db, '选第二个', pick.state, 2)
    expect(selected.changed).toBe('book')
    expect(selected.links?.[0].novelId).toBe('g')
    const rows = await db.$queryRaw<object[]>`SELECT id,status,visibility,published_at IS NULL AS cleared FROM novels
      WHERE id IN ('enemy','f','g') ORDER BY id`
    expect(rows).toEqual([
      { id: 'enemy', status: 'archived', visibility: 'private', cleared: false },
      { id: 'f', status: 'archived', visibility: 'private', cleared: false },
      { id: 'g', status: 'draft', visibility: 'private', cleared: true },
    ])
    expect((await restore(db, '选第二个', pick.state, 2)).changed).toBeUndefined()
  }))

it('rechecks a typed archive selection, leaves old execution untouched and enforces personalized rules', () =>
  isolated(async db => {
    const pick = await ask(db, '恢复已归档的任务「归程」', { area: 'archive', view: 'sessions', title: '归程' })
    expect(pick.state?.bindings).toHaveLength(2)
    await db.$executeRaw`UPDATE agent_sessions SET updated_at='2026-12-22' WHERE id='q'`
    expect((await restore(db, '第二个', pick.state, 2)).changed).toBeUndefined()
    const one = await restore(db, '恢复《夜航》里的归档会话「归程」', pick.state, 1)
    expect(one).toMatchObject({ changed: 'session', links: [{ sessionId: 'p', novelId: 'b' }] })
    expect(await db.$queryRaw`SELECT status FROM agent_runs WHERE id='archived'`).toEqual([{ status: 'failed' }])
    await db.$executeRaw`INSERT INTO agent_personalizations VALUES ('a','[{"toolName":"task_context_list","permission":"deny"}]')`
    const denied = await restore(db, '恢复《白昼》里的归档会话「归程」', pick.state, 2)
    expect(denied.text).toContain('权限')
    expect(await db.$queryRaw`SELECT status FROM agent_sessions WHERE id='q'`).toEqual([{ status: 'archived' }])
  }))

it('counts new words on Beijing dates, not entire revised chapters, and filters archived records, plans and tasks', () =>
  isolated(async db => {
    const words = await ask(db, '今天我写了多少字？', { area: 'progress', view: 'words', period: '今天' })
    expect(words.text).toContain('350 字')
    expect(words.text).toContain('1 章旧稿')
    expect(words.text).not.toMatch(/9350|77777|88888|66666/)
    expect(words.links?.map(link => link.chapterId)).toEqual(['first', 'second'])
    expect((await ask(db, '那昨天呢？', { area: 'progress', view: 'words', period: '昨天' })).text).toContain('140 字')
    expect((await ask(db, '本周写了哪些章节？', { area: 'progress', view: 'chapters', period: '本周' })).links).toHaveLength(2)
    const outlines = await ask(db, '《夜航》哪些章节缺细纲？', { area: 'progress', view: 'missing', book: '夜航' })
    expect(outlines.links).toHaveLength(1)
    expect(outlines.links?.[0].chapterId).toBe('third')
    const recent = await ask(db, '最近的创作进度', { area: 'progress', view: 'recent' })
    expect(recent.links?.[0]).toMatchObject({ novelId: 'b', chapterId: 'first' })
    expect(recent.text).toContain('9490 字')
    expect((await ask(db, '哪些书超过30天没更新？', { area: 'progress', view: 'stale', days: 30 })).links?.map(x => x.novelId)).toEqual(['c'])
    const waiting = await ask(db, '查一下我未完成的任务', { area: 'progress', view: 'unfinished' })
    expect(waiting.links?.map(link => link.sessionId)).toEqual(['t','wait'])
    expect(waiting.text).not.toContain('归程')
  }))
