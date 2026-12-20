import { Eye, Users } from 'lucide-react'
import { useState } from 'react'
import AdminInspector from '../components/AdminInspector'
import { emailVariables, type EmailLibraryEntry } from '../../../../shared/contracts/email-library'
import { MAX_CREDIT_MILLI } from '../../../../shared/contracts/admin-credit-adjustment'
import { returnMail, resolvedDate, type ReturnFields } from './email-composer'
import { MailProof } from './EmailTemplateEditor'

export function CampaignSettings({templates,selected,choose,fields,update,values,change,next,audience}:{
  templates:EmailLibraryEntry[];selected:EmailLibraryEntry;choose:(id:number)=>void;fields:ReturnFields;update:(fields:ReturnFields)=>void;
  values:Record<string,string>;change:(values:Record<string,string>)=>void;next:()=>void;audience:string
}) {
  const [proofOpen,setProofOpen]=useState(false)
  const isReturn=selected.id===returnMail.id
  const at=resolvedDate(fields,new Date())
  const stamp=Number.isFinite(at.getTime()) ? new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'}).format(at)+'（北京时间）':''
  const proof=isReturn ? {max_credits:fields.credits,expires_at:stamp,workspace_path:'return-reward'} : values
  const subject=selected.subject.replace(/{{\s*([\w]+)\s*}}/g,(literal,key:string)=>String((proof as Record<string,string>)[key]??literal))
  return <div className="mail-compose">
    <form className="mail-compose-form" onSubmit={event=>{event.preventDefault();next()}}>
      <div className="mail-subject">
        <h2>{subject}</h2>
        <button type="button" className="mail-secondary" onClick={()=>setProofOpen(true)}><Eye size={16}/>预览正文</button>
      </div>
      <div className="mail-composition"><label>选择模板<select value={selected.id} onChange={e=>choose(Number(e.target.value))}>{templates.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
    {isReturn && <>
      <label>赠送额度（Credits）<input type="number" required min={1} max={Math.floor(MAX_CREDIT_MILLI / 1000)} value={fields.credits} onChange={e=>update({...fields,credits:e.target.value})}/></label>
      <label>截止方式<select value={fields.kind} onChange={e=>update({...fields,kind:e.target.value as ReturnFields['kind']})}><option value="relative">按发出时间计算</option><option value="fixed">指定截止日期</option></select></label>
      {fields.kind==='relative'?<label>发送后有效天数<input type="number" required min={1} max={365} value={fields.days} onChange={e=>update({...fields,days:e.target.value})}/></label>
      :<label>截止时间（北京时间）<input type="datetime-local" required value={fields.fixed} onChange={e=>update({...fields,fixed:e.target.value})}/></label>}
      <label>领取后前往<select value={fields.path==='studio'?'studio':'novel'} onChange={e=>update({...fields,path:e.target.value==='studio'?'studio':'studio/novel/'})}>
        <option value="studio">创作区首页</option><option value="novel">指定作品</option>
      </select></label>
      {fields.path!=='studio'&&<label>作品 ID<input required value={fields.path.replace(/^studio\/novel\//,'')} onChange={e=>update({...fields,path:'studio/novel/'+e.target.value.trim()})}/></label>}</>}
    {!isReturn && emailVariables(selected.subject+'\n'+selected.body).map(k=><label key={k}>{k}<input required maxLength={2000} value={Object.prototype.hasOwnProperty.call(values,k)?values[k]:''} onChange={e=>change({...values,[k]:e.target.value})}/></label>)}
      </div>
      <div className="mail-address-row">
        <span><Users size={17}/>{audience}</span>
        <button className="mail-primary" type="submit">选择收件人</button>
      </div>
    </form>
    {proofOpen&&<AdminInspector title="邮件正文预览" wide onClose={()=>setProofOpen(false)}>
       <MailProof template={selected} values={proof}/>
    </AdminInspector>}
  </div>
}
