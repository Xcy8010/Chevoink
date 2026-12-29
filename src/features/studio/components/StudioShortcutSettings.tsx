import { useState } from 'react'
import { Pencil, Search, Trash2, RotateCcw } from 'lucide-react'
import { commands, commandIds, shortcutAllowed, shortcutConflict, shortcutScope, shortcutChord, shortcutLabel, useShortcuts, type Command } from '../studio-shortcuts'

const groups = [...new Set(commandIds.map(id=>commands[id][0]))]

export default function StudioShortcutSettings({ voiceOnly = false }: { voiceOnly?: boolean }) {
  const { key, save, reset, modEnter } = useShortcuts()
  const [filter,setFilter] = useState('')
  const [group,setGroup] = useState('全部')
  const [editing,setEditing] = useState<Command>()
  const [error,setError] = useState('')
  function update(value:Parameters<typeof save>[0]) {
    setEditing(undefined)
    setError(save(value) ? '' : '无法保存，请检查浏览器的存储设置。')
  }
  const term = filter.trim().toLowerCase()
  const sections = groups.map(name=>{
    const ids = commandIds.filter(id=>(!voiceOnly || id==='dictation') && commands[id][0]===name && (commands[id][1]+key(id)).toLowerCase().includes(term))
    const send = !voiceOnly && name==='聊天' && ('发送消息 enter ctrl+enter'.includes(term))
    if(group!=='全部' && group!==name || !ids.length && !send) return null
    return <section key={name} className="mt-8">
      <h2 className="pb-3 text-base font-semibold">{voiceOnly?'听写快捷键':name}</h2>
      {send && <div className="studio-key-row">
        <div>发送消息<div className="mt-1 text-xs text-[var(--text-secondary)]">Shift+Enter 换行</div></div>
        <select aria-label="发送消息" value={modEnter?'mod':'enter'} onChange={e=>update({send:e.target.value==='mod'?'mod':'enter'})} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-3 py-2">
          <option value="enter">按 Enter 键</option><option value="mod">按 {shortcutLabel('Ctrl+Enter')}</option>
        </select>
      </div>}
      {ids.map(id=>{
        const label = commands[id][1]
        return <div key={id} className="studio-key-row">
          <span>{label}</span>
          <div className="flex items-center gap-1">
            {editing===id ? <input aria-label={'录入'+label+'快捷键'} autoFocus readOnly placeholder="按组合键" className="w-28 rounded-lg bg-[var(--surface-muted)] p-2 text-center"
              onBlur={()=>setEditing(undefined)}
              onKeyDown={e=>{
                if(e.nativeEvent.isComposing || e.nativeEvent.keyCode===229 || e.repeat)return
                e.preventDefault()
                e.stopPropagation()
                if(e.key==='Escape' && !['replace','permission'].includes(shortcutScope(id))){setEditing(undefined);setError('');return}
                if(['Alt','Meta','Control','Shift'].includes(e.key)) return
                const value=shortcutChord(e.nativeEvent)
                if(!value || e.getModifierState('AltGraph'))return setError('请使用 Ctrl 或 Alt 组合键；授权操作也可使用 Esc。')
                if(!shortcutAllowed(id,value)) return setError('这个组合键用于浏览器或编辑操作，请换一个。')
                const conflict=shortcutConflict(id,value,key)
                if(conflict) return setError('已用于「'+commands[conflict][1]+'」，请换一个。')
                update({[id]:value})
              }} /> : <button className="inline-flex min-h-9 items-center gap-2 px-2" type="button" aria-label={'修改'+label+'快捷键'} onClick={()=>{setError('');setEditing(id)}}>
                {key(id) ? <kbd>{shortcutLabel(key(id))}</kbd> : <span className="text-[var(--text-secondary)]">未分配</span>}<Pencil size={14}/>
              </button>}
            <button type="button" className="rounded-lg p-2 enabled:hover:bg-[var(--surface-muted)] disabled:invisible" disabled={key(id)===commands[id][2]} aria-label={'恢复'+label+'默认快捷键'} onClick={()=>{const conflict=shortcutConflict(id,commands[id][2],key);if(commands[id][2]&&conflict){setError('已用于「'+commands[conflict][1]+'」，请先调整该快捷键');return}setError(reset(id)?'':'无法保存')}}><RotateCcw size={14}/></button>
            <button type="button" className="rounded-lg p-2 enabled:hover:bg-[var(--surface-muted)] disabled:invisible" disabled={!key(id)} aria-label={'移除'+label+'快捷键'} onClick={()=>update({[id]:''})}><Trash2 size={15}/></button>
          </div>
        </div>
      })}
    </section>
  })
  return <div className="studio-keys">
    {!voiceOnly && <><div className="mb-8 flex items-center justify-between gap-3">
      <span className="text-[var(--text-secondary)]">查看并更改键盘快捷键</span>
      <button className="shrink-0 rounded-xl bg-[var(--surface-muted)] px-3 py-2 font-medium" type="button" onClick={()=>update(null)}>全部重置为默认值</button>
    </div>
    <label className="flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-4 py-2.5">
      <Search size={16}/><input type="search" aria-label="搜索快捷键" placeholder="搜索快捷键" className="min-w-0 flex-1 bg-transparent outline-none" value={filter} onChange={e=>setFilter(e.target.value)}/>
    </label>
    <div className="mt-3 flex flex-wrap gap-2">{['全部',...groups].map(name=><button key={name} type="button" aria-pressed={name===group} className="rounded-full border border-[var(--border-subtle)] px-3 py-1.5 aria-pressed:bg-[var(--text-primary)] aria-pressed:text-[var(--app-bg)]" onClick={()=>setGroup(name)}>{name}</button>)}</div>
    </>}
    {error && <p role="alert" className="sticky top-0 z-10 rounded-xl bg-[var(--surface-muted)] p-3">{error}</p>}
    {sections.some(Boolean) ? sections : <div className="py-10 text-center">没有匹配的快捷键</div>}
  </div>
}
