// Only verify legacy, already journaled authorizations. Never select a new task from message text.
import { asksAboutWorkCost, refusesSpending, workOnHold } from '../../../shared/ink-work-intent.js'

type Intent = {
  scope: 'current' | 'previous' | 'named' | 'unspecified'
  book?: string
  title?: string
  inspectOnly?: true
  needsSupplement?: true
}

// Only a reference to existing work and a direction to continue it can
// authorize a plain resume. Keep other instructions intact for clarification.
const target = /(?:会话|对话|窗口|任务|工作点|断点|进度|检查点|中断|打断|暂停|停下|停在|未完成|没(?:有)?(?:做|写|干|处理|执行|完成|弄)|剩下|剩余|余下)/u
const action = /(?:恢复|续跑|接续|继续|接着|接上)/u
const takeOver = /(?:接手|接管)/u
const modifiers = /(?:麻烦你?|请你?|帮我|替我|给我|为我|现在|直接|马上|立即|就|再|你|来|去|把|将|让|从|在|到|对|按照?|依照|沿用|沿着|根据|先|只)/uy
const references = /(?:当前|这个|这次|这条|这里|本次|本|最近一次|最后一次|上一条|上一个|上一次|上回|上次|上个|刚才|刚刚|原本|原来|原先|原有|原|之前|先前|那个|那条|那次|同一个|同一|已有|现有|已经|已|保存好?|最后|《作品》|「会话」)/uy
const places = /(?:创作区|创作|写作|作品|对话|会话|窗口|任务|工作点|工作|进度|位置|断点|检查点|上下文|要求|计划|指令|步骤|内容|地方|里面|那里|剩下|剩余|余下|部分|这部分|那部分)/uy
const state = /(?:未完成|尚未|没有|还没|没|暂停|中断|打断|停下|停在|停了|断掉|断开|被|了)/uy
const verbs = /(?:接手|接管|恢复|继续|续跑|接续|接着|重新接上|接上|找回|找出|找到|回到|定位到|取回|切回|回去|执行|完成|处理|做|干|写|跑|弄|往下|下去|起来|完)/uy
const filler = /(?:和|并且|并|然后|接下来|的|地|着|里|中|上|处|时|一下|吧|呀|啊|啦|哦|[，,。.!！、：:；;])/uy
const noReplay = /^(?:不要|不用|别|无需|不必)(?:重复|重做|重来|重跑|从头(?:开始|再来|做|写))(?:已(?:经)?(?:完成|做完|写完)的?(?:部分|内容)?)?$/u

function recognizedPrefix(body: string) {
  let index = 0
  while (index < body.length) {
    const token = [references, places, state, verbs, modifiers, filler].find(pattern => {
      pattern.lastIndex = index
      return pattern.test(body)
    })
    if (!token) break
    index = token.lastIndex
  }
  return body.slice(0, index)
}

export function resumeIntent(text: string): Intent | undefined {
  const raw = text.trim()
  if (!raw || raw.length > 640 || /[\r\n\p{Cf}]/u.test(raw)) return
  const books = [...raw.matchAll(/《([^《》「」]{1,160})》/gu)]
  const titles = [...raw.matchAll(/「([^「」《》]{1,160})」/gu)]
  if (books.length > 1 || titles.length > 1) return
  const refs = raw.replace(/《[^《》「」]{1,160}》|「[^「」《》]{1,160}」/gu, '')
  if (/[《》「」“”‘’『』"'\x60?？]/u.test(refs) || workOnHold(refs) || refusesSpending(refs) || asksAboutWorkCost(refs)) return
  const body = raw.replace(/《[^《》]{1,160}》/u, '《作品》').replace(/「[^「」]{1,160}」/u, '「会话」')
    .replace(/\s+/gu, '').replace(/^小墨[，,、]?/u, '').split(/[，,。.!！；;]+/u)
    .filter(part => part && !noReplay.test(part)).join('，')
  if (/(?:不要|不用|不必|不能|暂不|不许|不想|先不|别|勿|取消|拒绝|禁止|无需|如果|假如|假设|比如|举例|是否|能否|吗|怎么|如何|建议|提醒|等我|算了|什么意思|表示什么|要不要|能不能|可不可以)/u.test(body)) return
  // “继续暂停任务” is a hold, “继续暂停的任务” identifies a pause.
  if (/(?:继续|接着|，)(?:先|再)?(?:暂停|中断)(?!的|了|[中在])/u.test(body)) return
  const prefix = recognizedPrefix(body)
  const take = takeOver.test(prefix)
  if (!target.test(prefix) || !action.test(prefix) && !take) return
  const book = books[0]?.[1].trim()
  const title = titles[0]?.[1].trim()
  if (books.length && !book || titles.length && !title) return
  const current = /(?:当前|这个|这条|本次|本会话|这里)/u.test(prefix)
  const previous = /(?:上一次|上次|上回|上一个|上一条|上个|刚才|刚刚|原来|原先|原(?:会话|任务|对话)|之前|先前|那个|那条|最近一次)/u.test(prefix)
  const finish = /(?:完成|做完|写完|跑完|执行完)(?:剩下|剩余|余下|未完成|上次|原任务)/u.test(prefix)
  return {
    scope: title ? 'named' : current ? 'current' : previous ? 'previous' : 'unspecified',
    ...(book && { book }), ...(title && { title }),
    ...(take && !action.test(prefix) && !finish && { inspectOnly: true }),
    ...(prefix.length !== body.length && { needsSupplement: true }),
  }
}
