import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function bootThemeHead(html) {
  const head = html.match(/<head>[\s\S]*?<\/head>/)?.[0]
  if (!head || !html.includes('id="app-loading"')) throw new Error('Expected a public launcher document')

  function part(pattern, label) {
    const matches = [...head.matchAll(pattern)]
    if (matches.length !== 1) throw new Error(`Expected one ${label} in the public launcher head`)
    return matches[0][0]
  }

  return {
    head,
    meta: part(/<meta name="(?:color-scheme|theme-color)"[^>]*\/>(?:\s+<meta name="theme-color"[^>]*\/>)*/g, 'theme metadata'),
    style: part(/<style>\s*:root\s*\{[^}]*--boot-mark-image:[^}]*\}[\s\S]*?<\/style>/g, 'startup stylesheet'),
    script: part(/<script src="\/(?:boot-theme\.js(?:\?v=[a-f0-9]{16})?|assets\/boot-theme-[a-f0-9]{16}\.js)"><\/script>/g, 'startup theme script'),
  }
}

export function preparePublicLauncherTheme(publicHtml, builtHtml, bootTheme) {
  const current = bootThemeHead(publicHtml)
  const built = bootThemeHead(builtHtml)
  const scriptSha256 = digest(bootTheme)
  const fingerprint = scriptSha256.slice(0, 16)
  if (built.script !== `<script src="/boot-theme.js?v=${fingerprint}"></script>`) {
    throw new Error('Built launcher and startup script fingerprints differ')
  }

  const scriptPath = `assets/boot-theme-${fingerprint}.js`
  const lineEnding = publicHtml.includes('\r\n') ? '\r\n' : '\n'
  const matchLineEndings = text => text.replace(/\r+\n|\n/g, lineEnding)
  const head = current.head
    .replace(current.meta, () => matchLineEndings(built.meta))
    .replace(current.style, () => matchLineEndings(built.style))
    .replace(current.script, `<script src="/${scriptPath}"></script>`)
  const index = publicHtml.replace(current.head, () => head)
  return { index, scriptPath, scriptSha256, oldIndexSha256: digest(publicHtml), newIndexSha256: digest(index) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [publicIndex, buildDir, outDir, ...extra] = process.argv.slice(2)
  if (!publicIndex || !buildDir || !outDir || extra.length) {
    throw new Error('Expected the observed public index, the Web build directory and a new output directory')
  }
  const [publicHtml, builtHtml, bootTheme] = await Promise.all([
    readFile(publicIndex, 'utf8'),
    readFile(path.join(buildDir, 'index.html'), 'utf8'),
    readFile(path.join(buildDir, 'boot-theme.js')),
  ])
  const { index, ...receipt } = preparePublicLauncherTheme(publicHtml, builtHtml, bootTheme)
  await mkdir(outDir)
  await mkdir(path.join(outDir, 'assets'))
  await writeFile(path.join(outDir, receipt.scriptPath), bootTheme)
  await writeFile(path.join(outDir, 'index.html'), index)
  await writeFile(path.join(outDir, 'launcher.json'), `${JSON.stringify(receipt, null, 2)}\n`)
}
