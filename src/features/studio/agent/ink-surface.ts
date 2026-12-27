import { inkPresentation, type InkEntry } from '../../../../shared/ink-markup.js'
import { inkMessage } from './ink-message.js'
import type { InkAction, InkForm } from '../../../../shared/contracts/ink-assistant.js'

type Request = Extract<InkAction, { kind: 'draw' | 'remind' }>
type Outcome = 'accepted' | 'pending' | 'blocked'
export type InkSurfaceHost = {
  open?: Partial<Record<InkEntry, () => void>>
  // The host owns the session, epoch, idempotency key and route. A renderer
  // has no tool client. Reconciliation must use the original request only.
  binding?: InkForm
  submit?: (request: Request, id: string, source: string) => Promise<Outcome>
  inspect?: (id: string) => Promise<Outcome>
  icon?: (key: 'Maximize2' | 'X' | 'ArrowUpRight' | 'CalendarClock' | 'Image' | 'Table2' | 'Check') => Node
}
// Only for reading a historical section. Never create an interactive HTML
// surface from a model response or attach a submission handler.
export function createInkSurface(markup: string) {
  return inkMessage(document, inkPresentation(markup).text)
}
