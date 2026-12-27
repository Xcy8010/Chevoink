import { buildApiUrl } from '@/app/api-base'
import { buildAuthHeader } from '@/lib/auth-token'
import { inkMessage } from '@/features/studio/agent/ink-message'
import type { InkAction, InkReply, InkSource, InkTurn } from '../../../../shared/contracts/ink-assistant'
import { messageOptions, optionRow, type ProfileChoice } from './message-options'
import type { messageActions } from './chat-actions.js'

type Events = {
  act(value: InkAction): void
  navigate(to: string, sessionId?: string): void
  photo(img: HTMLImageElement, button: HTMLElement): void
  end(): void
}
type Record = { node: HTMLElement; signature: string; dispose?(): void }
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const day = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })
function stamp(date: Date) {
  const today = new Date()
  return (date.toDateString() === today.toDateString() ? '今天 ' : day.format(date) + ' ') + clock.format(date)
}

function imageButton(path: string, node: HTMLElement, events: Events, disposers: Array<() => void>) {
  if (!/^\/api\/(?:ink-assistant\/(?:pictures|covers|uploads)|cover-assets|image-assets)\/[\w-]+$/u.test(path)) return
  const show = document.createElement('button')
  show.type = 'button'
  show.className = 'picture'
  show.ariaLabel = '查看大图'
  const img = document.createElement('img')
  img.alt = '插图'
  img.onload = events.end
  const controller = new AbortController()
  let url = ''
  const load = async () => {
    show.disabled = true
    show.textContent = '正在加载图片…'
    try {
      const response = await fetch(buildApiUrl(path), {
        signal: controller.signal, headers: buildAuthHeader(), credentials: 'include', redirect: 'error',
      })
      if (!response.ok) throw Error()
      const blob = await response.blob()
      if (controller.signal.aborted) return
      if (!/^image\/(?:jpeg|webp|png)$/i.test(blob.type.split(';', 1)[0].trim())) throw Error()
      url = URL.createObjectURL(blob)
      img.src = url
      show.replaceChildren(img)
      show.onclick = () => events.photo(img, show)
    } catch {
      if (controller.signal.aborted) return
      show.textContent = '图片没加载出来，点此重试'
      show.onclick = load
    } finally {
      show.disabled = false
    }
  }
  node.append(show)
  const observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) { observer.disconnect(); void load() }
  }, { rootMargin: '400px' })
  observer.observe(show)
  disposers.push(() => {
    controller.abort()
    observer.disconnect()
    if (url) URL.revokeObjectURL(url)
  })
}

function result(node: HTMLElement, { component: item }: InkReply, events: Events, disposers: Array<() => void>) {
  if (!item) return
  function link(label: string, path: string, sessionId?: string) {
    const anchor = document.createElement('a')
    anchor.href = path
    anchor.className = 'jump'
    anchor.textContent = label
    anchor.onclick = event => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      events.navigate(path, sessionId)
    }
    node.append(anchor)
  }
  switch (item.kind) {
    case 'picture':
      imageButton(item.url, node, events, disposers)
      break
    case 'target': {
      const choices = document.createElement('div')
      choices.textContent = item.options.map(t => '《' + t.novelTitle + '》「' + t.title + '」').join('、')
      node.append(choices)
      break
    }
    case 'studio-limit':
      if (item.resetsAt) {
        const time = document.createElement('div')
        time.textContent = '下次恢复时间为' + stamp(new Date(item.resetsAt)) + '。'
        node.append(time)
      }
      if (!item.next.includes('confirm-card') && item.next.includes('usage')) link('用量设置', '/account/usage')
      break
    case 'task': {
      const target = item.target
      const detail = item.result
      if (detail?.summary) node.append(inkMessage(document, detail.summary))
      for (const image of detail?.covers ?? []) imageButton(image, node, events, disposers)
      for (const ref of detail?.sources ?? []) {
        let url
        try { url = new URL(ref.url) } catch { continue }
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue
        const out = document.createElement('a')
        out.className = 'jump'
        out.textContent = ref.title || url.hostname
        out.href = url.href
        out.target = '_blank'
        out.rel = 'noopener noreferrer'
        node.append(out)
      }
      link('查看「' + target.title + '」', '/studio/novel/' +
        encodeURIComponent(target.novelId) + '?session=' + encodeURIComponent(target.sessionId), target.sessionId)
      break
    }
    case 'session':
      link('查看会话', '/studio/novel/' +
        encodeURIComponent(item.novelId) + '?session=' + encodeURIComponent(item.sessionId), item.sessionId)
      break
    case 'passage':
      link('打开《' + item.title + '》', '/studio/novel/' +
        encodeURIComponent(item.novelId) + '?chapter=' + encodeURIComponent(item.chapterId))
      break
    case 'applied':
      link('查看《' + item.title + '》', '/studio/novel/' + encodeURIComponent(item.novelId))
      break
  }
}

