import { isLocalModelProvider } from '../../../shared/local-model.js'
import type { TaskSpec } from '../../../shared/contracts/index.js'
import type { ChatMessage } from '../ai-service.js'

// Local Qwen can stop after the opening example or go straight to a tool.
// Only guide an explicit saved detail plan grounded in the previous chapter.
export function localDetailPlan(task: TaskSpec, provider?: string | null, model?: string | null) {
  if (!isLocalModelProvider(provider ?? '') || !/qwen[-_. ]?3/i.test(model ?? '')
    || task.intent !== 'plan' || !task.scope.authorEffects?.artifact || task.goals.length !== 1) return false
  const goal = task.goals[0]
  return goal.length < 1000 && /细纲/.test(goal) && /上(?:一)?章/.test(goal) && /大纲/.test(goal)
    && /保存|存入|写入/.test(goal)
    && !/(?:不|别|勿|无需|省略|禁止|跳过|只给|仅给|不要|暂缓).{0,10}(?:进展|进度|汇报|说明|读取|查阅|保存|写入|存入|调用|工具|细纲|上章)|如果|先问|仅讨论|只讨论|[?？]/u.test(goal)
}

export const localPlanFormat = `需要汇报时，先写一行具体进展，再换行调用原生工具。每次进入新阶段都按这个顺序。格式示意，按实际任务替换：
我先读原文，核对来信落款。
<tool_call>
{"name":"chapter_read","arguments":{"chapterOrder":3}}
</tool_call>
只有全书章号时用 chapterOrder，不填 chapterId。保存细纲时把情节拆成具体的场景、行动、转折和章末悬念。`

function lastRead(messages: ChatMessage[], end: number) {
  const reply = messages[end - 1]
  const source = messages[end - 2]
  if (reply?.role !== 'tool' || !reply.verifiedRead || reply.argumentRejected || source?.role !== 'assistant'
    || source.toolCalls?.length !== 1 || source.toolCalls[0].id !== reply.toolCallId) return
  return source.toolCalls[0].name
}

// Only use paired, successful reads. Never add a message to stored history,
// a repair turn or a retry with a frozen provider payload.
export function localPlanProgress(messages: ChatMessage[], tools: readonly { function: { name: string } }[]) {
  const end = messages.length
  const request = messages[end - 1]
  if (request?.role === 'user' && typeof request.content === 'string'
    && /\b(?:plan_read|chapter_read|plan_save)\b/.test(request.content)
    && tools.some(tool => tool.function.name === 'plan_read')) {
    return { role: 'system' as const, content: '工具名称只是执行要求，仍要先写一句给作者看的具体进展，换行后再调用原生工具，不要只返回调用。' }
  }
  const last = lastRead(messages, end)
  const afterPlan = last === 'plan_read'
  if (!afterPlan && (last !== 'chapter_read' || lastRead(messages, end - 2) !== 'plan_read')) return
  if (!tools.some(t => t.function.name === (afterPlan ? 'chapter_read' : 'plan_save'))) return
  const start = end - (afterPlan ? 2 : 4)
  if (messages[start - 1]?.role !== 'user') return
  for (let i = start + 1; i < end; i += 2) {
    const read = messages[i]
    if (read.role !== 'tool' || !read.content.trim() || /"archivedToolOutput"\s*:\s*true|计划文件夹目前是空的|未找到 planId=|尚有后文；使用plan_read|后续还有内容，可继续用 offset|（本章暂无正文）/.test(read.content)) {
      return { role: 'system' as const, content: '资料未读全。先核对已有回执，按需回读归档或后续原文。没有读到实际结尾，不能声称已核对或凭空猜测。' }
    }
  }
  return { role: 'system' as const, content: afterPlan
    ? '刚才只查了计划，尚未核对原文。作者要求承接上章时，先用一句话说出已知的大纲要求和下一步要核对的内容，换行调用 chapter_read 核对上章。用全书章号 chapterOrder，不猜 chapterId。'
    : '先用一句话告诉作者本章准备怎样安排关键转折，给出明确的情节构想，随后换行调用 plan_save。大纲和上章结尾都已核实、作者仍要求保存时，细纲按「上章留下的局面 → 主角采取的具体行动 → 意外发现的物证或事实 → 真正原因和直接后果 → 留到下章的悬念」推进。把每处发现具体写出来，不重复目标。沿用上章已有物品，大纲要求暂不揭开的秘密继续保留。缺资料先补读。' }
}
