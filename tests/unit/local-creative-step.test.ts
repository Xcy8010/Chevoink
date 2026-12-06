import { beforeEach, describe, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({
  agentMessage: { findFirst: vi.fn() }, agentArtifact: { findFirst: vi.fn() },
  chapter: { findFirst: vi.fn(), count: vi.fn() },
}))
vi.mock('../../api/lib/prisma.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/prisma.js')>(), prisma: db,
}))
import { localCreativeStep } from '../../api/lib/agent/local-creative-step.js'

const step = (prompt: string, kind = 'denied') => localCreativeStep({prompt,userId:'u', novelId:'n',sessionId:'s',runId:'r'}, {kind})
describe('single creative action projection', () => {
  beforeEach(() => vi.resetAllMocks())
  it('reads and binds the actual chapter even outside the active editor', async () => {
    db.chapter.findFirst.mockResolvedValue({id:'ch12',content:'原稿'})
    expect(await step('请续写第十二章第三节')).toMatchObject({name:'chapter_append',read:'ch12',bound:{chapterId:'ch12'}})
    expect(await step('写第十二章第一节')).toBeUndefined()
  })
  it('creates only the next chapter, with its body', async () => {
    db.chapter.count.mockResolvedValue(4)
    expect(await step('撰写第五章第一节')).toMatchObject({name:'chapter_create',fields:['title','content']})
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
