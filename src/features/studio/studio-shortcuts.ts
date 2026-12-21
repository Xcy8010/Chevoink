import { useSyncExternalStore } from 'react'
import { useShellStore } from '@/store/useShellStore'

export const commands = {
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
} as const
export type Command = keyof typeof commands
export const commandIds = Object.keys(commands) as Command[]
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
  const key = (id:Command)=>typeof overrides[id]==='string' ? overrides[id] : commands[id][2]
  const save = (changes:Overrides|null)=>{
    try {
      if(changes) localStorage.setItem(storageKey(),JSON.stringify({...overrides,...changes}))
      else localStorage.removeItem(storageKey())
      window.dispatchEvent(new Event(changed))
      return true
    } catch { return false }
  }
  return { key, save, modEnter:overrides.send==='mod' }
}

export function shortcutChord(e:Pick<KeyboardEvent,'key'|'code'|'ctrlKey'|'altKey'|'metaKey'|'shiftKey'|'isComposing'>) {
  if(e.isComposing || !(e.metaKey || e.ctrlKey || e.altKey) || e.metaKey && e.ctrlKey) return ''
  const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(-1) : /^Digit\d$/.test(e.code) ? e.code.slice(-1)
    : e.code==='Comma' ? ',' : e.code==='Period' ? '.' : e.key.toUpperCase()
  if(!/^[A-Z0-9,.]$/.test(key)) return ''
  return [e.ctrlKey||e.metaKey?'Ctrl':'',e.altKey?'Alt':'',e.shiftKey?'Shift':'',key].filter(Boolean).join('+')
}
export const reserved = new Set(['Ctrl+A','Ctrl+C','Ctrl+X','Ctrl+V','Ctrl+Z','Ctrl+Y','Ctrl+Shift+Z','Ctrl+S','Ctrl+T','Ctrl+R','Ctrl+L','Ctrl+N','Ctrl+W','Ctrl+P','Ctrl+F','Ctrl+Shift+T','Ctrl+Shift+N','Ctrl+Shift+W','Ctrl+Shift+R'])
export function shortcutLabel(value:string) {
  return typeof navigator!=='undefined' && /Mac/.test(navigator.platform) ? value.replace('Ctrl+','⌘').replace('Alt+','⌥').replace('Shift+','⇧') : value
}
export function canDispatch(e:KeyboardEvent) {
  if(e.defaultPrevented || e.repeat || e.isComposing || e.keyCode===229 || e.getModifierState?.('AltGraph')) return false
  if(document.querySelector('.studio-settings-page, [aria-modal=true]:not([inert]),dialog[open]')) return false
  return !(e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true]') && !e.altKey && e.key.toLowerCase()==='b')
}
