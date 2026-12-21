import { beforeEach, describe, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({
  agentMessage: { findFirst: vi.fn() }, agentArtifact: { findFirst: vi.fn() },
  chapter: { findFirst: vi.fn(), count: vi.fn() },
}))
vi.mock('../../api/lib/prisma.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/prisma.js')>(), prisma: db,
}))
import { dialogueBody, localCreativeStep, namedChapterReview } from '../../api/lib/agent/local-creative-step.js'
import { dialogueScene, draftRhythm } from '../../api/lib/agent/draft-rhythm.js'
it('keeps scene beats in story order and never saves the structural labels',()=>{
  const [first,second,last] = dialogueScene(draftRhythm()).required
  const scene = {
    [last]:{问话:'谁去？',答话:'我。',动作:'她站起来。'},
    [first]:{问话:'借辆车。',答话:'不成。',动作:'他收起钥匙。'},
    [second]:{问话:'怎么了？',答话:'桥塌了。',动作:'她拿过一双雨靴。'},
  }
  const prose = dialogueBody(scene,4)
  expect(prose).toMatch(/^“借辆车。”[^]*桥塌了[^]*她站起来。$/u)
  expect(prose).not.toContain(first)
  expect(dialogueBody({...scene,[second]:null})).toBeUndefined()
  expect(dialogueBody({...scene,[second]:{...scene[second],动作:'],'}})).toBeUndefined()
  expect(dialogueBody({...scene,[last]:{...scene[first],动作:'她系好鞋带。'}})).toBeUndefined()
})
it('keeps the style hints out of the manuscript and checks speech separately from action',()=>{
  const turns = [
    {'问话（约3字）':'走吗？','答话（约3字）':'等一等。',动作:'她把门推开，回过头。'},
    {'问话（约3字）':'等谁？','答话（约3字）':'你。',动作:'他笑了。'},
  ]
  expect(dialogueBody(turns,3)).toBe('“走吗？”\n\n“等一等。”\n\n她把门推开，回过头。\n\n“等谁？”\n\n“你。”\n\n他笑了。')
  expect(dialogueBody(turns,2)).toBeUndefined()
  expect(dialogueBody([
    {问话:'店主',答话:'几时？',动作:'她站起来。'},
    {问话:'店主。',答话:'你说。',动作:'他停下。'},
    {问话:'店主！',答话:'不行。',动作:'她摇头。'},
  ])).toBeUndefined()
})
it('renders distinct spoken paragraphs and rejects missing or repeated turns', () => {
  const a={line:'“过江吗？”',beat:'她停住了。'}
  expect(dialogueBody([a,{line:'不。',beat:''}])).toBe('“过江吗？”\n\n她停住了。\n\n“不。”')
  expect(dialogueBody([a,{line:'他站在江边，望着月亮。',beat:''}])).toBeUndefined()
  const report = vi.fn()
  expect(dialogueBody([a,{line:'我们明天再过江。',beat:''}],5,report)).toBeUndefined()
  expect(report).toHaveBeenCalledWith(expect.stringContaining('第2句超过了5字'))
  expect(dialogueBody([a,a])).toBeUndefined()
  expect(dialogueBody([a,{line:'“风停了。”，”',beat:'，”'}])).toBeUndefined()
  expect(dialogueBody([a,{beat:'风起了。'}])).toBeUndefined()
  const exchange={问话:'去哪？"',答话:'渡口。',动作:'她站起来。'}
  expect(dialogueBody([exchange,{问话:'等谁？',答话:'你。',动作:'他没有动。'}]))
    .toBe('“去哪？”\n\n“渡口。”\n\n她站起来。\n\n“等谁？”\n\n“你。”\n\n他没有动。')
  expect(dialogueBody([{lines:['阿岚：走吧。','几点？','beat'],beat:'钟响了。'},{lines:['三点。','好。'],beat:''}]))
    .toBe('“走吧。”\n\n“几点？”\n\n钟响了。\n\n“三点。”\n\n“好。”')
})
const runtime = vi.hoisted(() => vi.fn())
vi.mock('../../api/lib/agent/skills/service.js', () => ({resolveRuntimeSkillContext:runtime}))

const step = (prompt: string, kind = 'denied') => localCreativeStep({prompt,userId:'u', novelId:'n',sessionId:'s',runId:'r'}, {kind})
describe('single creative action projection', () => {
  beforeEach(() => vi.resetAllMocks())
  it('only binds a unique enabled review skill and the requested chapter', async () => {
    const prompt = '请用「渡口对白」技能审查第一章。'
    expect(namedChapterReview(prompt+'再修改第二章')).toBeUndefined()
    expect(namedChapterReview('不要用「渡口对白」技能审查第一章。')).toBeUndefined()
    const skill = {id:'s1',name:'渡口对白',phases:['critique']}
    runtime.mockResolvedValueOnce({catalog:[skill,skill]}).mockResolvedValueOnce({catalog:[skill]})
    db.chapter.findFirst.mockResolvedValue({id:'ch1'})
    expect(await step(prompt)).toBeUndefined()
    expect(await step(prompt)).toMatchObject({name:'creative_critique',bound:{skillIds:['s1'],chapterId:'ch1'}})
  })
  it('reads and binds the actual chapter even outside the active editor', async () => {
    db.chapter.findFirst.mockResolvedValue({id:'ch12',content:'原稿'})
    expect(await step('请续写第十二章第三节')).toMatchObject({name:'chapter_append',read:'ch12',bound:{chapterId:'ch12'}})
    expect(await step('写第十二章第一节')).toBeUndefined()
  })
  it('creates only the next chapter, with its body', async () => {
    db.chapter.count.mockResolvedValue(4)
    expect(await step('撰写第五章第一节')).toMatchObject({name:'chapter_create',fields:['title','content']})
    expect(await step('写第五章，以人物对白为主')).toMatchObject({name:'chapter_create',instruction:expect.stringContaining('以人物对白为主')})
    expect((await step('请写第五章，以对话为主。'))?.instruction).toContain('人物台词')
    expect((await step('写第五章，以动作为主'))?.instruction).not.toContain('人物台词')
    expect(await step('写第五章，以人物对白为主，然后修改第一章')).toBeUndefined()
    expect(await step('写第七章')).toBeUndefined()
  })
  it('does not turn short approval into a replacement outline', async () => {
    db.agentMessage.findFirst.mockResolvedValue({role:'assistant',parts:[{type:'text',text:'要不要先建立全书大纲？'}]})
    expect(await step('可以')).toMatchObject({name:'plan_save'})
    db.agentArtifact.findFirst.mockResolvedValue({id:'existing'})
    expect(await step('可以')).toBeUndefined()
  })
  it.each(['先别写第一章','续写第三章然后检查人物设定','写第一章到第五章','如果没有旧稿就写第三章'])('leaves %s to the full planner', async prompt => {
    expect(await step(prompt)).toBeUndefined()
  })
})
