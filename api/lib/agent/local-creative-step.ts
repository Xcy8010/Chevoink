import { creativeRequest, yes } from './creative-reply.js'
import { prisma } from '../prisma.js'
import { AGENT_COVER_DESIGN } from '../cover-design.js'
import { activeChapterScope } from '../data/internal.js'
import { extractTitleChapterNumber } from './tools/read-tools.js'

type Step = { name: string; instruction: string; fields?: string[]; bound?: Record<string, string>; read?: string; prior?:string }
export async function localCreativeStep(input: {userId:string; novelId:string; sessionId:string; runId:string; prompt:string},
  cover: {kind:string; offer?:string; authorBrief?:string}): Promise<Step | undefined> {
  const {userId, novelId, sessionId, runId, prompt} = input
  const previous = yes.test(prompt.trim()) ? await prisma.agentMessage.findFirst({
    where:{sessionId, runId:{not:runId}}, orderBy:[{createdAt:'desc'},{id:'desc'}], select:{role:true,parts:true},
  }) : null
  const parts = previous?.role === 'assistant' && Array.isArray(previous.parts) ? previous.parts : []
  const text = parts.flatMap(p => p && typeof p === 'object' && !Array.isArray(p) && p.type === 'text' && typeof p.text === 'string' ? [p.text] : []).join('\n')
  const request = creativeRequest(prompt,text)
  if (cover.kind === 'one' && cover.offer) return {name:'cover_generate',fields:['prompt'],instruction:AGENT_COVER_DESIGN+'作者已接受以下唯一方案。按该画面生成一张封面：'+cover.offer}
  if (cover.kind === 'one' && cover.authorBrief) return {name:'cover_generate',fields:['prompt'],instruction:'按作者原始画面描述生成候选书封，默认两张，只适配排版，保留全部画面细节。'}
  if (cover.kind === 'denied' && /^(?:请|帮我|给我|先|只)*(?:推荐|构思|建议).{0,16}封面(?:方案|方向|构图)[。！!]?$/u.test(request))
    return {name:'',instruction:'只推荐一个符合当前作品的画面，最后单独问“要按这个方案生成一张封面吗？”'}
  if (yes.test(prompt.trim()) && text && !request && /还是|或者|哪/u.test(text))
    return {name:'',instruction:'上一问有多个选择，作者尚未选定。用一句简短的创作问题澄清，不代选。'}
  // Complex, conditional and multi-object work stays with the full planner.
  if (!request || /只|仅|讨论|示例|禁止|不用|不|别|暂|如果|先问|还是|或者|然后|再写|检查|复查|联网|参考|附件|[?？]|[至到～~]/u.test(request)) return
  const start = request.replace(/^(?:(?:现在|请|帮我|给我|直接|先|开始|为我|麻烦|继续|你来|能否)\s*)+/u,'')
  if (/^(创建|新建|建立|创作)(一部|一本|个|一个).*(小说|作品)[。！!]?$/u.test(start))
    return {name:'novel_create',fields:['title','summary','tags'],instruction:'根据作者题材拟定书名、简介和标签，创建作品。'}
  if (/^(建立|创建|制定|制作|写|规划|生成|做|拟|设计).{0,12}大纲(?:并保存)?[。！!]?$/u.test(start)
    && !await prisma.agentArtifact.findFirst({where:{artifactType:'chapterPlan',run:{userId,novelId}},select:{id:true}}))
    return {name:'plan_save',fields:['title','content'],bound:{planKind:'outline'},instruction:'写出完整全书大纲，包含主线、人物、阶段、转折和结局，保存到计划。'}
  if (cover.kind !== 'denied' && /^(制作|做|生成|画|设计)(?:一张|一个|个|张)?(?:作品|小说)?封面[。！!]?$/u.test(start))
    return {name:'cover_generate',fields:['prompt'],instruction:'结合作品题材生成 3:4 竖版书封，默认两张，作者要求一张时按一张生成。'+AGENT_COVER_DESIGN}
  const match = /^(?:制作|续写|接着写|写|创作|撰写|生成)(第[\d一二三四五六七八九十百零两]+章)(第[\d一二三四五六七八九十百零两]+节)?(?:正文)?[。！!]?$/u.exec(start)
  if (!match) return
  const order = extractTitleChapterNumber(match[1])
  const section = match[2] ? extractTitleChapterNumber(match[2]) : null
  const where = {authorId:userId,...activeChapterScope(novelId)}
  if (!order) return
  const chapter = await prisma.chapter.findFirst({where:{...where,orderIndex:order},select:{id:true,content:true}})
  const instruction = '写小说正文，目标：'+match[0]+'。content 是可直接阅读的故事，不是作品简介或剧情概述。沿用大纲中的人物和原文结尾，以人物的具体动作、感官和对白展开场景，写出冲突和变化。未指定篇幅时写若干完整自然段，约六百到一千字。章名独立填写，content 第一行直接进入故事。不重复前文，不写创作说明或总结。沿用原稿语言。中文句内的普通词用自然中文表达，保留英文专名、缩写、引文和有意的双语对白。'
  if (!chapter && (!section || section===1) && order===1+await prisma.chapter.count({where}))
    return {name:'chapter_create',fields:['title','content'],instruction}
  if (chapter && (!chapter.content.trim() || (section && section>1) || /续写|接着写/u.test(start)))
    return {name:chapter.content.trim()?'chapter_append':'chapter_write',fields:['content'],bound:{chapterId:chapter.id},read:chapter.id,prior:chapter.content,instruction}
}
