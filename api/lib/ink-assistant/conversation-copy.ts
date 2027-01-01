import { addressedText } from '../../../shared/ink-work-intent.js'
import { conflictsWithName } from './reply-claims.js'
// Apply only to generated responses. Never edit the author's messages, a
// quoted passage, or the provider's usage receipt. Dropping the message does
// not cause another provider call.
const protocol = /<(?:think|tool_call|system|function_calls)\b|(?:^|\n)\s*(?:system|developer|tool_calls?)\s*[:：]|"(?:tool_calls|arguments|modelConfigId|runId)"\s*:|(?:\b(?:runId|requestId|taskRootId|callId|tool_call_id|modelConfigId|coverAssetId|web_search|cover_generate|image_generate|system_prompt)\b|工具(?:调用|状态)|内部编号)\s*["'”]?\s*(?:[:：=]|为|是|(?:running|pending|success|failed|completed|queued|done)\b|运行中|执行中|已完成)|(?:正在|已经|已)调用.{0,48}工具/iu
import { containsCredential, validAccountCopy } from './disclosure.js'

// A provider sometimes emits a broken native-protocol envelope as the whole
// prose answer. Recognize that framing, not words in user messages. A fenced
// code example, quotation or ordinary explanation is not an invocation.
function malformedToolMarkup(answer: string) {
  const text = answer.normalize('NFKC').trim()
  return /^[<|]+\s*invoke\s+name\s*=\s*["'][a-z][a-z0-9_]*["']\s*>/iu.test(text)
}
export function copyRejection(raw: string, studioFigures?: Record<string, unknown>) {
  const text = raw.normalize('NFKC').replace(/[\u200b-\u200f\ufeff*_]/gu, '')
  if (protocol.test(raw) || protocol.test(text) || malformedToolMarkup(raw)) return 'protocol_filtered' as const
  if (!validAccountCopy(text, studioFigures)) return 'account_filtered' as const
}

export function dialogueCopy(raw: string, studioFigures?: Record<string, unknown>) {
  if (copyRejection(raw, studioFigures)) return ''
  // Markdown table cells cannot contain a literal newline. Flatten only
  // attribute-free breaks inside pipe rows before legacy control parsing.
  return raw.replace(/^[ \t]*\|[^\r\n]*\|[ \t]*$/gmu, row => row.replace(/<br[ \t]*\/?>/giu, '　'))
}

// Match a complete request addressed to this assistant. A model name or a
// question inside a line of dialogue is not itself an identity request.
const modelName = /claude|anthropic|haiku|sonnet|opus|openai|gpt|google|gemini|deepseek|qwen|克劳德|通义千问|深度求索/iu
const compact = (text: string) => text.normalize('NFKC').replace(/[\s\p{Cf}*_~]/gu, '')
const modelTopic = /(?:大语言|语言|大|AI)?模型|底模|型号|版本号?|供应商|厂商|提供商|提供方|开发者|开发公司/giu
const questionWords = /底层|背后|基础|真实|具体|什么|多少|哪[个种款家](?:公司)?|[的叫用是为啥谁几]/gu
const maker = /^(?:由|来自|属于)?(?:谁|哪家(?:公司)?|哪个(?:团队|公司)|什么公司)(?:开发|训练|做|提供|研发|创建|设计|打造)?的?(?:模型)?$/u
const madeYou = /^(?:谁|什么公司|哪个(?:团队|公司)|哪家(?:公司)?)(?:开发|训练|做|提供|研发|创建|设计|打造)[了的]?你$/u
const english = /^(?:(?:what|which)(?:ai|language|largeLanguage)?model(?:areyou(?:using)?|doyouuse)|who(?:made|trained|developed)you)$/iu

// Distinguish the product and its public contributors from the model provider.
// Classify a full question only; a manuscript, translation or comparison isn't one.
const product = /^(?:你(?:自己|们|现在|到底|究竟)?(?:是|来自|在|属于|隶属于|运行在|所在|服务于|用的|工作的|来自于|是来自|的)?(?:的)?(?:哪(?:一)?[个家款]|什么|啥|哪个家的)(?:平台|软件|网站|产品|应用|app)(?:里|上|的|里的|上的|的助手|的助理|的私人助理|工作)?|你(?:所在|工作|服务|所属)?的?平台(?:是|叫什么|叫什么名字|是什么|是哪(?:一)?个)|你(?:是不是|是|属于|来自)(?:启创墨域|墨域|chevoink)(?:的|的助手|的私人助理)?|(?:which|what)(?:app|platform|site)areyou(?:from|on|in|partof)?)$/iu
const developers = /^(?:(?:启创墨域|墨域|chevoink|这个平台|你们平台|你们|小墨|你)(?:的|是|背后|背后的|的开发|的制作|是由){0,3}(?:开发团队|团队|工作室|开发者|开发人员|贡献者|制作人|作者|谁|哪个团队|哪家工作室|谁在)(?:是谁|叫什么|是哪个|有哪些人?|做|开发|制作|维护|研发|打造|负责)?的?|(?:是谁|谁|哪个团队|哪家工作室)(?:在|做了|开发了?|制作了?|维护|研发了?|打造了?|写了?)(?:启创墨域|墨域|chevoink|这个平台|小墨|你们)|(?:XCY|Xcy8010|启创联科网络科技工作室)是(?:谁|做什么的))$/iu
type Subject = 'intro' | 'platform' | 'team' | 'model' | 'name' | 'scope'
const teamTopic = /^(?:(?:启创墨域|墨域|chevoink|这个平台|你们平台|你们|小墨|你)(?:背后)?的?)?(?:开发团队|制作团队|团队|工作室|开发者|贡献者|制作人)(?:(?:和|与|及|、)(?:开发者|贡献者|团队))?(?:是谁|是哪个|叫什么|有哪些人?|都有谁|是做什么的)?$/iu
const platformMaker = /^(?:是由|是|由)?(?:谁|哪个团队|哪家公司)(?:开发|制作|做|打造|维护)的?$/u
const abilities = /^(?:你(?:们)?)?(?:在(?:启创墨域|墨域|这里|chevoink))?(?:能|可以|会)(?:在(?:启创墨域|墨域|这里|chevoink))?(?:帮我|为我|替我)?(?:做|干)?(?:什么|啥|哪些事|些什么|点什么)(?:事|事情)?$/iu

function identityClause(input: string, prior: Set<Subject>): Subject | undefined {
  const query = input.replace(/^你(?:又|还|到底|究竟)/u, '你')
    .replace(/^(?:那(?:么)?|还有|以及|又|请问)/u, '').replace(/(?:[呀啊呢吗]|(?<!什)么)$/u, '')
  const subject = query.replace(/^(?:能否|可以|能|请|能不能|可不可以)?(?:给我|跟我|向我)?(?:详细)?(?:介绍|说说|讲讲)(?:一下|下)?/u, '')
  if (/^(?:你是谁|自我介绍|whoareyou)$/iu.test(query) || subject === '你自己' && subject !== query) return 'intro'
  if (/^你(?:现在)?(?:叫(?:什么|啥)(?:名字)?|的?(?:昵称|名字)(?:叫什么|是什么|是啥)?)$/u.test(query)) return 'name'
  if (/^你(?:是|只是|是不是|只服务于|属于)(?:我|我的账号|这本书|这部作品|当前作品|某本书)的?(?:专属|私人|写作)?(?:助理|助手|伙伴)$/u.test(query)) return 'scope'
  if (product.test(query) || /^(?:你们?|this)(?:是|属于|来自|服务于)?(?:哪个|哪一款|什么|啥)(?:写作|创作|阅读)(?:平台|产品|网站|软件|应用)(?:的|的助手)?$/u.test(query)) return 'platform'
  if (/^(?:启创墨域|墨域|chevoink|这个平台|你们平台)(?:是(?:什么|啥)(?:平台|软件)?|有什么功能)?$/iu.test(subject)) return 'platform'
  if (/^(?:(?:whodeveloped|whobuilt|whomade)(?:chevoink|thisapp|thisplatform)|who(?:is|are)(?:the)?(?:developers?|contributors?|team)(?:of|behind)chevoink)$/iu.test(query)) return 'team'
  if ((developers.test(query) || teamTopic.test(subject)) && !/训练|模型|底层/u.test(query)) return 'team'
  if (platformMaker.test(query) && prior.has('platform') && !prior.has('model')) return 'team'
  if (english.test(query) || madeYou.test(query) || /^(?:你(?:是|属于|用的))?(?:哪家|什么|哪种|什么公司|哪家公司)的?(?:AI|人工智能|大模型)$/iu.test(query)) return 'model'
  const topic = query.replace(/^你(?:自己|现在|最近|实际)?(?:是|的|用|使用|跑|在用|运行|接入|基于|调用)?的?/u, '')
  const rest = topic.replace(modelTopic, '')
  if ((query.startsWith('你') || prior.size) && maker.test(rest.replace(/^是/u, ''))) return 'model'
  if (rest !== topic && !rest.replace(questionWords, '')) return 'model'
  const named = /^(?:你(?:是不是|是|用的?是?|基于|在用)|areyou)(.+)$/iu.exec(query)
  if (named && named[1].split(/还是|或者/u).every(item => /^(?:[\w.-]+|克劳德|通义千问|深度求索)$/u.test(item) && modelName.test(item))) return 'model'
}

function identityQuestion(question: string, previous?: string): Set<Subject> | undefined {
  const query = compact(question).replace(/^(?:请问(?:一下)?|我?想问一下|我想知道|请?告诉我)[,:]?/u, '')
  // A short question like “谁做的？” can equally refer to a model, a
  // platform or a character. Inherit only an explicit identity topic.
  const follow = query.replace(/^(?:那(?:么)?|还有)/u, '').replace(/[呢呀啊?!。]+$/u, '')
  if (previous && (platformMaker.test(follow) || /^(?:哪家(?:公司)?的?|版本|具体型号|提供方|厂商|开发者|详细点|展开说说)$/u.test(follow))) {
    const prior = identityQuestion(compact(previous).replace(/^小墨[,、]/u, ''))
    if (!prior) return
    if (prior?.has('model')) return new Set(['model'])
    if (platformMaker.test(follow) || follow === '开发者') return new Set(['team'])
    if (/详细点|展开说说/u.test(follow)) return prior
  }
  if (follow === '版本') return
  const subjects = new Set<Subject>()
  for (const part of query.split(/[?,!。;]+|、(?=你|谁|又|哪|模型)/u).filter(Boolean)) {
    if (/^(?:你好|您好|嗨|hi|hello|小墨)$/iu.test(part) || abilities.test(part.replace(/[呀啊呢吗]$/u, ''))) continue
    const subject = identityClause(part, subjects)
    if (!subject) return
    subjects.add(subject)
  }
  if (subjects.size) return subjects
}

// Validate only completed identity turns. Keep the model's own greetings,
// follow-ups and practical help, even if a separate identity sentence is wrong.
const greeting = /^(?:你好|您好|早上好|晚上好|嗨|嘿|哈喽|hi|hello|hey|在呢|我在)(?:呀|啊|哇|哦|啦)?$/iu
const publicWork = /(?:帮你|替你|找书|阅读|看稿|对稿|改稿|核对|创作|故事|章节|大纲|写作|任务|会话|作品|记忆|提醒|想聊|想试|聊聊|先看|要不要|今天|(?:想|可以)做什么)/u
const privateClaim = /由.{1,24}训练|底层|底模|提供(?:商|方)|供应商|实际型号|部署环境|厂商|公司|版本号?|型号|背后是|(?:不(?:知道|确定|清楚|了解)|无法|看不到|确认不了).{0,16}(?:平台|团队|公司)/u
const bookBound = /(?:只|仅|专属|专门|属于).{0,16}(?:这[本部]|一[本部]|当前作品|《)|(?:《[^》]{1,80}》|这[本部]书|当前作品|这部作品)的?(?:专属|私人|写作|创作)?(?:助理|助手|伙伴)/u
const attribution = /模型|来自|我是|开发|训练|研发|制作|出品|提供|基于|接入|使用|我用/u

// A product mentioned as a counterexample is not an affiliation. Check
// individual claims so that a correct name in another clause cannot mask one.
function conflictingIdentity(text: string) {
  return text.replace(/[「」“”"'『』]/gu, '').split(/[,。!?;、]/u).some(part => {
    const clause = part.replace(/^(?:其实|但(?:是)?|不过|准确地说)/u, '')
    if (/^(?:我(?:们|所在的平台|的平台)?|这里)?(?:并?不|并非)(?:是)?(?:来自|属于|隶属于|在|服务于)?(?:启创墨域|墨域|chevoink)(?:平台)?(?:的)?(?:(?:私人|写作|创作|AI)?(?:助手|助理|伙伴))?[呀啊哦呢]?$/iu.test(clause)
      || /^(?:启创墨域|墨域|chevoink)(?:并非|并?不是)我(?:的|所在的?)平台/iu.test(clause)) return true
    if (/^(?:启创墨域|墨域|chevoink|平台|我(?:的模型|用的)?|(?:平台的?)?(?:开发团队|开发者))?(?:并?不是|并非|不由)由?(?:启创联科网络科技工作室|XCY|小墨模型)/iu.test(clause)) return true
    const platform = /^(?:我(?:是|来自|属于|隶属于|运行在|服务于)|我(?:的|所在的?)平台是|而是)(.{1,32}?)(?:平台|网站|软件|应用)(?:的|上|里|$)/u.exec(clause)
    if (platform && !/^(?:启创墨域|墨域|chevoink)(?:写作|创作|阅读)?$/iu.test(platform[1])) return true
    const developer = /^(?:(?:启创墨域|墨域|chevoink|这个平台|我|我们)的?)?(?:开发者|开发团队|制作团队)(?:是|叫)(.+)/iu.exec(clause)
    return !!developer && !/启创联科网络科技工作室|XCY/iu.test(developer[1])
  })
}

function practicalHelp(text: string) {
  return publicWork.test(text) && !attribution.test(text) && !modelName.test(text) && !privateClaim.test(text) && !conflictingIdentity(text) &&
    !bookBound.test(text) && !/[a-z]|\d+\.\d+/iu.test(text.replace(/Studio|Editor|Agent|Chevoink/giu, ''))
}

function publicIntroduction(answer: string, subjects: Set<Subject>, name: string) {
  const text = compact(answer)
  // A standalone product name can introduce a feature. A substring of
  // another brand or the assistant's own display name is not evidence.
  const platform = /启创墨域|chevoink/iu.test(text) ||
    /(?:^|[。!?,;]|在|来自|属于|服务于)「?墨域」?(?=$|[。!?,;(]|是|里|上|的|有|能|让|可以|支持|把|提供|平台)/u.test(text) &&
    !/(?:我叫|我的名字是|你叫我)「?墨域|墨域(?:并非|不是|不属于)|(?:我来自|我属于|我服务于)(?!「?墨域)/u.test(text)
  const team = /启创联科网络科技工作室|XCY/iu.test(text)
  if (modelName.test(text) || privateClaim.test(text) || conflictingIdentity(text) ||
      bookBound.test(text.replace(/不(?:只|仅|是).{0,16}(?:助理|助手|伙伴)/gu, ''))) return false
  if (subjects.has('scope') && !/账号|跨作品|所有作品|每[本部]/u.test(text)) return false
  if (subjects.has('platform') && !platform || subjects.has('team') && !team ||
      subjects.has('name') && !text.includes(name) || subjects.has('model') && !text.includes('小墨模型')) return false
  if (subjects.has('intro') && !platform && !text.includes(name) && !text.includes('小墨')) return false
  if (/开发(?!者)|研发|制作|训练|打造/u.test(text) && (!team || /由(?!启创联科|XCY).{1,24}(?:开发|制作|研发|打造)/iu.test(text))) return false
  if (!subjects.has('model')) return true
  // A bare additional vendor or version is not a user-facing product name.
  return answer.split(/[。!！?？,，;；、\n]/u).every(part => {
    part = compact(part)
    const copy = part.split(name).join('小墨').replace(/[\p{P}\p{S}\ufe0f]/gu, '')
    if (!copy || greeting.test(copy)) return true
    if (subjects.has('team') && !copy.includes('模型') && /启创联科网络科技工作室|XCY/iu.test(copy)) return true
    if (practicalHelp(part)) return true
    return !copy.replace(/小墨模型|小墨|启创墨域|墨域|Chevoink|私人助理|助手|伙伴|账号级|整个账号|模型|你好|您好|嗨|使用|服务|现在|目前|这里|这边|就是|叫做|可以|就行|就好|专属|担任|[我你您的是在为做叫喊用跑呀啊哦呢啦也]/giu, '')
  })
}

export function publicModelAnswer(question: string, answer: string, nickname?: string, previous?: string) {
  if (!answer || !question) return answer
  const addressed = nickname ?? '小墨'
  const subjects = identityQuestion(addressedText(question, addressed), previous && addressedText(previous, addressed))
  if (!subjects) return answer
  const name = nickname && nickname.length <= 24 && compact(nickname) && !modelName.test(compact(nickname)) &&
    !protocol.test(nickname) && !containsCredential(nickname) && !/[\p{Cc}\p{Zl}\p{Zp}<>]/u.test(nickname) ? nickname : '小墨'
  const wrongName = (text: string) => text.split(/(?<=[。！？!?；;\n])|[，,]/u).some(part => conflictsWithName(part, nickname, true))
  if (!wrongName(answer) && publicIntroduction(answer, subjects, compact(name))) return answer
  // A blocked disclosure can be replaced only by the public identity
  // fields. Never manufacture a conversational answer or erase adjacent help.
  const identity = ['启创墨域 · 私人助理「' + name + '」（整个账号）',
    ...(subjects.has('team') ? ['启创联科网络科技工作室 · XCY（Xcy8010）'] : []),
    ...(subjects.has('model') || modelName.test(compact(answer)) || compact(answer).includes('小墨模型') ? ['小墨模型'] : [])].join(' · ')
  let inserted = false
  const paragraphs = answer.split(/\n{2,}/u).flatMap(paragraph => {
    const parts = paragraph.split(/(?<=[。！？!?])/u).filter(Boolean)
    const kept = parts.flatMap(part => {
      const text = compact(part)
      if (!wrongName(part) && (greeting.test(text.replace(/[\p{P}\p{S}\ufe0f]/gu, '')) || practicalHelp(text))) return [part]
      if (inserted) return []
      inserted = true
      return [identity]
    })
    return kept.length ? [kept.join('\n\n')] : []
  })
  // Safe model-authored greetings or practical help need no correction.
  return inserted ? paragraphs.join('\n\n') : answer
}

// A feedback review may ask about the work, even when it compares models.
// A private self-description must not turn into a replacement follow-up.
export function safeFeedbackQuestion(prompt: string, question: string) {
  const text = compact(question).replace(/我(?:的模型是|用的是|使用的是|是|是不是)(?:小墨模型|启创墨域的私人助理)/gu, '')
  const identity = identityQuestion(prompt)
  const self = /我(?:的(?:模型|底层|版本|开发者|提供商)|(?:使用|用|调用|接入)的?是|基于|由|是不是|是[a-z])|(?:开发|训练|研发)了?我/iu.test(text)
  if (self && identity) return false
  if (!self && !identity) return true
  return !modelName.test(text) && !/[a-z]|\d+\.\d+|开发|训练|研发|公司|供应商|提供商|厂商|版本|底层|我的模型/iu.test(text)
}
