import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma'
import { handleTestDatabaseUnavailable } from '../support/database-availability'
import { extractAuthorStyleProfile, revokeCorpusSource } from '../../api/lib/agent/craft-library'
import { changePersonalStyle, readPersonalRules } from '../../api/lib/agent/personal-styles'
import { changeStyleLearning, getLearnedStyleDigest, getStyleLearningWorkspace, previewStyleSamples, processStyleChunk } from '../../api/lib/agent/style-learning'
import { getNovelSkillDetail, installWritingSkill, listNovelSkills, resolveRuntimeSkillContext, updateNovelSkill } from '../../api/lib/agent/skills/service'
import { writingDraft } from '../../shared/writing-skill'

const available = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
describe.skipIf(!available)('Personal library and per-book selections', () => {
  const author = randomUUID(), stranger = randomUUID()
  const book = async (userId = author) => (await prisma.novel.create({ data: {
    title: '测试作品', authorId: userId, slug: randomUUID(), summary: '',
  }})).id
  const content = '白鹤从石桥下飞过。\n小舟到了岸。\n'.repeat(50)
  const readyResponse = async (novelId: string, name: string, pauseRequested = false, empty = false) => {
    const profile = await extractAuthorStyleProfile({ userId: author, novelId, title: name, chapterIds: [],
      uploadedParts: [{ name:'未公开的稿件.txt', content }] })
    const job = await prisma.styleLearningJob.create({ data: {
      profileId: profile.profileId, status: 'analyzing', pauseRequested, requestId: randomUUID(), processed: 0,
      chunks: [{ name: '未公开的稿件.txt', content }], selection: { modelTier: 'custom' }, modelIdentity: {},
      response: JSON.stringify({ rules: empty ? [] : [{ dimension: '对白', rule: name + '用短句推进场景。', evidence: '白鹤从石桥下飞过。' }] }),
    }})
    return { profile, job }
  }
  beforeAll(async () => {
    for (const id of [author,stranger]) await prisma.user.create({ data: { id, nickname:'本地测试', passwordHash:'not-a-login' } })
  })
  afterAll(async () => {
    await prisma.agentSkillDefinition.deleteMany({where:{ownerUserId:author}})
    await prisma.agentSkillInstallation.deleteMany({where:{userId:{in:[author,stranger]}}})
    await prisma.novel.deleteMany({where:{authorId:{in:[author,stranger]}}})
    await prisma.user.deleteMany({where:{id:{in:[author,stranger]}}})
    await prisma.$disconnect()
  })
  it('keeps a custom skill on the shelf and independently routes it for each book', async () => {
    const a = await book(), b = await book(), c = await book(stranger)
    const skills = await installWritingSkill(author, a, writingDraft('视角审查', '逐句核对角色知情范围，找出视角越界处。'), 'SKILL.md')
    const id = skills.items.find(item => item.name === '视角审查')!.id
    const active = async (novel: string) => (await resolveRuntimeSkillContext(author, novel)).catalog.some(s => s.id === id)
    expect((await listNovelSkills(author, b)).items.find(s => s.id === id)?.enabled).toBe(false)
    expect(await active(a)).toBe(true)
    expect(await active(b)).toBe(false)
    expect((await listNovelSkills(stranger, c)).items.some(item => item.id === id)).toBe(false)
    await updateNovelSkill(author, b, id, { enabled: true })
    await updateNovelSkill(author, a, id, { enabled: false })
    expect(await active(b)).toBe(true)
    expect(await active(a)).toBe(false)
  })
  it('limits a recipient to the installed version across list, detail and updates',async()=>{
    const a = await book(), b = await book(stranger)
    const skills = await installWritingSkill(author,a,writingDraft('邀请范围','逐句核对角色知情范围，找出视角越界处。'),'SKILL.md')
    const item = skills.items.find(s=>s.name==='邀请范围')!
    const skillId = item.id
    const ownerInstall = await prisma.agentSkillInstallation.findFirstOrThrow({where:{skillId,userId:author}})
    await prisma.agentSkillInstallation.create({data:{skillId,scope:ownerInstall.scope,scopeId:b,userId:stranger,lockedVersion:item.activeVersion,enabled:true}})
    await prisma.agentSkillVersion.create({data:{skillId,version:'9.8.7',instructions:{draft:'private'},manifest:{},contentHash:'a'.repeat(64),status:'draft'}})
    const shared=(await listNovelSkills(stranger,b)).items.find(s=>s.id===skillId)!
    expect(shared.versions.map(v=>v.version)).toEqual([item.activeVersion])
    await expect(getNovelSkillDetail(stranger,b,skillId,'9.8.7')).rejects.toMatchObject({status:404})
    await expect(updateNovelSkill(stranger,b,skillId,{lockedVersion:null})).rejects.toMatchObject({status:403})
    await updateNovelSkill(stranger,b,skillId,{enabled:false})
    expect((await getNovelSkillDetail(stranger,b,skillId)).item.enabled).toBe(false)
  })
  it('uses one completed result, preserves a manual stop on replay and respects pause, empty rules and disabled settings', async () => {
    const a = await book()
    const empty = await readyResponse(a, '无规则', false, true)
    await processStyleChunk(empty.job)
    const paused = await readyResponse(a, '分段', true)
    await processStyleChunk(paused.job)
    const saved = await getStyleLearningWorkspace(author, a)
    expect(saved.jobs.every(j => !j.enabled)).toBe(true)
    const job = saved.jobs.find(j => j.id === paused.job.id)!
    expect(job).toMatchObject({status:'paused', processed:1})
    const used = await changeStyleLearning(author,a,job.id,{action:'resume',revision:job.revision})
    expect(used).toMatchObject({enabled:true,status:'ready'})
    await changeStyleLearning(author,a,job.id,{action:'disable',revision:used.revision})
    await processStyleChunk(paused.job)
    expect(await getLearnedStyleDigest(author,a)).toBe('')
    const last = await readyResponse(a,'关闭期间完成')
    await prisma.agentDataControl.create({data:{userId:author,novelId:a,privateStyleEnabled:false}})
    await processStyleChunk(last.job)
    expect((await getStyleLearningWorkspace(author,a)).jobs.find(j => j.id === last.job.id)).toMatchObject({enabled:false,status:'ready'})
  })
  it('keeps a usable version after an empty relearn, ignores source toggles and never follows unapproved edits', async () => {
    const a = await book(), b = await book()
    const first = await readyResponse(a, '海岸')
    await processStyleChunk(first.job)
    const learned = (await getStyleLearningWorkspace(author, a)).jobs[0]
    await prisma.styleLearningJob.create({ data: {
      profileId: first.profile.profileId, status: 'ready', requestId: randomUUID(),
      selection: {}, modelIdentity: {}, chunks: [], rules: [],
    }})
    const input = { action:'apply' as const, jobId:learned.id, revision:learned.revision }
    expect((await getStyleLearningWorkspace(author,b)).otherStyles?.[0].result?.jobId).toBe(learned.id)
    await changePersonalStyle(author, b, input)
    const off = await changeStyleLearning(author,a,learned.id,{action:'disable',revision:learned.revision})
    expect(await getLearnedStyleDigest(author,b)).toContain('海岸用短句')
    const edit = await changeStyleLearning(author,a,learned.id,{action:'enable',revision:off.revision,
      rules:[{...learned.rules[0],rule:'对白里保留原文「白鹤从石桥下飞过」。'}]})
    expect(await getLearnedStyleDigest(author,b)).toBe('')
    expect((await getStyleLearningWorkspace(author,b)).otherStyles?.[0].enabled).toBe(false)
    await expect(readPersonalRules(author,b,learned.id)).rejects.toMatchObject({code:'STYLE_PRIVATE_QUOTE'})
    await expect(changePersonalStyle(author,b,{...input,revision:edit.revision})).rejects.toMatchObject({code:'STYLE_PRIVATE_QUOTE'})
  })
  it('keeps the target selection intact if the source is being edited', async () => {
    const a = await book(), b = await book()
    const first = await readyResponse(a, '清秋')
    const second = await readyResponse(b, '白露')
    await processStyleChunk(first.job)
    await processStyleChunk(second.job)
    const learned = (await getStyleLearningWorkspace(author, a)).jobs[0]
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM style_learning_jobs WHERE id = ${learned.id} FOR UPDATE`
      await expect(changePersonalStyle(author,b,{action:'apply',jobId:learned.id,revision:learned.revision}))
        .rejects.toMatchObject({code:'STYLE_REFERENCE_CHANGED'})
    })
    expect(await getLearnedStyleDigest(author,b)).toContain('白露用短句')
  })
  it('only references the chosen rules in a second book and never imports the original or enables another account', async () => {
    const a = await book(), b = await book(), c = await book(stranger)
    const first = await readyResponse(a, '近岸')
    const second = await readyResponse(a, '灯火')
    await Promise.all([processStyleChunk(first.job), processStyleChunk(second.job)])
    const original = await getStyleLearningWorkspace(author,a)
    const active = original.jobs.filter(j=>j.enabled)
    expect(active).toHaveLength(1)
    const other = await getStyleLearningWorkspace(author,b)
    const item = other.otherStyles!.find(s=>s.id === first.profile.profileId)!
    expect(item.enabled).toBe(false)
    const detail = await readPersonalRules(author, b, item.result!.jobId)
    expect(detail.rules[0].rule).toContain('近岸')
    expect(JSON.stringify(detail)).not.toMatch(/白鹤|未公开的稿件|evidence|reports/)
    await expect(readPersonalRules(stranger,c,item.result!.jobId)).rejects.toMatchObject({status:409})
    expect(JSON.stringify(other)).not.toMatch(/白鹤|未公开的稿件|evidence|reports/)
    expect(await getLearnedStyleDigest(author,b)).toBe('')
    expect((await getStyleLearningWorkspace(stranger,c)).otherStyles).toEqual([])
    await expect(previewStyleSamples(author,b,item.id)).rejects.toMatchObject({status:404})
    const input = { action:'apply' as const, jobId:item.result!.jobId, revision:item.result!.revision }
    await expect(changePersonalStyle(stranger,c,input)).rejects.toMatchObject({status:409})
    await expect(changePersonalStyle(author,b,{...input,revision:100})).rejects.toMatchObject({status:409})
    await changePersonalStyle(author,b,input)
    expect(await getLearnedStyleDigest(author,b)).toContain('近岸用短句')
    expect(await getLearnedStyleDigest(author,b)).not.toContain('白鹤')
    const next = await readyResponse(b, '小城')
    await processStyleChunk(next.job)
    expect((await getStyleLearningWorkspace(author,b)).jobs[0].enabled).toBe(false)
    expect((await getStyleLearningWorkspace(author,a)).jobs.filter(j=>j.enabled)).toEqual(active)
    await changePersonalStyle(author,b,{...input,action:'remove'})
    expect(await getLearnedStyleDigest(author,b)).toBe('')
    await changePersonalStyle(author,b,input)
    await revokeCorpusSource({actorUserId:author,novelId:a,sourceId:first.profile.sourceId,admin:false,reason:'测试撤回'})
    expect(await getLearnedStyleDigest(author,b)).toBe('')
    expect((await getStyleLearningWorkspace(author,b)).otherStyles?.some(s=>s.id===item.id)).toBe(false)
  })
})
