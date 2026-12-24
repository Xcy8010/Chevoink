import { matchStyleSources } from '../../api/lib/agent/style-agent.js'
import { getDurableToolAdapterNames } from '../../api/lib/agent/runtime-tool-step.js'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma'
import { handleTestDatabaseUnavailable } from '../support/database-availability'

// Real database state/locks; synthetic provider only. Never send test samples to a paid provider.
vi.mock('../../api/lib/credits', () => ({ getModelTierRuntime: vi.fn(async () => ({ tier: 'custom', multiplierBps: 0, provider: 'test', modelName: 'fixture', baseUrl: 'https://fixture.invalid/v1', apiKey: 'test-only', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: 128000 })) }))
vi.mock('../../api/lib/ai-service', () => ({ generateTextCompletion: vi.fn() }))
import { changePublication, browseStyles, readPublishedRules } from '../../api/lib/agent/style-publication'
import { generateTextCompletion } from '../../api/lib/ai-service'
import { extractAuthorStyleProfile, revokeCorpusSource } from '../../api/lib/agent/craft-library'
import { saveStyleSamples, changeStyleLearning, getLearnedStyleDigest, getStyleLearningWorkspace, previewStyleSamples, processStyleChunk, startStyleLearning } from '../../api/lib/agent/style-learning'

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
describe.skipIf(!dbAvailable)('Style learning ownership, durable progress and approval (real DB)', () => {
  let userId = '', novelId = '', otherNovelId = '', profileId = '', sourceId = ''
  const content = '甲：走。\n乙：等等。\n'.repeat(700)
  const model = { modelTier: 'custom' as const, customModelId: 'fixture', reasoningEffort: 'high' as const }
  beforeAll(async () => {
    const user = await prisma.user.create({ data: { nickname: 'Style学习测试', passwordHash: 'not-a-login-hash' } })
    userId = user.id
    for (const other of [false, true]) {
      const novel = await prisma.novel.create({ data: { authorId: userId, title: 'Style合成样章', slug: randomUUID(), summary: '' } })
      if (other) otherNovelId = novel.id; else novelId = novel.id
    }
    const profile = await extractAuthorStyleProfile({ userId, novelId, title: '剧本样章', chapterIds: [], uploadedFile: { name: 'sample.md', size: Buffer.byteLength(content), content } })
    profileId = profile.profileId; sourceId = profile.sourceId
  })
  afterAll(async () => {
    if (userId) {
      await prisma.chapter.deleteMany({ where: { authorId: userId } })
      await prisma.novel.deleteMany({ where: { authorId: userId } })
      await prisma.user.delete({ where: { id: userId } })
    }
    await prisma.$disconnect()
  })
  it('registers study and writing skill adapters and only binds approved filenames to distinct focuses', () => {
    expect(getDurableToolAdapterNames()).toEqual(expect.arrayContaining(['style_learn','skill_install_writing']))
    const files = [{name:'A.md',url:'/a.md'},{name:'B.txt',url:'/b.txt'}]
    const first = {file:'A.md',focus:'对白' as const}
    const second = {file:'B.txt',focus:'场景与格式' as const}
    expect(matchStyleSources(files,[second,first]).map(s=>[s.url,s.focus])).toEqual([['/b.txt','场景与格式'],['/a.md','对白']])
    expect(matchStyleSources(files,[first])).toHaveLength(1)
    expect(() => matchStyleSources(files,[first,first])).toThrow()
    expect(() => matchStyleSources(files,[{...first,file:'C.md'}])).toThrow()
    expect(() => matchStyleSources(files,[first,{...second,focus:'对白'}])).toThrow()
  })

  it('serializes manual and Agent defaults, normalizes custom names, and does not consume a number on replay', async () => {
    const title = '《Style合成样章》文笔'
    const uploadedFile = {name:'段落.txt',size:Buffer.byteLength(content),content}
    const input = {requestId:randomUUID(), title, chapterIds:[], uploadedFile, useDefaultName:true as const, consent:true as const}
    const [manual,agent] = await Promise.all([
      saveStyleSamples(userId,otherNovelId,input),
      extractAuthorStyleProfile({userId,novelId:otherNovelId,title:'',chapterIds:[],uploadedFile}),
    ])
    expect([manual.title,agent.title].sort()).toEqual([title,title+'1'])
    expect((await saveStyleSamples(userId,otherNovelId,input)).profileId).toBe(manual.profileId)
    await expect(saveStyleSamples(userId,otherNovelId,{ ...input, requestId:randomUUID(),useDefaultName:undefined,
      title:'  《style合成样章》文笔１ ' })).rejects.toMatchObject({code:'STYLE_NAME_TAKEN'})
    for (const suffix of ['2','3']) {
      expect((await saveStyleSamples(userId,otherNovelId,{...input,requestId:randomUUID()})).title).toBe(title+suffix)
    }
    expect(await prisma.styleProfile.count({where:{userId,novelId:otherNovelId,kind:'author',confirmed:true}})).toBe(1)
  })

  it('lists sources without raw text, previews exact full source only within owned novel', async () => {
    expect(JSON.stringify(await getStyleLearningWorkspace(userId, novelId))).not.toContain('甲：走')
    expect((await previewStyleSamples(userId, novelId, profileId)).files[0].content).toBe(content.trim())
    await expect(previewStyleSamples(userId, otherNovelId, profileId)).rejects.toMatchObject({ status: 404 })
    expect(await getLearnedStyleDigest(userId, novelId)).toBe('')
  })
  it('edits only the specified samples, refuses stale edits and reuses an identical completed request', async () => {
    const volume = await prisma.volume.create({ data: { novelId, title: '第一卷', orderIndex: 1 } })
    const chapter = await prisma.chapter.create({ data: { novelId, authorId: userId, volumeId: volume.id, orderInVolume: 1, orderIndex: 1, title: '作品章节', content } })
    const source = await extractAuthorStyleProfile({userId,novelId,chapterIds:[chapter.id],title:'独立文笔',
      uploadedParts:[{name:'第一章',content},{name:'第二章',content:'另一个故事。'.repeat(125)}]})
    const input = { requestId:randomUUID(), title:'独立文笔',chapterIds:[],consent:true as const,
      edit:{profileId:source.profileId,keep:[0,2],jobs:[]} }
    await expect(saveStyleSamples(userId,otherNovelId,input)).rejects.toMatchObject({status:409})
    await expect(saveStyleSamples(userId,novelId,{...input,edit:{...input.edit,keep:[0,99]}})).rejects.toMatchObject({status:409})
    const result = await saveStyleSamples(userId,novelId,input)
    expect((await saveStyleSamples(userId,novelId,input)).profileId).toBe(result.profileId)
    const sample = await previewStyleSamples(userId,novelId,result.profileId)
    expect(sample.files.map(f=>f.name)).toEqual(['作品章节','第二章'])
    expect(sample.files[1].content).toBe('另一个故事。'.repeat(125))
    expect((await prisma.chapter.findUniqueOrThrow({where:{id:chapter.id}})).content).toBe(content)
    await expect(saveStyleSamples(userId,novelId,{...input,requestId:randomUUID()})).rejects.toMatchObject({status:409})
    await expect(previewStyleSamples(userId,novelId,source.profileId)).rejects.toMatchObject({status:404})
    await revokeCorpusSource({actorUserId:userId,novelId,sourceId:result.sourceId,admin:false,reason:'测试清理'})
  })
  it('rejects too-short articles and wrong chapters before any recognition request', async () => {
    const uploadedFile = {name:'文章.txt',content:'甲'.repeat(300), size:900}
    const input = { title:'短篇', chapterIds:[] as string[], consent:true as const, model, uploadedFile }
    await expect(saveStyleSamples(userId,novelId,input)).rejects.toMatchObject({code:'STYLE_SAMPLE_TOO_SHORT'})
    await expect(saveStyleSamples(userId,novelId,{...input,chapterIds:['wrong']})).rejects.toMatchObject({status:404})
    expect(generateTextCompletion).not.toHaveBeenCalled()
  })
  it('duplicate submissions create one job; persists every segment before requesting the next', async () => {
    const input = { requestId: randomUUID(), profileId, model, consent: true as const }
    const [a, b] = await Promise.all([startStyleLearning(userId, novelId, input), startStyleLearning(userId, novelId, input)])
    expect(a.id).toBe(b.id)
    vi.mocked(generateTextCompletion).mockResolvedValue(JSON.stringify([{ dimension: '对白', rule: '使用短促的对白推进动作', line: 1 }]))
    let job = await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: a.id } })
    while (job.status === 'queued') { await processStyleChunk(job); job = await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: job.id } }) }
    expect(job.status).toBe('ready')
    expect(job.processed).toBe(a.total)
    expect(JSON.parse(vi.mocked(generateTextCompletion).mock.calls[0][1]).sample).toMatch(/^1\|甲：走。\n2\|乙：等等。/)
    expect(job.rules).toEqual([{ dimension: '对白', rule: '使用短促的对白推进动作', evidence: '甲：走。' }])
    expect(generateTextCompletion).toHaveBeenCalledTimes(a.total)
    expect(job.enabled).toBe(true)
    expect(await getLearnedStyleDigest(userId, novelId)).toContain('使用短促的对白推进动作')
    const workspace = await getStyleLearningWorkspace(userId, novelId)
    const enabled = await changeStyleLearning(userId, novelId, job.id, { revision: job.revision, action: 'enable', rules: workspace.jobs[0].rules })
    expect(enabled.enabled).toBe(true)
    expect(await getLearnedStyleDigest(userId, novelId)).toContain('使用短促的对白推进动作')
    expect(await getLearnedStyleDigest(userId, otherNovelId)).toBe('')
    await expect(changeStyleLearning(userId, novelId, job.id, { revision: job.revision, action: 'disable' })).rejects.toMatchObject({ status: 409 })
    await changeStyleLearning(userId, novelId, job.id, { revision: enabled.revision, action: 'disable' })
    expect(await getLearnedStyleDigest(userId, novelId)).toBe('')
  })
  it('publishes an explicit rules-only snapshot, checks both accounts and revokes applied references', async () => {
    const user = await prisma.user.create({ data: { nickname: '阅读者测试', passwordHash: 'not-a-login-hash' } })
    try {
      const reader = await prisma.novel.create({ data: { authorId: user.id, title: '另一账号作品', slug: randomUUID(), summary: '' } })
      const [ready] = (await getStyleLearningWorkspace(userId,novelId)).jobs
      const action = { action: 'publish' as const, title: '对白简练', consent: true as const, jobId: ready.id, revision: ready.revision }
      await prisma.agentDataControl.upsert({where:{userId_novelId:{userId,novelId}},
        create:{userId,novelId,publicCorpusOptIn:true},update:{publicCorpusOptIn:true}})
      expect((await getStyleLearningWorkspace(userId,novelId)).published).toEqual([])
      await expect(changePublication(user.id,reader.id,action)).rejects.toMatchObject({status:409})
      await expect(changePublication(userId,novelId,{...action,title:'甲：走。乙：等等。甲：走。乙：等等。'})).rejects.toMatchObject({code:'STYLE_PRIVATE_QUOTE'})
      await expect(changePublication(userId,novelId,{...action,title:'甲：走。'})).rejects.toMatchObject({code:'STYLE_PRIVATE_QUOTE'})
      await expect(changePublication(userId,novelId,{...action,title:'带有“等等”的对白'})).rejects.toMatchObject({code:'STYLE_PRIVATE_QUOTE'})
      const shared = await changePublication(userId,novelId,action)
      expect(shared).toEqual({id:expect.any(String),title:'对白简练',author:'Style学习测试',rules:[{dimension:'对白',rule:'使用短促的对白推进动作'}]})
      const id = shared!.id
      expect((await browseStyles(user.id,reader.id)).items).toContainEqual(shared)
      const ownShared = { ...shared!, mine: { sourceId } }
      expect((await browseStyles(userId,novelId)).items).toContainEqual(ownShared)
      expect((await browseStyles(userId,otherNovelId)).items).toContainEqual(ownShared)
      expect(Array.from((await readPublishedRules(prisma,userId,[id])).keys())).toEqual([])
      expect(Array.from((await readPublishedRules(prisma,user.id,[id])).keys())).toEqual([id])
      await expect(previewStyleSamples(user.id,reader.id,profileId)).rejects.toMatchObject({status:404})
      await expect(changePublication(user.id,reader.id,{action:'withdraw',id})).rejects.toMatchObject({status:404})
      await expect(changePublication(user.id,novelId,{action:'apply',id})).rejects.toMatchObject({status:404})
      await expect(changePublication(userId,novelId,{action:'apply',id})).rejects.toMatchObject({status:404})
      await expect(changePublication(userId,otherNovelId,{action:'apply',id})).rejects.toMatchObject({status:404})
      await changePublication(user.id,reader.id,{action:'apply',id})
      const applied = await getStyleLearningWorkspace(user.id,reader.id)
      expect(applied).toMatchObject({samples:[],jobs:[],applied:shared})
      const local = await extractAuthorStyleProfile({userId:user.id, novelId:reader.id, title:'新学文笔', chapterIds:[],
        uploadedParts:[{ name:'对话', content:content.slice(0, 900) }]})
      const study = await startStyleLearning(user.id, reader.id, {requestId:randomUUID(),profileId:local.profileId,model,consent:true})
      await processStyleChunk(await prisma.styleLearningJob.findUniqueOrThrow({where:{id:study.id}}))
      expect(await getStyleLearningWorkspace(user.id, reader.id)).toMatchObject({
        jobs: [{ status:'ready', enabled:false }], applied:shared,
      })
      const digest = await getLearnedStyleDigest(user.id,reader.id)
      expect(digest).not.toContain('Style学习测试')
      expect(digest).toContain('使用短促的对白推进动作')
      expect(digest).not.toMatch(/剧本样章|甲：走|sample.md|evidence/)
      await changePublication(user.id,reader.id,{action:'remove',id})
      expect(await getLearnedStyleDigest(user.id,reader.id)).toBe('')
      await changePublication(user.id,reader.id,{action:'apply',id})
      await changePublication(userId,novelId,{action:'withdraw',id})
      expect(await getLearnedStyleDigest(user.id,reader.id)).toBe('')
      expect((await browseStyles(userId,novelId)).items.some(item=>item.id===id)).toBe(false)
      expect((await browseStyles(user.id,reader.id)).items.some(item=>item.id===id)).toBe(false)
      await expect(changePublication(user.id,reader.id,{action:'apply',id})).rejects.toMatchObject({status:404})
    } finally {
      await prisma.novel.deleteMany({where:{authorId:user.id}})
      await prisma.user.delete({where:{id:user.id}})
    }
  })
  it('continues at the next unfinished segment, fences late responses after discard and allows immediate editing', async () => {
    const sample = await extractAuthorStyleProfile({ userId, novelId, title:'分段测试', chapterIds:[],
      uploadedParts: [{ name:'首章', content }, { name:'尾章', content:'灯光如豆。'.repeat(200) }] })
    const input = { requestId: randomUUID(), profileId:sample.profileId, model, consent:true as const }
    const task = await startStyleLearning(userId, novelId, input)
    const job = () => prisma.styleLearningJob.findUniqueOrThrow({where:{id:task.id}})
    const complete = vi.mocked(generateTextCompletion)
    complete.mockClear()
    await processStyleChunk(await job())
    const saved = await job()
    expect(saved.processed).toBe(1)
    const paused = await changeStyleLearning(userId,novelId,task.id,{action:'pause',revision:saved.revision})
    await processStyleChunk(saved)
    expect(complete).toHaveBeenCalledTimes(1)
    await changeStyleLearning(userId,novelId,task.id,{action:'resume',revision:paused.revision})
    let late!: (v:string) => void
    let started!: () => void
    const call = new Promise<void>(resolve => { started = resolve })
    complete.mockImplementationOnce(() => new Promise<string>(resolve => { late = resolve; started() }))
    const pending = processStyleChunk(await job())
    await call
    expect(complete).toHaveBeenCalledTimes(2)
    expect((await job()).processed).toBe(1)
    const discarded = await changeStyleLearning(userId,novelId,task.id,{action:'discard', revision:(await job()).revision})
    expect(discarded).toMatchObject({status:'discarded',rules:[], reports:[],processed:0,total:0})
    const request = complete.mock.calls[1][2]
    expect(request.signal?.aborted).toBe(true)
    await expect(request.beforeProviderDispatch!('late')).rejects.toMatchObject({code:'STYLE_STOPPED'})
    late('{"rules":[]}')
    await pending
    expect(await job()).toMatchObject({status:'discarded',response:null,claimToken:null})
    expect((await getStyleLearningWorkspace(userId,novelId)).jobs.some(j=>j.id===task.id)).toBe(false)
    await expect(startStyleLearning(userId, novelId, input)).rejects.toMatchObject({status:409})
    expect((await previewStyleSamples(userId,novelId,input.profileId)).files).toHaveLength(2)
    const edited = await saveStyleSamples(userId,novelId,{title:'分段测试',chapterIds:[],consent:true,edit:{profileId:input.profileId,keep:[1],jobs:[]}})
    const restarted = await startStyleLearning(userId, novelId, {...input,requestId:randomUUID(),profileId:edited.profileId})
    expect(restarted).toMatchObject({status:'queued',processed:0,currentArticle:'尾章'})
    await changeStyleLearning(userId,novelId,restarted.id,{action:'discard',revision:restarted.revision})
    await revokeCorpusSource({actorUserId:userId,novelId,sourceId:edited.sourceId,admin:false,reason:'单元测试'})
  })
  it('provider errors preserve completed reports and never automatically retry', async () => {
    vi.mocked(generateTextCompletion).mockRejectedValue(new Error('fixture connection lost'))
    const created = await startStyleLearning(userId, novelId, { requestId: randomUUID(), profileId, model, consent: true })
    await processStyleChunk(await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: created.id } }))
    const failed = await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: created.id } })
    expect(failed.status).toBe('interrupted')
    const count = vi.mocked(generateTextCompletion).mock.calls.length
    await processStyleChunk(failed)
    expect(generateTextCompletion).toHaveBeenCalledTimes(count)
    await expect(changeStyleLearning(userId, novelId, failed.id, { revision: failed.revision, action: 'retry' })).rejects.toThrow()
  })
  it('import invalidation cannot be resumed, retried, enabled or bypassed with a new request ID', async () => {
    const job = await prisma.styleLearningJob.findFirstOrThrow({ where: { profileId } })
    const stale = await prisma.styleLearningJob.update({ where: { id: job.id }, data: { error: 'IMPORT_SOURCE_ARCHIVED', status: 'paused', enabled: false, revision: { increment: 1 } } })
    for (const action of ['resume', 'retry', 'enable'] as const) {
      await expect(changeStyleLearning(userId, novelId, job.id, { revision: stale.revision, action, consent: true })).rejects.toMatchObject({ status: 409, code: 'IMPORT_SCOPE_CHANGED' })
    }
    await expect(startStyleLearning(userId, novelId, { requestId: randomUUID(), profileId, model, consent: true })).rejects.toMatchObject({ code: 'IMPORT_SCOPE_CHANGED' })
    expect((await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: job.id } })).revision).toBe(stale.revision)
    expect(await getLearnedStyleDigest(userId, novelId)).toBe('')
    // Subsequent revocation exercises a newly selected sample, not the retained old profile.
    const profile = await extractAuthorStyleProfile({ userId, novelId, title: '重新选择样章', chapterIds: [], uploadedFile: { name: 'fresh.md', size: Buffer.byteLength(content), content } })
    profileId = profile.profileId; sourceId = profile.sourceId
  })
  it('revocation deletes source, learning records and fences a late paid response', async () => {
    let release!: (result: string) => void
    let started!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    vi.mocked(generateTextCompletion).mockImplementation(() => { started(); return new Promise(resolve => { release = resolve }) })
    const created = await startStyleLearning(userId, novelId, { requestId: randomUUID(), profileId, model, consent: true })
    const worker = processStyleChunk(await prisma.styleLearningJob.findUniqueOrThrow({ where: { id: created.id } }))
    await entered
    await revokeCorpusSource({ actorUserId: userId, novelId, sourceId, admin: false, reason: '测试撤回' })
    release(JSON.stringify({ rules: [{ dimension: '对白', rule: '不能写回', evidence: '甲：走。' }] }))
    await worker
    expect(await prisma.styleLearningJob.count({ where: { profileId } })).toBe(0)
    expect(await getLearnedStyleDigest(userId, novelId)).toBe('')
    const document = await prisma.corpusDocument.findFirstOrThrow({ where: { sourceId } })
    expect(document.metadata).toEqual({})
  })
})
