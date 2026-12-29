// @vitest-environment jsdom
import { Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { lazyPage } from '@/app/lazy-page'
import { loadWithNetworkRetry } from '@/app/resource-load'

const networkError = () => new TypeError('Failed to fetch dynamically imported module: /assets/route.js')
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.head.querySelectorAll('link[data-retry-test]').forEach(node => node.remove())
})

it('quietly retries the same lazy entry without remounting siblings', async () => {
  vi.useFakeTimers()
  const load = vi.fn().mockRejectedValueOnce(networkError()).mockResolvedValue({default: () => <span>ready</span>})
  const Page = lazyPage(load)
  render(<><span data-testid="sibling">unchanged</span><Suspense fallback={<span>loading</span>}><Page/></Suspense></>)
  const sibling = screen.getByTestId('sibling')
  await act(async()=> { await vi.advanceTimersByTimeAsync(400) })
  expect(screen.getByText('ready')).toBeTruthy()
  expect(load).toHaveBeenCalledTimes(2)
  expect(screen.getByTestId('sibling')).toBe(sibling)
})

it('does not retry ordinary module evaluation errors', async () => {
  const fail = new Error('component initialization bug')
  const load = vi.fn().mockRejectedValue(fail)
  await expect(loadWithNetworkRetry(load)).rejects.toBe(fail)
  expect(load).toHaveBeenCalledTimes(1)
})

it('recreates the failed stylesheet and preserves its attributes before returning the module', async () => {
  vi.useFakeTimers()
  const link = document.createElement('link')
  link.rel='stylesheet';link.href='/assets/test.css';link.crossOrigin='';link.nonce='nonce-test';link.dataset.retryTest=''
  document.head.append(link)
  // Chromium may report a truthy but empty stylesheet for an HTTP503.
  Object.defineProperty(link, 'sheet', { value: { cssRules: [] } })
  const load = vi.fn().mockRejectedValueOnce(new Error('Unable to preload CSS for '+link.href)).mockResolvedValue('ok')
  const pending = loadWithNetworkRetry(load)
  await vi.advanceTimersByTimeAsync(350)
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[data-retry-test]')]
  expect(links).toHaveLength(2)
  expect(load).toHaveBeenCalledTimes(1)
  expect(links[1].nonce).toBe('nonce-test')
  expect(links[1].href).toBe(link.href)
  links[1].dispatchEvent(new Event('load'))
  await expect(pending).resolves.toBe('ok')
  expect(load).toHaveBeenCalledTimes(2)
  expect(link.isConnected).toBe(false)
})

it('limits network retries and offers an explicit component-only retry', async () => {
  vi.useFakeTimers()
  vi.spyOn(console,'error').mockImplementation(()=>{})
  const load = vi.fn().mockRejectedValueOnce(networkError()).mockRejectedValueOnce(networkError()).mockRejectedValueOnce(networkError()).mockResolvedValue({default: () => <span>recovered</span>})
  const Page = lazyPage(load)
  render(<><span data-testid="sibling">unchanged</span><Suspense fallback={<span>loading</span>}><Page/></Suspense></>)
  const sibling=screen.getByTestId('sibling')
  await act(async()=> { await vi.advanceTimersByTimeAsync(1300) })
  expect(load).toHaveBeenCalledTimes(3)
  expect(screen.getByRole('alert')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'重试'}))
  await act(async()=>{})
  expect(screen.getByText('recovered')).toBeTruthy()
  expect(screen.getByTestId('sibling')).toBe(sibling)
})

it('retains failed CSS after exhausted automatic attempts and repairs it before explicit retry', async () => {
  vi.useFakeTimers()
  const link = document.createElement('link')
  link.rel='stylesheet';link.href='/assets/exhausted.css';link.crossOrigin='';link.dataset.retryTest=''
  document.head.append(link)
  const load = vi.fn().mockRejectedValueOnce(new Error('Unable to preload CSS for '+link.href)).mockResolvedValue('ready')
  const pending = loadWithNetworkRetry(load)
  const failed = expect(pending).rejects.toThrow('Unable to preload CSS')
  for (const delay of [350, 950]) {
    await vi.advanceTimersByTimeAsync(delay)
    const links=[...document.querySelectorAll('link[data-retry-test]')]
    expect(links).toHaveLength(2)
    links[1].dispatchEvent(new Event('error'))
  }
  await failed
  expect(load).toHaveBeenCalledTimes(1)
  const explicit = loadWithNetworkRetry(load)
  const links=[...document.querySelectorAll('link[data-retry-test]')]
  expect(links).toHaveLength(2)
  expect(load).toHaveBeenCalledTimes(1)
  links[1].dispatchEvent(new Event('load'))
  await expect(explicit).resolves.toBe('ready')
})

