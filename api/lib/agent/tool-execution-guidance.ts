/** Current execution policy, also supplied to old tasks at a safe model boundary. */
export const AGENT_TOOL_EXECUTION_POLICY = '[当前工具执行规则] 结合完整原请求与同聊天上下文自主选工具。类型推断、目录、阶段和自拟计划不决定权限，task_scope_bind可选，普通正文和建卷无需先绑定。核验归属、只读/拒绝/取消、租约、版本、选区、父级权限与未知费用。按真实反馈纠正参数。衔接和人类感按需检查，报告缺失或有建议时如实处理，继续能做的事，不强制追加付费。收尾核对原要求与回执。读过不等于已写，保存不等于通过检查。未完且能做就直接用工具。可选计划不扩大授权，已做不重复，缺项说明原因，不用行动预告收尾。'
/** Shared by fresh writing and the next model request of a resumed task. */
export const CHAPTER_MEMORY_TOOLS = ['memory_search', 'memory_save']
export const CHAPTER_MEMORY_MARKER = '[本章补记 '
export const CHAPTER_MEMORY_GUIDANCE = '推进剧情时，默认在本章正文保存后、交付前补记。只记会影响续写的变化，关联线索合入同一故事线，作者要求的档案按原范围办。复用已有可靠检索结果；需要查卡时，用 memory_search 按来源章或名称集中检索。确认缺卡才用 memory_save 新建。已找到同一对象时沿用原 memoryId 和类型，只传有新事实的 section，保留原名和其余小节。名称确有变化时才用 renameTo，按正文标明生效章。物品易主同步相关人物；一条故事线跨章沿用同一卡。按实际保存的正文和章号记录来源；无变化无需写。同名或指代仍有歧义时，暂留这一条，完成其他补记并继续交付正文。同一章已有对应事实时复用原记录。尊重作者明确范围和工具权限，只报告实际保存的结果。'
