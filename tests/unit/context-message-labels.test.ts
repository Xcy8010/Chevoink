// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import type { AgentUIMessage } from '../../shared/contracts/agent-events'
import type { ContextRef } from '../../shared/contracts/context-refs'
import { withHumanAdmission } from '../../api/lib/agent/goal-activation-authority'
import { projectContextLabels } from '../../api/lib/agent/context-message-labels'
import { contextFragments, labeledMessage, localContextLabels } from '../../src/features/studio/context-display'
import { contextChip, prepareContext } from '../../src/features/studio/composer-context'

const resolve = vi.hoisted(() => vi.fn(async (_owner:string, refs:ContextRef[]) =>
  new Map(refs.filter(ref => ref.version !== 'revoked').map(ref => [ref, '可见' + ref.offset]))))
vi.mock('../../api/lib/agent/context-refs', () => ({ contextRefLabels: resolve }))
const request = (offset = 2) => ({
  mode: 'build' as const, sessionId: 'session', novelId: 'book', prompt: '😀原文',
  contextRefs: [{ kind: 'chapter' as const, id: 'secret-id', novelId: 'book', offset, version: 'private-version' }],
})
const raw = vi.fn()
const db = { $queryRaw: raw } as unknown as Prisma.TransactionClient
const record = (id: string, startRequest:unknown = withHumanAdmission(request())) => ({
  id, sessionId: 'session', role: 'user', runId: 'run',
  run: { id:'run', userId:'owner', sessionId:'session', novelId: 'book', startRequest, messages:[{id:'primary'}] },
})
const message = (id:string):AgentUIMessage => ({
  id, runId:'run', role:'user', createdAt:'2026-01-01', parts:[{type:'text',text:'😀原文'}],
  ...(id.startsWith('live-') ? { liveInput:true } : {}),
})
const live = (id:string, offset:number) => ({ id,userId:'owner',sessionId:'session',
  payload:{...request(offset),targetRunId:'run',deliveryRunId:'resumed'} })
afterEach(()=>{vi.clearAllMocks()})

it('shows a delivery failure only for its exact live row without resolving withdrawn names', async()=>{
  const messages=['live-a','live-b','live-c'].map(message)
  raw.mockResolvedValueOnce([
    {...live('a',0),status:'in_run_cancelled',error:'CONTEXT_REF_PRIVATE'},
    {...live('b',2),status:'in_run_cancelled',error:'CONTEXT_REF_CHANGED'},
    {...live('c',4),status:'in_run_cancelled',error:null},
  ])
  await projectContextLabels(db,'owner','session',messages.map(m=>record(m.id)),messages)
  expect(messages.map(m=>m.contextLabels?.[0]?.name)).toEqual([
    '补充未送达，引用无读取权限，请核对设置','补充未送达，引用已变更或不可用，请重新选择','可见4',
  ])
  expect(resolve.mock.calls[0][1].map(ref=>ref.offset)).toEqual([4])
  expect(JSON.stringify(messages)).not.toContain('secret-id')
})

it('projects one safe batch for the exact primary and each distinct live input across resumed pages', async()=>{
  const messages=['primary','live-a','live-b','later'].map(message)
  raw.mockResolvedValueOnce([live('b',4),live('a',0)])
  const rows=messages.map(m=>record(m.id))
  await projectContextLabels(db,'owner','session',rows,messages)
  expect(raw).toHaveBeenCalledOnce()
  expect(resolve).toHaveBeenCalledOnce()
  expect(messages.map(m=>m.contextLabels?.[0]?.offset)).toEqual([2,0,4,undefined])
  expect(messages[0].contextLabels).toEqual([{kind:'chapter',offset:2,name:'可见2'}])
  expect(JSON.stringify(messages)).not.toContain('secret-id')
  expect(JSON.stringify(messages)).not.toContain('private-version')
  expect(messages[0].parts).toEqual([{type:'text',text:'😀原文'}])
  raw.mockResolvedValueOnce([live('b',4),live('a',0)])
  const older=[message('live-b')]
  await projectContextLabels(db,'owner','session',rows.slice(2),older)
  expect(older[0].contextLabels).toEqual(messages[2].contextLabels)
})

