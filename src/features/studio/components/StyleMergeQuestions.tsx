import { LibraryTip } from './LibraryTip'
import { useState } from 'react'
import { resolveStyleChoices } from '../../../../shared/style-merge'
import type { StyleConflict } from '../../../../shared/contracts/style-learning'

type Answers=(number|null)[]

export default function StyleMergeQuestions({ questions, draftKey, busy, enabled, error, onFinish, onExit }: {
  questions:StyleConflict[]; draftKey:string; busy:boolean; enabled:boolean; error:string
  onFinish:(answers:Answers)=>void; onExit:()=>void
}) {
  const [answers,setAnswers]=useState<Answers>(()=>{
    const saved=sessionStorage.getItem(draftKey)
    return saved ? JSON.parse(saved) : []
  })
  const {trail,pending}=resolveStyleChoices(questions,answers)
  const count=trail.filter(i=>answers[i]!=null).length
  const choose=(index:number,choice:number)=>{
    const next=answers.slice()
    next[index]=choice
    setAnswers(next)
    sessionStorage.setItem(draftKey,JSON.stringify(next))
  }
  return <>
    <p aria-live="polite" className="flex justify-between gap-4 pb-2 text-[13px] text-[var(--text-secondary)]">
      <span>选出想保留的写法</span><span className="shrink-0 whitespace-nowrap tabular-nums">已选 {count} / {trail.length}</span>
    </p>
    <div className="studio-merge-questions">
      {trail.map((index,i)=>{
        const item=questions[index]
        return <fieldset key={index} disabled={busy || !enabled}>
          <legend>{i+1}. {item.question}</legend>
          {item.options.map((option,k)=><div key={k} className="studio-merge-option" data-selected={answers[index]===k}>
            <label>
              <input type="radio" name={'conflict-'+index} checked={answers[index]===k}
                onChange={()=>choose(index,k)}/>
              <span>
                <span className="block">{option.label}</span>
                <span className="block text-xs text-[var(--text-secondary)]">{option.from}</span>
              </span>
            </label>
            {(option.rules.length>1 || option.rules[0].replace(/。$/u,'')!==option.label) &&
              <LibraryTip label={'查看写法 · '+option.label} maxHeight={212}>
                {option.rules.map((rule,j)=><p key={j}>{rule}</p>)}
              </LibraryTip>}
          </div>)}
        </fieldset>
      })}
    </div>
    {!enabled && <p>请先在更多设置中开启文笔库。</p>}
    {error && <p role="alert">{error}</p>}
    <div className="studio-library-actions">
      <button className="studio-library-plain mr-auto" disabled={busy} onClick={onExit}>退出整合</button>
      <button className="studio-library-primary" disabled={busy||!enabled||pending!==-1||!trail.length}
        onClick={()=>onFinish(answers)}>{busy?'合并中…':'完成整合'}</button>
    </div>
  </>
}
