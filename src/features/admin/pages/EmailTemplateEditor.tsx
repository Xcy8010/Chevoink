import { useId, useRef, useState, type ChangeEvent } from 'react'
import { Eye, FilePlus2, FileUp, Mail, ChevronRight } from 'lucide-react'
import { emailLibraryInputSchema, emailTemplateEvents, emailVariables, type EmailTemplateEvent, type EmailLibraryInput, type EmailLibraryEntry } from '../../../../shared/contracts/email-library'
import { isMembershipMailTemplateId } from '../../../../shared/contracts/membership-email'
import { governanceLibrary, returnMail } from './email-composer'
import approvedHtml from './creator-return.html?raw'
const htmlEsc = (s: string) => s.replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]!))
function documentHtml(body: string, vars: Record<string,string>) {
  const markup = /<(?:html|table|div|p|body|h[1-6])\b/i.test(body)
  const template = document.createElement('template')
  const source = markup ? body : '<p style="white-space:pre-wrap;font:16px/1.65 system-ui">' + htmlEsc(body) + '</p>'
  template.innerHTML = source.replace(/{{\s*([\w]+)\s*}}/g, (literal, key: string) => htmlEsc(Object.prototype.hasOwnProperty.call(vars,key) && vars[key] ? vars[key] : literal))
  template.content.querySelectorAll('script,iframe,object,embed,form,base,link,meta,svg,math,audio,video,source').forEach(node => node.remove())
  template.content.querySelectorAll('*').forEach(node => {
    for (const attr of Array.from(node.attributes)) {
      if (/^on|^(href|src|srcset|background|target|action|ping|srcdoc)$/i.test(attr.name)) node.removeAttribute(attr.name)
    }
  })
  if (body === approvedHtml || governanceLibrary.some(entry => entry.body === body)) template.content.querySelector('img')?.setAttribute('src', location.origin + '/favicon.png')
  return '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src '+location.origin+'; base-uri \'none\'; form-action \'none\'"><style>body{margin:0;background:white;color:#222}*{box-sizing:border-box}table{max-width:100%}</style>' + template.innerHTML
}
export function MailProof({ template, values }: {template: EmailLibraryEntry; values: Record<string,string>}) {
  return <div className="mail-proof"><div className="mail-proof-title"><Eye size={16}/>邮件预览</div><div className="mail-proof-subject">{template.subject.replace(/{{\s*([\w]+)\s*}}/g,(literal,k:string)=>Object.prototype.hasOwnProperty.call(values,k) && values[k] ? values[k]:literal) || '邮件主题'}</div>
    <iframe title="邮件正文预览" sandbox="" referrerPolicy="no-referrer" srcDoc={documentHtml(template.body,values)}/></div>
}

function TemplateBodyField({ body, onChange }: { body: string; onChange: (body: string) => void }) {
  const fieldId = useId()
  const chooser = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [error, setError] = useState('')
  const revision = useRef(0)

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const current = ++revision.current
    setError('')
    if (!/\.(?:html?|txt)$/i.test(file.name) || file.size > 262144) {
      setError('请选择 256 KB 以内的 HTML 或 TXT 文件。')
      return
    }
    try {
      const text = await file.text()
      if (revision.current !== current || !chooser.current) return
      if (!text.trim() || text.length > 65536) {
        setError('文件正文须为 1 至 65536 个字符。')
        return
      }
      onChange(text)
      setFileName(file.name)
    } catch {
      if (revision.current === current) setError('读取文件失败，请重新选择。')
    }
  }

  return <div className="mail-body-field">
    <div className="mail-body-toolbar">
      <label htmlFor={fieldId}>模板正文</label>
      <button type="button" className="mail-import-button" onClick={() => chooser.current?.click()}>
        <FileUp size={15} aria-hidden="true"/>{body.trim() ? '从文件替换' : '导入文件'}
      </button>
      <input ref={chooser} type="file" hidden accept=".html,.htm,.txt" aria-label="选择正文文件" onChange={importFile}/>
    </div>
    <textarea id={fieldId} rows={6} maxLength={65536} placeholder="输入 HTML 或纯文本，变量写作 {{name}}" value={body}
      onChange={event => {
        revision.current++
        setFileName('')
        setError('')
        onChange(event.target.value)
      }}/>
    {error && <small role="alert">{error}</small>}
    {fileName && <small role="status">已导入 {fileName}</small>}
  </div>
}

