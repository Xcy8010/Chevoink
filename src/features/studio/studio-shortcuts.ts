import { useSyncExternalStore } from 'react'
import { useShellStore } from '@/store/useShellStore'

export const commands = {
  dictation: ['聊天','听写','Ctrl+Shift+D'],
  chat: ['聊天','新对话','Ctrl+Alt+N'],
  search: ['导航','搜索作品和任务','Ctrl+K'],
  sidebar: ['导航','展开或折叠左侧栏','Ctrl+B'],
  settings: ['导航','创作区设置','Ctrl+,'],
  novel: ['作品','新建作品','Ctrl+Alt+Shift+N'],
  volume: ['作品','新建卷','Ctrl+Alt+V'],
  chapter: ['作品','新建章','Ctrl+Alt+J'],
  plan: ['作品','新建计划','Ctrl+Alt+P'],
  meta: ['作品','作品设置','Ctrl+Alt+M'],
  chapters: ['作品','章节设置',''],
  plans: ['作品','计划设置',''],
  importMenu: ['作品','一键导入','Ctrl+Alt+D'],
  remove: ['作品','删除作品','Ctrl+Alt+Shift+D'],
  novelMenu: ['顶栏','作品菜单','Alt+W'],
  viewMenu: ['顶栏','查看菜单','Alt+V'],
  designMenu: ['顶栏','设计菜单','Alt+G'],
  publishMenu: ['顶栏','发布菜单','Alt+P'],
  exportMenu: ['顶栏','导出菜单','Alt+X'],
  importHere: ['作品','在当前作品内导入','Ctrl+Alt+I'],
  importNew: ['作品','创建新作品并导入','Ctrl+Alt+U'],
  export: ['作品','一键导出','Ctrl+Alt+E'],
  cover: ['设计与发布','封面工坊','Ctrl+Alt+F'],
  publish: ['设计与发布','发布或更新作品','Ctrl+Alt+S'],
  complete: ['设计与发布','完结作品或继续连载','Ctrl+Alt+L'],
  workPage: ['导航','查看作品页','Ctrl+Alt+O'],
  read: ['导航','预览阅读','Ctrl+Alt+R'],
  suggestion: ['帮助','提交建议',''],
  bug: ['帮助','问题反馈',''],
  docs: ['帮助','帮助文档',''],
  reviewPrevChange: ['正文审阅','上一处变更','Ctrl+↑'],
  reviewNextChange: ['正文审阅','下一处变更','Ctrl+↓'],
  reviewPrevParagraph: ['正文审阅','上一段','Ctrl+←'],
  reviewNextParagraph: ['正文审阅','下一段','Ctrl+→'],
  reviewAccept: ['正文审阅','采纳当前段','Alt+A'],
  reviewReject: ['正文审阅','拒绝当前段','Alt+R'],
  reviewAcceptAll: ['正文审阅','全部采纳','Alt+Shift+A'],
  reviewRejectAll: ['正文审阅','全部拒绝','Alt+Shift+R'],
  replaceView: ['全书替换授权','查看替换内容','Ctrl+Shift+Enter'],
  replaceApprove: ['全书替换授权','直接授权替换','Ctrl+Enter'],
  replaceDeny: ['全书替换授权','拒绝本次替换','Esc'],
  permissionOnce: ['操作授权','允许一次','Ctrl+Enter'],
  permissionAlways: ['操作授权','始终允许','Ctrl+A+Enter'],
  permissionDeny: ['操作授权','拒绝本次','Esc'],
} as const
export type Command = keyof typeof commands
export const commandIds = Object.keys(commands) as Command[]
export const shortcutScope = (id:Command) => id.startsWith('review') ? 'review' : id.startsWith('replace') ? 'replace' : id.startsWith('permission') ? 'permission' : 'global'
export const globalCommandIds = commandIds.filter(id=>shortcutScope(id)==='global')
export function shortcutConflict(id:Command, value:string, key:(id:Command)=>string) {
  return commandIds.find(other=>other!==id && key(other)===value && (shortcutScope(other)===shortcutScope(id)||shortcutScope(other)==='global'||shortcutScope(id)==='global'))
}
export function shortcutAllowed(id:Command, value:string) {
  return Boolean(value && !reserved.has(value) && (value!=='Esc' || ['replace','permission'].includes(shortcutScope(id))) && (shortcutScope(id)!=='global'||!/(?:Enter|Backspace|↑|↓|←|→|Esc)$/.test(value)))
}
type Overrides = Partial<Record<Command,string>> & { send?: 'enter'|'mod' }
const changed = 'studio-shortcut-change'
const storageKey = ()=>'chevoink:studio:shortcuts:'+useShellStore.getState().sessionUser?.id
function subscribe(update:()=>void) {
  window.addEventListener(changed, update)
  window.addEventListener('storage',update)
  return ()=>{window.removeEventListener(changed,update);window.removeEventListener('storage',update)}
}
function snapshot() {
  try { return localStorage.getItem(storageKey()) ?? '{}' } catch { return '{}' }
}
export function useShortcuts() {
  useShellStore(s=>s.sessionUser?.id)
  const raw = useSyncExternalStore(subscribe,snapshot,()=>'{}')
  let overrides: Overrides = {}
  try { overrides = JSON.parse(raw) ?? {} } catch { /* Ignore unreadable preferences. */ }
  const assigned = (id:Command)=>typeof overrides[id]==='string' ? overrides[id]! : commands[id][2]
  const key = (id:Command):string => {
    const value=assigned(id)
    if (id==='dictation' && (!shortcutAllowed(id,value) || shortcutConflict(id,value,assigned))) return ''
    return shortcutScope(id)!=='global' && globalCommandIds.some(other=>other!=='dictation'&&assigned(other)===value) ? '' : value
  }
  const save = (changes:Overrides|null)=>{
    try {
      if(changes) localStorage.setItem(storageKey(),JSON.stringify({...overrides,...changes}))
      else localStorage.removeItem(storageKey())
      window.dispatchEvent(new Event(changed))
      return true
    } catch { return false }
  }
  const reset = (id:Command) => save({[id]:commands[id][2]})
  return { key, save, reset, modEnter:overrides.send==='mod' }
}

