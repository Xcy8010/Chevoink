import { createContext, type RefCallback } from 'react'

// The ready workspace replaces the site navigation in the same paint.
export const StudioRailContext = createContext<RefCallback<HTMLElement> | null>(null)
