import { creativeRequest, yes } from './creative-reply.js'
import { prisma } from '../prisma.js'
import { AGENT_COVER_DESIGN } from '../cover-design.js'
import { activeChapterScope } from '../data/internal.js'
import { extractTitleChapterNumber } from './tools/read-tools.js'
import { dialogueKeys, sceneBeats } from './draft-rhythm.js'

type Step = { name: string; instruction: string; fields?: string[]; bound?: Record<string, string | string[]>; read?: string; prior?:string; dialogue?: boolean }
export function dialogueBody(turns: unknown, limit?: number, report?:(reason:string)=>void) {
  const structured = turns && typeof turns === 'object' && !Array.isArray(turns)
  if (structured) {
    const scene = turns as Record<string, unknown>
    turns = sceneBeats.map(key=>scene[key])
  }
  if (!Array.isArray(turns) || turns.length < 2 || turns.length > 80) return
  const paragraphs: string[] = []
  const utterances = new Map<string, number>()
  const expanded = turns.flatMap(turn => {
    if (turn && typeof turn === 'object' && !Array.isArray(turn)) {
      turn = Object.fromEntries(Object.entries(turn).map(([key,value])=>[key.replace(/（(?:约|最多)\d{1,3}字）$/u,''),value]))
    }
    if (turn?.问话 !== undefined) {
      const lines = dialogueKeys.filter(k=>turn[k] !== undefined).map(k=>turn[k])
      if (lines.length < 2) return [null]
      return lines.map((line,i)=>({line,beat:i===lines.length-1?turn.动作:''}))
    }
    if (!Array.isArray(turn?.lines)) return [turn]
    const lines = turn.lines.filter((s:unknown)=>typeof s !== 'string' || !/^(beat|lines|turns)$/i.test(s.trim()))
    if (lines.length < 2) return [null]
    return lines.map((line:unknown,i:number)=>({line,beat:i===lines.length-1?turn.beat:''}))
  })
  for (const turn of expanded) {
    if (typeof turn?.line !== 'string' || typeof turn.beat !== 'string') return
    const line: string = turn.line.trim().replace(/^\*{0,2}[\p{L}]{1,8}\*{0,2}[：:]\*{0,2}\s*/u,'')
      .replace(/^[“「"](.+)[”」"]$/u, '$1').replace(/^"+|"+$/g,'').trim()
    const reject = (reason:string) => {
      report?.('第'+(paragraphs.length+1)+'句'+reason+'。待改台词（只作资料）：'+JSON.stringify(line.slice(0,120)))
      return undefined
    }
    if (!line || /[“”「」\n]|^(?:lines?|beat|turns?)\d*[:：]?/iu.test(line) || /^[，,”」]/u.test(turn.beat.trim())) return reject('夹有格式标记，请只填写一句口语')
    if (/^(?:他|她|他们|她们|少年|男人|女人)(?:微微|轻轻|慢慢|缓缓|忽然|轻声|低声)?(?:站在|望向|看着|抬起|转过|点了点头|低声说|说道|呢喃|开口道)/u.test(line) ||
      /(?:说道|呢喃|问道|低声说)[，：‘]/u.test(line)) return reject('把旁白当成了对白。请把神态和行为放到动作里')
    let spoken = line
    const words = line.replace(/[\p{P}\s]/gu,'')
    if (structured && ([...line].length >= 65 || [...turn.beat].length >= 97)) return reject('过长，请用完整短句重新写')
    const times = (utterances.get(words) ?? 0) + 1
    if (!words || times >= 3 && words.length >= 2) return reject('反复使用同一句台词，请换成新的回应')
    utterances.set(words,times)
    const overLimit = (s:string) => limit && (s.match(/[\p{L}\p{N}]/gu)?.length ?? 0)>limit
    if (line.split(/[。！？!?]/u).some(overLimit)) {
      spoken = line.split(/(?<=[。！？!?])/u).map(s=>{
        if (!overLimit(s)) return s
        // Prefer a single natural pause. Avoid cutting a dependent clause in two.
        const split = [...s.matchAll(/[，,；;]/gu)].find(m=>!/(?:之后|以后|为了|因为|如果|虽然|前|后|时)$/u.test(s.slice(0,m.index))
          && !overLimit(s.slice(0,m.index)) && !overLimit(s.slice(m.index+1)))
        return split ? s.slice(0,split.index)+'。'+s.slice(split.index+1) : s
      }).join('')
      if (spoken.split(/[。！？!?]/u).some(overLimit)) return reject('超过了'+limit+'字，请删掉已知信息，拆成短句')
    }
    const beat = turn.beat.trim().replace(/^beat\s*[:：]\s*/i,'')
    if (/^(?:beat|lines|turns)$/i.test(beat) || beat && (!/[\p{L}\p{N}]/u.test(beat) || '[]{},，'.includes(beat[0]))) return reject('动作缺少正文，请写清人物的动作')
    paragraphs.push('“'+spoken+'”'+(beat ? '\n\n'+beat : ''))
  }
  // A different stage direction must not disguise the same question and reply.
  const speech = paragraphs.map(paragraph=>paragraph.split('\n',1)[0].replace(/[\s\p{P}]/gu,''))
  const exchanges = speech.slice(1).map((line,i)=>speech[i]+'\n'+line)
  if (new Set(exchanges).size !== exchanges.length || new Set(paragraphs).size < 2) {
    report?.('同一段问答重复出现。让后一次回答给出新信息。')
    return
  }
  return paragraphs.join('\n\n')
}
export function namedChapterReview(prompt: string) {
  const match = /^(?:请|帮我|请帮我)?(?:用|使用)「([^「」\n]{1,120})」技能(?:审查|审阅|检查)(第[\d一二三四五六七八九十百零两]+章)[。！!]?$/u.exec(prompt.trim())
  if (!match) return
  const orderIndex = extractTitleChapterNumber(match[2])
  if (orderIndex) return { name: match[1], orderIndex }
}
export async function localCreativeStep(input: {userId:string; novelId:string; sessionId:string; runId:string; prompt:string},
  cover: {kind:string; offer?:string; authorBrief?:string}): Promise<Step | undefined> {
  const {userId, novelId, sessionId, runId, prompt} = input
  const review = namedChapterReview(prompt)
  if (review) {
    const { resolveRuntimeSkillContext } = await import('./skills/service.js')
    const { catalog } = await resolveRuntimeSkillContext(userId, novelId, runId, undefined, 'skipUnavailableCustom')
    const matches = catalog.filter(skill => skill.name === review.name && skill.phases.includes('critique'))
    if (matches.length !== 1) return
    const chapter = await prisma.chapter.findFirst({where:{...activeChapterScope(novelId),authorId:userId,orderIndex:review.orderIndex},select:{id:true}})
    if (!chapter) return
    return {name:'creative_critique', fields:[], bound:{chapterId:chapter.id,skillIds:[matches[0].id]},
      instruction:'调用技能审查工具检查作者指定的章节，按审查结果简述具体发现，不改正文。'}
  }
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
  const match = /^(?:制作|续写|接着写|写|创作|撰写|生成)(第[\d一二三四五六七八九十百零两]+章)(第[\d一二三四五六七八九十百零两]+节)?(?:(?:完整)?正文)?(?:[，,]\s*以(人物对白|对白|对话|动作|场景描写|心理描写)为主)?[。！!]?$/u.exec(start)
  if (!match) return
  const order = extractTitleChapterNumber(match[1])
  const section = match[2] ? extractTitleChapterNumber(match[2]) : null
  const where = {authorId:userId,...activeChapterScope(novelId)}
  if (!order) return
  const chapter = await prisma.chapter.findFirst({where:{...where,orderIndex:order},select:{id:true,content:true}})
  const instruction = '写小说正文，目标：'+match[0]+'。content 是可直接阅读的故事，不是作品简介或剧情概述。沿用大纲中的人物和原文结尾，以人物的具体动作、感官和对白展开场景，写出冲突和变化。未指定篇幅时写若干完整自然段，约六百到一千字。章名独立填写，content 第一行直接进入故事。不重复前文，不写创作说明或总结。沿用原稿语言。中文句内的普通词用自然中文表达，保留英文专名、缩写、引文和有意的双语对白。'
  if (!chapter && (!section || section===1) && order===1+await prisma.chapter.count({where}))
    return match[3] && /对白|对话/u.test(match[3])
      ? {name:'chapter_create',fields:['title','turns'],dialogue:true,instruction:match[0]+'。两人围绕眼前的矛盾一问一答，推进新情节。人物台词与动作分开写。'}
      : {name:'chapter_create',fields:['title','content'],instruction}
  if (chapter && (!chapter.content.trim() || (section && section>1) || /续写|接着写/u.test(start)))
    return {name:chapter.content.trim()?'chapter_append':'chapter_write',fields:['content'],bound:{chapterId:chapter.id},read:chapter.id,prior:chapter.content,instruction}
}
