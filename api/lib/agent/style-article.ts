import { markdownHeadings, textHeadings } from '../novel-import/parsers/text.js'

// Only use the document's own headings. Ambiguous or untitled text stays intact.
export function splitStyleArticle(file: { name: string; content: string }) {
  const { name, content } = file
  const outline = /\.m(?:d|arkdown)$/i.test(name) ? markdownHeadings(content) : textHeadings(content)
  const chapters = outline.filter(row => row.kind === 'chapter')
  if (chapters.length < 2) return [{ name, content }]
  return chapters.map((heading, index) => ({
    name: heading.title.slice(0, 255),
    content: content.slice(index ? heading.start : 0, chapters[index + 1]?.start),
  }))
}
