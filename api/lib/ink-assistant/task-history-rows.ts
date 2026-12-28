import { Prisma } from '@prisma/client'
import type { LibraryQuery } from './catalog-query.js'
import type { TaskHistoryView } from './task-history-query.js'

export const pageSize = 5
export const keywordBatch = 48
export type HistoryRow = {
  id: string; thread: string; novel: string; book: string; title: string; slot: number; at: Date
  kind: 'user' | 'assistant' | 'attachment' | 'tool' | 'failure' | 'permission' | 'todo'
  data: Record<string, unknown>; position: number; total: number
}

const sql = Prisma.sql
const filters: Partial<Record<TaskHistoryView, Prisma.Sql>> = {
  instructions: sql`kind = 'user'`,
  attachments: sql`kind = 'attachment'`,
  tools: sql`kind = 'tool'`,
  failures: sql`kind = 'failure' OR (kind = 'tool' AND data->>'status' IN ('failed','denied'))`,
  changes: sql`kind = 'tool' AND (data->'display'->>'kind' IN
    ('chapterDiff','planDiff','planRename','planDelete','changeSet')
    OR data->'display'->>'appliedBodyChange' = 'true'
    OR data->>'toolName' IN ('chapter_create','chapter_delete','chapter_merge','chapter_split','changeset_apply','changeset_rollback'))`,
  todos: sql`kind = 'todo' OR (kind = 'tool' AND data->'display'->>'kind' = 'todoList')`,
  pending: sql`kind = 'permission' OR (kind = 'tool' AND data->'display'->>'kind' = 'question'
    AND data->>'status' = 'running' AND data->'display'->>'answer' IS NULL
    AND NOT (data->'display' ? 'answers') AND COALESCE(data->'display'->>'unanswered','false') <> 'true'
    AND COALESCE(data->'display'->>'cancelled','false') <> 'true')`,
}

// This narrows candidates only. The caller rechecks the final projected text
// and computes separate public counts and positions for keyword searches.
function literal(keyword?: string) {
  if (!keyword) return Prisma.empty
  return sql`AND strpos(lower(concat_ws(E'\n', data->>'text', data->>'name', data->>'summary',
    data#>>'{display,question}',data#>>'{display,answer}',data#>>'{display,title}',
    data#>>'{display,chapterTitle}',data#>>'{display,before}',data#>>'{display,after}',
    data#>>'{display,markdown}',jsonb_path_query_array(data,'$.display.items[*].content')::text)),
    lower(${keyword})) > 0`
}

type Recheck = { ids: string[]; sessions: string[] }