type TemplateDraft = { id: string; name: string; subject: string; body: string; eventKey?: EmailTemplateEvent }
const emptyDraft: TemplateDraft = { id: '', name: '', subject: '', body: '' }

export function TemplateLibrary({ items, choose, save, sync, remove, mock, error, loading }: {
  items: EmailLibraryEntry[]
  choose: (item: EmailLibraryEntry) => void
  save: (item: EmailLibraryInput, previousId?: number) => Promise<EmailLibraryEntry>
  sync: (id: number) => Promise<EmailLibraryEntry>
  remove: (id: number) => Promise<void>
  mock: boolean
  error?: string
  loading: boolean
}) {
  const [query, setQuery] = useState('')
  const filtered = items.filter(t => [t.name,t.subject,t.id].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const [selection, setSelection] = useState(returnMail.id)
  const selected = items.find(entry => entry.id === selection) ?? returnMail
  const [edit, setEdit] = useState<'new' | 'existing' | null>(null)
  const [draft, setDraft] = useState<TemplateDraft>(emptyDraft)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const selectedGovernance = governanceLibrary.find(entry => entry.id === selected.id)
  const custom = selected.id !== 0 && selected.id !== returnMail.id && !selectedGovernance && !selected.builtinVerification
  const sample: EmailLibraryEntry = edit ? { ...draft, id: Number(draft.id) } : selected
  const variables = emailVariables(sample.subject + '\n' + sample.body)
  const eventKey = sample.eventKey
  const eventAction = selected.eventKey && governanceLibrary.find(entry => entry.eventKey === selected.eventKey)
  const governed = selectedGovernance ?? eventAction
  function select(item: EmailLibraryEntry) {
    setSelection(item.id)
    setValues(item.defaults ?? {})
    setDeleting(false)
    setProblem('')
  }
  function startEdit(existing: boolean) {
    setEdit(existing ? 'existing' : 'new')
    setDraft(existing ? { ...selected, id: String(selected.id) } : emptyDraft)
    setValues(existing ? selected.defaults ?? {} : {})
    setProblem('')
    setDeleting(false)
  }
  async function persist() {
    const source = sample
    const defaults = Object.fromEntries(variables.filter(key => Object.prototype.hasOwnProperty.call(values, key) && values[key]).map(key => [key, values[key]]))
    const input = { id: source.id, name: source.name,
      ...(source.eventKey ? { eventKey: source.eventKey } : { subject: source.subject, ...(mock && { body: source.body }) }),
      ...(Object.keys(defaults).length && !source.eventKey ? { defaults } : {}),
    }
    const parsed = emailLibraryInputSchema.safeParse(input)
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.code === 'custom' ? parsed.error.issues[0].message : '请核对模板 ID、名称和邮件主题。')
      return
    }
    setBusy(true)
    setProblem('')
    try {
      const saved = await save(parsed.data, edit === 'existing' ? selected.id : undefined)
      select(saved)
      setEdit(null)
    } catch (err) { setProblem(err instanceof Error ? err.message : '模板保存失败。') }
    finally { setBusy(false) }
  }

  async function synchronize() {
    setBusy(true)
    setProblem('')
    try { select(await sync(selected.id)) }
    catch (err) { setProblem(err instanceof Error ? err.message : '同步失败。') }
    finally { setBusy(false) }
  }

  async function confirmDelete() {
    setBusy(true)
    try { await remove(selected.id); select(returnMail) }
    catch (err) { setProblem(err instanceof Error ? err.message : '模板删除失败。') }
    finally { setBusy(false) }
  }

  return <div className="mail-columns"><section className="mail-sheet">
    <header className="mail-heading"><h2>{edit === 'new' ? '添加模板' : edit ? '编辑模板' : '模板库'}</h2>
      {!edit && <button className="mail-secondary" disabled={busy} onClick={() => startEdit(false)}><FilePlus2 size={16}/>添加模板</button>}
    </header>
    {error && <p role="alert">{error}</p>}{loading && <p role="status">正在读取模板…</p>}
    {edit ? <fieldset className="mail-fields" disabled={busy}>
      <label>用途<select value={draft.eventKey ?? ''} onChange={e => setDraft({ ...draft, eventKey: e.target.value as EmailTemplateEvent || undefined })}>
        <option value="" disabled={edit === 'existing' && !!selected.eventKey}>活动通知</option>
        {Object.entries(emailTemplateEvents).map(([key, label]) => <option key={key} value={key}
          disabled={edit === 'existing' && !selected.eventKey}>{label}</option>)}
      </select></label>
      <label>腾讯云 SES 模板 ID<input type="number" min="1" value={draft.id} onChange={e => setDraft({ ...draft, id: e.target.value })}/></label>
      <label>模板名称<input maxLength={80} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })}/></label>
      {!draft.eventKey && <label>邮件主题<input maxLength={150} value={draft.subject} onChange={e => setDraft({ ...draft, subject: e.target.value })}/></label>}
      {mock && !draft.eventKey ? <TemplateBodyField body={draft.body} onChange={body => setDraft(old => ({ ...old, body }))}/>
        : <p className="text-sm">保存时从对应通道读取审核正文及变量。</p>}
      {draft.eventKey && <p>此模板将用于后续「{emailTemplateEvents[draft.eventKey]}」事件通知。</p>}
      <div className="mail-actions"><button className="mail-primary" onClick={() => void persist()}>保存模板</button>
        <button className="mail-secondary" onClick={() => { setEdit(null); select(selected) }}>取消</button></div>
    </fieldset> : <><input className="mail-find" type="search" placeholder="搜索名称、主题或模板 ID" aria-label="搜索模板" value={query} onChange={event=>setQuery(event.target.value)}/>
      <div className="mail-template-list">{!filtered.length&&<p>没有匹配的模板</p>}{filtered.map(t => <button key={t.id} disabled={busy} aria-pressed={t.id === selected.id}
      onClick={() => select(t)}><Mail size={18}/><span><b>{t.name}</b><small>{t.id ? 'SES · '+t.id : '内置模板'}</small></span><ChevronRight size={16}/></button>)}</div></>}
      {problem && <p role="alert">{problem}</p>}</section>
      <section className="mail-library-proof">{!edit&&<><h2 className="font-semibold">{selected.name}</h2><p className="text-sm">{selectedGovernance ? '治理通知' : eventKey ? emailTemplateEvents[eventKey]
        : isMembershipMailTemplateId(selected.id) ? '会员与退款通知' : '活动通知'}
        {custom && (selected.verifiedAt ? ' · 上次审核通过 '+new Date(selected.verifiedAt).toLocaleString('zh-CN') : mock ? ' · 模拟模板' : ' · 尚无 SES 校验记录')}{selected.from && ' · '+selected.from}</p>
      <div className="mail-actions">
        {governed ? <a className="mail-primary" href={governed.to}>{governed.action}</a>
          : selected.eventKey === 'verification' ? <span>由邮箱验证请求触发</span>
          : isMembershipMailTemplateId(selected.id) ? <span>由会员或退款事件触发</span>
          : <button className="mail-primary" disabled={busy} onClick={() => choose(selected)}>使用此模板</button>}
        {custom && <><button className="mail-secondary" disabled={busy} onClick={() => startEdit(true)}>编辑模板</button>
          {(!mock || selected.eventKey) && <button className="mail-secondary" disabled={busy} onClick={() => void synchronize()}>重新同步 SES</button>}
          <button className="mail-secondary" disabled={busy} onClick={() => setDeleting(true)}>删除条目</button></>}
      </div>
      {deleting && <div role="group" aria-label="确认删除模板"><p>从墨域模板库移除「{selected.name}」。已排队邮件和历史记录保留，腾讯云模板继续存在。{eventKey && '后续事件将使用原内置模板。'}</p>
        <button className="mail-secondary" disabled={busy} onClick={() => void confirmDelete()}>确认删除</button>
        <button className="mail-secondary" disabled={busy} onClick={() => setDeleting(false)}>取消删除</button></div>}
    </>}
    {variables.length > 0 && <details className="mail-sheet">
      <summary>{edit && !eventKey ? '变量默认值' : '填写变量预览'}</summary><div className="mail-fields">
        {variables.map(key => <label key={key}>{key}<input maxLength={2000} value={Object.prototype.hasOwnProperty.call(values,key) ? values[key] : ''}
          onChange={e => setValues({ ...values, [key]: e.target.value })}/></label>)}
      </div></details>}{sample.builtinVerification
        ? <div className="mail-sheet"><h2>{sample.subject}</h2><p>正文由腾讯云 SES 的模板 {sample.id} 提供。</p></div>
        : <MailProof template={sample} values={values}/>}</section></div>
}
