export function trip(target: HTMLElement, surface: HTMLElement,
  geometry: () => { x: number; min: number; max: number; distance: number },
  commit: () => void, blocked: () => boolean): {
  step: (phase: number, back?: boolean) => void
  pin: () => void
  resume: () => void
  resize: () => void
}