// PostgreSQL pages the full visible history, including live author supplements.
// Numbering is oldest first, so new messages do not move an existing reference.
export function historyRows(db: Prisma.TransactionClient, owner: string, query: LibraryQuery, recheck?: Recheck) {
  const { view = 'messages', item } = query.taskHistory ?? {}
  const latest = view === 'todos'
  const allow = filters[view] ?? sql`kind <> 'todo'`
  const take = query.keyword ? keywordBatch : pageSize
  const ids = recheck?.ids
  const source = (id: Prisma.Sql) => ids ? sql`AND ${id} IN (${Prisma.join(ids)})` : Prisma.empty
  const result = recheck ? sql`SELECT *, 0 AS position, 0 AS total FROM entries` : sql`
    , eligible AS (
      SELECT *, ${latest ? sql`row_number() OVER (PARTITION BY thread, task ORDER BY at DESC, id DESC, slot DESC)` : sql`1`} AS recency
      FROM entries WHERE (${allow})
    ), numbered AS (
      SELECT *, (row_number() OVER (ORDER BY at,id,slot,kind))::int AS position, (count(*) OVER ())::int AS total
      FROM eligible WHERE recency = 1 ${literal(query.keyword)}
    )
    SELECT * FROM numbered ${item && !query.keyword ? sql`WHERE position = ${item}`
      : sql`ORDER BY position ${item ? sql`ASC` : sql`DESC`} LIMIT ${take} OFFSET ${(query.page - 1) * take}`}`
  return db.$queryRaw<HistoryRow[]>(sql`
    WITH runs AS NOT MATERIALIZED (
      SELECT r.id AS run, r.session_id AS thread, r.novel_id AS novel, r.task_root_id AS task,
        s.title, n.title AS book, r.status::text AS state, r.error_message AS failure, r.updated_at
      FROM agent_runs r JOIN agent_sessions s ON s.id = r.session_id AND s.user_id = r.user_id AND s.novel_id = r.novel_id
        JOIN novels n ON n.id = r.novel_id AND n.author_id = r.user_id
      WHERE r.user_id = ${owner} AND s.status = 'active' AND s.spawned_from_run_id IS NULL AND n.status <> 'archived'
        AND NOT EXISTS (SELECT 1 FROM agent_child_execution_grants g WHERE g.child_run_id = r.id AND g.kind = 'inline')
        ${query.novelId ? sql`AND r.novel_id = ${query.novelId}` : Prisma.empty}
        ${query.session ? sql`AND r.session_id = ${query.session}` : Prisma.empty}
        ${query.titleIds?.length ? sql`AND r.novel_id IN (${Prisma.join(query.titleIds)})` : Prisma.empty}
        ${recheck ? sql`AND r.session_id IN (${Prisma.join(recheck.sessions)})` : Prisma.empty}
    ), entries AS (
      SELECT r.thread,r.novel,r.task,r.title,r.book,m.id,m.created_at AS at,p.ord::int AS slot,
        CASE part->>'type' WHEN 'attachment' THEN 'attachment' WHEN 'tool-call' THEN 'tool' ELSE m.role END AS kind,
        CASE part->>'type'
        WHEN 'attachment' THEN jsonb_build_object('name',part->'name','url',part->'url','kind',part->'kind','size',part->'size')
        WHEN 'tool-call' THEN jsonb_build_object('toolName',part->'toolName',
          'summary',CASE WHEN part->>'toolName' !~ '^(account_|credit_|billing_|user_|model_|profile_|read_file$)' THEN part->'summary' END,
          'status',CASE WHEN part->>'status' = 'running' AND r.state NOT IN ('running','awaiting_approval','queued')
            THEN 'stopped' ELSE part->>'status' END,
          'display',CASE WHEN part->>'toolName' ~ '^(account_|credit_|billing_|user_|model_|profile_|read_file$)' THEN NULL
            WHEN part->'display'->>'kind' IN ('question','todoList','plan','planDiff','chapterDiff',
            'chapterRef','planRename','planDelete','changeSet','qualityReport','memoryCard','readSources','viewedImage','sessionRename')
            OR (part->'display'->>'kind' = 'markdown' AND part->>'toolName' <> 'read_file') THEN part->'display' END)
        ELSE jsonb_build_object('text',part->'text') END AS data
      FROM runs r JOIN agent_messages m ON m.run_id = r.run AND m.session_id = r.thread
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.parts) = 'array' THEN m.parts ELSE '[]'::jsonb END)
          WITH ORDINALITY AS p(part,ord)
      WHERE m.role IN ('user','assistant') ${source(sql`m.id`)}
        AND NOT (m.role = 'user' AND EXISTS (SELECT 1 FROM agent_goal_executions e WHERE e.run_id = r.run AND e.trigger = 'goal_auto')
          AND m.id = (SELECT head.id FROM agent_messages head WHERE head.run_id = r.run AND head.id NOT LIKE 'live-%'
            ORDER BY head.created_at,head.id LIMIT 1))
        AND part->>'subagentCallId' IS NULL AND COALESCE(part->>'hidden','false') <> 'true'
        AND ((part->>'type' = 'text' AND jsonb_typeof(part->'text') = 'string' AND length(trim(part->>'text')) > 0
          AND (m.role = 'user' OR r.failure IS NULL OR part->>'text' NOT IN (r.failure,r.failure || '已保存的内容保留，本次工作尚未完成。')))
          OR (m.role = 'user' AND part->>'type' = 'attachment' AND part->>'kind' IN ('file','image'))
          OR (m.role = 'assistant' AND part->>'type' = 'tool-call' AND part->>'status' IN ('running','success','failed','denied')
            AND COALESCE(part->>'preparing','false') <> 'true' AND part->>'toolName' NOT IN ('task_respond','execution_context_read')))
      UNION ALL
      SELECT thread,novel,task,title,book,run,updated_at,0,'failure',jsonb_build_object('status',state,'text',failure)
      FROM runs WHERE state IN ('failed','paused','cancelled') ${source(sql`run`)}
      UNION ALL
      SELECT r.thread,r.novel,r.task,r.title,r.book,e.id,e.created_at,0,'permission',
        jsonb_build_object('toolName',e.payload->'toolName','expiresAt',e.payload->'expiresAt')
      FROM runs r JOIN agent_run_events e ON e.run_id = r.run
      WHERE r.state = 'awaiting_approval' AND e.type = 'permission.ask' ${source(sql`e.id`)}
        AND NOT EXISTS (SELECT 1 FROM agent_run_events a WHERE a.run_id = e.run_id AND a.type = 'permission.resolved'
          AND a.seq > e.seq AND a.payload->>'callId' = e.payload->>'callId')
      ${latest || recheck ? sql`UNION ALL
      SELECT r.thread,r.novel,r.task,r.title,r.book,a.id,a.updated_at,0,'todo',jsonb_build_object('text',a.content)
      FROM runs r JOIN agent_artifacts a ON a.run_id = r.run
      WHERE a.artifact_type = 'chapterPlan' AND a.metadata->>'todoList' = 'true' ${source(sql`a.id`)}` : Prisma.empty}
    ) ${result}
  `)
}
