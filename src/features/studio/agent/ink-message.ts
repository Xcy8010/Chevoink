import type { Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'

const options = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }

// A title's brackets count as punctuation. Adjacent Han characters or
// padding inside ** can leave both delimiters in a literal text node.
const highlight = /(?<!\*)\*\*(?:[ \t\u3000]*《[^*《》\r\n]+》[ \t\u3000]*|(?![\s*])[^*\r\n]+[。！？；，：、][ \t]*)\*\*(?!\*)/gu

function appendText(parent: HTMLElement, node: Extract<Nodes, { type: 'text' }>, source: string) {
  const { value, position } = node
  const start = position?.start.offset
  const end = position?.end.offset
  if (!value.includes('**') || start == null || end == null || source.slice(start, end) !== value) {
    parent.append(value)
    return
  }
  appendHighlights(parent, value)
}

function appendHighlights(parent: HTMLElement, value: string) {
  let offset = 0
  for (const m of value.matchAll(highlight)) {
    const bold = parent.ownerDocument.createElement('strong')
    const text = m[0].slice(2, -2)
    bold.textContent = text.trim()
    const leading = text.slice(0, text.length - text.trimStart().length)
    parent.append(value.slice(offset, m.index) + leading, bold, text.slice(text.trimEnd().length))
    offset = m.index + m[0].length
  }
  parent.append(value.slice(offset))
}

// CommonMark can instead bold the separator in **《书》**和**作者**.
// Reassociate only three exact literal siblings, never escapes or markup.
function adjacentTitle(left: Nodes, middle: Nodes | undefined, right: Nodes | undefined, source: string) {
  if (left.type !== 'text' || middle?.type !== 'strong' || right?.type !== 'text' ||
      middle.children.length !== 1 || middle.children[0].type !== 'text') return
  const first = /(?<!\*)\*\*[ \t\u3000]*《[^*《》\r\n]+》[ \t\u3000]*$/u.exec(left.value)
  const last = /^(?!\s)([^*\r\n]+)\*\*(?!\*)/u.exec(right.value)
  if (!first || !last || /\s$/u.test(last[1])) return
  const between = middle.children[0].value
  if (source.slice(left.position?.start.offset, right.position?.end.offset) !==
      left.value + '**' + between + '**' + right.value) return
  return { before: left.value + '**', between, next: last[1], after: right.value.slice(last[0].length) }
}

function external(href: string) {
  if (!/^https?:\/\//iu.test(href)) return
  try {
    const url = new URL(href)
    if (!url.username && !url.password) return url.href
  } catch { /* An incomplete streamed link is just text. */ }
}

// This is a text renderer. A reply cannot create controls, execute HTML,
// load remote media or invoke internal app routes through Markdown.
export function inkMessage(doc: Document, source: string) {
  const content = doc.createElement('div')
  content.className = 'content ink-md'
  const append = (parent: HTMLElement, node: Nodes, level: number): void => {
    const child = (tag: keyof HTMLElementTagNameMap) => {
      const el = doc.createElement(tag)
      parent.append(el)
      return el
    }
    const descend = (el: HTMLElement) => {
      if (!('children' in node)) return
      const items = node.children
      for (let i = 0; i < items.length; i++) {
        const pair = adjacentTitle(items[i], items[i + 1], items[i + 2], source)
        if (!pair) {
          append(el, items[i], level + 1)
          continue
        }
        appendHighlights(el, pair.before)
        const strong = doc.createElement('strong')
        strong.textContent = pair.next
        el.append(pair.between, strong)
        appendHighlights(el, pair.after)
        i += 2
      }
    }
    if (level > 48) {
      parent.append(source.slice(node.position?.start.offset, node.position?.end.offset))
      return
    }
    switch (node.type) {
      case 'root': return descend(parent)
      case 'text': return appendText(parent, node, source)
      case 'paragraph': return descend(child('p'))
      case 'strong': {
        // With no space between Han characters, CommonMark may nest two
        // separate pairs of ** around the words BETWEEN the highlights.
        const [label, between, end] = node.children
        if (node.children.length === 3 && label.type === 'text' && between.type === 'strong' &&
            end.type === 'text' && /[。！？；，：、][ \t]*$/u.test(label.value)) {
          const raw = source.slice(node.position?.start.offset, node.position?.end.offset)
          const middle = between.children[0]
          if (between.children.length === 1 && middle.type === 'text' &&
              raw === '**' + label.value + '**' + middle.value + '**' + end.value + '**') {
            child('strong').textContent = label.value.trimEnd()
            parent.append(label.value.slice(label.value.trimEnd().length) + middle.value)
            child('strong').textContent = end.value
            return
          }
        }
        return descend(child('strong'))
      }
      case 'emphasis': case 'delete':
        return descend(child(node.type === 'emphasis' ? 'em' : 'del'))
      case 'heading': return descend(child(`h${node.depth}`))
      case 'break': child('br'); return
      case 'thematicBreak': child('hr'); return
      case 'blockquote': return descend(child('blockquote'))
      case 'list': {
        const list = node.ordered ? child('ol') : child('ul')
        if (node.ordered && node.start != null) list.setAttribute('start', String(node.start))
        return descend(list)
      }
      case 'listItem': {
        const li = child('li')
        if (node.checked != null) {
          li.className = 'ink-task-line'
          li.setAttribute('data-checked', String(node.checked))
        }
        return descend(li)
      }
      case 'table': {
        const region = child('div')
        region.className = 'ink-md-table'
        const table = doc.createElement('table')
        const head = doc.createElement('thead')
        const body = doc.createElement('tbody')
        region.append(table)
        table.append(head, body)
        const columns = node.children[0]?.children.length ?? 0
        node.children.forEach((row, i) => {
          const tr = doc.createElement('tr')
          const group = i ? body : head
          group.append(tr)
          for (let col = 0; col < columns; ++col) {
            const cell = doc.createElement(i ? 'td' : 'th')
            if (!i) cell.setAttribute('scope', 'col')
            const alignment = node.align?.[col]
            if (alignment) cell.style.textAlign = alignment
            tr.append(cell)
            const data = row.children[col]
            if (data) append(cell, data, level + 1)
          }
        })
        return
      }
      case 'inlineCode': child('code').textContent = node.value; return
      case 'code': {
        const code = doc.createElement('code')
        code.textContent = node.value
        child('pre').append(code)
        return
      }
      case 'link': {
        const url = external(node.url)
        if (!url) return descend(parent)
        const a = doc.createElement('a')
        a.href = url
        a.target = '_blank'
        a.rel = 'noopener noreferrer nofollow'
        parent.append(a)
        return descend(a)
      }
      case 'image': case 'imageReference': parent.append(node.alt ?? ''); return
      case 'html': case 'definition': return
      default: return descend(parent)
    }
  }
  if (!/[\n*_~#>`[<|]|https?:\/\/|^\s*(?:[-+] |\d+[.)] )/iu.test(source) || source.length > 65536) {
    content.textContent = source
    return content
  }
  try {
    append(content, fromMarkdown(source, options), 0)
  } catch {
    content.textContent = source
  }
  return content
}
