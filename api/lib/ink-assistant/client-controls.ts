import type { InkHistoryDelta, InkReply, InkTurn, InkView } from '../../../shared/contracts/ink-assistant.js'

// Old tabs can still read the same account after a web rollout. Project only
// the response. A renderer capability never grants or consumes an approval.
function compatibleReply(reply: InkReply, controls: string | undefined): InkReply {
  // Version 2 can render the controls but cannot display a separate receipt.
  if (reply.statusText) {
    const { statusText, ...rest } = reply
    reply = { ...rest, text: [reply.text, statusText].filter(Boolean).join('\n\n') }
  }
  if (controls === '2') return reply
  switch (reply.component?.kind) {
    case 'global-memory': case 'authorModel': case 'communitySend': case 'profileAvatar':
    case 'draftBook': case 'studio': case 'craft':
      return { ...reply, component: undefined, text: reply.text + '\n\n请刷新页面，再确认这项操作。' }
    case 'book':
      return { ...reply, component: undefined, text: reply.text + '\n\n刷新页面后可打开《' + reply.component.title + '》。' }
    default:
      return reply
  }
}

function compatibleTurn(turn: InkTurn, controls: string | undefined): InkTurn {
  const reply = compatibleReply(turn.reply, controls)
  return reply === turn.reply ? turn : { ...turn, reply }
}

export function renderForClient(result: InkReply | InkView | InkHistoryDelta, controls: string | undefined) {
  if (controls === '3') return result
  if ('turns' in result) return { ...result, turns: result.turns.map(turn => compatibleTurn(turn, controls)) }
  if ('changed' in result) return { ...result, changed: result.changed.map(turn => compatibleTurn(turn, controls)) }
  return compatibleReply(result, controls)
}
