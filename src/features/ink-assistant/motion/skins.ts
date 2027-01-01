import { inkLookIds, type InkLook } from '../../../../shared/ink-profile-look.js'

// Stable player IDs also appear in unfinished welcome tours saved on this device.
export const skinIds = { ink: 0, qivi: 9, fish: 3, whale: 4, dragonGirl: 5, dragonBoy: 6, catGirl: 7, catBoy: 8 } as const satisfies Record<InkLook, number>
export const lookForSkin = (skin: number) => inkLookIds.find(look => skinIds[look] === skin)
