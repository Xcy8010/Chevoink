// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TabletStudioStatus } from '@/features/studio/components/TabletStudioStatus'

const status = {active:true, statusBarHidden:true, batteryLevel:42, charging:false, transport:'wifi' as const}
afterEach(() => {cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()})
it('shows only verified native status, removes it while system bars are visible and disables on unmount', async () => {
  vi.spyOn(navigator,'userAgent','get').mockReturnValue('Android ChevoinkApp/1.0.0')
  let event: ((value: typeof status) => void) | undefined
  const remove = vi.fn(async()=>{})
  const set = vi.fn(async({enabled}:{enabled:boolean}) => ({...status, active:enabled,statusBarHidden:false}))
  vi.stubGlobal('Capacitor', {Plugins:{ImmersiveMode:{setTabletStudioStatus:set,addListener:vi.fn((_name:string,listener:typeof event)=>{event=listener;return Promise.resolve({remove})})}}})
  const view = render(<TabletStudioStatus/>)
  await act(async()=>{})
  expect(screen.queryByLabelText('设备状态')).toBeNull()
  act(()=>event?.(status))
  expect(screen.getByText('42%')).toBeTruthy()
  expect(screen.getByLabelText('Wi-Fi')).toBeTruthy()
  act(()=>event?.({...status,statusBarHidden:false}))
  expect(screen.queryByLabelText('设备状态')).toBeNull()
  view.unmount()
  expect(set).toHaveBeenLastCalledWith({enabled:false})
  expect(remove).toHaveBeenCalled()
})
it('does not use the bridge for ordinary web desktop', () => {
  const set = vi.fn()
  vi.stubGlobal('Capacitor',{Plugins:{ImmersiveMode:{setTabletStudioStatus:set}}})
  render(<TabletStudioStatus/>)
  expect(set).not.toHaveBeenCalled()
  expect(screen.queryByLabelText('设备状态')).toBeNull()
})
