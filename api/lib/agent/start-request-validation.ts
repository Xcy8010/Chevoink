import { z } from 'zod'
import { MAX_AGENT_FILE_COUNT, MAX_AGENT_IMAGE_COUNT, MAX_AGENT_RUN_PROMPT_CHARS } from '../../../shared/contracts/agent-attachments.js'
import { startAgentLoopRunSchema } from '../../../shared/contracts/schemas.js'
import { DataAccessError } from '../prisma.js'

// Only these schema-owned names are permitted in diagnostic logs. Never emit a
// Zod issue's message, input, user-supplied value, URL, prompt or credentials.
const paths = new Set([...Object.keys(startAgentLoopRunSchema.shape), 'id', 'kind', 'name', 'url', 'size', 'text', 'start', 'end'])
const fieldMessage = (issue: z.ZodIssue): string => {
  switch (issue.path[0]) {
    case 'prompt': return issue.code === 'too_big'
      ? `消息和引用内容合计超过 ${MAX_AGENT_RUN_PROMPT_CHARS.toLocaleString('zh-CN')} 字，请拆成几条消息发送。原内容仍在草稿中。`
      : '请输入想让小墨完成的内容后再发送。'
    case 'attachments': {
      if (issue.path.length === 1 && (issue.code === 'too_big' || issue.code === 'custom'))
        return `每条消息最多可附 ${MAX_AGENT_IMAGE_COUNT} 张图片和 ${MAX_AGENT_FILE_COUNT} 个文件，请分开发送。原附件仍在草稿中。`
      if (typeof issue.path[1] === 'number') return `第 ${issue.path[1] + 1} 个附件的信息无法识别，请重新添加该附件后发送。其余内容仍在草稿中。`
      return '附件列表无法识别，请刷新创作区后检查附件。原内容仍在草稿中。'
    }
    case 'selection': return '选中的作品内容过长或位置已变化，请重新选取后发送。原消息仍在草稿中。'
    case 'sessionId': case 'novelId': return '暂时无法识别当前作品或对话，请刷新创作区后重新发送。'
    case 'chapterId': return '当前章节信息已变化，请重新打开章节后发送。'
    case 'resumeRunId': return '暂时无法识别要继续的任务，请刷新对话后重试。'
    case 'modelTier': case 'customModelId': case 'reasoningEffort': return '当前模型或推理档位无法识别，请重新选择后发送。'
    case 'pinnedSkillIds': return '本条消息指定了过多技能或技能信息已变化，请检查后发送。'
    case 'pinnedSubagentId': return '指定的子 Agent 无法识别，请重新选择后发送。'
    case 'publicWebQuestion': return '联网验证的问题为空或过长，请检查问题后发送。'
    default: return '暂时无法处理这条消息的设置，请刷新创作区后重试。原内容仍在草稿中。'
  }
}

/** Validate once at the original HTTP admission boundary, before task creation.
 * Trimming is exactly what the route already does before admission. Moving it
 * before max-length validation accepts surrounding whitespace without dropping
 * any user intent, requiring a resend or touching a model. */
export function parseAgentStartRequest(body: unknown, requestId: string): z.output<typeof startAgentLoopRunSchema> {
  const input = body && typeof body === 'object' && !Array.isArray(body) && 'prompt' in body && typeof body.prompt === 'string'
    ? { ...body, prompt: body.prompt.trim() } : body
  const parsed = startAgentLoopRunSchema.safeParse(input ?? {})
  if (parsed.success) return parsed.data
  console.warn('[agent-start-validation]', JSON.stringify({ requestId, fields: parsed.error.issues.map(issue => ({
    path: issue.path.map(part => typeof part === 'number' ? part : typeof part === 'string' && paths.has(part) ? part : 'unknown').join('.'), code: issue.code,
  })) }))
  throw new DataAccessError(400, 'VALIDATION_ERROR', fieldMessage(parsed.error.issues[0]))
}
