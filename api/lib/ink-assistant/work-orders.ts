import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import type { RecordEntry } from './store.js'

// The provider may narrow an instruction to an exact, visible author clause.
// Never take an isolated quotation, code sample or a suffix inside a negation.
// Confirm the same fragment again after the entire tool round has settled.
export function authorizedInstruction(text: string, instruction: string, entry?: RecordEntry, purpose?: 'cover' | 'delegate') {
  if (!instruction.trim() || instruction.length > 6000 || !text.includes(instruction)) return false
  const { masked, quoted } = maskAuthorQuotations(text)
  if (!masked.trim() || quoted.some(q => !q.closed)) return false
  if (instruction === text) {
    const other = entry?.tools?.steps.filter(step => step.state !== 'failed' && !(step.name === 'ink_studio' && step.state === 'ok') &&
      !(step.name === 'workspace_context' && step.readOnly && step.state === 'ok' && purpose === 'delegate') &&
      !(purpose === 'cover' && step.state === 'ok' && (['platform_help', 'workspace_context'].includes(step.name) ||
        step.name === 'assistant_memory_find' && step.readOnly && step.emptyBookMemory)) &&
      !['assistant_message_send', 'ink_tools', 'ink_find', 'studio_task_status', 'assistant_profile_get', 'chapter_read', 'studio_progress'].includes(step.name)) ?? []
    return !other.length || other.length === 1 && other[0].state === 'pending' &&
      ['studio_task_manage', 'studio_delegate', 'image_prepare', 'ink_studio', 'novel_initialize'].includes(other[0].name)
  }
  const index = text.indexOf(instruction)
  const end = index + instruction.length
  if (index !== text.lastIndexOf(instruction) || !masked.slice(index, end).trim()) return false
  if (quoted.some(q => q.start < index && index < q.end || q.start < end && end < q.end)) return false
  const boundary = /[，,。.!！？?；;、\n]/u
  return (!index || boundary.test(text.slice(0, index).trimEnd().at(-1) ?? '\n')) &&
    (end === text.length || boundary.test(text.slice(end).trimStart().at(0) ?? '\n') || boundary.test(instruction.at(-1)!))
}

export function sensitiveOrder(order: string) {
  if (/(?:^|[，,。!！；;\n])\s*(?:请你?|帮我|直接|立即|先|再|把|并且|然后){0,3}(?:(?:切换|更改|设置|修改|改用|调整|开启|启用|停用|关闭)(?:当前|创作|内置|任务|的)?(?:模型|思考强度|目标模式|自动批准|免确认)|同意执行|允许执行|确认授权|授权执行|恢复上次任务|批准请求)/u.test(order)) return true
  return /^(?:请你?|帮我|麻烦你|替我|现在|立即|直接|自动|代我|先|再|把)?(?:取消订阅|取消授权|清空|删除作品|删除整本|重置|发给读者|发布作品|审批|授权|确认授权|同意授权|支付|购买|续费|同意执行|允许执行|解除限制|恢复上次任务|重启任务)/u.test(order) ||
    /(?:^|[，,。!！；;\n])\s*(?:确认|同意|允许|接受|批准|授权|继续|重试|恢复)(?:吧|了)?[！!。.\s]*$/u.test(order)
}
