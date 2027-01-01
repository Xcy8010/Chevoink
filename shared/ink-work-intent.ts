import { maskAuthorQuotations } from './author-quotation.js'

// Vetoes only. None of these checks may grant permission to perform work.
// Inspect the whole instruction, including a correction after a comma.
function compact(text: string) {
  return text.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '')
}

// Asking what a Studio action would cost is not a request to run it.
// Keep external queries ("联网查一下博物馆的门票怎么收费") intact.
export function asksAboutWorkCost(text: string) {
  const s = compact(text).replace(/[?。!~]+$/u, '')
  if (!/(?:联网|上网|检索|搜索|生图|画|配图|封面|改图|出图|生成|创作会话|任务会话|交给|发给)/u.test(s)) return false
  return /(?:会|需要|要|用不用|是否|会不会|要不要|是不是|需不需要)(?:额外)?(?:扣费|扣钱|扣款|付费|花钱|占用|计费|扣除|消耗|扣|用掉|使用)(?:(?:我|我的)?(?:小墨|创作区|创作任务)?(?:的)?(?:额度|积分))?(?:吗|不|么|呢|啊)?$/u.test(s)
    || /(?:用|要|消耗|扣|花|占用|使用)(?:掉|去)?多少(?:小墨|创作区|创作任务)?的?(?:额度|积分)(?:吗|呢|啊)?$/u.test(s)
    || /(?:联网(?:搜索?|查|检索)|上网查|搜索|生图|出图|改图|画图|生成图片|创作会话|任务会话)(?:一次|一下)?(?:资料|功能)?的?(?:是|会|要|需要|要不要|会不会|怎么|如何|是怎么|是如何)?(?:收费|计费|要钱|免费|付费|花钱|(?:花|付|扣|收)?多少钱|(?:收费|计费)标准(?:是什么)?)(?:吗|呢|的|啊)?$/u.test(s)
}

// A past-tense verb at the start refers to prior work. Do not match
// quotations, search terms, or words inside a new image description.
export function recallsWork(text: string) {
  const s = compact(text)
  return /^(?:请你?|帮我|麻烦你|给我|替我|为我|直接|现在|再){0,3}(?:[为给]《[^《》]{1,80}》)?(?:画|绘制|绘|生成|做|制作|设计|出图|联网搜索?|联网查|上网查|搜索|联网检索)(?:过(?!去|年|节|程|桥)|了|的|好的|出来的|到的|到过|完[了的])/u.test(s)
}

// A refusal to fund this turn blocks even the chat request. Questions
// about pricing still permit conversation, never a paid Studio operation.
export function declinesCharge(text: string) {
  const s = compact(maskAuthorQuotations(text).masked).replace(/会不会|要不要|需不需要|能不能|可不可以/gu, '')
  return /(?:别|勿|莫|不(?:要|用|许|可|能|准|想|愿意|允许|需要|希望)?|禁止|无需|避免|拒绝|没同意)[^,。!?;、]{0,18}(?:扣(?:钱|除|款|费|分|点|我|积分|额度)|收费|付费|花钱|消费|花费|计费|占用额度|用掉额度|产生费用|(?:消耗|耗费|占用|用掉|使用|用|花)(?!了|过|量|多少)[^,。!?;、]{0,10}(?:余额|点数|次数|费用|额度|积分|代币|credits?|tokens?))/iu.test(s)
    || /(?:只用免费|只要免费|免费才|免费的话|如果免费|除非免费|不花钱才|收费就|要钱就|扣费就|要花钱就|免费的?就)/u.test(s)
}

export function refusesSpending(text: string) {
  const s = compact(text)
  return /(?:别|勿|莫|不(?:要|用|许|可|能|准|想|愿意|允许|需要|希望)?|禁止|无需|避免|拒绝|没同意).{0,18}(?:扣(?:钱|除|款|费|分|点|我|积分|额度)|收费|付费|花钱|消费|花费|计费|占用额度|用掉额度|产生费用|(?:消耗|耗费|占用|用掉|使用|用|花).{0,10}(?:余额|点数|次数|费用|额度|积分|代币|credits?|tokens?))/iu.test(s)
    || /(?:只用免费|只要免费|免费才|免费的话|如果免费|除非免费|不花钱才|收费就|要钱就|扣费就|要花钱就|免费的?就|(?:会不会|是否|需要|要不要).{0,8}(?:收费|付费|计费|扣费|扣钱|花钱|花费|积分|额度))/u.test(s)
}

