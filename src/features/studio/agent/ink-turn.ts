import type { InkSurfaceHost } from './ink-surface'
import { parseInkSurface } from '../../../../shared/ink-markup'
import type { InkCommand, InkReply, InkTurn } from '../../../../shared/contracts/ink-assistant'

export type InkTurnHost = Pick<InkSurfaceHost, 'open'> & {
  epoch: number
  execute: (command: InkCommand) => Promise<InkReply>
  status: (id: string) => Promise<InkReply>
  onReply: (id: string, reply: InkReply) => void
}

// Capabilities come from the trusted turn envelope, never from markup.
// Snapshots, shared transcripts and ordinary task answers are read-only.
export function bindInkTurn(turn: InkTurn, host: InkTurnHost): InkSurfaceHost {
  const form = turn.reply.form
  const read = { open: host.open }
  if (!form || form.source !== turn.id || turn.reply.component?.kind !== 'surface' ||
    parseInkSurface(turn.reply.component.markup)?.control?.kind !== form.kind) return read
  const consume = (reply: InkReply) => {
    host.onReply(form.id, reply)
    const kind = reply.component?.kind
    if (kind === 'recheck') return 'pending'
    return kind === (form.kind === 'draw' ? 'picture' : 'reminder') ? 'accepted' : 'blocked'
  }
  return {
    ...read, binding: form,
    async submit(action, id, source) {
      if (id !== form.id || source !== form.source || form.submitted || action.kind !== form.kind) return 'blocked'
      return consume(await host.execute({ id, formId: source, epoch: host.epoch, action }))
    },
    async inspect(id) {
      if (id !== form.id) return 'blocked'
      return consume(await host.status(id))
    },
  }
}
