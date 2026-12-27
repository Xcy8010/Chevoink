import type { Actor } from './player.js'
export function behavior(model: Actor, options: {
  quiet: () => boolean; blocked: () => boolean; canWalk: () => boolean; chat: () => boolean
}): { dispose: () => void; event: (action: string) => void; touch: () => void }
