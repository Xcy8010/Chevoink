import type { StartAgentLoopRunRequest } from '../../../shared/contracts/index.js'
import type { ChatMessage } from '../ai-service.js'
import { readManagedImageDataUrl } from '../agent-attachment-storage.js'
import { DataAccessError } from '../prisma.js'

export const LIVE_INPUT_REPLY_GUIDANCE = '作者在任务进行中发来了补充。第一句直接回答作者的问题，或根据已知进度说清接下来会怎样处理这条补充。简短作答，不先复述任务或展开计划。此轮若未提供执行工具，只用自然语言回应，等恢复执行后再发起调用；不要输出 JSON、tool_call 代码块或模拟调用。回复后从已完成的进度继续原任务，工具权限与目标范围沿用原任务。'
export const LIVE_INPUT_RESUME_GUIDANCE = '刚才的插话已回应。以作者最新要求为准，从已保存的进度继续。若作者缩小范围、暂停某项工作或改变顺序，立即按新要求调整，不再执行被取消的旧步骤。不要重复写入已经完成的内容。若上一轮只有文字中的工具调用格式，那不是执行回执；仅按实际提供的工具完成未执行的步骤。'
export const LIVE_INPUT_CONTINUE_GUIDANCE = '作者只要求继续。直接从原任务的已保存进度接着做。像任务开头一样，用一句关于实际下一步的简短汇报开始，然后接着执行。无需单独确认，不重做已经完成的操作。'

export function liveInputReference(input: Pick<StartAgentLoopRunRequest, 'prompt' | 'chapterId' | 'selection'> & { referenceData?: string }) {
  const range = input.selection?.start !== undefined && input.selection.end !== undefined
    ? ` [${input.selection.start},${input.selection.end})` : ''
  return [input.prompt, input.referenceData, input.chapterId && `作者当前查看的章节 chapterId=${input.chapterId}。此位置仅供理解补充消息。`,
    input.selection?.text && `作者本次选区${range}：\n${input.selection.text}`].filter(Boolean).join('\n')
}

/** Keep a supplemental author's images on that message, not on the original goal. */
export async function buildGoalSteeringMessage(input: StartAgentLoopRunRequest, userId: string, visionEnabled: boolean): Promise<ChatMessage> {
  const attachments = input.attachments ?? []
  const images = attachments.filter(item => item.kind === 'image')
  const nativeImages = visionEnabled ? await Promise.all(images.map(item => readManagedImageDataUrl(item.url, userId))) : []
  if (nativeImages.some(item => !item)) throw new DataAccessError(409, 'GOAL_ATTACHMENT_UNAVAILABLE', '补充消息的图片无法读取，原消息已保留。')
  const text = [
    '[作者对当前目标的补充，不替换持久目标或扩大冻结权限]', liveInputReference(input),
    ...attachments.map(item => `${item.kind === 'image' ? '图片' : '文件'} ${JSON.stringify(item.name)}：${item.url}`),
    ...(images.length ? [visionEnabled ? '本消息图片像素已随消息发送。' : '先调用 view_image 读取本消息的图片，再执行有关操作。'] : []),
    ...(attachments.some(item => item.kind === 'file') ? ['先调用 read_file 读取本消息的文件；导入仍需遵循来源与审批约束。'] : []),
  ].join('\n')
  return { role: 'user', content: nativeImages.length
    ? [{ type: 'text', text }, ...nativeImages.flatMap(url => url ? [{ type: 'image_url' as const, image_url: { url, detail: 'auto' as const } }] : [])]
    : text }
}
