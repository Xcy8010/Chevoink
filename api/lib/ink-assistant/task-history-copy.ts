import { projectAgentAuthorParts, projectAgentToolSummary } from '../../../shared/agent-author-view.js'
import { getAgentToolPresentation } from '../../../shared/agent-tool-presentation.js'
import { protectedCopy } from './disclosure.js'
import type { HistoryRow } from './task-history-rows.js'
import { catalogTools } from './read-policy.js'

const hidden = '〔已隐藏〕'
const string = (value: unknown) => typeof value === 'string' ? value : ''
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const objects = (value: unknown) => Array.isArray(value) ? value.map(object) : []
const label = (dict: Record<string, string>, value: unknown) =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(dict, value) ? dict[value] : ''
const statuses = { running: '执行中', success: '成功', failed: '失败', denied: '未获允许', stopped: '已中断',
  completed: '已完成', paused: '已暂停', cancelled: '已取消', pending: '待处理', in_progress: '进行中' }

// Filter before excerpting so a page boundary cannot cut the label off a
// credential. Tool payloads, URLs and raw exceptions are never source text.
export function publicText(value: unknown) {
  const text = string(value).replace(/\p{Cf}/gu, '')
  if (!text) return ''
  const compact = text.normalize('NFKC').replace(/\s+/gu, '')
  if (protectedCopy(compact) || /动态码|校验码|认证码|安全码|短信码|登录链接/u.test(compact)) return hidden
  if (/<\/?(?:system|developer|reasoning|analysis|think|tool_call|tool_result)|(?:system|developer|assistant):|(?:系统|开发者)(?:消息|提示词|指令)|思考链|隐藏推理|(?:prompt|tool_calls?|reasoning_content|chain_of_thought|runId|callId|novelId|sessionId|modelConfigId|taskRootId|providerId|userId|snapshot)["']?[:=]/iu.test(compact)
    || /(?:密码|密钥|私钥|口令|令牌|凭据|验证码|签名|授权码|身份证|银行卡|password|passwd|secret|authorization|api[-_]?key|bearer|token|signature|cookie|sk[-_]|(?:https?|file|data):|\/api\/uploads\/|www\.|@|[a-z0-9_-]{26}|(?:\d[-().+]?){10})/iu.test(compact)
    || /Claude|Anthropic|OpenAI|Gemini|DeepSeek|ChatGPT|GPT[-_.\d]|Qwen|Doubao|字节跳动|豆包|通义千问|硅基流动|模型供应商/iu.test(compact)
    || /(?:credits?|额度|余额|点数|用量|剩余字数|剩余量|可用字数|账户|账号|银行卡|会员到期|手机|联系方式|收货地址|邮箱|微信号|QQ号|订单号|交易号|支付金额)/iu.test(compact)) return hidden
  return text
}

function todos(items: unknown) {
  return objects(items).map(row => [label(statuses, row.status), publicText(row.content), publicText(row.reason)]
    .filter(Boolean).join(' ')).join('\n')
}

function toolDisplay(value: unknown) {
  const display = object(value)
  const title = publicText(display.chapterTitle ?? display.title)
  switch (display.kind) {
    case 'todoList': return todos(display.items)
    case 'question': {
      const questions = objects(display.questions)
      const replies = Array.isArray(display.answers) ? display.answers : [display.answer]
      return (questions.length ? questions : [display]).map((q, i) => [publicText(q.question),
        objects(q.options).map(option => publicText(option.label)).filter(Boolean).join('、'),
        replies[i] ? '作者回答 ' + publicText(replies[i]) : display.cancelled ? '已取消' : display.unanswered ? '未获回答' : '']
        .filter(Boolean).join('\n')).join('\n')
    }
    case 'chapterDiff': case 'planDiff': return [title,
      display.kind === 'chapterDiff' ? display.appliedDirectly ? '已直接写入' : '未直接写入' : publicText(display.beforeTitle),
      '修改前\n' + publicText(display.before), '修改后\n' + publicText(display.after)].filter(Boolean).join('\n')
    case 'planRename': return publicText(display.beforeTitle) + ' → ' + title
    case 'planDelete': case 'chapterRef': case 'sessionRename': case 'memoryCard': return title
    case 'changeSet': return [label({ draft: '草案', approved: '已确认', applying: '应用中', applied: '已应用',
      conflicted: '存在冲突', failed: '失败', rolled_back: '已回退' }, display.status),
    ...objects(display.patches).map(patch => (patch.selected ? '已选预览 ' : '未选预览 ') +
      publicText(patch.beforePreview) + ' → ' + publicText(patch.afterPreview))].join('\n')
    case 'readSources': return objects(display.items).map(item => publicText(item.title)).join('、')
    case 'viewedImage': return publicText(display.description)
    case 'markdown': return publicText(display.markdown)
    case 'plan': return [publicText(display.summary), ...objects(display.steps).map(step =>
      [publicText(step.title), publicText(step.detail)].filter(Boolean).join(' '))].join('\n')
    case 'qualityReport': return display.appliedBodyChange ? '正文已有改动' : ''
    default: return ''
  }
}

function reason(value: unknown) {
  const raw = string(value)
  if (/超时|timeout|timed? out/iu.test(raw)) return '请求超时'
  if (/网络|连接中断|connection/iu.test(raw)) return '连接中断'
  if (/权限不足|未经授权|无权访问/u.test(raw)) return '权限不足'
  if (/保存冲突|版本冲突|内容已(?:经)?变化/u.test(raw)) return '内容有变化，保存时发生冲突'
  if (/余额不足|额度不足|用量已满/u.test(raw)) return '可用额度不足'
  const safe = publicText(raw)
  return safe && safe !== hidden && /[\p{Script=Han}]/u.test(safe) &&
    !/[{}\\]|(?:Error|Exception|HTTP|P\d{4}|stack|provider|model|request[_-]?id)\b/iu.test(safe)
    ? safe.slice(0, 320) : '没有可展示的详细原因'
}

// Reading a task log is not a new grant to see the before/after contents
// of an edited chapter, a saved plan or another protected resource.
const readableTools = new Set<string>(catalogTools)
export function historyPayloadTools(row: HistoryRow) {
  const { toolName, display, summary } = row.data
  if (row.kind !== 'tool' || !display && !summary) return []
  const name = string(toolName)
  const kind = string(object(display).kind)
  const tools = new Set<string>()
  if (readableTools.has(name)) tools.add(name)
  if (kind === 'chapterDiff' || kind === 'changeSet' || name === 'project_search') tools.add('chapter_read')
  if (kind === 'chapterRef') tools.add('chapter_list_summaries')
  if (['plan', 'planDiff', 'planRename', 'planDelete'].includes(kind) || name.startsWith('plan_')) tools.add('plan_read')
  if (kind === 'memoryCard' || name.startsWith('memory_')) tools.add('memory_search')
  if (kind === 'viewedImage') tools.add('view_image')
  if (name.startsWith('style_')) tools.add('style_profile_get')
  if (name.startsWith('skill_')) tools.add('skill_catalog')
  if (name.startsWith('research_report_')) tools.add('research_report_read')
  if (name.startsWith('research_dossier_')) tools.add('research_dossier_get')
  if (name.startsWith('quality_')) tools.add('quality_report_get')
  return [...tools]
}

export function historyText(row: HistoryRow) {
  const { data } = row
  const tool = getAgentToolPresentation(string(data.toolName)).label
  switch (row.kind) {
    case 'user': return publicText(data.text)
    case 'assistant': {
      const [part] = projectAgentAuthorParts([{ type: 'text', text: string(data.text) }])
      return part?.type === 'text' ? publicText(part.text) : ''
    }
    case 'tool': {
      if (/^(?:account_|credit_|billing_|user_|model_|profile_|read_file$)/u.test(string(data.toolName))) return [tool, label(statuses, data.status)].join(' ')
      const summary = projectAgentToolSummary(string(data.summary), string(data.status))
      return [tool, label(statuses, data.status), publicText(summary), toolDisplay(data.display)].filter(Boolean).join('\n')
    }
    case 'failure': return label(statuses, data.status) + '，' + reason(data.text)
    case 'todo': {
      try { return todos(JSON.parse(string(data.text))) } catch { return '' }
    }
    case 'permission': {
      const deadline = Date.parse(string(data.expiresAt))
      if (Number.isFinite(deadline) && deadline <= Date.now()) return ''
      return [tool, '等待作者确认', Number.isFinite(deadline) && new Date(deadline).toISOString()].filter(Boolean).join(' ')
    }
    case 'attachment': return [publicText(data.name), data.kind === 'image' ? '图片' : '文件',
      typeof data.size === 'number' && data.size >= 0 ? data.size + ' 字节' : ''].filter(Boolean).join(' ')
  }
}
