import { z } from 'zod'
import { inkTool } from './tool-contract.js'

const quickReply = z.string().trim().min(1).max(80).refine(text => !/[\p{Cc}\p{Cf}]/u.test(text))
export const assistantMessage = inkTool('assistant_message_send', '对话',
  '仅向当前用户发独立气泡。闲聊、玩笑、庆祝、倾诉、灵感转折、补充、进展都可一次或同批多次调用，不必等对方再开口。代码、表格、编号和一次性交付保持完整，换行不拆泡。和工具调用同轮的普通文字不会展示。同一批工具全部完成后消息才会送达。需要等待时，先说明理解和打算可单独发，下一轮再做耗时工作。关键事实、进展或阻塞按需发，不逐工具播报、不编进度。已发不重复，完整可留空结束，不凑数催促。按对象选真实 replyToTurnId 精准引用，不猜。询问、选择或建议时，可按实际需要附 quickReplies（1至8个，由你拟定用户可直接回复的短文字；不强制确认或取消）。每个按钮仅发送其可见文字作为用户新消息，不代表隐藏操作授权。问题本身用 text 表达。',
  z.strictObject({ text: z.string().trim().min(1), replyToTurnId: z.uuid().optional(), quickReplies: z.array(quickReply).min(1).max(8)
    .refine(items => new Set(items).size === items.length).optional() }), 'read',
  () => ({ status: 'failed', data: { error: 'receipt_required' } }))
