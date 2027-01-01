import type { IntroState } from './welcome-intro'
export type TourState = IntroState & {
  step: number; name: string; skin: number
}
export function welcome(options: {
  name: string; skin: number; paid: boolean; desktop: boolean; signal: AbortSignal
  progress?: TourState; checkpoint: (state: TourState) => void
}): Promise<{ suspended: true } | { plans: true; progress: TourState } | { name: string; skin: number }>
