import type { Actor } from './player.js'
export function touchPet(el: HTMLElement, actor: Actor, options: {
  chat?: () => void
  busy?: (gesture: unknown) => void
  start?: () => void
  move?: (gesture: { rect: DOMRect }, dx: number, dy: number) => void
  finish?: () => void
}): () => void