function failingStyle(name: string) {
  const link = document.createElement('link')
  link.rel='stylesheet';link.href='/assets/'+name+'.css';link.crossOrigin='';link.dataset.retryTest=name
  document.head.append(link)
  const ready = new Promise<void>((resolve, reject) => {
    link.addEventListener('load', () => resolve(), { once: true })
    link.addEventListener('error', () => reject(new Error('Unable to preload CSS for '+link.href)), { once: true })
  })
  return { link, ready }
}

function loadingStyles(...names: string[]) {
  const resources = names.map(failingStyle)
  // Vite synchronously adds all of its stylesheet links, waits for the
  // complete dependency set, and throws the first failed CSS URL.
  return Promise.allSettled(resources.map(resource => resource.ready)).then(results => {
    const first = results.find(result => result.status === 'rejected')
    if (first?.status === 'rejected') throw first.reason
    return 'ready'
  })
}

function styleNamed(name: string, index: number) {
  return document.querySelectorAll<HTMLLinkElement>('link[data-retry-test="'+name+'"]')[index]
}

it('isolates concurrent independent stylesheet failures', async () => {
  vi.useFakeTimers()
  const first = vi.fn().mockImplementationOnce(() => loadingStyles('owned-a')).mockResolvedValue('A ready')
  const second = vi.fn().mockImplementationOnce(() => loadingStyles('owned-b')).mockResolvedValue('B ready')
  let firstResult: string | undefined
  const a = loadWithNetworkRetry<string>(first).then(result => { firstResult = result })
  const b = loadWithNetworkRetry<string>(second)
  const failedB = expect(b).rejects.toThrow('Unable to preload CSS')
  styleNamed('owned-a', 0).dispatchEvent(new Event('error'))
  styleNamed('owned-b', 0).dispatchEvent(new Event('error'))
  await vi.advanceTimersByTimeAsync(350)
  expect(styleNamed('owned-a', 1)).toBeTruthy()
  expect(styleNamed('owned-b', 1)).toBeTruthy()
  styleNamed('owned-a', 1).dispatchEvent(new Event('load'))
  styleNamed('owned-b', 1).dispatchEvent(new Event('error'))
  await vi.advanceTimersByTimeAsync(0)
  // A must complete independently, without waiting for B to recover.
  expect(firstResult).toBe('A ready')
  expect(first).toHaveBeenCalledTimes(2)
  await a
  await vi.advanceTimersByTimeAsync(950)
  expect(styleNamed('owned-b', 1)).toBeTruthy()
  styleNamed('owned-b', 1).dispatchEvent(new Event('error'))
  await failedB
  expect(second).toHaveBeenCalledTimes(1)
})

it('repairs every failed CSS dependency of one lazy import before rendering', async () => {
  vi.useFakeTimers()
  const load = vi.fn().mockImplementationOnce(() => loadingStyles('same-a', 'same-b')).mockResolvedValue('ready')
  const pending = loadWithNetworkRetry(load)
  styleNamed('same-a', 0).dispatchEvent(new Event('error'))
  styleNamed('same-b', 0).dispatchEvent(new Event('error'))
  await vi.advanceTimersByTimeAsync(350)
  expect(styleNamed('same-a', 1)).toBeTruthy()
  expect(styleNamed('same-b', 1)).toBeTruthy()
  styleNamed('same-a', 1).dispatchEvent(new Event('load'))
  await vi.advanceTimersByTimeAsync(0)
  expect(load).toHaveBeenCalledTimes(1)
  styleNamed('same-b', 1).dispatchEvent(new Event('load'))
  await expect(pending).resolves.toBe('ready')
  expect(load).toHaveBeenCalledTimes(2)
})

it('shares recovery for matching prefetch and lazy-render loaders', async () => {
  vi.useFakeTimers()
  const load = vi.fn().mockImplementationOnce(() => loadingStyles('same-loader')).mockResolvedValue('ready')
  const first = loadWithNetworkRetry(load)
  const second = loadWithNetworkRetry(load)
  expect(first).toBe(second)
  expect(load).toHaveBeenCalledTimes(1)
  styleNamed('same-loader', 0).dispatchEvent(new Event('error'))
  await vi.advanceTimersByTimeAsync(350)
  styleNamed('same-loader', 1).dispatchEvent(new Event('load'))
  await expect(Promise.all([first, second])).resolves.toEqual(['ready', 'ready'])
  expect(load).toHaveBeenCalledTimes(2)
})
