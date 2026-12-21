import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma'
import { handleTestDatabaseUnavailable } from '../support/database-availability'
import { generateTextCompletion } from '../../api/lib/ai-service'
import { extractAuthorStyleProfile } from '../../api/lib/agent/craft-library'
import { changePublication } from '../../api/lib/agent/style-publication'
import { startStyleMerge, changeStyleLearning, getStyleLearningWorkspace, getLearnedStyleDigest, processStyleChunk, saveStyleSamples } from '../../api/lib/agent/style-learning'
import type { MergeSource, StyleRule } from '../../shared/contracts/style-learning'

vi.mock('../../api/lib/credits', () => ({ getModelTierRuntime:vi.fn(async()=>({tier:'custom',multiplierBps:0,
  provider:'test',modelName:'fixture',baseUrl:'https://fixture.invalid/v1',apiKey:'fixture-only',
  reasoningEffort:'high',reasoningEfforts:['high'],visionEnabled:false,contextWindowTokens:128000})) }))
vi.mock('../../api/lib/ai-service',()=>({generateTextCompletion:vi.fn()}))
const dbAvailable=await prisma.$queryRaw`SELECT 1`.then(()=>true).catch(handleTestDatabaseUnavailable)
describe.skipIf(!dbAvailable)('merge real style profiles without copying source material',()=>{
  const model={modelTier:'custom' as const,customModelId:'fixture',reasoningEffort:'high' as const}
  const content='原文保密样章，此内容不得复制。'.repeat(40)
  const upload={name:'原稿.txt',content,size:Buffer.byteLength(content)}
  const evidence='原文保密样章'
  const userId=randomUUID(), other=randomUUID(), novelId=randomUUID(), second=randomUUID()
  const first='全篇第一人称叙述。',third='用第三人称观察。',detail='用停顿表现犹豫。'
  let a:MergeSource,b:MergeSource,c:MergeSource,shared:MergeSource
  async function seed(name:string,rows:[StyleRule['dimension'],string][],user=userId,work=novelId):Promise<MergeSource>{
    const profile=await extractAuthorStyleProfile({userId:user,novelId:work,title:name,chapterIds:[],uploadedFile:upload})
    const job=await prisma.styleLearningJob.create({data:{profileId:profile.profileId,requestId:randomUUID(),status:'ready',
      chunks:[{name:upload.name,content}],rules:rows.map(([dimension,rule])=>({dimension,rule,evidence})),processed:1,
      selection:model,modelIdentity:{provider:'test',model:'fixture'}}})
    return {kind:'mine',id:job.id,revision:job.revision}
  }
  const start=(title:string,sources:MergeSource[])=>({title,sources,model,consent:true as const,requestId:randomUUID()})
  const get=async(profileId:string)=>(await getStyleLearningWorkspace(userId,novelId)).jobs.find(job=>job.profileId===profileId)!
  const raw=(profileId:string)=>prisma.styleLearningJob.findFirstOrThrow({where:{profileId}})
  beforeAll(async()=>{
    for(const [id,work] of [[userId,novelId],[other,second]]){
      await prisma.user.create({data:{id,nickname:id===userId?'测试一':'测试二',passwordHash:'not-a-login-hash'}})
      await prisma.novel.create({data:{id:work,authorId:id,title:'测试',summary:'',slug:randomUUID()}})
    }
    a=await seed('一',[['叙述视角',first],['对白',detail]])
    b=await seed('二',[['场景与格式','由远及近写景。'],['对白',detail]])
    c=await seed('三',[['叙述视角',third],['对白','对话时不打断别人。']],other,second)
    const pub=await changePublication(other,second,{action:'publish',jobId:c.id,revision:0,title:'青灯',consent:true})
    shared={kind:'public',id:pub!.id}
  })
  afterAll(async()=>{
    await prisma.novel.deleteMany({where:{authorId:{in:[userId,other]}}})
    await prisma.user.deleteMany({where:{id:{in:[userId,other]}}})
    await prisma.$disconnect()
  })
  it('resolves only the current author and revision, rejects forged sources and original quotes',async()=>{
    for(const sources of [[a,c],[{...a,revision:999},b],[a,a]]) {
      await expect(startStyleMerge(userId,novelId,start('禁止',sources))).rejects.toThrow()
    }
    const leaked=await seed('引文',[['对白','不要复述原文保密样章。']])
    await expect(startStyleMerge(userId,novelId,start('泄漏',[a,leaked]))).rejects.toMatchObject({code:'STYLE_PRIVATE_QUOTE'})
    expect(generateTextCompletion).not.toHaveBeenCalled()
  })
  it('serializes concurrent starts and deduplicates matching rules, retains current style, no repeat charge after completion',async()=>{
    await changePublication(userId,novelId,{action:'apply',id:shared.id})
    const input=start('兼容',[a,b])
    const [x,y]=await Promise.all([startStyleMerge(userId,novelId,input),startStyleMerge(userId,novelId,input)])
    expect(x).toEqual(y)
    await expect(startStyleMerge(userId,novelId,{...input,title:'其他'})).rejects.toThrow()
    const job=await raw(x.profileId)
    vi.mocked(generateTextCompletion).mockResolvedValue('[]')
    await Promise.all([processStyleChunk(job),processStyleChunk(job)])
    expect(generateTextCompletion).toHaveBeenCalledTimes(1)
    const [,prompt,options]=vi.mocked(generateTextCompletion).mock.calls[0]
    expect(prompt).not.toContain(evidence)
    expect(prompt).toContain(detail)
    expect(options).toMatchObject({userId,novelId,targetId:job.id+':0',singlePhysicalRequest:true,modelRuntime:{modelName:'fixture'}})
    const done=await get(x.profileId)
    expect(done).toMatchObject({status:'ready',enabled:false,merge:{questions:[]}})
    expect(done.rules).toHaveLength(3)
    expect(await getLearnedStyleDigest(userId,novelId)).toContain(third)
    expect(await startStyleMerge(userId,novelId,input)).toEqual(x)
    expect(generateTextCompletion).toHaveBeenCalledTimes(1)
    await changePublication(userId,novelId,{action:'remove',id:shared.id})
  })
  it('recovers the paid reply after interruption, permits pause, resume and discard without a ghost profile',async()=>{
    const {profileId}=await startStyleMerge(userId,novelId,start('重入',[a,b]))
    let job=await get(profileId)
    job=await changeStyleLearning(userId,novelId,job.id,{action:'pause',revision:job.revision})
    expect(job.status).toBe('paused')
    await changeStyleLearning(userId,novelId,job.id,{action:'resume',revision:job.revision})
    const saved=await prisma.styleLearningJob.update({where:{id:job.id},data:{status:'analyzing',response:'[]'}})
    expect(await raw(profileId)).toMatchObject({status:'analyzing',response:'[]'})
    await processStyleChunk(saved)
    expect((await get(profileId)).status).toBe('ready')
    const input=start('终止',[a,b])
    const other=await startStyleMerge(userId,novelId,input)
    const pending=await get(other.profileId)
    await changeStyleLearning(userId,novelId,pending.id,{action:'discard',revision:pending.revision})
    expect(await get(other.profileId)).toBeUndefined()
    await expect(startStyleMerge(userId,novelId,input)).rejects.toThrow()
  })
  it('shares the normalized name lock with new uploaded samples',async()=>{
    const result=await Promise.allSettled([startStyleMerge(userId,novelId,start('同名X',[a,b])),
      saveStyleSamples(userId,novelId,{title:'同名Ｘ',chapterIds:[],uploadedFile:upload,requestId:randomUUID(),consent:true})])
    expect(result.filter(r=>r.status==='fulfilled')).toHaveLength(1)
    if(result[0].status==='fulfilled'){
      const job=await get(result[0].value.profileId)
      await changeStyleLearning(userId,novelId,job.id,{action:'discard',revision:job.revision})
    }
  })
  it('requires complete choices, resolves without a second dispatch, prevents re-publication and respects withdrawal recursively',async()=>{
    const {profileId}=await startStyleMerge(userId,novelId,start('冲突',[a,shared]))
    vi.mocked(generateTextCompletion).mockClear().mockResolvedValue('[]')
    await processStyleChunk(await raw(profileId))
    const job=await get(profileId)
    expect(job.status).toBe('choosing')
    expect(job.merge?.questions).toHaveLength(1)
    expect(job.merge?.sources[1]).toMatchObject({name:'青灯',author:'测试二'})
    expect(JSON.stringify(await raw(profileId))).not.toContain(third)
    const revision=job.revision
    await expect(changeStyleLearning(userId,novelId,job.id,{action:'enable',revision})).rejects.toThrow()
    for(const answers of [[],[null],[5]]) await expect(changeStyleLearning(userId,novelId,job.id,{action:'finishMerge',revision,answers})).rejects.toThrow()
    const done=await changeStyleLearning(userId,novelId,job.id,{action:'finishMerge',revision,answers:[1]})
    expect(done.status).toBe('ready')
    expect(done.rules.map(r=>r.rule)).toEqual([detail,third,'对话时不打断别人。'])
    await expect(changeStyleLearning(userId,novelId,job.id,{action:'finishMerge',revision,answers:[0]})).rejects.toThrow()
    await expect(changePublication(userId,novelId,{action:'publish',jobId:job.id,revision:done.revision,title:'再发布',consent:true})).rejects.toThrow()
    const active=await changeStyleLearning(userId,novelId,job.id,{action:'enable',revision:done.revision})
    expect(await getLearnedStyleDigest(userId,novelId)).toContain(third)
    expect(await getLearnedStyleDigest(userId,novelId)).not.toContain(first)
    expect(generateTextCompletion).toHaveBeenCalledTimes(1)
    const mix={kind:'mine' as const,id:job.id,revision:active.revision}
    const nested=await startStyleMerge(userId,novelId,start('再整合',[mix,b]))
    await processStyleChunk(await raw(nested.profileId))
    expect((await get(nested.profileId)).status).toBe('ready')
    await changePublication(other,second,{action:'withdraw',id:shared.id})
    expect(await getLearnedStyleDigest(userId,novelId)).toBe('')
    for(const id of [profileId,nested.profileId]) expect(await get(id)).toMatchObject({enabled:false,rules:[],merge:{unavailable:true}})
    await expect(startStyleMerge(userId,novelId,start('撤回后',[mix,b]))).rejects.toThrow()
  })
})
