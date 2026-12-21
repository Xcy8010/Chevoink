import type { WritingGuide } from './builtin-writing-guides'
import { Download } from 'lucide-react'
import { writingExampleFile, writingExamples, type WritingExample } from './writing-skill-examples'

const link = 'inline-flex min-h-10 items-center gap-1.5 text-[13px] text-[var(--text-secondary)] underline-offset-4 hover:text-[var(--text-primary)] hover:underline'

export function DownloadTemplate({ example }: { example: WritingExample }) {
  return <a className={link} download="SKILL.md" href={'data:text/markdown;charset=utf-8,' + encodeURIComponent(writingExampleFile(example))}>
    <Download size={15}/>下载技能模板
  </a>
}

export function WritingGuideContent({ example, review }: { example: WritingGuide; review: boolean }) {
  return <article className="studio-skill-example" aria-live="polite">
      <p>{example.purpose}</p>
      <h3>适用场景</h3>
      <p>{example.scenarios.join('、')}</p>
      <h3>{review ? '审查步骤' : '写作步骤'}</h3>
      <ol>{example.steps.map(step => <li key={step}>{step}</li>)}</ol>
      <h3>示例</h3>
      <blockquote>{example.example}</blockquote>
      <h3>自检</h3>
      <p>{example.check}</p>
    </article>
}

export function WritingSkillPreview({ example, onChange, onUse, append, canUse }: {
  example: WritingExample
  onChange: (next: WritingExample) => void
  onUse: () => void
  append: boolean
  canUse: boolean
}) {
  return <>
    <div role="group" aria-label="选择示例" className="mb-5 flex rounded-[10px] bg-[var(--surface-muted)] p-[3px]">
      {writingExamples.map(item => <button key={item.slug} type="button" aria-pressed={example === item} onClick={() => onChange(item)}
        className={'min-h-9 flex-1 rounded-lg text-[13px] transition-colors ' + (example === item ? 'bg-[var(--surface-default)] font-medium shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]')}>
        {item.name}
      </button>)}
    </div>
    <WritingGuideContent example={example} review={example.slug.startsWith('review-')}/>
    <div className="studio-library-actions">
      <div className="mr-auto"><DownloadTemplate example={example}/></div>
      <button type="button" disabled={!canUse} className="studio-library-primary" onClick={onUse}>{append ? '追加到草稿' : '使用此模板'}</button>
    </div>
    {!canUse && <p role="alert" className="mt-2 text-[13px]">加入示例后会超过 12000 字。</p>}
  </>
}
