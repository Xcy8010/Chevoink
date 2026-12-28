import type { InkShape } from './ink-markup.js'
import { recallsWork, refusesSpending, workOnHold } from './ink-work-intent.js'

export type ImageQuestion = { request: string; shape: InkShape }
export type ImageRequest =
  | { kind: 'draw'; prompt: string; shape: InkShape }
  | { kind: 'clarify'; question: ImageQuestion; text: string }
  | { kind: 'cancel' }

// Only a direct user instruction can open this short clarification. The caller
// binds it to the previous visible turn, account, work, revision and time.
const direct = /^(?:(?:请你?|你(?=帮我|给我|替我|为我))\s*)?(?:(?:帮我|给我|替我|为我)\s*)?(?:直接|现在|再)?(?:[为给]《[^《》\n]{1,80}》\s*)?(画|绘制|绘|生成|做|制作|设计|出)(?:一下|一[张幅个]|1[张幅个]|[张幅个])?(.+)$/su
const medium = /插图|插画|图像|图片|照片|封面|肖像|场景图|海报|壁纸|头像|配图|横幅图|风景图|一幅画|^图(?:$|[，、。 ！])/u
const excluded = /[?？]|多久|先不|暂不|别急|先别|等等|先等|别动手|暂停|取消|撤回|不要(?:再|真|直接|实际|现在)?(?:画|生成|做|出图)(?:吧|了|[啊哦呀，。！\s]|$)|别(?:画|生成|出图)(?:了|吧|[，。！\s]|$)|暂时|提示(?:词|语)|关键词|咒语|文案|方案|脚本|教程|怎么|如何|多少|什么|为什么|哪[个种些]|能否|要不要|能不能|可不可以|可以吗|行吗|需要吗|要花|需要花|预算|价格|费用|收费|付费|扣费|额度|报价|例如|举例|假如|如果|假设|比如|只是|示例|模拟|计划|这句话|这句台词|的意思|翻译|改写|润色|指令|命令|建议|流程|先说|先问|先给我看|再决定|不生成|不用画|不必画|不想画|不画了|只讨论|不要执行|不执行|不要真的|不用真的|[<>]/u
const cancel = /^(?:算了|取消|不用了?|不必了?|不画了?|先不画了?|别画了?|先等等|停下|不要了?|先放着|暂时不用)[吧了，。！!~～\s]*$/u
// A drawing brief may start with a subject, or give it explicitly. Merely
// mentioning one somewhere else in a sentence is never consent to spend.
const requestedSubject = /^(?:就画|要画|画面是|主题是|主角是|来一[幅张])\S/u
const nonDirective = /^(?:画蛇添足|画龙点睛|画饼(?:充饥)?|画地为牢|画虎(?:不成|画皮)|画外音|画报|画室|画廊|画卷|画质|画展|画家|画师)|成语|典故|出自哪|从哪[儿里]|什么意思|含义/u
// Veto spending even for the explicit shortcut. Keep visual constraints
// such as “别画人物” and “不要题字” separate from “不要马上画”.
const stopRequest = /(?:勿|莫|禁止|不要|不准|不能|不必|不许|不用|无需|别|先不|暂不|不需要)(?:(?:急着?|急于|立刻|现在|直接|马上|立即|提前|再|继续|真的|开始|实际|帮我|动手|给我)\s*)*(?:执行|操作|出图|生成|画|绘制|开画|制作|开始|动手|下单|提交)(?:了|吧|啦|啊|哦|呀|[，,！!？?。；;\s]|$)|请勿执行|暂停|取消|暂缓|等一等|先别|还不要|等一下|先停|别急|不要急/u
const namedSubject = /^(?:一[只条座棵束片辆头轮艘叶幅位名个匹朵幢栋对间群盏场张])?(?:可爱的?|蓝色的?|白色的?|黑色的?|红色的?|小|大)?(?:灯塔|船|舟|红帆|猫|狗|海鸟|鸟|龙|月亮|树|花|星空|夕阳|海浪|森林|雪山)[。！\s]*$/u
const sceneBrief = /^(?:水彩|[水油版漫]画|水墨|素描|剪影|国风|写实|黑白|像素风|工笔).{0,24}(?:江景|山|海|船|灯塔|星空|夜景|森林|猫|狗|鸟|树|花|月|云|湖|风景|肖像)/u
const discussion = /多(?:长|久|少)|几(?:分|秒|个?小时|天|钱|块|元|张|点)|需要|多久|费(?:时|钱|劲)|得花|花费|贵不贵|能不|会不会|难不难|行不行|有没有|可否|是不是|有多|怎样|干嘛|吗|嘛[。！!]?(\s|$)|呢[。！!]?(\s|$)|先(?:把|给|看|让|聊|确认|描述|解释|问)|告诉我|帮我分析|讨论|打算|已经|丢了|担心|不见了|不在了|生病|死了|忘了|忘记|本来|昨天|刚才|去年|那天|为什么|怎么|事情|发生了|其实|能用|能做|可以用|想知道|的话|试问|多贵|[？?]/u
const deferred = /等我|等(?:下|一会|会儿?|到|你|他|她|确认|批准|审核)|确认(?:后|再|了|之后|一下)|先.{0,16}再(?:画|生成|动手|出图)|(?:明天|后天|稍后|以后|过会|回头|之后|晚点|改天|一会儿?|待会|同意|批准|通知|看过|允许|好了|想好).{0,10}再|先缓|先放|暂缓|搁置|待定|还没|没想好|不着急|不急|别忙|不要开始|不要动手|不喜欢|不想|不打算|不希望|不需要|不可以|不确定|不满意|不对|不行|不合适|别急|再商量|仅供|待确认|(?:画|生成|出图|制作)(?:吗|么|不|要|能|会|需|时|前)|可以[嘛么吗]|算了|是否/u
const unrelated = /^(?:你|我(?:在|要去|来|今天|明天)|小墨|看|去|让|帮我|把|告诉我|查|先查|写|读|记|提醒|修改|换个话题|说|聊|谢谢|好的?|嗯|再见|明天|昨天|下次|等|[“「『"'])|(?:提醒我|帮我写|写一|整理|查一下|别的事|不确定|再想想|以后再|下次再|之后再)/u
const requestShape = (value: string, fallback: InkShape): InkShape =>
  /横版|横幅|横构图|宽幅|横向|横图|16[:：]9/u.test(value) ? 'wide' :
  /竖版|竖幅|纵向|竖图|竖构图|9[:：]16/u.test(value) ? 'tall' :
  /正方形|方形|方图|1[:：]1/u.test(value) ? 'square' : /封面/u.test(value) ? 'jacket' : fallback

function needsSubject(value: string) {
  const subject = value.replace(/《[^《》]*》|[。！!，、：:；\s,.]|一[幅张个]|[帮给为]我|(?:正)?方形|横[版向图幅]|竖[版向图幅]|书封|(?:扉页|小说|作品|本书|这本书|一张)?(?:插图|插画|图片|图像|封面|配图|海报|壁纸|头像)|[图画]|漂亮的?|好看的?|精美的?|吧|一下|一个|个|张|幅|的/gu, '')
  return !subject || /^(?:水墨|写实|动漫|水彩|国风|古风)(?:风格|风)?$/u.test(subject)
}

// Being in the image viewer does not turn a question or an explicit
// deferral into permission to edit. Negative visual constraints stay valid.
export function cancelImageEdit(text: string) {
  const value = text.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '')
  // Match a whole image or omitted object. "别改人物" constrains an edit.
  return cancel.test(value)
    || /(?:不(?:要|用|许|能|准|必|想|允许|需要)?|别|勿|无需|禁止|取消|停止|暂停)(?:马上|现在|直接|再|真的|帮我|给我|继续|急着){0,3}(?:修改|编辑|改动?|重绘|修|动|处理|调整)(?:这|那|该|本|原|上|这张|那张|这幅|这张原|一下|我的|这份|任何)?(?:图片|图像|图|照片|幅画|画作|插画|封面|原图)?(?:了|吧|啦|啊|呀|哦|呢)?(?:[，,。.!！;；、~]|$)/u.test(value)
}
export function deferImageEdit(text: string) {
  return cancelImageEdit(text) || workOnHold(text) || refusesSpending(text) || stopRequest.test(text)
    || /[?？]|先(?:说|告诉我|描述|问我|确认)|只(?:问|说说|讨论)|怎么改|怎么画|(?:收费|价格|多少[钱元]|要多久)|(?:建议|合适|可以|能改|好看)吗/u.test(text)
}

export function imageRequest(message: string, previous?: ImageQuestion): ImageRequest | null {
  const text = message.trim()
  if (!text || text.length > 1800 || Array.from(text).some(c => c.charCodeAt(0) < 9)) return null
  if (previous && cancel.test(text)) return { kind: 'cancel' }
  if (recallsWork(text) || refusesSpending(text) || workOnHold(text) || deferred.test(text) || stopRequest.test(text) || nonDirective.test(text.replace(/^(?:请你?)?(?:帮我|给我|替我|为我)?\s*/u, ''))) return null
  const slash = /^\/画图\s+([^\n]+)$/u.exec(text)
  if (slash) return { kind: 'draw', prompt: slash[1].trim(), shape: requestShape(text, 'square') }
  if (discussion.test(text) || excluded.test(text) || /^(?:请|请你)?(?:帮我|给我|替我)?(?:直接)?(?:画(?:面|风|家|法|笔|册|展|稿|质|工|中|布|里|师|得|了|完|的是)|绘画(?:课|风|风格))|(?:表格|思维导图|时间表|列表|大纲|流程图|字符画|代码)/u.test(text)) return null
  const match = direct.exec(text)
  const fresh = !!match && (/^(?:画|绘制|绘)$/u.test(match[1]) || medium.test(match[2]))
  const subject = text.replace(/^(?:我)?想要\s*/u, '')
  if (!fresh && (!previous || unrelated.test(text) || !(requestedSubject.test(text) || namedSubject.test(subject) || sceneBrief.test(subject)) ||
    /(?:不是|不要了|别再|不用了|没兴趣|不太|不[\s，。！]|不算|不喜|不适合|不必|不爱|不好|再说|算了|不画|改天|撤销|到底|呢[。！\s]*$)/u.test(text))) return null
  if (fresh && /^(?:画|图|面)?(?:面|风|家|法|笔|册|展|稿|质|工|中|画|布|里|师|得|了|完|的是)/u.test(match[2])) return null
  const shape = requestShape(text, fresh ? 'square' : previous!.shape)
  const prompt = fresh ? text : previous!.request + '\n' + text
  if (prompt.length > 1800) return null
  if (needsSubject(fresh ? match[2] : text)) return {
    kind: 'clarify', question: { request: prompt, shape },
    text: shape === 'jacket' ? '封面上最想突出什么？' : '想画什么？',
  }
  return { kind: 'draw', prompt, shape }
}

// A negative image instruction must still withdraw an unsent brief when a
// side conversation has become the latest visible turn.
export function drawingStop(raw: string, immediate: boolean) {
  const text = raw.trim().replace(/[。！!~～\s]+$/u, '')
  if (immediate && cancel.test(text)) return true
  if (/[?？「」『』“”"《》]|如果|假设|比如|提醒我|告诉我|台词/u.test(text)) return false
  return /^(?:(?:请你?|麻烦你|算了)[，,\s]*)?(?:这张图?|那张图?|图片|图像|改图|新图|上一张图?)?(?:先|暂时)?(?:别画|别生成|不画|不用画|不用生成|不要生成|停止画图|停止生图|取消画图|取消生图|取消生成|不要画|撤回改图)(?:了|吧|啦)?$/u.test(text) ||
    /^(?:算了|不对|等等)?[，,\s]*(?:改成|改画|换成|换画|换为|改为).{1,80}[，,。；;\s](?:先|暂时)?(?:别画|别生成|不用画|不要画|别出图|不画|不要扣费)(?:了|吧)?$/u.test(text)
}

// “改成英文回复” and “换成深色模式” are not drawing orders. Elliptical
// revisions require both an actual visual subject and a live client binding.
const visualBrief = /^(?:一[只条座棵束片辆头轮艘叶幅位名个匹朵幢栋对间群盏场张])?(?:更?亮的?|可爱的?|蓝色的?|白色的?|黑色的?|红色的?|金色的?|小|大|巨大的?|满天的?|夜空中的?)?(?:灯塔|船|舟|红帆|猫|狗|海鸟|鸟|龙|月亮|树|花|星空|星星|太阳|宇宙|行星|银河|月球|月牙|月光|日落|日出|夕阳|海浪|森林|雪山|大海|夜景|云朵|蓝天|雪景|群山|小岛|山水|沙漠|城市)$/u

// Only the service can supply an active, owned picture. Short changes such
// as “改成星星吧” have no spending authority on their own.
export function imageDirection(raw: string, shape: InkShape) {
  const text = raw.trim().replace(/[。！!~～\s]+$/u, '')
  if (drawingStop(text, true)) return { kind: 'cancel' as const }
  const change = text.replace(/^(?:算了|不对|等等)[，,\s]*/u, '')
  if (!change || change.length > 1024 || /[\r\n“”「」『』"《》]|提醒|昵称|调用|设为|应用|发布|改名|字号|字体|字数|书名|章节|权限|重置|任务|会话|设置|账号|换成什么|算了/u.test(change)) return
  if (refusesSpending(change) || recallsWork(change) || workOnHold(change) || deferred.test(change) ||
      stopRequest.test(change) || excluded.test(change) || discussion.test(change)) return
  const revision = /^(?:(?:请你?|麻烦你)?(?:帮我|给我)?)?(?:把(?:刚才的?|那张|这张)?(?:图片|画面|图|主题|背景))?(?:改画|换画|改成|换成|改为|换为|改一下画成)\s*(.+?)吧?$/u.exec(change)
  const subject = revision?.[1]?.trim()
  if (subject && (needsSubject(subject) || unrelated.test(subject) || /^(?:不|别|暂|能|再|先|用|做|等|看看|试试|修改|调整|开启|关闭)|^(?:\d+(?:号|px|倍)?)$/iu.test(subject))) return
  if (subject && !visualBrief.test(subject) && !medium.test(subject) && !sceneBrief.test(subject) &&
      !/^(?:把)?(?:刚才的?|那张|这张)?(?:图片|画面|图|背景)(?:改成|换成|改为|换为)|^(?:改画|换画)/u.test(change)) return
  if (!subject && text === change) return
  const intent = imageRequest(subject ? '画一张' + subject : change)
  if (intent?.kind !== 'draw') return
  return { ...intent, shape: requestShape(change, shape) }
}
