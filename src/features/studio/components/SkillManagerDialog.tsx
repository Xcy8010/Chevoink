import { isHandheldUI } from '@/lib/handheld'
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, ChevronRight, History, Pencil, Share2, Trash2 } from 'lucide-react'
import type { AgentSkillDraftInput, AgentSkillListItem, NovelSkillsPayload } from '../../../../shared/contracts'
import { readWritingTemplate, writingDraft } from '../../../../shared/writing-skill'
import { useToast } from '@/components/ui/toast-context'
import { createNovelSkillVersion, createSkillShareInviteApi, deleteNovelSkillApi, getNovelSkillDetailApi, installWritingSkillApi, publishNovelSkill, testNovelSkillApi, updateNovelSkill } from '../api'
import { writingExampleFile, writingExamples } from './writing-skill-examples'
import { builtinWritingGuides } from './builtin-writing-guides'
import { DownloadTemplate, WritingGuideContent, WritingSkillPreview } from './WritingSkillPreview'
import { LibraryDialog, LibraryFile } from './LibraryDialog'

type Props = {
  novelId: string; skill: AgentSkillListItem | null; importMode?: boolean
  onClose: () => void; onPayload: (payload: NovelSkillsPayload) => void
}
const field = 'block space-y-2 text-sm'
const small = 'inline-flex min-h-10 items-center gap-1.5 text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'

const dateFormat: Intl.DateTimeFormatOptions = {
  year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}
const historyDate = new Intl.DateTimeFormat('zh-CN', dateFormat)
const historySecond = new Intl.DateTimeFormat('zh-CN', { ...dateFormat, second: '2-digit' })

function versionDates(versions: AgentSkillListItem['versions']) {
  const times = versions.map(v => new Date(v.createdAt))
  const minute = times.map(date => historyDate.format(date))
  return times.map((date, i) => {
    // Versions are ordered by save time. Keep the normal list short and
    // disambiguate quick successive edits only where the dates collide.
    if (minute[i] !== minute[i - 1] && minute[i] !== minute[i + 1]) return minute[i]
    const second = Math.floor(date.getTime() / 1000)
    const sameSecond = [times[i - 1], times[i + 1]].some(t => t && Math.floor(t.getTime() / 1000) === second)
    return sameSecond ? minute[i] + ' · 第' + (times.length - i) + '版' : historySecond.format(date)
  })
}

