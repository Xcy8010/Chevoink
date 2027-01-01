import {contextIcon,contextName,contextTypes as labels} from './context-display'
import type { ComposerReference } from './agent/agentStore'
import { formatReferenceLineLabel, referenceKindLabel } from './agent/composer-content'
import type { ContextDocument } from './composer-context'
import { editorSelection } from './composer-atoms'
import { isHandheldUI } from '@/lib/handheld'

function referenceLineLabel(reference: ComposerReference): string {
  return formatReferenceLineLabel(reference)
}

function createReferenceNode(reference: ComposerReference): HTMLSpanElement {
  const chip = document.createElement('span')
  chip.dataset.composerReference = reference.id
  chip.contentEditable = 'false'
  if(reference.context){
    const {kind,name}=reference.context
    chip.className='context-chip'
    chip.dataset.kind=kind
    chip.title=kind==='web'?'点击重新选择公开检索范围':labels[kind]+' · '+name
    chip.setAttribute('aria-label',labels[kind]+'引用：'+name)
    const remove=document.createElement('button')
    remove.type='button'
    remove.tabIndex=-1
    remove.dataset.removeComposerReference=reference.id
    remove.setAttribute('aria-label','移除引用 '+name)
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('viewBox','0 0 24 24')
    const path=document.createElementNS(svg.namespaceURI,'path')
    path.setAttribute('d',contextIcon(kind))
    svg.append(path)
    remove.append(svg)
    const title=document.createElement('span')
    title.textContent=contextName({kind,name})
    chip.append(remove,title)
    return chip
  }
  chip.title = reference.kind === 'memory' ? `${reference.name} · 记忆卡片` : `${reference.name} · 第 ${referenceLineLabel(reference)} 行`
  chip.className = 'group mx-0.5 inline-flex h-7 max-w-[min(18rem,75vw)] select-none items-center rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-2 align-middle text-[11px] leading-none text-[var(--text-primary)]'

  const remove = document.createElement('button')
  remove.type = 'button'
  remove.tabIndex = -1
  remove.dataset.removeComposerReference = reference.id
  remove.setAttribute('aria-label', `移除引用 ${reference.name}`)
  remove.className = 'mr-1 inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-secondary)]'

  const fileIcon = document.createElement('span')
  fileIcon.className = 'block text-[10px] font-semibold text-sky-500 group-hover:hidden'
  fileIcon.textContent = reference.kind === 'catalog' ? '目' : reference.kind === 'plan' ? '计' : reference.kind === 'memory' ? '忆' : '章'
  const removeIcon = document.createElement('span')
  removeIcon.className = 'hidden text-sm leading-none group-hover:block'
  removeIcon.textContent = '×'
  remove.append(fileIcon, removeIcon)

  const name = document.createElement('span')
  name.className = 'max-w-40 truncate'
  name.textContent = reference.name
  const lines = document.createElement('span')
  lines.className = 'ml-1 shrink-0 text-[var(--text-tertiary)]'
  lines.textContent = reference.kind === 'memory' ? '卡片' : referenceLineLabel(reference)
  chip.setAttribute('aria-label', reference.kind === 'memory'
    ? `记忆引用：${reference.name}`
    : `${referenceKindLabel(reference)}引用：${reference.name}，第 ${referenceLineLabel(reference)} 行`)
  if (isHandheldUI()) {
    chip.dataset.touchReference = ''
    chip.append(fileIcon, name, lines, remove)
  } else chip.append(remove, name, lines)
  return chip
}

export function readComposerContent(root: HTMLDivElement, knownReferences: ComposerReference[]): ContextDocument {
  const referenceMap = new Map(knownReferences.map((reference) => [reference.id, reference]))
  const references: ComposerReference[] = knownReferences.filter(item => item.excerpt)
  let draft = ''
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      draft += node.textContent ?? ''
      continue
    }
    if (!(node instanceof HTMLElement)) continue
    const referenceId = node.dataset.composerReference
    if (referenceId) {
      const reference = referenceMap.get(referenceId)
      if (reference) references.push({ ...reference, offset: draft.length })
      continue
    }
    if (node.tagName === 'BR') {
      if (node.hasAttribute('data-caret-tail') || (node === root.firstChild && node === root.lastChild)) continue
      draft += '\n'
      continue
    }
    draft += node.textContent ?? ''
  }
  return { draft, references }
}

export function writeComposerContent(root: HTMLDivElement, draft: string, references: ComposerReference[]): void {
  root.replaceChildren()
  const ordered = references.filter(item => !item.excerpt).sort((left, right) => left.offset - right.offset)
  let cursor = 0
  for (const reference of ordered) {
    const offset = Math.max(cursor, Math.min(draft.length, reference.offset))
    if (offset > cursor) root.append(document.createTextNode(draft.slice(cursor, offset)))
    root.append(createReferenceNode(reference))
    cursor = offset
  }
  if (cursor < draft.length) root.append(document.createTextNode(draft.slice(cursor)))
  ensureTrailingCaret(root)
}

// A final newline needs a rendering position for the caret on its empty line.
// The BR is presentation only and is never serialized as part of the draft.
export function ensureTrailingCaret(root: HTMLDivElement) {
  let end = root.lastChild
  while (end?.nodeType === Node.TEXT_NODE && !end.textContent) end = end.previousSibling
  if (end?.nodeType !== Node.TEXT_NODE || !end.textContent?.endsWith('\n')) return
  const br = document.createElement('br')
  br.setAttribute('data-caret-tail', '')
  root.append(br)
}

/** Some mobile IMEs emit beforeinput without an Enter keydown. Keep the
 * editor's plain newline and reference offsets instead of nesting DIVs. */
export function bindMobileLineBreaks(editor: HTMLDivElement | null, composing: { current: boolean }) {
  if (!editor) return
  const onBeforeInput = (event: InputEvent) => {
    if (event.inputType !== 'insertParagraph' && event.inputType !== 'insertLineBreak') return
    if (!event.cancelable || event.defaultPrevented || event.isComposing || composing.current ||
        editor.getAttribute('contenteditable') !== 'true') return
    event.preventDefault()
    insertPlainText(editor, '\n')
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertLineBreak' }))
  }
  editor.addEventListener('beforeinput', onBeforeInput)
  return () => editor.removeEventListener('beforeinput', onBeforeInput)
}

export function insertPlainText(root: HTMLDivElement, value: string): void {
  const selection = editorSelection(root)
  if (!selection || selection.rangeCount === 0 || !root.contains(selection.anchorNode)) {
    root.append(document.createTextNode(value))
    ensureTrailingCaret(root)
    return
  }
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const text = document.createTextNode(value)
  range.insertNode(text)
  ensureTrailingCaret(root)
  range.setStart(text, text.length)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

