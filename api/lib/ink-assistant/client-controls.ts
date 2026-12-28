import type { InkHistoryDelta, InkReply, InkTurn, InkView } from '../../../shared/contracts/ink-assistant.js'

// Old tabs can still read the same account after a web rollout. Project only
// the response. A renderer capability never grants or consumes an approval.
function compatibleReply(reply: InkReply): InkReply {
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

function compatibleTurn(turn: InkTurn): InkTurn {
  const reply = compatibleReply(turn.reply)
  return reply === turn.reply ? turn : { ...turn, reply }
}

export function renderForClient(result: InkReply | InkView | InkHistoryDelta, controls: string | undefined) {
  if (controls === '2') return result
  if ('turns' in result) return { ...result, turns: result.turns.map(compatibleTurn) }
  if ('changed' in result) return { ...result, changed: result.changed.map(compatibleTurn) }
  return compatibleReply(result)
}