function SkillInstructions({ content }: { content: string }) {
  return <article className="studio-skill-instructions">
    {content.split(/(?=^#{1,4}[ \t]+)/m).map((block,index) => {
      const heading = block.match(/^#{1,4}[ \t]+([^\n]+)/)
      const text = block.slice(heading?.[0].length ?? 0).trim()
      if (!text) return null
      return <section key={index}>
        {heading && <h3>{heading[1]}</h3>}
        <p>{text}</p>
      </section>
    })}
  </article>
}

export default function SkillManagerDialog({ novelId, skill, importMode, onClose, onPayload }: Props) {
  const client = useQueryClient()
  const toast = useToast()
  const [view, setView] = useState<'main'|'history'|'preview'|'edit'|'share'|'delete'>('main')
  const [version, setVersion] = useState(skill?.activeVersion)
  const [name, setName] = useState(skill?.name ?? '')
  const [instructions, setInstructions] = useState('')
  const [filename, setFilename] = useState('')
  const [recipient, setRecipient] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [showExamples, setShowExamples] = useState(false)
  const [example, setExample] = useState(writingExamples[0])
  const template = useMemo(() => readWritingTemplate('SKILL.md', writingExampleFile(example)), [example])
  const withExample = [instructions.trimEnd(), template.instructions].filter(Boolean).join('\n\n')
  const guide = skill?.source === 'builtin' ? builtinWritingGuides[skill.id] : undefined
  const detail = useQuery({
    queryKey: ['studio', novelId, 'skill-detail', skill?.id, version],
    queryFn: () => getNovelSkillDetailApi(novelId, skill!.id, version), enabled: Boolean(skill && !guide),
  })
  const info = detail.data
  const draft = info?.manifest as AgentSkillDraftInput | undefined
  const phase = draft?.phases?.[0] ?? 'draft'
  const body = Object.values(info?.instructions ?? {}).filter(Boolean).join('\n\n')
  const save = useMutation({
    mutationFn: (action: () => Promise<NovelSkillsPayload | void>) => action(),
    onSuccess: payload => {
      if (payload) onPayload(payload)
      void client.invalidateQueries({ queryKey: ['studio', novelId, 'skill-detail', skill?.id] })
      void client.invalidateQueries({ queryKey: ['agent', 'skill-share-invites'] })
      toast.success(!payload ? '邀请已发送' : view === 'delete' ? '已删除技能' : '技能已启用')
      onClose()
    },
    onError: (cause: Error) => { setError(cause.message); void client.invalidateQueries({ queryKey: ['studio', novelId, 'skills'] }) },
  })
  const selectFile = async (file: File) => {
    setError('')
    setReading(true)
    try {
      if (file.size > 512 * 1024) throw new Error('请选择 512 KB 以内的技能文件。')
      const parsed = readWritingTemplate(file.name, await file.text())
      setName(parsed.name)
      setInstructions(parsed.instructions)
      setFilename(file.name)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '文件读取失败') }
    finally { setReading(false) }
  }
  const apply = async () => {
    if (!skill) return installWritingSkillApi(novelId, { name, instructions, filename: filename || undefined })
    if (!draft || !info || !version) throw new Error('请重新打开技能。')
    if (view !== 'edit' && skill.versions.some(v => v.version === version && v.status === 'active')) {
      return updateNovelSkill(novelId, skill.id, { lockedVersion: version, enabled: true })
    }
    const next = version
    if (view === 'edit') {
      const [major, minor, patch] = (skill.versions[0]?.version ?? version).split('.')
      const changes = draft.phases.length === 1 && (skill.license === 'Private-File' || /^##\s*适用场景/m.test(instructions))
        ? writingDraft(name, instructions)
        : { ...draft, name, description: instructions.trim().slice(0,500), instructions: { ...info.instructions, [phase]: instructions } }
      return createNovelSkillVersion(novelId, skill.id, {
        ...changes, version: [major, minor, parseInt(patch, 10) + 1].join('.'), enable: true,
      })
    }
    for (const expectMatch of [true, false]) {
      const result = await testNovelSkillApi(novelId, skill.id, {
        version: next, phase, intent: draft.intents[0], mode: draft.modes[0], expectMatch,
        prompt: (expectMatch ? draft.triggerPhrases : draft.negativeTriggerPhrases)[0],
      })
      if (!result.passed) throw new Error('请检查技能的适用场景后再启用。')
    }
    return publishNovelSkill(novelId, skill.id, next)
  }
  const busy = save.isPending || reading
  const ready = !busy && name.trim() && instructions.trim() && (!importMode || filename)
  const examplesButton = <button type="button" disabled={busy} className={small + ' underline-offset-4 hover:underline'}
    onClick={() => setShowExamples(true)}><BookOpen size={15}/>查看模板示例</button>
  const dates = useMemo(() => versionDates(skill?.versions ?? []), [skill?.versions])
  const selectedIndex = skill?.versions.findIndex(v => v.version === version) ?? -1
  const selected = skill?.versions[selectedIndex]
  const back = () => {
    setError('')
    if (showExamples) return setShowExamples(false)
    setVersion(skill?.activeVersion)
    setView(view === 'preview' ? 'history' : 'main')
  }
  const title = view === 'history' ? '版本历史' : showExamples ? '模板示例' : view === 'delete' ? '删除技能' : view === 'share' ? '分享技能' : view === 'edit' ? '编辑技能' : skill?.name ?? (importMode ? '导入技能' : '新建技能')
  return <LibraryDialog title={title} compactConfirm={view === 'delete'} onClose={onClose} onBack={showExamples || view !== 'main' ? back : undefined} busy={busy}>{close => <>
    {showExamples ? <WritingSkillPreview example={example} onChange={setExample} append={Boolean(instructions.trim())}
      canUse={withExample.length <= 12000} onUse={() => {
        if (!name.trim()) setName(template.name)
        setInstructions(withExample)
        if (importMode) setFilename('SKILL.md')
        setError('')
        setShowExamples(false)
      }}/> : (!skill || view === 'edit') ? <form onSubmit={event => {
        event.preventDefault()
        if (ready) save.mutate(apply)
      }}>
      {importMode && <LibraryFile label={isHandheldUI()?'选择技能文件':'选择或拖入技能文件'} compact filename={filename} disabled={busy} onSelect={selectFile}/>}
      {importMode && !filename ? <div className="mt-3 flex items-center justify-between gap-2">
        {examplesButton}
        <DownloadTemplate example={example}/>
      </div> : <>
        {view !== 'edit' && <label className={field}>
          <span>技能名称</span>
          <input required autoFocus={!importMode} maxLength={120} value={name} placeholder="例如，悬疑伏笔" onChange={e => setName(e.target.value)} />
        </label>}
        <div className={view === 'edit' ? '' : 'mt-3'}>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label className="text-sm" htmlFor="studio-skill-rules">写作要求</label>
            {!skill && examplesButton}
          </div>
          <textarea id="studio-skill-rules" required rows={filename ? 10 : 8} maxLength={12000}
            placeholder={'这个技能用在什么地方？希望怎么写？\n\n可以附上一段你喜欢的写法。'}
            value={instructions} onChange={e => setInstructions(e.target.value)}/>
        </div>
        <div className="studio-library-actions">
          <button type="button" className="studio-library-plain" disabled={busy} onClick={close}>取消</button>
          <button type="submit" className="studio-library-primary" disabled={!ready}>{save.isPending ? '保存中…' : importMode ? '导入并启用' : '保存并启用'}</button>
        </div>
      </>}
    </form> : view === 'delete' ? <>
      <p>确定删除「{skill.name}」？</p>
      <div className="studio-compact-confirm-footer"><button className="studio-library-plain studio-compact-confirm-outline" disabled={busy} onClick={close}>取消</button><button disabled={busy} className="studio-library-primary studio-compact-confirm-danger" onClick={() => save.mutate(() => deleteNovelSkillApi(novelId, skill.id))}>删除</button></div>
    </> : view === 'share' ? <div className="space-y-3">
      <input placeholder="用户 ID、邮箱或手机号" aria-label="接收账号" value={recipient} onChange={e => setRecipient(e.target.value)}/>
      <input placeholder="附言（选填）" aria-label="附言" value={message} onChange={e => setMessage(e.target.value)} maxLength={500}/>
      <div className="studio-library-actions"><button disabled={!recipient.trim() || busy} className="studio-library-primary" onClick={() => save.mutate(async () => {
        await createSkillShareInviteApi(novelId, skill.id, { recipientAccount: recipient.trim(), version, message: message.trim() })
      })}>发送邀请</button></div>
    </div> : view === 'history' ? <div className="studio-skill-history">
      {skill.versions.map((v, i) => <button key={v.version} type="button" disabled={busy}
        aria-current={v.version === skill.activeVersion ? 'true' : undefined}
        onClick={() => { setVersion(v.version); setView('preview') }}>
        <time dateTime={v.createdAt}>{dates[i]}</time>
        {v.version === skill.activeVersion ? <span>当前版本</span> : v.status === 'draft' && <span>草稿</span>}
        <ChevronRight size={16}/>
      </button>)}
    </div> : <>
      <div className="studio-skill-reading scrollbar-none" key={version}>
        {view === 'preview' && selected && <p className="mb-4 text-[13px] text-[var(--text-secondary)]">
          {version === skill.activeVersion ? '当前版本' : selected.status === 'draft' ? '草稿' : '历史版本'} · {dates[selectedIndex]}
        </p>}
        {guide ? <WritingGuideContent example={guide} review={skill.id === 'cn-continuity-audit.v3'}/> :
          detail.error ? <p role="alert">{detail.error.message}</p> : skill.canEdit && detail.isPending ? <p>正在读取…</p> :
          <SkillInstructions content={skill.canEdit && body || skill.description}/>}
      </div>
      {skill.canEdit && <div className="studio-library-actions studio-skill-detail-actions">
        {view === 'preview' ? <>
          <button className="studio-library-plain" disabled={busy} onClick={back}>返回列表</button>
          {version !== skill.activeVersion && <button disabled={!info || busy || Boolean(detail.error)} className="studio-library-primary" onClick={() => save.mutate(apply)}>
            {selected?.status === 'draft' ? '启用此版本' : '恢复此版本'}
          </button>}
        </> : <>
          {skill.versions.length > 1 && <button className={small} disabled={busy} onClick={() => setView('history')}><History size={16}/>版本历史</button>}
          <span className="flex-1"/>
          {selected?.status === 'active' && skill.license !== 'Private-File' && <button className="studio-library-icon" aria-label="分享技能" title="分享技能" disabled={busy} onClick={() => setView('share')}><Share2 size={16}/></button>}
          <button disabled={busy} className="studio-library-icon" title="删除技能" aria-label="删除技能" onClick={() => setView('delete')}><Trash2 size={16}/></button>
          <button className={skill.status === 'active' ? 'studio-library-primary inline-flex items-center gap-1.5' : small} disabled={busy || !info} onClick={() => { setInstructions(info?.instructions[phase] ?? ''); setView('edit') }}><Pencil size={14}/>编辑</button>
          {skill.status !== 'active' && <button className="studio-library-primary" disabled={!info || busy} onClick={() => save.mutate(apply)}>启用</button>}
        </>}
      </div>}
    </>}
    {!showExamples && error && <p role="alert" className="mt-3 text-sm">{error}</p>}
  </>}</LibraryDialog>
}
