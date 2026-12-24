// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ReleaseInboxControl } from '@/features/site-content/ReleaseInbox'
import { useShellStore } from '@/store/useShellStore'
import { mockNativeDialog } from '../helpers/test-native-dialog'
import type { ReleaseInbox } from '../../shared/contracts/app-release'
const request=vi.hoisted(()=>vi.fn())
vi.mock('@/app/api-client',()=>({requestJson:request}))
let restore:()=>void
beforeEach(()=>{
  restore=mockNativeDialog()
  request.mockReset()
  useShellStore.setState({authStatus:'authenticated',sessionUser:{id:'author',nickname:'作者',avatarUrl:null,email:null,phone:null,passwordConfigured:false,followerCount:0,followingCount:0,novelCount:0,postCount:0,unreadMessageCount:0,unreadNotificationCount:0,createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z'}})
})
afterEach(()=>{cleanup();restore();useShellStore.setState({authStatus:'guest',sessionUser:null});document.documentElement.removeAttribute('data-desktop-frame')})
const data=():ReleaseInbox=>({viewerId:'author',test:null,stable:[2,1].map(revision=>({releaseId:'release-'+revision,label:'版本'+revision,revision,releasedAt:'2026-12-24T00:00:00Z',action:'full_release',notes:{features:['新增能力'+revision],fixes:['修复问题'+revision],changes:[]}})),unreadKeys:['stable-2','stable-1']})
function mount(){
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
  render(<QueryClientProvider client={client}><ReleaseInboxControl>{control=><button data-unread={control.hasUnread} onClick={e=>control.open(e.currentTarget)}>打开日志</button>}</ReleaseInboxControl></QueryClientProvider>)
}
it('shows exact release links, expands and marks only one or all displayed receipts',async()=>{
  const payload=data()
  request.mockImplementation(async(_path,init)=>{
    if(init?.method==='POST'){
      const {keys}=JSON.parse(String(init.body));payload.unreadKeys=payload.unreadKeys.filter(key=>!keys.includes(key));return {readKeys:keys}
    }
    return structuredClone(payload)
  })
  mount()
  const trigger=screen.getByRole('button',{name:'打开日志'})
  await waitFor(()=>expect(trigger.dataset.unread).toBe('true'))
  fireEvent.click(trigger)
  const dialog=await screen.findByRole('dialog',{name:'更新日志'})
  const title=await within(dialog).findByRole('link',{name:'版本2'})
  expect(within(dialog).getByText('新增能力2...')).toBeTruthy()
  expect(title.getAttribute('href')).toBe('/account/docs?doc=changelog#doc-stable-2')
  expect(title.getAttribute('target')).toBe('_blank')
  expect(title.getAttribute('rel')).toContain('noopener')
  fireEvent.click(within(dialog).getByRole('button',{name:'展开版本2更新内容'}))
  expect(within(dialog).getByText('修复问题2').closest('[hidden]')).toBeNull()
  expect(within(dialog).queryByText('新增能力2...')).toBeNull()
  await waitFor(()=>expect(dialog.querySelectorAll('.release-inbox-entry[data-unread]')).toHaveLength(1))
  fireEvent.click(within(dialog).getByRole('button',{name:'全部已读'}))
  await waitFor(()=>expect(trigger.dataset.unread).toBe('false'))
  expect(dialog.querySelectorAll('.release-inbox-entry')).toHaveLength(2)
  fireEvent.click(within(dialog).getByRole('button',{name:'关闭更新日志'}))
  await waitFor(()=>expect(document.activeElement).toBe(trigger))
})
it('uses the same Windows notice layer and returns focus when closed',async()=>{
  document.documentElement.dataset.desktopFrame='studio'
  request.mockResolvedValue(data())
  mount()
  const trigger=screen.getByRole('button',{name:'打开日志'})
  fireEvent.click(trigger)
  const dialog=await screen.findByRole('dialog',{name:'更新日志'})
  expect(dialog.closest('.desktop-notice-layer')).toBeTruthy()
  fireEvent.keyDown(dialog,{key:'Escape'})
  await waitFor(()=>expect(document.activeElement).toBe(trigger))
})
