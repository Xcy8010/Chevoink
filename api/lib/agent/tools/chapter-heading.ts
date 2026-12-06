/** An Agent chapter already has its own title. Remove only a redundant opening
 * ATX heading that repeats it. Preserve prose, internal headings and explicit
 * or already-established chapter formatting. */
export function normalizeAgentChapterBody(
  content: string,
  chapter: { title: string; content: string },
  preserveHeading?: boolean,
): string {
  if (preserveHeading) return content
  const heading = /^(?:\uFEFF)?(?:[ \t]*\r?\n)* {0,3}#{1,6}[ \t]+([^\r\n]+)\r?\n(?:[ \t]*\r?\n)*/u
  const current = heading.exec(content)
  if (!current) return content
  const titleKey = (value: string) => value.trim().replace(/[ \t]+#+[ \t]*$/u, '')
    .replace(/^第[ \t]*[0-9０-９零〇一二两三四五六七八九十百千万]+[ \t]*[章节回话][ \t\u3000:：、.．\-—]*/u, '')
    .trim()
  const title = titleKey(chapter.title)
  if (!title || titleKey(current[1]) !== title) return content
  const established = heading.exec(chapter.content)
  if (established && titleKey(established[1]) === title) return content
  const body = content.slice(current[0].length)
  return body.trim() ? body : content
}
