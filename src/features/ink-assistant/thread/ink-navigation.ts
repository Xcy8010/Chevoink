import type { InkLink } from '../../../../shared/contracts/ink-assistant'
import { inkDestination } from '../ink-destinations'

type Target = NonNullable<ReturnType<typeof inkDestination>>
type Navigate = (path: string, sessionId?: string) => void

function anchor(doc: Document, target: Target, navigate: Navigate, label = target.label) {
  const a = doc.createElement('a')
  a.className = 'jump'
  a.href = target.to
  a.textContent = label
  a.onclick = event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate(target.to, target.sessionId)
  }
  return a
}

function inline(target: Target, body: HTMLElement, navigate: Navigate) {
  const doc = body.ownerDocument
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const labels = [...target.aliases].sort((a, b) => b.length - a.length)
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    if (text.parentElement?.closest('a,pre,code,del,s')) continue
    const { data } = text
    const label = labels.find(name => data.includes(name) && (name.length > 1 || name === data.trim()))
    if (!label) continue
    const part = text.splitText(data.indexOf(label))
    part.splitText(label.length)
    part.replaceWith(anchor(doc, target, navigate, label))
    return true
  }
  return false
}

// Wrap only existing plain text runs. Keep markdown formatting, code, external
// citations and user text untouched. Omitted labels have a readable fallback.
export function inkNavigation(node: HTMLElement, links: InkLink[] | undefined, navigate: Navigate) {
  const seen = new Set<string>()
  const doc = node.ownerDocument
  const pathname = doc.location?.pathname ?? ''
  const body = node.querySelector<HTMLElement>('.ink-md')
  let unavailable = false
  function add(target: Target | undefined) {
    if (!target) {
      if (!unavailable) {
        const error = doc.createElement('small')
        error.textContent = '该入口已失效。'
        node.append(error)
        unavailable = true
      }
      return
    }
    if (seen.has(target.to)) return
    seen.add(target.to)
    node.append(anchor(doc, target, navigate))
  }
  if (Array.isArray(links)) {
    const targets = links.map(link => inkDestination(link, pathname))
    // A result shortcut stays on its own line even if the model named
    // the work in the body. Reserve that destination before auto-linking.
    links.forEach((link, index) => { if (link?.below) add(targets[index]) })
    // Prefer the most specific title for overlapping names, keeping order
    // between names of the same length (including repeated session titles).
    if (body) for (const target of [...targets].sort((a, b) => (b?.label.length ?? 0) - (a?.label.length ?? 0))) {
      if (target && !seen.has(target.to) && inline(target, body, navigate)) seen.add(target.to)
    }
    for (const target of targets) add(target)
  }
  return (link: InkLink) => add(inkDestination(link, pathname, true))
}
