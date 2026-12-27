import type { InkAction } from './contracts/ink-assistant.js'

// Keep the user's explicit choice in the transcript after the control goes
// away. The visible text itself is never sufficient to perform an action.
export function choiceMessage(action: InkAction) {
  switch (action.kind) {
    case 'choose-book': return '用作封面'
    case 'apply-cover': return '确认更换'
    case 'redeem': return '确认使用一张重置卡'
    case 'remember': if (action.scope.kind === 'personal' && action.label === '称呼') return '叫我' + action.value + '吧'
  }
}

// Quiet acknowledgements are never an instruction or permission. Callers
// check the preceding reply first (no question, approval or pending action).
export function casualReaction(value: string) {
  const s = value.trim().replace(/[\s。！!~～呀啦啊哦]+$/u, '')
  if (/^(?:收到[了]?|明白了?|好[的哒嘞]?|知道了|了解|行|没问题|ok|okay|got it|👌|👍)$/iu.test(s)) return '👌'
  if (/^(?:谢|谢谢[你了]?|多谢|辛苦[你了]*|感谢|太好|喜欢|爱你|比心|🥰|❤️|🩷)$/u.test(s)) return '🩷'
  if (/^(?:哈哈+|笑死我了|😂|🤣)$/u.test(s)) return '😂'
  return null
}

// Deliberately narrow. Laughter, sadness, surprised faces, curiosity, etc.
// may be about a passage in a story and should not be treated as criticism.
export function feedbackQuestion(emoji: string | null, subject: string, picture = false) {
  const face = emoji?.replace(/\ufe0e|\ufe0f|\p{Emoji_Modifier}/gu, '')
  if (!face) return
  if (['🤨', '❓', '❔', '😕', '🧐'].includes(face)) {
    if (picture) return '画面里哪儿看着有点奇怪？'
    if (/日期|周[一二三四五六日]|时间/u.test(subject)) return '是这两个时间没对上，还是我漏看了一段？'
    return '我刚才哪儿没说清楚？'
  }
  if (!['👎', '😠', '😡', '😤', '🙅'].includes(face)) return
  if (picture) return '这张没画到你想的感觉吧？最想改哪儿？'
  if (/结尾|线索|揭晓|寄信人|邮戳|悬念/u.test(subject)) return '你原本想让读者在哪儿猜出来？'
  if (/记下|记住|记好/u.test(subject)) return '我记错哪一处了？'
  return '我可能理解偏了。你想改哪一处？'
}

export const workLabels = {
  thinking: '正在思考', checking: '正在核对原文', reading: '正在读章节',
  drawing: '正在画图', cover: '正在画封面', searching: '正在查资料',
  writing: '正在写作', organizing: '正在整理线索', assigning: '正在交办任务',
  comparing: '正在核对时间', applying: '正在换封面', confirming: '正在确认结果',
} as const
export type InkWork = keyof typeof workLabels
