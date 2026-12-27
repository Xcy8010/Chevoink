export function rail(sheet: HTMLElement, drawer: HTMLElement, log: HTMLElement, options: {
  read(key: string, fallback: number): number
  store(key: string, value: number): void
  open(): boolean
  place(): void
  reduced(): boolean
}): { layout(): void; cancel(): void; animate(on: boolean, apply: () => void): void }
