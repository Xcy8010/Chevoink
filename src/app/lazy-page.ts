import { Component, createElement, lazy, useState, type ComponentType, type PropsWithChildren } from 'react'
import { isResourceNetworkFailure, loadWithNetworkRetry } from './resource-load'

type LoadBoundaryProps = PropsWithChildren<{ retry: () => void }>
class LoadBoundary extends Component<LoadBoundaryProps, { failed: boolean; error?: unknown }> {
  state = { failed: false, error: undefined as unknown }
  static getDerivedStateFromError(error: unknown) { return { failed: true, error } }
  render() {
    if (!this.state.failed) return this.props.children
    const recoverable = isResourceNetworkFailure(this.state.error)
    return createElement('div', { className: 'flex flex-wrap items-center justify-center gap-3 p-4 text-sm text-[var(--text-secondary)]', role: 'alert' },
      createElement('span', null, recoverable ? '暂时无法加载，请检查网络连接。' : '页面暂时无法打开。'),
      createElement('button', { type: 'button', className: 'underline', onClick: this.props.retry }, '重试'),
    )
  }
}

/** Preserve the current document, router and sibling UI during transient
 * resource errors. An explicit retry mounts only this failed component. */
export function lazyPage<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P>
export function lazyPage<M, P extends object>(load: () => Promise<M>, pick: (module: M) => ComponentType<P>): ComponentType<P>
export function lazyPage<M, P extends object>(load: () => Promise<M>, pick?: (module: M) => ComponentType<P>) {
  const select = pick ?? ((module: M) => (module as { default: ComponentType<P> }).default)
  const createLazy = () => lazy(() => loadWithNetworkRetry(load).then(module => ({ default: select(module) })))
  // React discards the state of a component that suspends before its first
  // commit. Keep the lazy identity stable outside that suspended render.
  let current = createLazy()
  return function RecoverablePage(props: P) {
    const [View, setView] = useState(() => current)
    const [generation, setGeneration] = useState(0)
    const retry = () => { current = createLazy(); setView(() => current); setGeneration(value => value + 1) }
    return createElement(LoadBoundary, { key: generation, retry }, createElement(View as unknown as ComponentType<P>, props))
  }
}
