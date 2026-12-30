// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PhoneTabs } from '@/features/studio/PocketTools'
import { InkUnread } from '@/features/ink-assistant/InkUnread'
import type { Pocket } from '@/features/studio/use-pocket-navigation'

afterEach(cleanup)
it('anchors the unread dot inside the actual icon on both pocket navigations without applying numeric badge styles', () => {
  const change = vi.fn()
  const nav = { active: 'assistant', inkName: '小墨', unread: 1, agentUnread: true, change } as Pocket
  const view = render(<><PhoneTabs nav={nav}/><PhoneTabs nav={nav} drawer/><InkUnread count={2}/></>)
  const tabs = screen.getByRole('navigation', {name:'创作视图'})
  const drawer = screen.getByRole('navigation', {name:'导航快捷入口'})
  for (const scope of [tabs,drawer]) {
    const entry = within(scope).getByRole('button',{name:'小墨'})
    expect(entry.getAttribute('aria-description')).toBe('有未读消息')
    expect(entry.querySelector('.ink-symbol > .studio-new-message-dot')).toBeTruthy()
    expect(entry.querySelector('.ink-unread')).toBeNull()
    expect(within(scope).getByRole('button',{name:'工作台'}).querySelector('.ink-symbol > .studio-new-message-dot')).toBeTruthy()
    expect(within(scope).getByRole('button',{name:'写作'}).querySelector('.studio-new-message-dot')).toBeNull()
  }
  expect(screen.getByRole('status',{name:'有 2 条未读消息'}).className).toBe('ink-unread')
  fireEvent.click(within(tabs).getByRole('button',{name:'小墨'}))
  expect(change).toHaveBeenCalledExactlyOnceWith('ink')
  view.rerender(<><PhoneTabs nav={{...nav,active:'ink',unread:0,agentUnread:false}}/><PhoneTabs nav={{...nav,active:'ink',unread:0,agentUnread:false}} drawer/><InkUnread count={2}/></>)
  expect(view.container.querySelectorAll('.studio-new-message-dot')).toHaveLength(0)
  expect(screen.getByRole('status',{name:'有 2 条未读消息'}).textContent).toBe('2')
})
