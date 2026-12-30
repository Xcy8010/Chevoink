import { inkEmojiAssetKeys, inkEmojiMissingLabels } from '../../../shared/ink-emoji-assets.generated.js'

const assets = new Set(inkEmojiAssetKeys)
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' })
const key = (face: string) => [...face].filter(char => char !== '\ufe0f')
  .map(char => char.codePointAt(0)!.toString(16).padStart(4, '0')).join('-')
export const hasInkEmojiAsset = (face: string) => assets.has(key(face))

/** Presentation of model-generated copy only; never transform the user's
 * original Unicode, and never infer what an unknown pictograph means. */
export function safeModelEmojiText(text: string): string {
  return [...graphemes.segment(text)].map(({ segment }) => {
    const id = key(segment)
    if (assets.has(id)) return segment
    const label = inkEmojiMissingLabels[id]
    if (label) return '（' + label + '）'
    const missing = '（表情暂不可显示）'
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(segment)) return missing
    // A stray skin-tone modifier can join the preceding ordinary grapheme.
    // Replace only the emoji code point, not the normal letter or Han text.
    return segment.replace(/\p{Emoji_Presentation}+/gu, missing)
  }).join('')
}