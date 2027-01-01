export function chatFlow(elements: { sheet: HTMLElement; log: HTMLElement; paper: HTMLElement; onLatest?: () => void }): {
  work(next?: string, title?: string): void
  reconnect(value: boolean): void
  end(force?: boolean): void
  interrupt(): void
  following(): boolean
  reset(): void
  dispose(): void
}
