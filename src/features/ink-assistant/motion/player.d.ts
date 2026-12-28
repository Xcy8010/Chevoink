export type Actor = {
  action: string
  base: (pose: string) => void
  act: (pose: string) => void
  calm: (value: boolean) => void
  pause: (paused: boolean) => void
  resume: () => void
  perform: () => void
  dispose: () => void
  select: (skin: number) => void
}
export function player(host: HTMLElement, changed?: (pose: string) => void, travel?: (phase: number, back?: boolean) => void, skin?: number): Actor
export function clipURL(id: number, name: string): string
export const still: string