export function shortcutChord(e:Pick<KeyboardEvent,'key'|'code'|'ctrlKey'|'altKey'|'metaKey'|'shiftKey'|'isComposing'>) {
  if(e.isComposing || e.metaKey && e.ctrlKey) return ''
  if(e.key==='Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) return 'Esc'
  if(!(e.metaKey || e.ctrlKey || e.altKey)) return ''
  const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(-1) : /^Digit\d$/.test(e.code) ? e.code.slice(-1)
    : e.code==='Comma' ? ',' : e.code==='Period' ? '.' : e.key.toUpperCase()
  const special:Record<string,string>={ArrowUp:'↑',ArrowDown:'↓',ArrowLeft:'←',ArrowRight:'→',Enter:'Enter',Backspace:'Backspace'}
  const name=special[e.key]??key
  if(!/^[A-Z0-9,.]$/.test(name) && !Object.values(special).includes(name)) return ''
  return [e.ctrlKey||e.metaKey?'Ctrl':'',e.altKey?'Alt':'',e.shiftKey?'Shift':'',name].filter(Boolean).join('+')
}
export const reserved = new Set(['Ctrl+A','Ctrl+C','Ctrl+X','Ctrl+V','Ctrl+Z','Ctrl+Y','Ctrl+Shift+Z','Ctrl+S','Ctrl+T','Ctrl+R','Ctrl+L','Ctrl+N','Ctrl+W','Ctrl+P','Ctrl+F','Ctrl+Shift+T','Ctrl+Shift+N','Ctrl+Shift+W','Ctrl+Shift+R'])
export function shortcutLabel(value:string) {
  return typeof navigator!=='undefined' && /Mac/.test(navigator.platform) ? value.replace('Ctrl+','⌘').replace('Alt+','⌥').replace('Shift+','⇧') : value
}
export function shortcutAria(value:string) {
  if(!value || value==='Ctrl+A+Enter') return undefined
  return value.replace('Ctrl',typeof navigator!=='undefined' && /Mac/.test(navigator.platform)?'Meta':'Control').replace('Esc','Escape').replace('↑','ArrowUp').replace('↓','ArrowDown').replace('←','ArrowLeft').replace('→','ArrowRight')
}
export function scopedShortcutEvent(event:KeyboardEvent, allowRepeat=false) {
  return !event.defaultPrevented && (allowRepeat || !event.repeat) && !event.isComposing && event.keyCode!==229 && !event.getModifierState?.('AltGraph') &&
    !document.querySelector('.studio-settings-page,[aria-modal="true"]:not([inert]),dialog[open],[role="menu"]') &&
    !(event.target instanceof Element && event.target.closest('textarea,input,select,[contenteditable=true],[role=textbox]'))
}
export function canDispatch(e:KeyboardEvent) {
  if(e.defaultPrevented || e.repeat || e.isComposing || e.keyCode===229 || e.getModifierState?.('AltGraph')) return false
  if(document.querySelector('.studio-settings-page, [aria-modal=true]:not([inert]),dialog[open]')) return false
  return !(e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true]') && !e.altKey && e.key.toLowerCase()==='b')
}
