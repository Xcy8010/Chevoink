import type { Prisma } from '@prisma/client'
import { expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { readAccountInsights } from '../../api/lib/ink-assistant/account-insights.js'

async function isolated(test: (tx: Prisma.TransactionClient) => Promise<void>) {
  const discard = new Error('discard relative usage fixtures')
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL search_path TO pg_temp, pg_catalog`
    await tx.$executeRaw`CREATE TEMP TABLE credit_ledger_entries (id text, user_id text, kind text, source_type text,
      idempotency_key text, reference_id text, delta_milli integer, metadata jsonb, created_at timestamp) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE credit_refund_intents (original_entry_id text) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ai_usage_logs (id text, user_id text, novel_id text, agent_run_id text,
      target_type text, target_id text, billing_status text, created_at timestamp DEFAULT now()) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_operations (id text, origin_run_id text, status text) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE web_tool_calls (id text, run_id text, status text) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_child_execution_grants (child_run_id text, kind text) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_runs (id text, user_id text, novel_id text, session_id text,
      task_root_id text, created_at timestamp DEFAULT '2026-12-26') ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE novels (id text, author_id text, title text, status text) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE agent_sessions (id text, user_id text, novel_id text, title text,
      status text, spawned_from_run_id text) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE membership_windows (id text, user_id text, cycle_started_at timestamp,
      started_at timestamp, ends_at timestamp, closed_at timestamp, allowance_milli int, used_milli int) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO novels VALUES ('one','a','夜航','draft'),('two','a','白昼','draft'),('bad','b','旁人作品','draft')`
    await tx.$executeRaw`INSERT INTO agent_sessions VALUES ('s','a','one','起点','active',null),('t','a','two','起点','active',null)`
    await tx.$executeRaw`INSERT INTO agent_runs(id,user_id,novel_id,session_id,task_root_id) VALUES
      ('r1','a','one','s','first-root'),('r2','a','two','t','second-root'),('foreign','b','bad','t','bad')`
    await tx.$executeRaw`INSERT INTO agent_operations VALUES ('operation-id','r1','succeeded')`
    await tx.$executeRaw`INSERT INTO web_tool_calls VALUES ('web1','r2','completed'),('web-held','r2','dispatched')`
    await tx.$executeRaw`INSERT INTO ai_usage_logs (id,user_id,novel_id,agent_run_id,target_type,target_id,billing_status) VALUES
      ('regular','a','one','r1','agentRun','r1','settled'),
      ('first-attempt','a','two','r2','imageCharge','image-key','provider_rejected'),
      ('second-attempt','a','two','r2','imageCharge','image-key','observed'),
      ('duplicate-receipt','a','two','r2','imageCharge','image-key','observed')`
    await tx.$executeRaw`INSERT INTO credit_ledger_entries VALUES
      ('old','a','usage','model_tokens','usage:regular','r1',-15000,null,'2026-12-27 15:59:59'),
      ('live','a','usage','model_tokens','operation:operation-id','operation-id',-15000,null,'2026-12-27 16:00:00'),
      ('image','a','usage','image_generation','image-key','op',-5000,null,'2026-12-27 16:01:00'),
      ('web','a','usage','web_search','web-key','r2',-5000,'{"webToolCallId":"web1"}','2026-12-27 16:02:00'),
      ('uncertain','a','usage','web_search','web-unknown','r2',-99000,'{"webToolCallId":"web-held"}','2026-12-27 16:02:00'),
      ('undo','a','usage','model_tokens','usage:undo','r2',-99000,null,'2026-12-27 16:03:00'),
      ('rev','a','refund','model_tokens','refund:usage:undo','r2',99000,null,'2026-12-27 16:03:01'),
      ('dispute','a','usage','model_tokens','usage:dispute','r2',-99000,null,'2026-12-27 16:04:00'),
      ('other','b','usage','model_tokens','usage:other','foreign',-99000,null,'2026-12-27 16:04:00'),
      ('chat','a','usage','private_chat','unrelated','r2',-99000,null,'2026-12-27 16:04:00'),
      ('after','a','usage','model_tokens','usage:future','r2',-99000,null,'2026-12-27 16:06:00')`
    await tx.$executeRaw`INSERT INTO credit_refund_intents VALUES ('dispute')`
    await tx.$executeRaw`INSERT INTO membership_windows VALUES
      ('w','a','2026-12-22','2026-12-22','2026-12-29',null,2000000,1400000),
      ('w2','b','2026-12-21','2026-12-21','2026-12-25',null,1234567,0)`
    await test(tx)
    throw discard
  }, { timeout: 20000 }).catch(error => { if (error !== discard) throw error })
}

const at = Date.parse('2026-12-27T16:05:00Z')

it('uses one settled charge per source and attributes both ordinary and durable writing tasks, without leaking the figures', () =>
  isolated(async tx => {
    const result = await readAccountInsights(tx, 'a', ['usage', 'periods'], 1, at, undefined, { usageRanges: ['近7天'], usageBy: ['book', 'task'] })
    expect(result.创作区用量历史).toMatchObject({ 分组: [
      { 分类: '按作品', 本页: [{ 作品: '夜航', 消耗占比: '约75%' }, { 作品: '白昼', 消耗占比: '约25%' }] },
      { 分类: '按任务', 本页: [{ 任务会话: '起点', 作品: '夜航', 消耗占比: '约75%' }, { 任务会话: '起点', 作品: '白昼', 消耗占比: '约25%' }] },
    ] })
    expect(result.套餐用量历史).toMatchObject({ 本页: [{ 剩余: '30%' }] })
    expect(JSON.stringify(result)).not.toMatch(/15000|5000|99000|2000000|1400000|1234567|旁人|operation-id|root|image-key|web-key|token|credits/i)
    await tx.$executeRaw`UPDATE agent_sessions SET status='archived' WHERE id='s'`
    const hidden = await readAccountInsights(tx, 'a', ['usage'], 1, at, undefined, { usageRanges: ['近7天'], usageBy: ['task'] })
    expect(hidden.创作区用量历史).toMatchObject({ 本页: [{ 作品: '未关联可见任务', 消耗占比: '约75%' }, { 作品: '白昼' }] })
  }))

it('compares only the chosen Beijing days on opposite sides of midnight', () =>
  isolated(async tx => {
    const result = await readAccountInsights(tx, 'a', ['usage'], 1, at, undefined, { usageRanges: ['今天', '昨天'] })
    expect(result.创作区用量历史).toMatchObject({ 区间: [
      { 范围: '今天', 消耗趋势: '上升', 对比区间: '昨天', 本页: [{ 日期: '2026-12-28' }] },
      { 范围: '昨天', 本页: [{ 日期: '2026-12-27' }] },
    ] })
  }))
