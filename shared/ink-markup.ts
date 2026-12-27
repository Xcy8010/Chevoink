// Small display grammar shared by the server and Studio. Never put the model
// string in a browser parser. The only interpretation of content is text.
// Closing tags, node counts and field bindings are checked before display.
export type InkShape = 'wide' | 'tall' | 'square' | 'jacket'
export type InkEntry = 'chapter' | 'settings' | 'usage'
export type InkBlock =
  | { kind: 'p' | 'blockquote'; text: string }
  | { kind: 'ul' | 'ol'; items: string[] }
  | { kind: 'table'; rows: string[][] }
export type InkControl =
  | { kind: 'draw'; prompt: string; shape: InkShape }
  | { kind: 'remind'; note: string; time: string }
  | { kind: 'open'; entry: InkEntry }
export type InkSurface = { title: string; blocks: InkBlock[]; control?: InkControl }
const entities: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" }
export function encodeInkText(value: string) {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

export function parseInkSurface(source: string): InkSurface | null {
  if (typeof source !== 'string' || source.length > 6000 ||
      /[\u007f\u202a-\u202e\u2066-\u2069]/u.test(source) ||
      Array.from(source).some(ch => ch.charCodeAt(0) < 32 && !'\n\r\t'.includes(ch))) return null
  let rest = source.trim()
  function take(token: string) {
    if (!rest.startsWith(token)) return false
    rest = rest.slice(token.length).trimStart()
    return true
  }
  function expect(token: string) {
    if (!take(token)) throw Error('Invalid element')
  }
  function copy(tag: string, limit: number) {
    const end = rest.indexOf('<')
    if (end < 1) throw Error('Missing text')
    const text = rest.slice(0, end).trim().replace(/&(?:lt|gt|amp|quot|#39);/gu, key => entities[key])
    if (!text || text.length > limit) throw Error('Invalid text')
    rest = rest.slice(end)
    expect('</' + tag + '>')
    return text
  }
  function block(): InkBlock {
    if (take('<p>')) return { kind: 'p', text: copy('p', 500) }
    if (take('<blockquote>')) return { kind: 'blockquote', text: copy('blockquote', 500) }
    if (take('<table>')) {
      const rows: string[][] = []
      const head = take('<thead>')
      do {
        expect('<tr>')
        const cell = rows.length ? 'td' : 'th'
        const cells: string[] = []
        while (take('<' + cell + '>')) cells.push(copy(cell, 128))
        if (cells.length < 2 || cells.length > 4 || rows.length >= 9 ||
          rows.length && cells.length !== rows[0].length) throw Error('Invalid table')
        expect('</tr>')
        rows.push(cells)
        if (head && rows.length === 1) { expect('</thead>'); expect('<tbody>') }
      } while (rest.startsWith('<tr>'))
      if (rows.length < 2) throw Error('Missing rows')
      if (head) expect('</tbody>')
      expect('</table>')
      return { kind: 'table', rows }
    }
    const kind = take('<ol>') ? 'ol' : 'ul'
    if (kind === 'ul') expect('<ul>')
    const items: string[] = []
    while (take('<li>')) items.push(copy('li', 180))
    if (!items.length || items.length > 10) throw Error('Invalid list')
    expect('</' + kind + '>')
    return { kind, items }
  }
  function control(): InkControl {
    if (take('<form data-ink="draw">')) {
      expect('<textarea name="prompt">')
      const prompt = copy('textarea', 1800)
      const shape = (['wide', 'square', 'tall', 'jacket'] as const).find(shape =>
        take('<input name="shape" value="' + shape + '">'))
      if (!shape) throw Error('Invalid aspect')
      expect('</form>')
      return { kind: 'draw', shape, prompt }
    }
    if (take('<form data-ink="remind">')) {
      expect('<textarea name="note">')
      const note = copy('textarea', 160)
      const time = /^<input type="time" value="((?:[01]\d|2[0-3]):[0-5]\d)">/u.exec(rest)
      if (!time) throw Error('Invalid time')
      expect(time[0])
      expect('</form>')
      return { kind: 'remind', note, time: time[1] }
    }
    const entry = (['chapter', 'settings', 'usage'] as const).find(k => take('<button data-open="' + k + '"></button>'))
    if (!entry) throw Error('Unknown action')
    return { kind: 'open', entry }
  }
  try {
    expect('<section>')
    expect('<h3>')
    const title = copy('h3', 50)
    const blocks: InkBlock[] = []
    while (!rest.startsWith('</section>') && !rest.startsWith('<form ') && !rest.startsWith('<button ')) {
      if (blocks.length >= 6) return null
      blocks.push(block())
    }
    const action = rest.startsWith('</section>') ? undefined : control()
    expect('</section>')
    if (rest || (!action && !blocks.length)) return null
    return { title, blocks, ...(action ? { control: action } : {}) }
  } catch { return null }
}

// New messages are conversation only. Old model output is never executable.
// Preserve the writing inside recognised text blocks, discard controls entirely.
export function inkPresentation(raw: string) {
  // Comparisons in prose and Markdown tables (A < B < C) are not tags.
  const start = raw.search(/(?:```html\b|<section\b|<\/?[a-z][\w-]*(?:\s[^<>]*|\/?)>)/iu)
  if (start === -1) return { text: raw.trim() }
  const text = raw.slice(0, start).trim()
  const source = raw.slice(start).trim()
  const fenced = /^```html\s*\n([^]*?)\n```$/iu.exec(source)
  const legacy = parseInkSurface((fenced ? fenced[1] : source).trim())
  const lines = (legacy?.blocks ?? []).map(block => {
    if ('text' in block) return block.text
    if ('items' in block) return block.items.join('\n')
    return block.rows.slice(1).map(row => row.join('，')).join('\n')
  })
  const readable = [text, ...lines].filter(Boolean).join('\n\n')
  if (readable) return { text: readable }
  if (legacy?.control?.kind === 'draw') return { text: '想画什么？' }
  if (legacy?.control?.kind === 'remind') return { text: '什么时候提醒你？' }
  return { text: '刚才那段没说清楚。你最想先看哪一点？' }
}