// A retraction can follow an otherwise complete command. Keep cancellation
// verbs scoped to the request itself ("取消阴影" is a valid art direction).
function retracted(s: string) {
  return /(?:^|[，,。.!！;；、])(?:那就|那|还是|请|先|算了[，,]?)?(?:算了|停一下|停下|等一等|等等|不(?:发|传|画|做|搜|查|用|改|执行|提交)了|(?:撤销|取消|停止|撤回|作废|暂停)(?:刚才的?|此次|这[次条个份]的?|本次|上[一条]的?)?(?:操作|指令|请求|发送|提交|执行|任务|生成|绘制|修改|编辑|改图|上传|派发)?)(?:了|吧|啊|呀)?(?:[，,。.!！;；、]|$)/u.test(s)
}

function paused(s: string) {
  return retracted(s) || /(?:等我|等(?:待)?(?:一下|一等|确认|批准|同意|授权|通知|回复)|待我|等到|先征求|先问我|先让我|问过我|我说可以|我点头|经我|待确认|确认(?:后|了|再|之前|以后)|同意后|批准后|授权后|先缓|搁置|暂缓|先放着|先等等|暂时先不|别急着|先别急|先不急|先讨论|只讨论|先聊聊|只是举例|仅供参考|只是示例|只做示范|只拟稿|先拟好|先给我看|仅供讨论)/u.test(s)
}

// Veto only. Declining a handoff does not decline saving in the author's
// own plan folder. Never use this as evidence to select a book or operation.
export function planWriteOnHold(text: string, replacesOriginal = true) {
  const s = compact(text)
  if (paused(s)) return true
  // A scoped restriction in a compound request belongs to the model's
  // per-object instructions. Only a standalone stop applies across objects.
  const clauses = s.split(/[,。.!?;]+/u).filter(Boolean)
  return clauses.some(clause => {
    const veto = /(?:不要|不用|不许|不必|不需要|禁止|无需|勿|别|先不|暂不|不)(?:再|直接|现在|立即|帮我|给我|自动|实际){0,3}(保存|写入|存入|写进|落库|覆盖|改动原稿)/u.exec(clause)
    if (!veto) return false
    if (veto[1] === '覆盖' || veto[1] === '改动原稿') return replacesOriginal
    return clauses.length === 1 || clause === veto[0]
  })
}

export function workOnHold(text: string) {
  const s = compact(text)
  return paused(s)
    || /(?:暂时?|先|现在|目前|这次|还)?(?:别|不要|不必|不用|不准|不许|不允许|禁止|勿|无需|暂不|先不|还不|不想|不需要|不能)(?:马上|现在|直接|真的?|实际|立即|帮我|给我|急着|动手|开始|主动|再|去){0,4}(?:发(?:送|出|给|过去|往)?|派发|委派|下达|转交|转发|交给|查(?:询)?|检索|搜(?:索)?|联网|上网|运行|动手|执行|下单|操作|开工|提交|调用|启动|开始|生成图片|出图|开画)(?:了|啊|吧|呀|哦|呢|哈|啦|[，,、！!？?。.;；]|$|任务|请求|指令|会话|消息|提示词|给|到|任何|出去|出来|工具|模型|网上|一下)/u.test(s)
    || /(?:暂时|先|现在|还|目前)(?:别|不)(?:发|交|派|查|搜|上网|联网|执行|开始|运行|启动|下单|生成|动手|制作|画|做|用|提交)/u.test(s)
    || /(?:稍后|晚点|明天|后天|改天|回头|以后|过一会|一会儿|下次|之后).{0,12}再(?:发|查|搜|交|做|画|生成|运行|开始|执行|动手|提交)/u.test(s)
}

export function privateAttachment(text: string) {
  const s = compact(text)
  return workOnHold(s)
    || /(?:别|勿|不要|不用|不许|先不|暂不|禁止|不再|不必)(?:再|把|将|帮我|直接|给我|急着|往外|向外|现在|上传|对外){0,3}(?:发|传|给别人看|给其他人看|给他人看)|(?:附件|图片|文件|稿子|文档|材料|图)不(?:传|发|给|交)/u.test(s)
    || /(?:不(?:要|用|许|能|可|想|准|必|允许|希望|需要)?|别|禁止|勿|无需|拒绝).{0,25}(?:上传|传给|转发|外发|外传|提交|发送|发给|发到|发去|交给|发出|上云|泄露|提供给|给模型|调用模型|模型读|模型看|模型用|给AI|读|看图|查看|参考|解析|处理|打开|访问|使用|利用|读取|保存|分析|看附件|看文件)|只在本地|仅限本地|仅本地|只存本地/iu.test(s)
}

