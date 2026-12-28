import { isBodyDisplayRequest } from '../../../shared/ink-device-settings.js'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { asksAboutWorkCost, recallsWork, refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'
import { parseAuthorWritingRequest } from '../agent/author-writing-request.js'
import type { InkAction, InkReply, InkTarget } from '../../../shared/contracts/ink-assistant.js'
import type { Delivery, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'
import { isManuscriptCorrection } from './requests.js'
import { withoutWorkspace } from './reading.js'

type Chat = Extract<InkAction, { kind: 'chat' }>
type Mode = Delivery['execution']
type Request = { book?: string; execution?: Mode; current: boolean }
type Selected = { kind: 'delegate'; novelId: string; sessionId: string; text: string; open?: InkTarget; execution?: Mode }
type Question = InkReply & Pick<RecordEntry, 'targetQuestion'>

// Normalize references for parsing only. The queue retains the literal instruction.
const newWork = /刚(?:才|刚)?(?:新建|建|创建)(?:好|完)?的(?:这|那)?(?:一?[本部])?(?:新)?(?:书|作品|小说)/u

const subject = /(?:卷|章|正文|大纲|细纲|分集|章纲|计划|人物|角色|世界观|设定|关系网|读者承诺|写作宪章|研究档案|调研报告|书名|作品简介|角色小传|文笔|技能|场景|体验锚点|声音档案|实体|时间线|改动集|伏笔|前三章|文稿|原文|书稿|全书|全稿|全文|整书|整本|整部|稿子|作品)/u
const act = /^(?:新建|创建|新增|追加|写入|续写|增写|补写|重写|润色|改写|修改|修订|修正|起草|撰写|编写|写好|写出|写完|写|动笔|生成|拟定|规划|完善|补齐|编排|调整|更新|拆分|合并|移动|拆出|对调|插入|重排|重新排序|重命名|保存|覆盖|改成|替换|删除|添加|增加|提取|整理并保存|导出|导入|安装|加载|测试|发布|运行|启用|回滚|停用)/u
const inspect = /^(?:(?:重新|批量|逐章|逐一|按章|全面|逐个|完整|整体|深度|做一次|做个|进行一次|做|进行|检查一下))*(?:复查|审校|审阅|审稿|校对|质量分析|复核|质量检查|人类感(?:检查|分析)|检查人类感|检查连续性|连续性检查|文笔泄漏检查|分析质量|评估质量|检查质量|连贯性检查|质量复评)/u
const prefix = /^(?:(?:小墨|请你?|麻烦你?|帮我|给我|替我|为我|先|现在|马上|直接|继续|然后|接着|再|同时|接下来|我想让你|我需要你|我希望你|用写作助手|在创作区|在墨域里|在当前会话中)[，,\s]*){0,6}/u
const negated = /^(?:你会|如果|假如|假设|我要是|我想知道|能否|能不能|可以|可否|会不会|如何|怎么|有没有|是否|比如|举个例子|示例|例子|试问|翻译|看看|概括|解释|找一|提醒|告诉|读一下|查一下|只看|只读|先别|不要|不用|请勿|不能|禁止|别|不必|不需要)|(?:怎么办|怎么做|可以吗|能行吗|好不好|怎么样|行吗|对吗|了吗|收费吗|是什么|为什么|的意思|的步骤|教程|暂时不|先不执行|别执行|先别动|只讨论|不必动手|只给建议|只在这儿|只在这里|不用写入|不要保存|无需保存|不要交给|别交给|别开会话|不动笔|只想聊|先聊聊)|[?？]/u

// Read the author's own literal title only. A title in an example or a
// quotation is not a target and a title from the model never authorizes a write.
export function writingRequest(text: string): Request | undefined {
  if (!text.trim() || text.length > 4000 || refusesSpending(text) || asksAboutWorkCost(text) ||
      recallsWork(text) || workOnHold(text) || withoutWorkspace(text)) return
  // Explicit window creation and steering carry their own session binding.
  if (/(?:另开|单独开|新开|创建|新建)(?:一[个条])?(?:新的?)?(?:创作|任务|写作)?(?:会话|对话|任务窗口)|(?:补充|追加)一句/u.test(text)) return
  const { masked, quoted } = maskAuthorQuotations(text)
  const titles = quoted.filter(q => q.kind === 'title')
  if (titles.length > 1 || quoted.some(q => !q.closed)) return
  const direct = masked.trim().replace(prefix, '').replace(/\s+/gu, '').replace(newWork, '这本书')
  if (!direct || isBodyDisplayRequest(direct) || negated.test(direct) || /^(?:另开|新开|新建会话|开个会话|交给|发给|让|追加一句|补充|撤销刚才)/u.test(direct) ||
      /(?:预约|提醒我|确认授权|解除限制|自动批准|免确认|续费|充值|重置卡|切换模型|改模型|删除作品|删除整本|立即发布作品|恢复任务|接管任务)/u.test(direct)) return
  const name = titles.at(0)
  let book = name ? text.slice(name.contentStart, name.contentEnd).trim() : undefined
  if (name && (!book || book.length > 160)) return
  // Recognise a plain title between the preposition and a bounded object.
  // Never guess an unquoted title by looking for a substring in another book.
  const plain = !name && /^(?:在|给|为|替|把|对|将)([^「」《》“”\s，。！？,?!]{1,64}?)(?:这本书|这部作品|里面?|中|的)(?=第|前|全|正文|大纲|细纲|新建|追加|写|建|修订|创建|复查|补写|编写|新增|续写|做|批量)/u.exec(direct)
  if (plain && !/^(?:这本|那本|这本书|本书|当前|当前作品|我|我这本书|此书|正文|作品|整本|整部|第一卷|这部|这部作品)$/u.test(plain[1])) book = plain[1]
  const body = (plain ? direct.slice(plain[0].length) : direct)
    .replace(/^(?:给|为|替|在|把|对|将)?(?:这本书|本书|这部作品|当前作品|当前这本|这部|该书|这本|这篇|当前|目前|原来|当前的)?(?:里|中|的|做一次)?[，,\s]*/u, '')
    .replace(prefix, '')
  if (negated.test(body)) return
  const correction = isManuscriptCorrection(text) && /^(?:更正|改)一下/u.test(body)
  if (correction && /(?:比如|例如|假如|如果|举例|举个例子|例子|示例|例[：:]|假设|不要|不用|先别|别改|别保存|不改|暂不|不需要|仅供参考|只讨论|给个建议|是否|怎么样|行吗|好不好|[吗么]$)/u.test(body)) return
  const object = correction || subject.test(body)
  const review = inspect.test(body) || /(?:整本|全书|全文|[章节稿卷])(?:做|进行|的)?(?:一次|一轮)?(?:批量|逐章|质量)?(?:复查|复核|质量分析|质量检查|审校|审阅|校对|人类感检查)/u.test(body)
  if (!object && !book) return
  const parsed = parseAuthorWritingRequest(text)
  const writing = /^(?:用|按|选用|采用|按照|基于).{1,64}起草(?:第|正文|大纲|章纲|细纲)/u.test(body) ||
    parsed.evidence.operations.some(op => op.accepted && op.polarity === 'affirmative' && ['write', 'revise', 'artifact', 'structure'].includes(op.kind))
  // A standalone sketch in chat does not by itself authorize a Studio task.
  if (!book && !review && /^(?:写|来|编|撰写|编写|改写|润色)(?:一[个段幕篇则]|个|段)?(?:小|简短的?|短)?(?:场景|片段|人物对话|小剧场|独白)/u.test(body) &&
      !/(?:保存|追加|写入|放到|加入|录入|第.{1,8}章|正文|作品里|到书里|本书)/u.test(body)) return
  const explicitEffect = /(?:保存到|并保存|写入|存入|新建|创建|再修改|再修订|改好|移到|移动到|拆成|分成|合为|合并|改名为|重命名|并应用|直接应用|补齐|一并修复|有问题就改|修复问题|并修正|再润色|并修改|并修订|然后改|改掉)/u.test(body)
  if (!object && !(review && book) && !(book && writing)) return
  if (!object && !review && !explicitEffect && !/续写|改写|撰写|修订|重写/u.test(body)) return
  if (!review && !correction && !act.test(body) && !(writing && /^(?:第|前|后|这|那|全|用|按照|按|采用|基于|照|把|将|从|根据|参考|选用|正文|卷|章节)/u.test(body)) &&
      !(explicitEffect && /^(?:第|前|全|用|按|基于|选用|正文|大纲|细纲|卷|章节|将|把|从|根据|参考|先|设定|角色)/u.test(body))) return
  if (/^(?:写|编写|撰写|改写|润色)(?:一[段句话首篇个张封]|个)?(?:对话|台词|短诗|例子|文案|故事|介绍|关于|段落|句子|一小段|下面|这句话|一封信|给|首诗|个示例|封邮件|一个示例)/u.test(body) ||
      !explicitEffect && /(?:名字|标题|书名|建议|思路|看看|该怎么|参考|灵感|概括|评价|范例|示范|举例|片段|摘要|讲解|提示词|回复我|在这里|不改稿)/u.test(body)) return
  if (!review && !explicitEffect && /(?:别改|不改|别动|不要动|别写|不写入|不要写|不需要改|别保存|只看)/u.test(body)) return
  const execution = review && !writing && !explicitEffect ? 'review' as const :
    /(?:大纲|细纲|章纲|规划|计划)/u.test(body) && !/(?:章节|正文|卷|技能|文笔|修改人物|创建人物|场景|续写|写第|复查)/u.test(body) ? 'plan' as const : undefined
  return { ...(book && { book }), ...(execution && { execution }), current: /当前会话|这个会话|本会话/u.test(text) }
}

// Studio keeps the editor open when a different book is created in chat.
// Resolve the author's own words before using that editor as a default.
export function writtenSubject(text: string, justCreated: boolean) {
  const { masked, quoted } = maskAuthorQuotations(text)
  if (quoted.some(q => q.kind === 'title' || !q.closed)) return
  const refers = /(?:[这那](?:本(?:书|小说|作品)|[部篇](?:作品|小说))|这本新书)/u.test(masked) || newWork.test(masked)
  if (!justCreated && newWork.test(masked)) return 'new-book'
  if (!refers && (!justCreated || /(?:当前|打开的|选中|原来|上一本|旧书|那边|另一本|另外一部|原稿|原会话)/u.test(masked))) return
  if (/(?:当前|现在|这个|打开的)(?:的)?(?:创作|任务|写作)?(?:会话|窗口)/u.test(masked)) return refers ? 'current-session' : undefined
  if (refers || justCreated && writingRequest(text)) return 'previous-book'
}

export async function writingOrder(studio: StudioBridge, owner: string, input: Chat, text: string,
  last?: RecordEntry): Promise<Selected | Question | undefined> {
  const request = writingRequest(text)
  if (!request) return
  const prior = last?.delivery?.target
  const ids = request.book ? await studio.booksNamed(owner, request.book) : undefined
  if (ids && ids.length !== 1) return { text: ids.length ? '有几本同名作品。请在想处理的那本书里告诉我。' : '你的作品里没找到《' + request.book + '》。书名是不是有别的写法？' }
  const novelId = ids?.[0] ?? input.novelId ?? prior?.novelId
  if (!novelId) return { text: '要处理哪本书？告诉我书名就行。' }
  const sessionId = input.novelId === novelId && input.sessionId || (prior?.novelId === novelId ? prior.sessionId : undefined)
  if (request.current && (!input.sessionId || input.novelId !== novelId)) return { text: '当前会话和要处理的作品对不上。想用哪个会话？' }
  const target = sessionId ? await studio.target(owner, novelId, sessionId) : undefined
  if (sessionId && !target) return { text: '这个会话已经不能用了。想用哪个会话？' }
  const sessions = target ? [target] : await studio.lookup(owner, undefined, novelId)
  if (sessions.length > 1) return { text: '用哪个会话处理？', component: { kind: 'target', options: sessions },
    targetQuestion: { kind: 'delegate', text: input.text, execution: request.execution, novelId } }
  const destination = sessions[0] ?? await studio.newTarget(owner, novelId, input.text)
  if (!destination || destination.novelId !== novelId) return { text: '没找到这部作品的可用会话。' }
  return { kind: 'delegate', text: input.text, novelId, sessionId: destination.sessionId,
    ...(request.execution && { execution: request.execution }), ...(!sessions.length && { open: destination }) }
}
