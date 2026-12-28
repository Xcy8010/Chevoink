import type { InkAction, InkReply, InkTarget } from '../../../shared/contracts/ink-assistant.js'
import { asksAboutWorkCost, refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'
import type { RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

type Chat = Extract<InkAction, { kind: 'chat' }>
type Order = Extract<InkAction, { kind: 'delegate' }> & { open?: InkTarget; supplement?: string }
type Clarify = InkReply & Pick<RecordEntry, 'targetQuestion'>

export function sensitiveOrder(order: string) {
  if (/(?:^|[，,。!！；;\n])\s*(?:请你?|帮我|直接|立即|先|再|把|并且|然后){0,3}(?:(?:切换|更改|设置|修改|改用|调整|开启|启用|停用|关闭)(?:当前|创作|内置|任务|的)?(?:模型|思考强度|目标模式|自动批准|免确认)|同意执行|允许执行|确认授权|授权执行|恢复上次任务|批准请求)/u.test(order)) return true
  return /^(?:请你?|帮我|麻烦你|替我|现在|立即|直接|自动|代我|先|再|把)?(?:取消订阅|取消授权|清空|删除作品|删除整本|重置|发给读者|发布作品|审批|授权|确认授权|同意授权|支付|购买|续费|同意执行|允许执行|解除限制|恢复上次任务|重启任务)/u.test(order) ||
    /(?:^|[，,。!！；;\n])\s*(?:确认|同意|允许|接受|批准|授权|继续|重试|恢复)(?:吧|了)?[！!。.\s]*$/u.test(order)
}

const choose = '请在要补充的会话里打开小墨，把这句补充发给我。'
const restricted = '这一步需要你在原会话里确认。'
const split = /^(?:这章继续写[，,]\s*)?(?:同时|并行|另外)?(?:再)?(?:另开|新开|新建|创建|单独开)(?:一[个条])?(?:新的?)?(?:创作|任务|写作)?(?:会话|对话|任务窗口)(?:来|去|帮我|负责)?[，,：:\s]*(.*)$/us
const supplement = /^(?:现在)?(?:(?:请)?(?:给|向)(?:当前|正在写的|正在进行的|原来?的?)?(?:创作|任务|写作)?(?:会话|任务)(?:里)?)?(?:立即|马上)?(?:补一句|补充(?:一句|说明|一下|一条|要求)?|追加(?:一句|说明|一条|要求)?|纠正一下)[，,：:\s]+(.+)$/us
const correction = /^(?:等等|等一下|等会儿)[，,：:\s]+((?:先别让|不要让|先别写|别把|别让|先不要写|先不要让|改成|换成).+)$/us
const follow = /^(?:再|另外|顺便|请|接下来|然后|等这章写完再)(?:帮我)?(?:核对|检查|修订|修改|整理|续写|润色|重写|写完|撰写|更新|列出|对照)(?:一下|一下子)?[^？?]{2,}$/u
const spoken = /^(?:交给|发给|让|请)(?:原来?的?|刚才的|上一个|这个|当前的?)(?:创作|任务|写作)?会话(?:来|去|帮我)?[，,：:\s]*(.+)$/us

// Only an instruction in the current author message can select a write.
// Never interpret a model answer, attachment, work excerpt or a tool argument.
export async function additionalOrder(studio: StudioBridge, owner: string, input: Chat, text: string,
  previous?: RecordEntry): Promise<Order | Clarify | undefined> {
  if (/[?？]\s*$|^(?:如果|要是|假设|举例|引用|比如|台词|模拟|能不能|可以吗)|(?:可以吗|行吗|如何|怎么样|好不好)[。！!]*$/u.test(text)) return
  const direct = text.replace(/^(?:请你?|帮我|麻烦你|替我)[，,\s]*/u, '')
  const book = /^(?:给|为|对|在)?《([^《》\n]{1,160})》(?:里|中|的)?[，,：:\s]*(.+)$/us.exec(direct)
  const body = book?.[2] ?? direct
  const fresh = split.exec(body)
  const live = supplement.exec(body) ?? correction.exec(body)
  const original = spoken.exec(body) ?? (book ? null : spoken.exec(text))
  const freshBookOrder = book && /^(?:续写|改写|重写|修订|润色|整理|核对|检查|生成章纲|撰写|编写|写出|完善)(?:一下)?[^？?]{2,}$/u.test(body)
  const followUp = !book && previous?.delivery && follow.test(direct)
  if (!fresh && !live && !original && !freshBookOrder && !followUp) return
  const order = (fresh?.[1] ?? live?.[1] ?? original?.[1] ?? body).trim()
  if (!order || order.length > 6000) return { text: '想交给创作会话做什么？' }
  if (workOnHold(order) || refusesSpending(text) || asksAboutWorkCost(text) || workOnHold(live ? order : text)) return { text: '还没有发给创作会话。' }
  if (sensitiveOrder(order)) return { text: restricted }
  const titles = [...new Set(Array.from(direct.matchAll(/《([^《》\n]{1,160})》/gu), hit => hit[1]))]
  if (titles.length > 1) return { text: '要把这件事交给哪一本书的会话？' }
  let novelId = input.novelId
  if (titles.length) {
    const hits = await studio.booksNamed(owner, titles[0])
    if (hits.length !== 1) return { text: hits.length ? '两部作品同名，想用哪一本？' : '你的作品里没找到这个书名。' }
    novelId = hits[0]
  }
  const prior = previous?.delivery?.target
  if (!novelId && prior && !book) novelId = prior.novelId
  if (fresh) {
    if (!novelId) return { text: '要给哪本书新开会话？' }
    const open = await studio.newTarget(owner, novelId, order)
    if (!open) return { text: '没有找到可以开会话的作品。' }
    return { kind: 'delegate', text: order, novelId, sessionId: open.sessionId, open }
  }

  const priorHere = prior?.novelId === novelId && prior
  const here = original && /^(?:交给|发给|让|请)?(?:这个|当前)/u.test(body)
  const previousOnly = original && !here || live && /^(?:现在)?(?:请)?(?:给|向)原/u.test(body)
  if (previousOnly && !priorHere) return { text: '你说的是之前哪个会话？告诉我作品名和会话名，我再转达。' }
  if (live && input.novelId && novelId !== input.novelId) return { text: choose }
  const active = input.novelId === novelId ? input.sessionId : undefined
  if (here && input.sessionId && !active) return { text: '当前会话和提到的作品不一致。想交给哪个会话？' }
  if (priorHere && active && active !== priorHere.sessionId && (followUp || live && !previousOnly && !body.includes('当前'))) {
    return { text: '刚才交办的会话和当前会话不同。想发给哪一个？' }
  }
  const session = previousOnly && priorHere ? priorHere.sessionId : here ? active : book ? undefined : active || (priorHere ? priorHere.sessionId : undefined)
  if (live && (!session || !novelId)) return { text: choose }
  if (!novelId && !book) return { text: '你想交给哪部作品里的会话？' }
  const target = session && novelId ? await studio.target(owner, novelId, session) : undefined
  if (session && !target) return { text: '刚才的会话已经找不到了，这条还没发。' }
  const options = target ? [target] : await studio.lookup(owner, undefined, novelId)
  if (!options.length) return { text: '这本书还没有可用的会话。想单独安排的话，可以说“给《书名》新开一个会话”，再告诉我要做什么。' }
  if (options.length > 1) return { text: '想交给哪个创作会话？', component: { kind: 'target', options },
    targetQuestion: { kind: 'delegate', text: order, novelId } }
  const [destination] = options
  const bound = { kind: 'delegate' as const, text: order, novelId: destination.novelId, sessionId: destination.sessionId }
  if (!live) return bound
  const run = await studio.liveRun(owner, destination)
  if (!run) return { text: '这条补充还没送到。原会话里没有能接收补充的进行中任务。' }
  return { ...bound, supplement: run }
}