// Reconcile individual bubbles, not the transcript. This keeps selections,
// touch targets, reaction popovers and image downloads intact during updates.
export function transcript(paper: HTMLElement, actions: ReturnType<typeof messageActions>, events: Events) {
  const rows = new Map<string, Record>()
  function render(turns: InkTurn[], ephemeral?: string, profile?: ProfileChoice, composing?: string) {
    const present = new Set<string>()
    let previous = 0
    let cursor = paper.firstElementChild
    let last = ''
    function place(key: string, signature: string, make: () => Record) {
      let current = rows.get(key)
      present.add(key)
      if (current && current.signature !== signature) {
        if (cursor === current.node) cursor = current.node.nextElementSibling
        current.dispose?.()
        current.node.remove()
        current = undefined
      }
      if (!current) {
        current = make()
        current.node.dataset.line = key
        rows.set(key, current)
      }
      if (cursor !== current.node) paper.insertBefore(current.node, cursor)
      cursor = current.node.nextElementSibling
      return current.node
    }
    for (const turn of turns) {
      const { id, reply, replyTo } = turn
      const at = new Date(turn.at)
      const message = (side: InkSource['side'], body?: string) => {
        const final = side === 'ink'
        if (!body && !(final && reply.component?.kind === 'picture')) return
        if (previous && at.getTime() - previous > 300_000) {
          place(id + ':time', '', () => {
            const node = document.createElement('time')
            node.className = 'time'
            node.textContent = stamp(at)
            return { node, signature: '' }
          })
          last = ''
        }
        previous = at.getTime()
        const who = side === 'user' ? 'user' : 'ink'
        const key = id + ':' + side
        const signature = JSON.stringify([body, final && reply.component, turn.resultOf, turn.image, replyTo])
        const node = place(key, signature, () => {
          const node = document.createElement('div')
          const cleanups: Array<() => void> = []
          node.className = 'bubble ' + who
          node.dataset.turn = id
          if (side === 'user' && turn.image) imageButton(turn.image, node, events, cleanups)
          if (body) node.append(inkMessage(document, body))
          if (final) result(node, reply, events, cleanups)
          return { node, signature, dispose() { actions.forget(key); for (const dispose of cleanups) dispose() } }
        })
        if (id !== ephemeral && !node.dataset.msg) actions.record(node, who, body || '图片', replyTo && replyTo.turnId + ':' + replyTo.side,
          { turnId: id, side }, clock.format(at))
        // The transcript retains the conversation, not a backlog of buttons.
        // Only the latest unanswered question offers actions.
        if (final && reply.component && turn === turns.at(-1)) {
          const choices = messageOptions(turn.resultOf ?? id, reply.component, events, profile)
          const optionKey = reply.component.kind === 'greeting' ? JSON.stringify(profile) ?? '' : signature
          if (choices.length) place(key + ':options', optionKey, () => ({ node: optionRow(key, choices), signature: optionKey }))
        }
        node.classList.toggle('same', who === last)
        last = who
        const tag = turn.reactions?.[side]
        actions.paint(key, tag?.emoji, side === 'user' ? reply.reaction : undefined)
      }
      message('user', turn.message)
      message('ack', turn.acknowledgement)
      if (turn.pending) {
        if (composing === id) continue
        place(id + ':waiting', '', () => {
          const node = document.createElement('div')
          node.className = 'bubble ink waiting'
          node.setAttribute('aria-label', '正在回复')
          node.append(document.createElement('i'), document.createElement('i'), document.createElement('i'))
          return { node, signature: '' }
        })
        last = 'ink'
      } else message('ink', reply.text)
    }
    for (const [key, row] of rows) if (!present.has(key)) {
      row.dispose?.()
      row.node.remove()
      rows.delete(key)
    }
  }
  return { render, dispose() { render([]) } }
}
