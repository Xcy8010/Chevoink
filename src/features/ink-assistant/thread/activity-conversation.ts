import type { InkThread } from '../use-ink-thread'
import type { activityConversation } from './activity-item'
import type { messageActions } from './chat-actions.js'
import { transcript } from './transcript'

export type Conversation = NonNullable<ReturnType<typeof activityConversation>>

export function mountActivity(log: HTMLElement, actions: ReturnType<typeof messageActions>,
  events: Parameters<typeof transcript>[2], id: string) {
  actions.hide()
  log.inert = true
  const layer = document.createElement('div')
  layer.className = 'event-layer'
  const pane = document.createElement('div')
  pane.className = 'event-conversation'
  pane.setAttribute('role', 'region')
  pane.setAttribute('aria-label', '活动对话')
  pane.tabIndex = 0
  const paper = document.createElement('div')
  paper.className = 'event-paper'
  pane.append(paper)
  layer.append(pane)
  log.after(layer)
  let following = true
  const list = transcript(paper, actions.activity(), {
    activity: true, preview: events.preview, photo: events.photo, navigate: events.navigate,
    act: events.act, retryOne: events.retryOne,
    end() { if (following) pane.scrollTop = pane.scrollHeight },
  })
  pane.onscroll = () => {
    following = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 24
    list.scroll()
  }
  const resize = new ResizeObserver(() => {
    if (following) pane.scrollTop = pane.scrollHeight
    list.scroll()
  })
  resize.observe(pane)
  resize.observe(paper)
  return {
    id,
    render({ turns }: Conversation, { ephemeral, composing, profileChoice }: InkThread) {
      list.render(turns, ephemeral, profileChoice, composing)
      if (following) pane.scrollTop = pane.scrollHeight
    },
    dispose() {
      actions.hide()
      resize.disconnect()
      list.dispose()
      layer.remove()
      log.inert = false
    },
  }
}
