import type { InkProfile } from './contracts/ink-assistant.js'

// Canonical interface names, with the original appearance names retained as
// aliases. A skin changes only the visual look, never the partner's name.
const looks = { ink: ['小墨', '墨滴'], fish: ['大肥鱼', '小鱼'] } as const

export const inkLookNames = (look: InkProfile['look']): readonly string[] => looks[look]
export const inkLookLabel = (look: InkProfile['look']) => looks[look][0]
export const inkLookOptions = (Object.keys(looks) as InkProfile['look'][]).map(look =>
  inkLookLabel(look) + '（' + inkLookNames(look).slice(1).join('、') + '） ' + look).join('、')
