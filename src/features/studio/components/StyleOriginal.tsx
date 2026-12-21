import ReactMarkdown from 'react-markdown'

function displayText(name: string, text: string) {
  const first = text.trimStart().split(/\r?\n/, 1)[0]
  const title = first.replace(/^#{1,6}\s+/, '').replace(/\s+#+$/, '').trim()
  return title === name || title === name.replace(/\.(md|txt|markdown)$/i, '')
    ? text.trimStart().slice(first.length).trimStart() : text
}

// Text-only display. External images and links never load from a private sample.
export default function StyleOriginal({ name, content }: { name: string; content: string }) {
  return <div className="studio-style-original scrollbar-none">
    <ReactMarkdown skipHtml unwrapDisallowed
      allowedElements={['p','em','strong','ul','ol','li','h1','h2','h3','h4','h5','h6','blockquote','br','code','pre','hr']}>
      {displayText(name,content)}
    </ReactMarkdown>
  </div>
}