it('omits legacy, foreign, copied, forged, revoked and non-text rows, even with injected labels', async()=>{
  const source=withHumanAdmission(request())
  const row=record('primary')
  const variants=[
    record('primary',request()),
    record('primary',{...source,contextRefs:request(0).contextRefs}),
    record('primary',withHumanAdmission(request(1))),
    record('primary',withHumanAdmission({...request(),sessionId:'fork-source'})),
    record('primary',withHumanAdmission({...request(),prompt:'其他'})),
    record('primary',withHumanAdmission({...request(),contextRefs:[{...request().contextRefs[0],version:'revoked'}]})),
    {...row,run:{...row.run,userId:'foreign'}}, {...row,runId:'copied'}, {...row,role:'system'},
  ]
  for(const variant of variants){
    const item=message('primary')
    item.contextLabels=[{kind:'web',name:'伪造',offset:0}]
    await projectContextLabels(db,'owner','session',[variant],[item])
    expect(item.contextLabels).toBeUndefined()
  }
  const assistant=message('primary')
  assistant.role='assistant'
  await projectContextLabels(db,'owner','session',[row],[assistant])
  expect(assistant.contextLabels).toBeUndefined()
  expect(raw).not.toHaveBeenCalled()
})

it('cannot borrow a live row from another owner, run, session, id, prompt or conflicting duplicate',async()=>{
  const item=message('live-a')
  const a=live('a',2)
  for(const bad of [[live('b',0)], [{...a,userId:'other'}],[{...a,sessionId:'other'}],
    [{...a,payload:{...a.payload,targetRunId:'another'}}],[{...a,payload:{...a.payload,prompt:'别的'}}],[a,live('a',0)]]){
    raw.mockResolvedValueOnce(bad)
    await projectContextLabels(db,'owner','session',[record('live-a')],[item])
    expect(item.contextLabels).toBeUndefined()
  }
  expect(resolve).not.toHaveBeenCalled()
})

it('keeps display names out of transport and handles emoji, adjacent atoms, redacted prefixes and literal HTML',()=>{
  const chip=contextChip({kind:'subagent',id:'internal',name:'@助手',version:'v'})
  const prepared=prepareContext({draft:'😀原文',references:[{...chip,offset:2}]},null)
  if('error' in prepared)throw Error(prepared.error)
  const labels=localContextLabels(prepared.refs)!
  expect(JSON.stringify(prepared.refs)).not.toContain('助手')
  expect(localContextLabels(structuredClone(prepared.refs))?.[0].name).toBe('子 Agent')
  const body=labeledMessage(document,prepared.prompt,[...labels,{kind:'chapter',offset:2,name:'<img src=x>'}])
  expect(body.textContent).toBe('😀@助手<img src=x>原文')
  expect(body.querySelector('img,button,a,[data-composer-reference]')).toBeNull()
  expect(contextFragments('😀原文',[{...labels[0],offset:1}])).toEqual(['😀原文'])
  expect(contextFragments('private-header😀原文',[{...labels[0],offset:16}],'公开😀原文')).toEqual(['公开😀',expect.objectContaining({name:'@助手'}),'原文'])
})

it('keeps the same local label through failed delivery and retry, then restores only safe categories from disk',async()=>{
  const {createInkOutbox}=await import('../../src/features/ink-assistant/thread/ink-outbox')
  const prepared=prepareContext({draft:'对话',references:[contextChip({kind:'chapter',name:'第一章',id:'chapter-id',novelId:'book',version:'v'})]},null)
  if('error' in prepared)throw Error(prepared.error)
  const command={epoch:1,id:'command-1',action:{kind:'chat' as const,text:'对话',contextRefs:prepared.refs}}
  const local=createInkOutbox('owner',1)
  const submission={command}
  expect(local.start(submission,false)).toBe(true)
  const read=()=>local.read().slots.get(command.id)?.turn.contextLabels
  expect(read()).toEqual([{kind:'chapter',name:'第一章',offset:0}])
  local.finish(submission,'uncertain')
  expect(local.start(submission,true)).toBe(true)
  expect(read()?.[0].name).toBe('第一章')
  expect(local.start(submission,true)).toBe(false)
  const persisted=JSON.stringify(command)
  expect(persisted).not.toContain('第一章')
  const restored=createInkOutbox('owner',1)
  restored.restore([{command:JSON.parse(persisted),at:'2026-12-01'}])
  expect(restored.read().slots.get(command.id)?.turn.contextLabels).toEqual([{kind:'chapter',name:'章节',offset:0}])
})

it('clears the provisional display label on an authoritative recheck, without duplicating the live row',async()=>{
  const {useAgentStore}=await import('../../src/features/studio/agent/agentStore')
  const original=useAgentStore.getState()
  const entry=message('live-1')
  try{
    useAgentStore.setState({loadedSessionId:'session',messages:[{...entry,contextLabels:[{kind:'style',name:'不再可用',offset:0}]}]})
    useAgentStore.getState().mergeLiveInputs('other',[entry])
    expect(useAgentStore.getState().messages[0].contextLabels).toBeDefined()
    useAgentStore.getState().mergeLiveInputs('session',[entry])
    expect(useAgentStore.getState().messages).toHaveLength(1)
    expect(useAgentStore.getState().messages[0].contextLabels).toBeUndefined()
  }finally{useAgentStore.setState(original,true)}
})
