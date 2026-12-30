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
  const active = vi.fn()
  const view = render(<TabletStudioStatus onActiveChange={active}/>)
  await act(async()=>{})
  expect(screen.queryByLabelText('设备状态')).toBeNull()
  expect(active).toHaveBeenLastCalledWith(true)
  act(()=>event?.(status))
  expect(screen.getByText('42%')).toBeTruthy()
  expect(screen.getByLabelText('Wi-Fi')).toBeTruthy()
  act(()=>event?.({...status,statusBarHidden:false}))
  expect(screen.queryByLabelText('设备状态')).toBeNull()
  expect(active).toHaveBeenLastCalledWith(true) // temporary system-bar reveal keeps rail placement
  act(()=>event?.({...status,active:false,statusBarHidden:false}))
  expect(active).toHaveBeenLastCalledWith(false) // native eligibility revoked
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
it('uses the approved horizontal continuous battery, icon first, and only actual transport/charge data', async () => {
  vi.spyOn(navigator,'userAgent','get').mockReturnValue('Android ChevoinkApp/1.0.21')
  type Sample = Omit<typeof status,'batteryLevel'|'charging'|'transport'> & {
    batteryLevel: number | null
    charging: boolean | null
    transport: 'wifi'|'cellular'|'ethernet'|'offline'|'unknown'
  }
  let event: ((value: Sample) => void) | undefined
  vi.stubGlobal('Capacitor',{Plugins:{ImmersiveMode:{
    setTabletStudioStatus:vi.fn(async()=>status),
    addListener:vi.fn((_name:string,listener:typeof event)=>{event=listener;return Promise.resolve({remove:async()=>{}})}),
  }}})
  render(<TabletStudioStatus/>)
  await act(async()=>{})
  const width = (label:string) => {
    const battery = screen.getByLabelText(label)
    expect(battery.firstElementChild?.tagName.toLowerCase()).toBe('svg')
    expect(battery.lastElementChild?.tagName.toLowerCase()).toBe('span')
    expect(battery.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 31 18')
    expect(battery.querySelectorAll('.studio-tablet-battery-fill')).toHaveLength(1)
    return Number(battery.querySelector('.studio-tablet-battery-fill')?.getAttribute('width'))
  }
  act(()=>event?.({...status,batteryLevel:30}))
  expect(width('电量 30%')).toBeCloseTo(6.66)
  act(()=>event?.({...status,batteryLevel:82,transport:'cellular'}))
  expect(width('电量 82%')).toBeCloseTo(18.204)
  expect(screen.getByRole('img',{name:'移动数据'})).toBeTruthy()
  expect(screen.queryByText('5G')).toBeNull()
  act(()=>event?.({...status,batteryLevel:100,charging:true,transport:'offline'}))
  expect(width('电量 100%，充电中')).toBeCloseTo(22.2)
  expect(screen.getByLabelText('电量 100%，充电中').querySelector('.studio-tablet-charge')).toBeTruthy()
  expect(screen.getByRole('img',{name:'无网络'})).toBeTruthy()
  act(()=>event?.({...status,batteryLevel:0,transport:'ethernet'}))
  expect(width('电量 0%')).toBe(0)
  expect(screen.getByRole('img',{name:'有线网络'})).toBeTruthy()
  act(()=>event?.({...status,batteryLevel:null,charging:null,transport:'unknown'}))
  expect(screen.queryByLabelText(/电量/)).toBeNull()
  expect(screen.queryByRole('img',{name:'网络'})).toBeNull()
})
