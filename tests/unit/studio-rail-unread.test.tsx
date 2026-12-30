// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { DesktopDestinationLinks } from '@/components/layout/DesktopNavigation'
import { MessageUnreadContext } from '@/components/layout/message-unread-context'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { markAgentSessionRead, rememberAgentNotice } from '@/features/notifications/agent-unread'
import { useShellStore } from '@/store/useShellStore'

afterEach(cleanup)
it('shows a single owner-scoped red rail dot for either unread source and leaves independent inbox counts intact', async () => {
  const original = useShellStore.getState()
  const owner='rail-unread-owner',other='rail-unread-other'
  const account=(id:string|null)=>useShellStore.setState({authStatus:id?'authenticated':'guest',sessionUser:id?{id} as NonNullable<typeof original.sessionUser>:null})
  const fixture=(inkOwner:string,count:number)=><MemoryRouter initialEntries={['/discover']}>
    <MessageUnreadContext.Provider value={3}>
      <InkContext.Provider value={{owner:inkOwner,unread:count} as InkSessionState}>
        <DesktopDestinationLinks compact/><DesktopDestinationLinks compact messagesOnly/>
      </InkContext.Provider>
    </MessageUnreadContext.Provider>
  </MemoryRouter>
  try {
    account(owner)
    const view=render(fixture(owner,0)),studio=()=>screen.getByRole('link',{name:'创作区',exact:true}),
      message=()=>screen.getByRole('link',{name:'消息',exact:true}),dots=()=>studio().querySelectorAll('.rail-message-dot')
    expect(dots()).toHaveLength(0)
    expect(message().querySelectorAll('.rail-message-dot')).toHaveLength(1)
    expect(message().getAttribute('aria-description')).toBe('有 3 条未读消息')
    view.rerender(fixture(owner,2));expect(dots()).toHaveLength(1)
    expect(studio().getAttribute('aria-description')).toBe('创作区有未读消息')
    await act(async()=>{await rememberAgentNotice(owner,{id:'result-rail',session:'book-task',at:Date.now()},false,()=>true)})
    expect(dots()).toHaveLength(1)
    view.rerender(fixture(owner,0));expect(dots()).toHaveLength(1)
    view.rerender(fixture(other,9));expect(dots()).toHaveLength(1)
    await act(async()=>{await markAgentSessionRead(owner,'book-task',()=>true)})
    expect(dots()).toHaveLength(0)
    view.rerender(fixture(owner,4));expect(dots()).toHaveLength(1)
    act(()=>account(other));expect(dots()).toHaveLength(0)
    act(()=>account(null));expect(dots()).toHaveLength(0)
    expect(message().querySelectorAll('.rail-message-dot')).toHaveLength(1)
  } finally {useShellStore.setState({authStatus:original.authStatus,sessionUser:original.sessionUser})}
})