// Only a current, explicit handoff uses Studio's original-file upload.
// This is a routing hint. The server resolves and checks the target and
// verifies the actual file bytes again inside the admission transaction.
export function requestsWritingAttachments(text: string): boolean {
  if (!text.trim() || text.length > 4000 || privateAttachment(text) || asksAboutWorkCost(text) ||
      refusesSpending(text) || recallsWork(text)) return false
  const { masked, quoted } = maskAuthorQuotations(text)
  if (quoted.some(span => !span.closed) || quoted.filter(span => span.kind === 'title').length > 1) return false
  const s = compact(masked).replace(/^(?:小墨,?|请你?|帮我|麻烦你?|给我|替我|为我|现在|直接|先){0,6}/u, '')
  if (!s || /[?？]|^(?:可否|能否|如果|假如|例如|比如|假设|听说|我想知道|能不能|可不可以|怎么|如何|是否|告诉我|解释|只在|翻译|改写这句话)|(?:可以吗|行吗|好吗|好不好|教程|收费吗|示例|举例|审批|批准|恢复任务|接管|追加一句|补充一句|授权|验证码|重置卡|发布作品|直接发布|私信|到社区|发帖)/u.test(s)) return false
  if (/(?:不|别|勿|禁止|无需|取消|暂停|放弃|撤回).{0,12}(?:交给|转给|转交|上传|导入|发给|派给|运行|交办|委托|提取|写入|创建|新建|处理)/u.test(s)) return false
  const file = /(?:附件|原件|原文档|文件|文档|原稿|稿件|手稿|书稿|资料包|图片|参考图|这[份个张几两]图|这几张图|压缩包|txt|docx?|pdf|zip|markdown)/iu.test(s)
  if (/(?:\b|^|[,.，。])(?:新建|创建|新开|另开|单独开)(?:一[个条本部])?(?:新的?)?(?:作品|书|小说|长篇|(?:写作|任务|创作)?会话)/u.test(s)) return file
  if (/^(?:把|将|请|让|用|在|发给|转发|发送|给|交给|交由|委托|交办|提交|转交|转给|派给|导入|按|参考|根据|基于|从|提取|读取|上传|使用|写入|在创作区|同步|学习)/u.test(s)) {
    if (/^在(?:当前的?|原来?的?|这个)?(?:任务|创作|写作)(?:会话|窗口|对话)(?:中|里)?(?:查阅|查看|提取|读取|打开|阅读|审阅|整理|检查|分析)/u.test(s)) return file
    if (/(?:交给|交由|委托|交办|转给|转交给?|派给|发给|发送到|提交给?|让|上传到|送到)(?:这[个条]|原来?的?|当前的?|新的?|指定的?)?(?:任务|创作|写作)?(?:对话|会话|助手|窗口)|(?:交给|让|转交给|发给)(?:创作|写作)(?:Agent|智能体|任务)/iu.test(s)) return file
    if (/^(?:在创作区)?导入/u.test(s) || file && /(?:导入|写入|录入|批量入库|提取.{0,8}(?:文笔|风格)|学习.{0,8}(?:文笔|风格))/u.test(s)) return true
    return file && /(?:写|续写|改写|修订|批量复查|润色|生成|拆分|整理并保存)(?:好|一[个篇段本]|第.{1,7})?(?:章节?|正文|大纲|细纲|卷|文笔|技能|人物设定)/u.test(s)
  }
  return false
}

export function addressedText(raw: string, name: string) {
  // Nicknames are untrusted. In particular, a name must never consume a
  // negation, a condition or a quote and turn it into an instruction.
  const reserved = /(?:不|别|禁|勿|取消|停止|先等|等我|假如|如果|例如|比如|举例|假设|无需|暂缓|示例|[「“"『])/u
  // Match only the salutation. Keep the original spelling of the message
  // and of any user-selected nickname, including longer names like Moki Lee.
  const wake = /^(?:小墨|moki)/iu.exec(raw)?.[0]
  for (const alias of [name, wake]) {
    if (!alias || !raw.startsWith(alias) || reserved.test(alias) || workOnHold(alias) || refusesSpending(alias)) continue
    const rest = raw.slice(alias.length)
    if (alias === wake) {
      const separator = /^(?:[，,、。！？!?：:~～\s]|\.(?=\s|$))+/u
      if (!rest || separator.test(rest)) return rest.replace(separator, '')
    }
    if (/^[，,、\s]/u.test(rest)) return rest.replace(/^[，,、\s]+/u, '')
    // The fixed wake name also works in ordinary unpunctuated Chinese.
    // Never cut arbitrary custom names out of the start of an author's text.
    if (alias === wake && /^(?:帮我|替我|麻烦你|请你|记住[，,:：]|提醒我|不用提醒了|改到(?:今天|明天|后天|下周)|(?:每天|今晚|晚上|明天).{0,26}(?:别打扰|免打扰)|(?:今天|明天|后天|明早|今晚|下周|每天|每周).{0,16}提醒我)/u.test(rest)) return rest
  }
  return raw
}
