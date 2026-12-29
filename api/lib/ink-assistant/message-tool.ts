import { z } from 'zod'
import { inkTool } from './tool-contract.js'

const quickReply = z.string().trim().min(1).max(80).refine(text => !/[\p{Cc}\p{Cf}]/u.test(text))
export const assistantMessage = inkTool('assistant_message_send', '对话',
  '立即向当前账号的这段对话发送一条独立消息。可按需多次调用，分别发送自然确认、实际进度或已经核实的结果。仅发给当前用户；不用于外发或安排未来发送。已送达的文字不要在最终回复重复。询问、选择或建议时，可按实际需要附 quickReplies（1至8个，由你拟定用户可直接回复的短文字；不强制确认或取消）。每个按钮仅发送其可见文字作为用户新消息，不代表隐藏操作授权。问题本身用 text 表达。',
  z.strictObject({ text: z.string().trim().min(1), quickReplies: z.array(quickReply).min(1).max(8)
    .refine(items => new Set(items).size === items.length).optional() }), 'read',
  () => ({ status: 'failed', data: { error: 'receipt_required' } }))
