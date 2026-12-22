export type AuthorQuotedSpan = { start: number; end: number; kind: 'quotation' | 'title' | 'code'; role: 'unknown';
  closed: boolean; contentStart: number; contentEnd: number }

/** Keep offsets into the original prompt. Content inside a quotation, title
 * or code block is data and cannot by itself request an automatic import. */
export function maskAuthorQuotations(prompt: string) {
  const quoted: AuthorQuotedSpan[] = [], chars = prompt.split('')
  const pairs: Record<string, string> = { '“': '”', '「': '」', '『': '』', '‘': '’', '《': '》', '"': '"', "'": "'", '`': '`' }
  for (let index = 0; index < prompt.length; index++) {
    const opener = prompt.startsWith('```', index) ? '```' : prompt[index]
    const closer = opener === '```' ? opener : pairs[opener]
    if (!closer || opener === "'" && /[a-z0-9]/iu.test(prompt[index - 1] ?? '')) continue
    let end = prompt.length, contentEnd = prompt.length, closed = false, escaped = false
    const stack = [{ opener, closer }]
    for (let at = index + opener.length; at < prompt.length; at++) {
      // Escaped ASCII delimiters and nested paired quotes remain inert data.
      if (escaped) { escaped = false; continue }
      if (prompt[at] === '\\') { escaped = true; continue }
      const current = stack.at(-1)!
      if (prompt.startsWith(current.closer, at)) {
        stack.pop()
        if (!stack.length) { closed = true; contentEnd = at; end = at + current.closer.length; break }
        at += current.closer.length - 1
      } else if (!current.opener.includes('`')) {
        const nested = prompt.startsWith('```', at) ? '```' : prompt[at]
        const nestedCloser = nested === '```' ? nested : pairs[nested]
        if (nestedCloser && !(nested === "'" && /[a-z0-9]/iu.test(prompt[at - 1] ?? ''))) {
          stack.push({ opener: nested, closer: nestedCloser }); at += nested.length - 1
        }
      }
    }
    quoted.push({ start: index, end, kind: opener.includes('`') ? 'code' : opener === '《' ? 'title' : 'quotation', role: 'unknown',
      closed, contentStart: index + opener.length, contentEnd })
    for (let at = index; at < end; at++) chars[at] = ' '
    index = end - 1
  }
  return { masked: chars.join(''), quoted }
}
