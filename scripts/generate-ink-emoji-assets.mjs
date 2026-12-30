import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = new URL('../', import.meta.url)
const read = file => JSON.parse(readFileSync(new URL(file, root), 'utf8'))
const base = 'src/features/ink-assistant/thread/emoji/'
const map = read(base + 'map.json')
const index = read(base + 'index.json').flat()
const canonical = face => [...face].filter(char => char !== '\ufe0f').map(char => char.codePointAt(0).toString(16).padStart(4, '0')).join('-')
const keys = Object.keys(map).sort()
const missing = Object.fromEntries(index.filter(([face]) => !Object.hasOwn(map, canonical(face)))
  .map(([face, label]) => [canonical(face), label]).sort(([a], [b]) => a.localeCompare(b, 'en')))
const generated = '// Generated from the actual Ink emoji tile map and localized index. Do not edit by hand.\n' +
  'export const inkEmojiAssetKeys: readonly string[] = ' + JSON.stringify(keys) + '\n' +
  'export const inkEmojiMissingLabels: Readonly<Record<string, string>> = ' + JSON.stringify(missing, null, 2) + '\n'
const target = fileURLToPath(new URL('shared/ink-emoji-assets.generated.ts', root))
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== generated) throw Error('Ink emoji catalogue is out of sync')
} else writeFileSync(target, generated, 'utf8')