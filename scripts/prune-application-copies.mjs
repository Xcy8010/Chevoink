import * as fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { userInfo } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'

const productionRoot = '/opt/chevoink/app'
const previous = /^previous-([a-f0-9]{40})-for-([a-f0-9]{40})$/
const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const digest = value => createHash('sha256').update(value).digest('hex')
const metadata = ['.chevoink-release.json', '.release-health.json', '.release-migration-before.json', '.release-migration-after.json']
const terminal = new Set(['deleted', 'absent_reconciled'])
function fail(code) { throw Object.assign(new Error(code), { code }) }
function code(error) { return /^[A-Z][A-Z0-9_]+$/.test(error?.code ?? '') ? error.code : 'COPY_STATE_UNVERIFIED' }
function stat(filename) { try { return fs.lstatSync(filename, { bigint: true }) } catch (error) { if (error.code === 'ENOENT') return null; throw error } }
const identity = value => ({ dev: String(value.dev), ino: String(value.ino) })
const sameIdentity = (value, expected) => value && String(value.dev) === expected.dev && String(value.ino) === expected.ino
const within = (parent, value) => value === parent || value.startsWith(parent + path.sep)
export function independentFile(value, platform = process.platform) {
  if (!value.isFile()) return
  if (value.nlink !== 1n) fail('COPY_SHARED_FILE')
  if (platform === 'linux' && (typeof value.blocks !== 'bigint' || value.blocks * 512n < value.size)) fail('COPY_SPARSE_OR_UNVERIFIED')
}
function owned(filename, context, kind) {
  const value = stat(filename)
  if (!value || value.isSymbolicLink() || !value[kind]() || value.uid !== BigInt(context.uid) || String(value.dev) !== context.dev
    || process.platform === 'linux' && (value.mode & 0o022n)) fail('COPY_OWNER_OR_PATH_CHANGED')
  if (fs.realpathSync(filename) !== filename) fail('COPY_PATH_ALIAS')
  independentFile(value)
  return value
}
function bounded(filename) {
  const value = stat(filename)
  if (!value?.isFile() || value.size > 2097152n) fail('COPY_EVIDENCE_INVALID')
  return fs.readFileSync(filename)
}
function marker(directory, context) {
  const file = path.join(directory, '.chevoink-release.json');owned(file, context, 'isFile')
  const bytes = bounded(file), value = JSON.parse(bytes.toString('utf8'))
  if (!/^[a-f0-9]{40}$/.test(value.revision) || !/^[a-f0-9]{64}$/.test(value.archiveSha256)
    || Object.keys(value).sort().join(',') !== 'archiveSha256,revision') fail('COPY_MARKER_INVALID')
  return { revision: value.revision, sha256: digest(bytes) }
}
function completed(root, revision, context) {
  const file = path.join(root, `.release-${revision}.jsonl`);owned(file, context, 'isFile')
  const bytes = bounded(file), rows = bytes.toString('utf8').trim().split('\n').map(line => JSON.parse(line))
  if (!rows.length || rows.at(-1).phase !== 'completed' || !rows.some(row => row.phase === 'switched') || !rows.some(row => row.phase === 'healthy')
    || rows.some(row => row.revision !== revision || typeof row.phase !== 'string' || !Number.isFinite(Date.parse(row.at)))) fail('COPY_DEPLOYMENT_INCOMPLETE')
  return digest(bytes)
}
export function parseMountinfo(text) {
  const rows = text.trim().split('\n').filter(Boolean)
  if (!rows.length) fail('COPY_MOUNTS_UNAVAILABLE')
  return rows.map(row => {
    const fields = row.split(' '), separator = fields.indexOf('-')
    const mount = fields[4]?.replace(/\\([0-7]{3})/g, (_match, octal) => String.fromCharCode(parseInt(octal, 8)))
    if (separator < 6 || !path.isAbsolute(mount ?? '')) fail('COPY_MOUNTS_UNAVAILABLE')
    return path.resolve(mount)
  })
}
function noMount(directory, mounts) { if (mounts.some(mount => within(directory, mount))) fail('COPY_NESTED_MOUNT') }
// Additional tracked roots from the release archive. Unlisted roots are never
// authorized by a runtime-only proof. The shared configuration is link-only.
const archiveRoots = ['.agents', '.env.example', '.gitattributes', '.github', '.gitignore', '.vscode',
  'AGENTS.md', 'appeal', 'deploy', 'desktop', 'docs', 'eslint.config.js', 'index.html', 'LICENSE',
  'nodemon.json', 'plan', 'postcss.config.js', 'public', 'README.en.md', 'README.md', 'scripts',
  'src', 'start-local-server.bat', 'tailwind.config.js', 'tests', 'vendor', 'vite.config.ts',
  'vitest.config.ts', 'workers']
const directoryIdentity = value => ({ ...identity(value), uid: Number(value.uid), gid: Number(value.gid), mode: Number(value.mode) })
const bracesLink = 'node_modules/braces', bracesTarget = '../vendor/braces'
// The local derivative has no npm tarball integrity. Pin its LF archive
// manifest independently so rewriting both a source and its hash cannot pass.
const bracesIntegrity = '4f76d9a498ab498fca91fc35e5b4d423f1c5ed86600c05792960516f3069af27'
function verifyBraces(directory, entries, pkg, lock) {
  const local = 'vendor/braces', link = lock[bracesLink], vendor = lock[local]
  const root = lock[''], spec = 'file:' + local, version = '3.0.3-chevoink.1'
  const rows = new Map(entries.filter(([name]) => name === bracesLink || name === local || name.startsWith(local + '/')))
  if (!rows.size && !link && !vendor && !pkg.devDependencies?.braces && !pkg.overrides?.braces && !root?.devDependencies?.braces) return
  if (pkg.devDependencies?.braces !== spec || root?.devDependencies?.braces !== spec || pkg.overrides?.braces !== '$braces'
    || pkg.dependencies.braces || root.dependencies?.braces || link?.resolved !== local || link.link !== true || Object.keys(link).length !== 2
    || vendor?.version !== version || vendor.dev !== true || vendor.license !== 'MIT' || vendor.link || vendor.resolved
    || Object.entries(lock).some(([key, item]) => key !== bracesLink && (item.link || key.endsWith('/node_modules/braces')))
    || entries.some(([name]) => name.endsWith('/node_modules/braces'))
    || rows.get(bracesLink) !== 'link' || rows.get(local) !== 'dir') fail('COPY_VENDOR_UNVERIFIED')
  const contents = new Map(entries.filter(([name]) => name.startsWith(local + '/')).map(row => [row[0].slice(local.length + 1), row]))
  const integrity = contents.get('INTEGRITY.json')
  if (integrity?.[1] !== 'file' || integrity[4] !== bracesIntegrity) fail('COPY_VENDOR_UNVERIFIED')
  const read = name => JSON.parse(bounded(path.join(directory, local, name)))
  const manifest = read('INTEGRITY.json')
  if (manifest.algorithm !== 'sha256' || contents.get('lib')?.[1] !== 'dir' || contents.size !== Object.keys(manifest.files).length + 2
    || Object.entries(manifest.files).some(([name, hash]) => contents.get(name)?.[4] !== hash)) fail('COPY_VENDOR_UNVERIFIED')
  const actual = read('package.json')
  if (actual.name !== 'braces' || actual.version !== version || actual.private !== true
    || JSON.stringify(actual.dependencies) !== JSON.stringify(vendor.dependencies)
    || JSON.stringify(actual.engines) !== JSON.stringify(vendor.engines)) fail('COPY_VENDOR_UNVERIFIED')
}
const runtimeRoots = ['.node-version', 'package.json', 'package-lock.json', 'tsconfig.json', 'ecosystem.config.cjs']
function collectRuntime(directory, context, version, dependenciesOnly = false) {
  owned(directory, context, 'isDirectory')
  const entries = [], files = new Set(), linkedDependencies = new Map()
  function visit(relative) {
    if (entries.length >= cacheEntryLimit) fail('COPY_RUNTIME_LIMIT')
    const file = path.join(directory, relative), value = stat(file)
    if (!value || value.uid !== BigInt(context.uid) || String(value.dev) !== context.dev) fail('COPY_RUNTIME_UNVERIFIED')
    if (value.isSymbolicLink()) {
      const target = fs.readlinkSync(file)
      const modules = path.join(directory, 'node_modules'), lexical = path.resolve(path.dirname(file), target)
      if (version >= 3 && relative === bracesLink) {
        if (target !== bracesTarget || lexical !== path.join(directory, 'vendor', 'braces') || value.nlink !== 1n) fail('COPY_RUNTIME_LINK_UNVERIFIED')
        owned(path.join(directory, 'vendor'), context, 'isDirectory')
        owned(lexical, context, 'isDirectory')
        if (fs.realpathSync(file) !== lexical) fail('COPY_RUNTIME_LINK_UNVERIFIED')
      } else if (!relative.startsWith('node_modules/') || path.isAbsolute(target) || !within(modules, lexical)
        || !within(modules, fs.realpathSync(file)) || version >= 3 && (value.nlink !== 1n
          || path.relative(path.dirname(file), lexical) !== target || fs.realpathSync(file) !== lexical)) fail('COPY_RUNTIME_LINK_UNVERIFIED')
      entries.push(version >= 3 ? [relative, 'link', target, directoryIdentity(value)] : [relative, 'link', target])
      return
    }
    if (process.platform === 'linux' && (value.mode & 0o022n)) fail('COPY_RUNTIME_WRITABLE')
    if (value.isDirectory()) {
      entries.push(version >= 3 ? [relative, 'dir', Number(value.mode), directoryIdentity(value)] : [relative, 'dir', Number(value.mode)])
      for (const name of fs.readdirSync(file).sort()) {
        if (version < 3 && relative === 'node_modules' && ['.cache', '.vite', '.vite-temp'].includes(name)) continue
        if ((/^\.env(?:\.|$)/i.test(name) && relative + '/' + name !== 'tests/.env.test.example')
          || /\.(?:pem|key|pfx|p12|log)$/i.test(name)) fail('COPY_RUNTIME_PRIVATE_FILE')
        visit(relative + '/' + name)
      }
    } else {
      if (!value.isFile()) fail('COPY_RUNTIME_UNVERIFIED')
      // esbuild's Linux installer hard-links its executable inside the same
      // node_modules. A rollback is independent only when every link is local.
      let group
      if (value.nlink > 1n && relative.startsWith('node_modules/')) {
        const key = String(value.ino)
        group = linkedDependencies.get(key) ?? { first: relative, expected: value.nlink, count: 0n }
        if (group.expected !== value.nlink) fail('COPY_SHARED_FILE')
        group.count++
        linkedDependencies.set(key, group)
      } else independentFile(value)
      if (value.size) files.add(relative)
      const row = [relative, 'file', Number(value.mode), String(value.size), fileDigest(file, value, group), group?.first]
      // Bind a replacement even when it has byte-identical contents. A rename
      // of the whole stage preserves these identities and file modification times.
      if (version >= 2) row.push({ ...identity(value), uid: Number(value.uid), gid: Number(value.gid), mtimeNs: String(value.mtimeNs) })
      entries.push(row)
    }
  }
  if (dependenciesOnly) {
    for (const relative of ['package.json', 'package-lock.json', 'node_modules', 'vendor']) visit(relative)
  } else {
    for (const relative of [...runtimeRoots, 'api', 'shared', 'prisma', 'dist', 'node_modules']) visit(relative)
    if (version >= 3) for (const name of archiveRoots) if (stat(path.join(directory, name))) visit(name)
  }
  for (const group of linkedDependencies.values()) if (group.count !== group.expected) fail('COPY_SHARED_FILE')
  const pkg = JSON.parse(bounded(path.join(directory, 'package.json')))
  const lock = JSON.parse(bounded(path.join(directory, 'package-lock.json'))).packages
  if (!lock || !pkg.dependencies?.express || !pkg.dependencies['@prisma/client']) fail('COPY_RUNTIME_DEPENDENCIES')
  if (version >= 3) verifyBraces(directory, entries, pkg, lock)
  for (const dependency of [...Object.keys(pkg.dependencies), 'tsx']) {
    const key = 'node_modules/' + dependency
    if (!files.has(key + '/package.json') || !lock[key]?.version
      || JSON.parse(bounded(path.join(directory, key, 'package.json'))).version !== lock[key].version) fail('COPY_RUNTIME_DEPENDENCIES')
  }
  return { entries, files }
}
// Read-only CI check after npm ci and prisma generate. Does not open .env,
// assume a built client, or create any deployment or retirement evidence.
export function inspectInstalledDependencies(directory) {
  return collectRuntime(directory, { dev: String(stat(directory).dev), uid: process.getuid() }, 3, true).entries
}
function runtimeInventory(directory, context, version = 3) {
  const config = path.join(path.dirname(path.dirname(directory)), 'shared', 'app.env')
  const link = path.join(directory, '.env')
  if ((context.readConfigLink ?? fs.readlinkSync)(link) !== config || !stat(config)?.isFile()
    || !stat(config).size || fs.realpathSync(config) !== config) fail('COPY_CONFIG_UNVERIFIED')
  fs.accessSync(config, fs.constants.R_OK)
  const { entries, files } = collectRuntime(directory, context, version)
  if (version >= 3) {
    const configLink = stat(link)
    if (configLink) {
      if (!configLink.isSymbolicLink()) fail('COPY_CONFIG_UNVERIFIED')
      entries.push(['.env', 'link', config, directoryIdentity(configLink)])
    }
  }
  const required = [...runtimeRoots, 'api/server.ts', 'api/app.ts', 'prisma/schema.prisma', 'node_modules/tsx/dist/loader.mjs',
    'node_modules/@prisma/client/default.js', 'node_modules/.prisma/client/index.js', 'dist/index.html']
  if (required.some(name => !files.has(name)) || ![...files].some(name => /^node_modules\/\.prisma\/client\/libquery_engine-[^/]+\.so\.node$/.test(name))
    || ![...files].some(name => /^dist\/assets\/.+\.js$/.test(name))) fail('COPY_ROLLBACK_INCOMPLETE')
  const raw = Buffer.from(JSON.stringify({ version, marker: marker(directory, context), entries,
    ...(version >= 3 ? { root: directoryIdentity(stat(directory)) } : {}) }))
  if (raw.length > cacheManifestLimit) fail('COPY_RUNTIME_LIMIT')
  return raw
}

// Prisma's Linux engine installer explicitly adds group-write to these four
// generated Debian/OpenSSL 3 binaries, even under the stage's umask 077.
// Normalize only the fresh, owned candidate before sealing its full proof.
// Do not grant new permissions, touch an active/retired copy or follow links.
function normalizePrismaEngineModes(directory, context) {
  if (process.platform !== 'linux') return
  const engines = [
    'node_modules/prisma/libquery_engine-debian-openssl-3.0.x.so.node',
    'node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x',
    'node_modules/@prisma/engines/libquery_engine-debian-openssl-3.0.x.so.node',
    'node_modules/.prisma/client/libquery_engine-debian-openssl-3.0.x.so.node',
  ]
  for (const relative of engines) {
    const file = path.join(directory, relative), value = stat(file)
    if (!value || !(value.mode & 0o022n)) continue
    for (let parent = path.dirname(file); parent !== directory; parent = path.dirname(parent)) owned(parent, context, 'isDirectory')
    if (!value.isFile() || value.isSymbolicLink() || value.uid !== BigInt(context.uid) || String(value.dev) !== context.dev
      || value.nlink !== 1n || fs.realpathSync(file) !== file) fail('COPY_RUNTIME_UNVERIFIED')
    independentFile(value)
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
    try {
      const opened = fs.fstatSync(fd, { bigint: true })
      if (!sameIdentity(opened, identity(value)) || opened.uid !== value.uid || opened.mode !== value.mode || opened.nlink !== 1n) fail('COPY_RUNTIME_UNVERIFIED')
      fs.fchmodSync(fd, Number(opened.mode & 0o7755n))
    } finally { fs.closeSync(fd) }
  }
}

// Called under the release lock after npm ci / generate / build, before any
// migration or restart. A legacy deployment cannot be certified retroactively.
export function recordRuntimeProof(options, revision) {
  if (!/^[a-f0-9]{40}$/.test(revision)) fail('COPY_RUNTIME_REVISION')
  const { root, context, mounts } = environment(options)
  const directory = path.join(root, 'release-' + revision), journal = path.join(root, '.release-' + revision + '.jsonl')
  owned(directory, context, 'isDirectory');noMount(directory, mounts)
  owned(journal, context, 'isFile')
  const rows = bounded(journal).toString('utf8').trim().split('\n').map(line => JSON.parse(line))
  if (marker(directory, context).revision !== revision || rows.length !== 1
    || rows[0].revision !== revision || rows[0].phase !== 'preparing') fail('COPY_RUNTIME_STAGE')
  normalizePrismaEngineModes(directory, context)
  const bytes = gzipSync(runtimeInventory(directory, context))
  if (bytes.length > cacheManifestLimit) fail('COPY_RUNTIME_LIMIT')
  writeDurable(root, '.release-' + revision + '.runtime.json.gz', bytes)
  return digest(bytes)
}
function releaseInventory(root, context, revision) {
  const journal = completed(root, revision, context)
  const rows = bounded(path.join(root, '.release-' + revision + '.jsonl')).toString('utf8').trim().split('\n').map(line => JSON.parse(line))
  const phases = rows.map(row => row.phase)
  const expected = ['preparing', 'prepared', ...(phases.includes('migrating') ? ['migrating', 'migrated'] : []), 'stopping', 'stopped', 'switched', 'healthy', 'completed']
  if (JSON.stringify(phases) !== JSON.stringify(expected) || !/^[a-f0-9]{64}$/.test(rows[1]?.runtimeSha256)) fail('COPY_RUNTIME_PROOF_MISSING')
  const file = path.join(root, '.release-' + revision + '.runtime.json.gz'), value = owned(file, context, 'isFile')
  if (value.size > BigInt(cacheManifestLimit)) fail('COPY_RUNTIME_LIMIT')
  const bytes = fs.readFileSync(file)
  if (digest(bytes) !== rows[1].runtimeSha256) fail('COPY_KEEPERS_CHANGED')
  const raw = gunzipSync(bytes, { maxOutputLength: cacheManifestLimit }), inventory = JSON.parse(raw)
  if (![1, 2, 3].includes(inventory.version) || inventory.marker?.revision !== revision || !Array.isArray(inventory.entries)
    || inventory.entries.length > cacheEntryLimit) fail('COPY_RUNTIME_UNVERIFIED')
  return { raw, inventory, journal, runtimeSha256: rows[1].runtimeSha256, migrated: phases.includes('migrated') }
}
function rollbackProof(directory, context, revision) {
  const root = path.dirname(directory), health = path.join(directory, '.release-health.json')
  owned(health, context, 'isFile')
  const data = JSON.parse(bounded(health))
  if (data.success !== true || data.data?.appEnv !== 'production') fail('COPY_ROLLBACK_UNHEALTHY')
  const { raw, inventory, journal, runtimeSha256 } = releaseInventory(root, context, revision)
  if (!raw.equals(runtimeInventory(directory, context, inventory.version))) fail('COPY_KEEPERS_CHANGED')
  return digest(JSON.stringify([journal, runtimeSha256, digest(bounded(health))]))
}
function keeperState(root, context, mounts) {
  const currentPath = path.join(root, 'current');owned(currentPath, context, 'isDirectory');noMount(currentPath, mounts)
  const current = marker(currentPath, context), currentJournal = completed(root, current.revision, context)
  const names = fs.readdirSync(root).filter(name => previous.exec(name)?.[2] === current.revision)
  if (names.length !== 1) fail('COPY_BASELINE_AMBIGUOUS')
  const baselinePath = path.join(root, names[0]);owned(baselinePath, context, 'isDirectory');noMount(baselinePath, mounts)
  const baseline = marker(baselinePath, context)
  if (baseline.revision !== previous.exec(names[0])[1] || baseline.revision === current.revision) fail('COPY_BASELINE_INVALID')
  const rollbackSha256 = rollbackProof(baselinePath, context, baseline.revision)
  return { current: { name: 'current', ...current, ...identity(stat(currentPath)) }, baseline: { name: names[0], ...baseline, ...identity(stat(baselinePath)) }, currentJournal, rollbackSha256 }
}
function sameKeepers(actual, recorded) {
  // Legacy receipts did not store a rollback digest. Still run today's full
  // rollback checks and compare every field recorded by the older writer.
  const comparable = recorded?.rollbackSha256 ? actual : { current: actual.current, baseline: actual.baseline, currentJournal: actual.currentJournal }
  return JSON.stringify(comparable) === JSON.stringify(recorded)
}
// A keeper's proof never authorizes its predecessor. New jobs bind their
// own original deployment evidence in both the receipt and deletion manifest.
function candidateProof(candidate, context, discover = false, reviewOnly = false) {
  const { root } = context
  if (!candidate?.releaseProof && !discover) return
  if (!stat(path.join(root, '.release-' + candidate.revision + '.runtime.json.gz'))) fail('COPY_RUNTIME_PROOF_MISSING')
  const { inventory, journal, runtimeSha256, migrated } = releaseInventory(root, context, candidate.revision)
  if (inventory.version < 2 || inventory.marker.sha256 !== candidate.markerSha256) fail('COPY_RUNTIME_UNVERIFIED')
  if (!candidate.cache && inventory.version < 3 && !reviewOnly) fail('COPY_FULL_PROOF_REQUIRED')
  if (inventory.version >= 3 && (inventory.root?.dev !== candidate.dev || inventory.root?.ino !== candidate.ino
    || inventory.root.uid !== context.uid)) fail('COPY_IDENTITY_CHANGED')
  const proof = digest(JSON.stringify([journal, runtimeSha256, candidate.markerSha256]))
  if (discover) candidate.releaseProof = proof
  else if (candidate.releaseProof !== proof) fail('COPY_RUNTIME_PROOF_CHANGED')
  const entries = new Map(), groups = new Map()
  for (const row of inventory.entries) {
    const [relative, type, , , , group, attributes] = row
    if (typeof relative !== 'string' || relative.includes('\\') || relative.split('/').some(part => !part || part === '.' || part === '..')
      || entries.has(relative) || !['dir', 'link', 'file'].includes(type)) fail('COPY_RUNTIME_UNVERIFIED')
    if (candidate.cache && relative !== 'node_modules' && !relative.startsWith('node_modules/')) continue
    // Moving only the cache would break this release-local relative link
    // and make a retained quarantine impossible to inspect. Keep it together.
    if (candidate.cache && relative === bracesLink && type === 'link' && row[2] === bracesTarget) fail('CACHE_REQUIRES_WHOLE_RELEASE')
    entries.set(relative, row)
    if (group != null) {
      if (type !== 'file' || !relative.startsWith('node_modules/') || !group.startsWith('node_modules/') || !attributes) fail('COPY_SHARED_FILE')
      const original = groups.get(group) ?? { ino: attributes.ino, total: 0n, seen: 0n }
      if (original.ino !== attributes.ino) fail('COPY_SHARED_FILE')
      original.total++
      groups.set(group, original)
    }
  }
  for (const [name, group] of groups) if (group.total < 2n || entries.get(name)?.[5] !== name) fail('COPY_SHARED_FILE')
  return { entries, groups, prefix: candidate.cache ? 'node_modules/' : '', root: inventory.root, version: inventory.version, evidence: candidate.evidence, migrated }
}
function protectedName(name, value) {
  return ['uploads', 'native', 'logs', 'log', 'PGDATA', '.codex', '.aws', '.git'].includes(name)
      || /(^|[-_.])(logs?|pgdata|uploads|backups?|evidence|investigations?|local-diagnostics)($|[-_.])/i.test(name) && value?.isDirectory()
      || /(^|[-_.])(backups?|pg_wal|wal|pgdata|pgdump|basebackup|pg_basebackup|walarchive)($|[-_.])/i.test(name)
      || /^[a-f0-9]{24}(?:\.|$)|^[a-f0-9]{8}\.history(?:\.|$)/i.test(name)
      || /\.(?:log(?:\.\d+)?|bak|dump|backup|sqlite3?|db|wal|key|pem|p12|pfx|sql|tar)(?:\.(?:gz|bz2|xz|zst|lz4|zip|enc))*$|\.(?:tgz|tbz2|txz)$/i.test(name)
      || /^\.env\./i.test(name) && !name.endsWith('.example') || name === '.env' && !value?.isSymbolicLink()
}
function recognizedSource(relative) {
  return /^prisma\/migrations\/\d{8,14}_[a-z0-9_]+\/(?:migration|rollback)\.sql$/.test(relative)
    || /^node_modules\/lucide-react\/dist\/esm\/icons\/database-backup\.js(?:\.map)?$/.test(relative)
}
function treeSafe(directory, context, mounts, observe, proof, allowMissing = false) {
  noMount(directory, mounts)
  const base = owned(directory, context, 'isDirectory')
  if (proof?.prefix) {
    const row = proof.entries.get('node_modules')
    if (row?.[1] !== 'dir' || row[2] !== Number(base.mode)) fail('COPY_RUNTIME_UNVERIFIED')
    if (proof.version >= 3 && JSON.stringify(row[3]) !== JSON.stringify(directoryIdentity(base))) fail('CACHE_IDENTITY_CHANGED')
    proof.entries.delete('node_modules')
  } else if (proof?.version >= 3 && JSON.stringify(proof.root) !== JSON.stringify(directoryIdentity(base))) {
    fail('COPY_IDENTITY_CHANGED')
  }
  function walk(parent) {
    for (const name of fs.readdirSync(parent)) {
      const file = path.join(parent, name), value = stat(file)
      if (!value) fail('COPY_TREE_CHANGED')
      if (value.uid !== BigInt(context.uid) || String(value.dev) !== context.dev) fail('COPY_OWNER_OR_PATH_CHANGED')
      const relative = (proof?.prefix ?? '') + path.relative(directory, file).split(path.sep).join('/')
      const row = proof?.entries.get(relative)
      if (protectedName(name, value) && !(value.isFile() && row?.[1] === 'file' && recognizedSource(relative))) fail('COPY_PROTECTED_DATA')
      // Only bounded release receipts may be added after preparation. They
      // are copied byte-for-byte to the external evidence store before removal.
      if (proof && !row && !(metadata.includes(relative) && value.isFile())) {
        independentFile(value)
        fail('COPY_RUNTIME_UNKNOWN_ENTRY')
      }
      if (proof && !row && proof.evidence) {
        const registered = proof.evidence.find(item => item.name === relative)
        if (!registered || registered.sha256 !== digest(bounded(file))) fail('COPY_EVIDENCE_CHANGED')
      }
      if (proof?.version >= 3 && row && !value.isFile()
        && JSON.stringify(row[3]) !== JSON.stringify(directoryIdentity(value))) fail('COPY_RUNTIME_FILE_CHANGED')
      if (name === '.env' && path.resolve(parent, fs.readlinkSync(file)) !== path.join(path.dirname(context.root), 'shared', 'app.env')) fail('COPY_ENV_LINK_UNVERIFIED')
      if (row) proof.entries.delete(relative)
      if (value.isSymbolicLink()) {
        if (row && (row[1] !== 'link' || row[2] !== fs.readlinkSync(file))) fail('COPY_RUNTIME_UNVERIFIED')
        observe?.(file, value);continue // unlink only, never traverse
      }
      if (value.isDirectory()) {
        if (row && (row[1] !== 'dir' || row[2] !== Number(value.mode))) fail('COPY_RUNTIME_UNVERIFIED')
        owned(file, context, 'isDirectory')
        observe?.(file, value);walk(file);continue
      }
      if (!value.isFile()) fail('COPY_SPECIAL_FILE')
      let hash, group
      if (row) {
        const original = row[6]
        if (row[1] !== 'file' || row[2] !== Number(value.mode) || row[3] !== String(value.size)
          || !original || !sameIdentity(value, original) || original.uid !== Number(value.uid) || original.gid !== Number(value.gid)
          || original.mtimeNs !== String(value.mtimeNs)) fail('COPY_RUNTIME_FILE_CHANGED')
        if (row[5] != null) {
          group = proof.groups.get(row[5])
          group.expected ??= value.nlink
          if (group.expected !== value.nlink || value.nlink > group.total) fail('COPY_SHARED_FILE')
          group.seen++
        }
        hash = fileDigest(file, value, group)
        if (hash !== row[4]) fail('COPY_RUNTIME_FILE_CHANGED')
      }
      if (!group) independentFile(value)
      observe?.(file, value, hash)
    }
  }
  walk(directory)
  if (proof) {
    if (!allowMissing && proof.entries.size) fail('COPY_RUNTIME_ENTRY_MISSING')
    // During recovery a directory entry can be gone, but each surviving link
    // must still be accounted for by the original group in this exact tree.
    for (const group of proof.groups.values()) if (group.seen !== (group.expected ?? 0n)
      || !allowMissing && group.seen !== group.total) fail('COPY_SHARED_FILE')
  }
}
function references(value, target) {
  const normalized = target.replaceAll('\\', '/')
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(escaped + '(?:$|[/\\s"\'?#])').test(value.replaceAll('\\', '/'))
}
function processUse(processes, targets, root) {
  const rootLinks = fs.readdirSync(root).filter(name => stat(path.join(root, name))?.isSymbolicLink()).map(name => path.join(root, name))
  return processes.filter(item => {
    // Direct Node entries and recognized path options resolve relative to cwd.
    // No shell expansion or evaluation is needed to retain these source copies.
    const nodePaths = item.node ? item.args.slice(1).flatMap(argument => {
      const option = /^(?:--(?:require|import|loader|experimental-loader)=|-r)(.+)$/.exec(argument)
      const value = option?.[1] ?? (argument.startsWith('-') ? null : argument)
      return value ? [path.resolve(item.cwd, value)] : []
    }) : []
    const values = [item.cwd, ...item.args, ...nodePaths, ...(item.paths ?? [])]
    if (values.some(value => rootLinks.some(link => references(value, link)))) fail('COPY_PROCESS_ROOT_LINK_UNVERIFIED')
    return values.some(value => targets.some(target => references(value, target)))
  }).map(item => item.pid)
}
function dependencyReferences({ root, context, processes, mounts }) {
  const result = []
  const rootLinks = fs.readdirSync(root).filter(name => stat(path.join(root, name))?.isSymbolicLink()).map(name => path.join(root, name))
  function links(directory, source) {
    const value = stat(directory);if (!value) return
    if (value.isSymbolicLink()) {
      const lexical = path.resolve(path.dirname(directory), fs.readlinkSync(directory))
      // Migrated-original root links are opaque and never followed. A link
      // through one cannot prove which ordinary copy is still referenced.
      if (rootLinks.some(link => within(link, lexical))) fail('COPY_DEPENDENCY_ROOT_LINK_UNVERIFIED')
      result.push({ source, target: fs.realpathSync(directory) });return
    }
    if (!value.isDirectory() || value.uid !== BigInt(context.uid) || String(value.dev) !== context.dev) fail('COPY_DEPENDENCIES_UNVERIFIED')
    for (const name of fs.readdirSync(directory)) {
      const full = path.join(directory, name), child = stat(full)
      if (!child) fail('COPY_DEPENDENCIES_UNVERIFIED')
      if (child.isDirectory() || child.isSymbolicLink()) links(full, source)
    }
  }
  for (const name of fs.readdirSync(root)) {
    if (name.startsWith('.') || !stat(path.join(root, name))?.isDirectory() || stat(path.join(root, name)).isSymbolicLink()) continue
    if (mounts.some(mount => within(path.join(root, name), mount))) {
      // Do not descend into a mounted tree even while looking for incoming
      // links. No candidate is safe while these references are unknown.
      result.push({ blocked: 'COPY_NESTED_MOUNT' })
      continue
    }
    links(path.join(root, name, 'node_modules'), name)
    if (name === 'current' || previous.test(name)) {
      for (const subdir of ['api', 'shared', 'prisma', 'scripts', 'dist']) links(path.join(root, name, subdir), name)
    }
  }
  // A reviewed and retained quarantine can still refer to another release.
  const store = path.join(root, '.retired-copies')
  if (stat(store)) {
    owned(store, context, 'isDirectory');noMount(store, mounts)
    for (const name of fs.readdirSync(store)) if (uuid.test(name) && stat(path.join(store, name + '.retained.json'))) {
      const directory = path.join(store, name)
      owned(directory, context, 'isDirectory')
      links(directory, name)
    }
  }
  // A Node process outside the application root can still load a linked
  // dependency from an old copy. Inspect its working dependency tree as well.
  for (const item of processes.filter(item => item.node)) {
    if (!path.isAbsolute(item.cwd)) fail('COPY_NODE_PROCESS_UNREADABLE')
    if (!within(root, item.cwd)) {
      const external = path.join(item.cwd, 'node_modules')
      noMount(external, mounts);links(external, `pid:${item.pid}`)
    }
  }
  return result
}
function checkReferences(dependencies, name, targets) {
  for (const link of dependencies) {
    if (link.blocked) fail(link.blocked)
    if (link.source !== name && targets.some(target => within(target, link.target))) fail('COPY_DEPENDENCY_REFERENCE')
  }
}
// Only the separately installed, administrator-owned reader runs privileged.
// No script content, paths or command lines are supplied by the application.
function verifyProtectedServices(rows) {
  const result = spawnSync('/usr/bin/sudo', ['-n', '--', '/usr/bin/python3', '-I', '-S',
    '/usr/local/libexec/chevoink-check-copy-references.py'], {
    input: rows.join('\n'), encoding: 'utf8', timeout: 5000, maxBuffer: 1024, cwd: '/',
    env: { PATH: '/usr/bin:/bin' },
  })
  return !result.error && result.status === 0 && result.stdout === 'verified-v1\n'
}

/** All Node processes must remain directly inspectable. Commands are never logged. */
export function readProcessReferences(uid, proc = '/proc', verify) {
  const result = [], denied = []
  for (const name of fs.readdirSync(proc).filter(value => /^[1-9]\d*$/.test(value))) {
    const base = path.join(proc, name)
    try {
      const inode = verify ? stat(base)?.ino : undefined
      const status = fs.readFileSync(path.join(base, 'status'), 'utf8')
      if (/^State:\s+Z/m.test(status)) continue
      const owner = Number(/^Uid:\s+(\d+)/m.exec(status)?.[1])
      if (!Number.isSafeInteger(owner)) fail('COPY_PROCESS_SNAPSHOT_UNAVAILABLE')
      const comm = fs.readFileSync(path.join(base, 'comm'), 'utf8').trim()
      let args, executable = '', argsError
      try { args = fs.readFileSync(path.join(base, 'cmdline')).toString('utf8').split('\0').filter(Boolean) } catch (error) { argsError = error }
      try { executable = fs.readlinkSync(path.join(base, 'exe')) } catch {}
      const node = /^node(?:js)?(?:$|[ -])/.test(comm) || ['node', 'nodejs'].includes(path.basename(executable)) || ['node', 'nodejs'].includes(path.basename(args?.[0] ?? ''))
      if (!node && owner !== uid) {
        if (argsError) fail('COPY_PROCESS_SNAPSHOT_UNAVAILABLE')
        continue
      }
      if (argsError) fail(node ? 'COPY_NODE_PROCESS_UNREADABLE' : 'COPY_PROCESS_SNAPSHOT_UNAVAILABLE')
      let cwd
      const values = (args ?? []).map(value => { try { const part = value.slice(value.indexOf('file://'));return part.startsWith('file://') ? fileURLToPath(part) : value } catch { return value } })
      const paths = new Set([executable])
      try {
        cwd = fs.readlinkSync(path.join(base, 'cwd')).replace(/ \(deleted\)$/, '')
        for (const fd of fs.readdirSync(path.join(base, 'fd'))) {
          try {
            const target = fs.readlinkSync(path.join(base, 'fd', fd))
            if (path.isAbsolute(target)) paths.add(target.replace(/ \(deleted\)$/, ''))
          } catch (error) { if (error.code !== 'ENOENT') throw error } // Already closed.
        }
        for (const line of fs.readFileSync(path.join(base, 'maps'), 'utf8').split('\n')) {
          const mapped = /^\S+\s+\S+\s+\S+\s+\S+\s+\d+\s+(.+)$/.exec(line)?.[1]
          if (mapped && path.isAbsolute(mapped)) paths.add(mapped.replace(/ \(deleted\)$/, ''))
        }
      } catch (error) {
        if (!stat(path.join(base, 'status')) || /^State:\s+Z/m.test(fs.readFileSync(path.join(base, 'status'), 'utf8'))) continue
        if (node && cwd === undefined) fail('COPY_NODE_PROCESS_UNREADABLE')
        if (node || !inode || !['EACCES', 'EPERM'].includes(error.code)) fail('COPY_PROCESS_SNAPSHOT_UNAVAILABLE')
        denied.push(name + ' ' + inode)
        // The reader verifies cwd is / and checks every descriptor and mapping.
        // Preserve normal command-line and root-link checks for this process.
        cwd ??= '/'
      }
      result.push({ pid: Number(name), cwd, args: values, node, paths: [...paths] })
    } catch (error) {
      if (['ENOENT', 'ESRCH'].includes(error.code) && !stat(base)) continue
      if (error.code === 'COPY_NODE_PROCESS_UNREADABLE') throw error
      fail('COPY_PROCESS_SNAPSHOT_UNAVAILABLE')
    }
  }
  if (denied.length && verify(denied) !== true) fail('COPY_PROTECTED_SERVICE_UNVERIFIED')
  return result
}
function environment(options) {
  const root = path.resolve(options.root), value = stat(root)
  if (root !== options.root || fs.realpathSync(root) !== root || !value?.isDirectory() || value.isSymbolicLink() || value.uid !== BigInt(options.uid)) fail('COPY_ROOT_INVALID')
  const context = { uid: options.uid, dev: String(value.dev), readConfigLink: options.readConfigLink, root }
  owned(root, context, 'isDirectory')
  return { root, context, mounts: parseMountinfo(options.mountinfo()), processes: options.processes() }
}
export function planApplicationCopies(options) {
  const state = environment(options), { root, context, mounts, processes } = state, keep = keeperState(root, context, mounts)
  const dependencies = dependencyReferences(state), candidates = [], skipped = []
  for (const name of fs.readdirSync(root).sort()) {
    if (name === 'current' || name === keep.baseline.name || name.startsWith('.')) continue
    const match = previous.exec(name), directory = path.join(root, name), value = stat(directory)
    if (!match || value?.isSymbolicLink()) { skipped.push({ name, reason: value?.isSymbolicLink() ? 'migrated_or_symbolic_link' : name.startsWith('maintenance-') ? 'maintenance_not_implemented' : 'unknown_copy' });continue }
    try {
      owned(directory, context, 'isDirectory');noMount(directory, mounts)
      const original = marker(directory, context), journal = completed(root, match[2], context)
      if (original.revision !== match[1]) fail('COPY_MARKER_NAME_MISMATCH')
      const pids = processUse(processes, [directory], root)
      if (pids.length) fail('COPY_PROCESS_REFERENCE')
      checkReferences(dependencies, name, [directory])
      const candidate = { name, revision: match[1], successor: match[2], ...identity(value), markerSha256: original.sha256, journalSha256: journal }
      treeSafe(directory, context, mounts, undefined, candidateProof(candidate, context, true))
      candidates.push(candidate)
    } catch (error) { skipped.push({ name, reason: code(error) }) }
  }
  return { root, context, keep, candidates, skipped }
}
// Independent cache eligibility: source subdirectories may remain protected or
// writable, but the copy root, deployment identity and every cache item may not.
function cacheParent(state, keep, name, isolated) {
  const { root, context, mounts, processes } = state, match = previous.exec(name)
  if (!match || name === keep.baseline.name) fail('CACHE_PARENT_NOT_RETIRABLE')
  const directory = path.join(root, name), value = owned(directory, context, 'isDirectory')
  noMount(directory, mounts)
  const original = marker(directory, context), journal = completed(root, match[2], context)
  if (original.revision !== match[1]) fail('COPY_MARKER_NAME_MISMATCH')
  const targets = [directory, ...(isolated ? [isolated] : [])]
  if (processUse(processes, targets, root).length) fail('COPY_PROCESS_REFERENCE')
  // A plan shares one immutable input snapshot. Each execution guard obtains
  // a new environment, so it never reuses links from a preceding guard.
  state.dependencies ??= dependencyReferences(state)
  checkReferences(state.dependencies, name, targets)
  const evidence = metadata.filter(item => stat(path.join(directory, item))).map(item => {
    const file = path.join(directory, item);owned(file, context, 'isFile')
    return { name: item, sha256: digest(bounded(file)) }
  })
  return { name, revision: match[1], successor: match[2], ...identity(value), markerSha256: original.sha256, journalSha256: journal, evidence }
}
export function planDependencyCaches(options) {
  const state = environment(options), { root, context, mounts } = state, keep = keeperState(root, context, mounts), candidates = [], skipped = []
  for (const name of fs.readdirSync(root).sort()) {
    if (!previous.test(name) || name === keep.baseline.name || stat(path.join(root, name))?.isSymbolicLink()) continue
    const cache = path.join(root, name, 'node_modules')
    if (!stat(cache)) continue
    try {
      const parent = cacheParent(state, keep, name), value = owned(cache, context, 'isDirectory')
      const candidate = { ...parent, cache: { name: 'node_modules', ...identity(value) } }
      treeSafe(cache, context, mounts, undefined, candidateProof(candidate, context, true))
      candidates.push(candidate)
    } catch (error) { skipped.push({ name, kind: 'dependency_cache', reason: code(error) }) }
  }
  return { keep, candidates, skipped }
}
// The observed production caches have about 35,000 items each. A separate
// bounded manifest supports them without enlarging the 2 MiB journal reader.
const cacheManifestLimit = 32 * 1024 * 1024, cacheEntryLimit = 100000
function fileDigest(file, expected, runtimeLinkGroup) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    const before = fs.fstatSync(fd, { bigint: true })
    if (!before.isFile() || !sameIdentity(before, identity(expected)) || before.size !== expected.size || before.mtimeNs !== expected.mtimeNs) fail('CACHE_ENTRY_CHANGED')
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(65536)
    let count
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, count))
    const after = fs.fstatSync(fd, { bigint: true })
    if (runtimeLinkGroup) {
      if (after.nlink !== runtimeLinkGroup.expected || process.platform === 'linux' && after.blocks * 512n < after.size) fail('COPY_SHARED_FILE')
    } else independentFile(after)
    if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) fail('CACHE_ENTRY_CHANGED')
    return hash.digest('hex')
  } finally { fs.closeSync(fd) }
}
function cacheInventory(directory, context, mounts, candidate, allowMissing = false, reviewOnly = false) {
  const value = owned(directory, context, 'isDirectory'), entries = [], counted = new Set();let logicalFileBytes = 0n, serializedEntryBytes = 0
  const attributes = value => ({ ...identity(value), uid: Number(value.uid), gid: Number(value.gid), mode: (value.mode & 0o7777n).toString(8) })
  treeSafe(directory, context, mounts, (file, value, verifiedHash) => {
    if (entries.length >= cacheEntryLimit || value.uid !== BigInt(context.uid) || String(value.dev) !== context.dev) fail('CACHE_MANIFEST_LIMIT_OR_OWNER')
    const entry = { relative: path.relative(directory, file).split(path.sep).join('/'), ...attributes(value), type: value.isDirectory() ? 'directory' : value.isSymbolicLink() ? 'symlink' : 'file' }
    if (value.isFile()) {
      entry.size = String(value.size);entry.mtimeNs = String(value.mtimeNs);entry.sha256 = verifiedHash ?? fileDigest(file, value)
      if (!counted.has(entry.ino)) logicalFileBytes += value.size
      counted.add(entry.ino)
    }
    if (value.isSymbolicLink()) entry.target = fs.readlinkSync(file)
    serializedEntryBytes += Buffer.byteLength(JSON.stringify(entry)) + 1
    if (serializedEntryBytes > cacheManifestLimit) fail('CACHE_MANIFEST_LIMIT')
    entries.push(entry)
  }, candidateProof(candidate, context, false, reviewOnly), allowMissing)
  entries.sort((left, right) => left.relative.localeCompare(right.relative))
  return { root: attributes(value), entries, logicalFileBytes: String(logicalFileBytes), releaseProof: candidate?.releaseProof }
}
function readInventoryManifest(store, job, context, mounts) {
  owned(store, context, 'isDirectory');noMount(store, mounts)
  const file = path.join(store, job.manifest.name), value = owned(file, context, 'isFile')
  if (value.size > BigInt(cacheManifestLimit)) fail('CACHE_MANIFEST_LIMIT')
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)), bytes = Buffer.alloc(Number(value.size))
  try {
    const opened = fs.fstatSync(fd, { bigint: true })
    if (!sameIdentity(opened, identity(value)) || opened.size !== value.size || opened.mtimeNs !== value.mtimeNs) fail('CACHE_MANIFEST_CHANGED')
    let offset = 0
    while (offset < bytes.length) {
      const read = fs.readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!read) fail('CACHE_MANIFEST_CHANGED')
      offset += read
    }
    const after = fs.fstatSync(fd, { bigint: true })
    if (after.size !== value.size || after.mtimeNs !== value.mtimeNs) fail('CACHE_MANIFEST_CHANGED')
  } finally { fs.closeSync(fd) }
  if (digest(bytes) !== job.manifest.sha256) fail('CACHE_MANIFEST_CHANGED')
  const full = job.version === 2, target = full ? job : job.cache
  const manifest = JSON.parse((full ? gunzipSync(bytes, { maxOutputLength: cacheManifestLimit }) : bytes).toString('utf8'))
  if (manifest.version !== 1 || manifest.kind !== (full ? 'application_copy' : 'dependency_cache') || manifest.operationId !== job.operationId
    || manifest.releaseProof !== job.releaseProof
    || !Array.isArray(manifest.entries) || manifest.entries.length > cacheEntryLimit || manifest.entries.length !== job.manifest.entries
    || manifest.logicalFileBytes !== job.manifest.logicalFileBytes || !/^[0-9]+$/.test(manifest.logicalFileBytes)
    || !manifest.root || manifest.root.dev !== target.dev || manifest.root.ino !== target.ino) fail('CACHE_MANIFEST_INVALID')
  const names = new Set(), counted = new Set();let total = 0n
  for (const entry of manifest.entries) {
    if (typeof entry.relative !== 'string' || !entry.relative || entry.relative.includes('\\') || entry.relative.split('/').some(part => !part || part === '.' || part === '..')
      || path.posix.isAbsolute(entry.relative) || /^[A-Za-z]:/.test(entry.relative) || names.has(entry.relative)
      || !['file', 'directory', 'symlink'].includes(entry.type) || !/^\d+$/.test(entry.dev) || !/^\d+$/.test(entry.ino)
      || entry.dev !== context.dev || entry.uid !== context.uid || !Number.isInteger(entry.gid) || !/^[0-7]{1,4}$/.test(entry.mode)
      || entry.type === 'file' && (!/^\d+$/.test(entry.size) || !/^\d+$/.test(entry.mtimeNs) || !/^[a-f0-9]{64}$/.test(entry.sha256))
      || entry.type === 'symlink' && typeof entry.target !== 'string') fail('CACHE_MANIFEST_INVALID')
    names.add(entry.relative)
    if (entry.type === 'file' && !counted.has(entry.ino)) {
      total += BigInt(entry.size)
      counted.add(entry.ino)
    }
  }
  if (String(total) !== manifest.logicalFileBytes) fail('CACHE_MANIFEST_INVALID')
  return manifest
}
function verifyInventory(directory, expected, context, mounts, allowMissing, job, reviewOnly = false) {
  const actual = cacheInventory(directory, context, mounts, job, allowMissing, reviewOnly)
  if (JSON.stringify(actual.root) !== JSON.stringify(expected.root)) fail('CACHE_IDENTITY_CHANGED')
  const entries = new Map(expected.entries.map(entry => [entry.relative, entry]))
  for (const entry of actual.entries) {
    if (!entries.has(entry.relative)) fail('CACHE_UNKNOWN_ENTRY')
    if (JSON.stringify(entry) !== JSON.stringify(entries.get(entry.relative))) fail('CACHE_ENTRY_CHANGED')
  }
  if (!allowMissing && actual.entries.length !== expected.entries.length) fail('CACHE_ENTRY_MISSING')
}
function syncDirectory(directory) {
  if (process.platform === 'win32') return
  const fd = fs.openSync(directory, 'r');try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}
function append(filename, value, context) {
  owned(filename, context, 'isFile')
  const fd = fs.openSync(filename, fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW ?? 0))
  try { fs.writeSync(fd, JSON.stringify({ ...value, at: new Date().toISOString() }) + '\n');fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}
function evidence(source, job, store, context, mounts) {
  owned(store, context, 'isDirectory');noMount(store, mounts)
  const directory = path.join(store, job.operationId + '.evidence')
  if (!stat(directory)) { fs.mkdirSync(directory, { mode: 0o700 });syncDirectory(store) }
  owned(directory, context, 'isDirectory');noMount(directory, mounts)
  for (const item of job.evidence) {
    const target = path.join(directory, item.name)
    if (!stat(target)) {
      owned(path.join(source, item.name), context, 'isFile')
      const bytes = bounded(path.join(source, item.name))
      if (digest(bytes) !== item.sha256) fail('COPY_EVIDENCE_CHANGED')
      fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 })
      const fd = fs.openSync(target, 'r+');try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    }
    owned(target, context, 'isFile')
    if (digest(bounded(target)) !== item.sha256) fail('COPY_EVIDENCE_CHANGED')
  }
  syncDirectory(directory)
}
function readJob(file, id, context) {
  owned(file, context, 'isFile')
  const raw = bounded(file).toString('utf8')
  if (!raw.endsWith('\n')) fail('COPY_RECEIPT_INCOMPLETE')
  let rows
  try { rows = raw.trim().split('\n').map(line => JSON.parse(line)) } catch { fail('COPY_RECEIPT_INVALID') }
  const job = rows[0]
  if (![1, 2].includes(job?.version) || job.state !== 'started' || job.operationId !== id || !uuid.test(id) || !previous.test(job.name)
    || !/^[a-f0-9]{64}$/.test(job.markerSha256) || !/^[a-f0-9]{64}$/.test(job.journalSha256)
    || !/^\d+$/.test(job.dev) || !/^\d+$/.test(job.ino) || !Array.isArray(job.evidence)
    || !job.evidence.some(item => item.name === metadata[0]) || new Set(job.evidence.map(item => item.name)).size !== job.evidence.length
    || job.evidence.some(item => !metadata.includes(item.name) || !/^[a-f0-9]{64}$/.test(item.sha256))
    || rows.some(row => row.operationId !== id || !['started', 'isolated', 'deleting', 'deferred', 'deleted', 'absent_reconciled'].includes(row.state))) fail('COPY_RECEIPT_INVALID')
  if (job.kind === 'dependency_cache' || job.version === 2) {
    const suffix = job.version === 2 ? '.copy-manifest.json.gz' : '.cache-manifest.json'
    if (job.manifest?.name !== id + suffix || !/^[a-f0-9]{64}$/.test(job.manifest.sha256)
      || !Number.isInteger(job.manifest.entries) || job.manifest.entries < 0 || job.manifest.entries > cacheEntryLimit
      || !/^[0-9]+$/.test(job.manifest.logicalFileBytes) || !job.initialKeep) fail('CACHE_RECEIPT_INVALID')
  }
  if (job.kind === 'dependency_cache') {
    if (job.version !== 1 || job.cache?.name !== 'node_modules' || !/^\d+$/.test(job.cache.dev) || !/^\d+$/.test(job.cache.ino) || job.cache.dev !== job.dev
      || rows.some(row => row.kind !== 'dependency_cache')) fail('CACHE_RECEIPT_INVALID')
  } else if (job.kind !== undefined || job.cache !== undefined || job.version === 1 && job.manifest !== undefined || rows.some(row => row.kind !== undefined)) fail('COPY_RECEIPT_INVALID')
  const match = previous.exec(job.name)
  if (job.releaseProof !== undefined && (!job.manifest || !/^[a-f0-9]{64}$/.test(job.releaseProof))) fail('COPY_RECEIPT_INVALID')
  if (job.revision !== match[1] || job.successor !== match[2]
    || job.evidence.find(item => item.name === metadata[0]).sha256 !== job.markerSha256
    || rows.slice(1).some((row, index) => row.state === 'started' || terminal.has(rows[index].state))) fail('COPY_RECEIPT_INVALID')
  return { job, rows, last: rows.at(-1), progress: rows.filter(row => ['started', 'isolated', 'deleting'].includes(row.state)).at(-1).state }
}
function resume(file, id, options) {
  const state = environment(options), { root, context } = state, store = path.join(root, '.retired-copies')
  const { job, last, progress } = readJob(file, id, context)
  if (job.kind === 'dependency_cache') return resumeDependencyCache(file, { job, last, progress }, options)
  const expectedKeep = job.initialKeep ?? keeperState(root, context, state.mounts)
  if (terminal.has(last.state)) return { operationId: id, state: last.state }
  const source = path.join(root, job.name), isolated = path.join(store, id)
  try {
    const manifest = job.version === 2 && readInventoryManifest(store, job, context, state.mounts)
    const guard = directory => {
      const fresh = environment(options), keep = keeperState(root, context, fresh.mounts)
      owned(store, context, 'isDirectory');noMount(store, fresh.mounts)
      if (!sameKeepers(keep, expectedKeep)) fail('COPY_KEEPERS_CHANGED')
      if (job.name === keep.baseline.name || !sameIdentity(stat(directory), job)) fail('COPY_IDENTITY_CHANGED')
      if (completed(root, job.successor, context) !== job.journalSha256) fail('COPY_JOURNAL_CHANGED')
      if (processUse(fresh.processes, [source, isolated], root).length) fail('COPY_PROCESS_REFERENCE')
      checkReferences(dependencyReferences(fresh), job.name, [source, isolated])
      if (manifest) verifyInventory(directory, manifest, context, fresh.mounts, progress === 'deleting', job)
      else treeSafe(directory, context, fresh.mounts)
      const currentMarker = stat(path.join(directory, metadata[0]))
      if (currentMarker && marker(directory, context).sha256 !== job.markerSha256 || !currentMarker && progress !== 'deleting') fail('COPY_MARKER_CHANGED')
      return keep
    }
    if (stat(source) && stat(isolated)) fail('COPY_PATHS_AMBIGUOUS')
    if (!stat(source) && !stat(isolated)) {
      if (progress !== 'deleting') fail('COPY_PATHS_UNKNOWN')
      candidateProof(job, context, false, true)
      if (!sameKeepers(keeperState(root, context, state.mounts), expectedKeep)) fail('COPY_KEEPERS_CHANGED')
      evidence(isolated, job, store, context, environment(options).mounts)
      append(file, { state: 'absent_reconciled', operationId: id }, context);return { operationId: id, state: 'absent_reconciled' }
    }
    if (!manifest || !job.releaseProof) {
      guard(stat(source) ? source : isolated)
      fail('COPY_FULL_PROOF_REQUIRED')
    }
    if (stat(source)) {
      if (progress !== 'started') fail('COPY_PATHS_AMBIGUOUS')
      guard(source);evidence(source, job, store, context, environment(options).mounts);guard(source)
      fs.renameSync(source, isolated);syncDirectory(root);syncDirectory(store)
      append(file, { state: 'isolated', operationId: id }, context)
    }
    // Evidence must already exist after a rename, even if the process died
    // before persisting its isolated record. Never read deleted source files.
    evidence(isolated, job, store, context, environment(options).mounts)
    const keep = guard(isolated)
    append(file, { state: 'deleting', operationId: id, verifiedKeep: keep }, context)
    guard(isolated)
    // Only this UUID, fixed under the checked same-device quarantine. rm does
    // not follow symlinks; tree/mount/owner/process checks immediately precede it.
    fs.rmSync(isolated, { recursive: true, force: false, maxRetries: 0 })
    syncDirectory(store);append(file, { state: 'deleted', operationId: id }, context)
    return { operationId: id, state: 'deleted' }
  } catch (error) {
    const reason = code(error)
    if (last.state !== 'deferred' || last.reason !== reason) append(file, { state: 'deferred', operationId: id, reason }, context)
    return { operationId: id, state: 'deferred', reason }
  }
}
function resumeDependencyCache(file, record, options) {
  const { job, last, progress } = record, { root, context } = environment(options), store = path.join(root, '.retired-copies')
  const parent = path.join(root, job.name), source = path.join(parent, 'node_modules'), isolated = path.join(store, job.operationId)
  const result = (state, reason) => ({ operationId: job.operationId, kind: 'dependency_cache', scope: 'node_modules_only', name: job.name,
    state, ...(reason ? { reason } : {}), cacheLogicalFileBytes: job.manifest.logicalFileBytes, sourceRetained: true })
  if (terminal.has(last.state)) return result(last.state)
  try {
    const guardParent = () => {
      const fresh = environment(options), keep = keeperState(root, context, fresh.mounts)
      owned(store, context, 'isDirectory');noMount(store, fresh.mounts)
      if (!sameKeepers(keep, job.initialKeep)) fail('COPY_KEEPERS_CHANGED')
      const current = cacheParent(fresh, keep, job.name, isolated)
      if (current.dev !== job.dev || current.ino !== job.ino) fail('CACHE_PARENT_IDENTITY_CHANGED')
      if (current.markerSha256 !== job.markerSha256 || current.journalSha256 !== job.journalSha256 || JSON.stringify(current.evidence) !== JSON.stringify(job.evidence)) fail('CACHE_PARENT_METADATA_CHANGED')
      return { fresh, keep }
    }
    const { fresh: first } = guardParent(), manifest = readInventoryManifest(store, job, context, first.mounts)
    const guard = directory => {
      const { fresh, keep } = guardParent()
      if (!sameIdentity(stat(directory), job.cache)) fail('CACHE_IDENTITY_CHANGED')
      verifyInventory(directory, manifest, context, fresh.mounts, progress === 'deleting', job)
      return keep
    }
    if (stat(source) && stat(isolated)) fail('CACHE_PATHS_AMBIGUOUS')
    if (!stat(source) && !stat(isolated)) {
      if (progress !== 'deleting') fail('CACHE_PATHS_UNKNOWN')
      candidateProof(job, context)
      guardParent();append(file, { operationId: job.operationId, kind: job.kind, state: 'absent_reconciled' }, context)
      return result('absent_reconciled')
    }
    if (!job.releaseProof) fail('COPY_RUNTIME_PROOF_MISSING')
    if (stat(source)) {
      if (progress !== 'started') fail('CACHE_PATHS_AMBIGUOUS')
      guard(source)
      fs.renameSync(source, isolated);syncDirectory(parent);syncDirectory(store)
      append(file, { operationId: job.operationId, kind: job.kind, state: 'isolated' }, context)
    }
    const verifiedKeep = guard(isolated)
    append(file, { operationId: job.operationId, kind: job.kind, state: 'deleting', verifiedKeep }, context)
    guard(isolated)
    fs.rmSync(isolated, { recursive: true, force: false, maxRetries: 0 })
    syncDirectory(store)
    guardParent() // The source and all four metadata paths must still be unchanged.
    append(file, { operationId: job.operationId, kind: job.kind, state: 'deleted' }, context)
    return result('deleted')
  } catch (error) {
    const reason = code(error)
    if (last.state !== 'deferred' || last.reason !== reason) append(file, { operationId: job.operationId, kind: job.kind, state: 'deferred', reason }, context)
    return result('deferred', reason)
  }
}
function writeDurable(store, name, bytes) {
  const fd = fs.openSync(path.join(store, name), 'wx', 0o600)
  try { fs.writeFileSync(fd, bytes);fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  syncDirectory(store)
}
function prepareInventory(candidate, root, context, mounts, id) {
  const source = path.join(root, candidate.name), target = candidate.cache ? path.join(source, 'node_modules') : source
  const expected = candidate.cache ?? candidate
  const inventory = cacheInventory(target, context, mounts, candidate)
  if (inventory.root.dev !== expected.dev || inventory.root.ino !== expected.ino) fail(candidate.cache ? 'CACHE_IDENTITY_CHANGED' : 'COPY_IDENTITY_CHANGED')
  const kind = candidate.cache ? 'dependency_cache' : 'application_copy'
  const raw = Buffer.from(JSON.stringify({ version: 1, kind, operationId: id, ...inventory }) + '\n')
  if (raw.length > cacheManifestLimit) fail('CACHE_MANIFEST_LIMIT')
  const bytes = candidate.cache ? raw : gzipSync(raw)
  if (bytes.length > cacheManifestLimit) fail('CACHE_MANIFEST_LIMIT')
  const name = id + (candidate.cache ? '.cache-manifest.json' : '.copy-manifest.json.gz')
  const manifest = { name, sha256: digest(bytes), entries: inventory.entries.length, logicalFileBytes: inventory.logicalFileBytes }
  return { bytes, manifest }
}

// There is no surviving target to inspect. Match the *complete* operation
// inventory against the original build, not the subset allowed during rm.
function checkAbsentManifest(job, manifest, proof) {
  const matches = (entry, attrs) => attrs && entry.dev === attrs.dev && entry.ino === attrs.ino
    && entry.uid === attrs.uid && entry.gid === attrs.gid && entry.mode === (attrs.mode & 0o7777).toString(8)
  const root = job.cache ? proof.entries.get('node_modules')?.[3] : proof.root
  if (!matches(manifest.root, root)) fail('CACHE_IDENTITY_CHANGED')
  if (job.cache) proof.entries.delete('node_modules')
  const extras = new Map(job.cache ? [] : job.evidence.map(item => [item.name, item.sha256]))
  for (const entry of manifest.entries) {
    const relative = proof.prefix + entry.relative, row = proof.entries.get(relative)
    if (extras.has(relative)) {
      if (entry.type !== 'file' || entry.sha256 !== extras.get(relative)) fail('COPY_EVIDENCE_CHANGED')
      extras.delete(relative)
    } else {
      if (!row) fail('CACHE_UNKNOWN_ENTRY')
      if (row[1] === 'file') {
        if (entry.type !== 'file' || !matches(entry, { ...row[6], mode: row[2] }) || entry.size !== row[3]
          || entry.sha256 !== row[4] || entry.mtimeNs !== row[6].mtimeNs) fail('CACHE_ENTRY_CHANGED')
      } else if (!matches(entry, row[3]) || (row[1] === 'link'
        ? entry.type !== 'symlink' || entry.target !== row[2]
        : entry.type !== 'directory')) fail('CACHE_ENTRY_CHANGED')
      proof.entries.delete(relative)
    }
  }
  if (proof.entries.size || extras.size) fail('CACHE_ENTRY_MISSING')
}
function checkAbsentEvidence(store, job, context) {
  const directory = job.cache ? path.join(context.root, job.name) : path.join(store, job.operationId + '.evidence')
  const value = owned(directory, context, 'isDirectory')
  if (job.cache && !sameIdentity(value, job)) fail('CACHE_PARENT_IDENTITY_CHANGED')
  const names = job.cache ? metadata.filter(name => stat(path.join(directory, name))) : fs.readdirSync(directory)
  if (names.length !== job.evidence.length) fail('COPY_EVIDENCE_CHANGED')
  for (const item of job.evidence) {
    const target = path.join(directory, item.name)
    if (!job.cache && item.preservedAt !== target) fail('COPY_EVIDENCE_CHANGED')
    owned(target, context, 'isFile')
    if (digest(bounded(target)) !== item.sha256) fail('COPY_EVIDENCE_CHANGED')
  }
  if (marker(directory, context).revision !== job.revision) fail('COPY_MARKER_CHANGED')
  return directoryIdentity(value)
}
function reviewAbsent(state, store, keep, record, isolated) {
  const { job, rows } = record, { root, context, mounts, processes } = state
  const parent = path.join(root, job.name), targets = [parent, isolated]
  if (!job.manifest || !job.releaseProof || !job.initialKeep?.rollbackSha256 || job.dev !== context.dev
    || rows.some(row => !Number.isFinite(Date.parse(row.at)) || row.state === 'deleting'
      && JSON.stringify(row.verifiedKeep) !== JSON.stringify(job.initialKeep))) fail('COPY_RECEIPT_INVALID')
  if ([keep.current, keep.baseline].some(item => item.revision === job.revision || item.dev === job.dev && item.ino === job.ino)) fail('COPY_IDENTITY_CHANGED')
  if (completed(root, job.successor, context) !== job.journalSha256) fail('COPY_JOURNAL_CHANGED')
  if (processUse(processes, targets, root).length) fail('COPY_PROCESS_REFERENCE')
  checkReferences(dependencyReferences(state), job.name, targets)
  const proof = candidateProof(job, context)
  if (proof.version !== 3) fail('COPY_FULL_PROOF_REQUIRED')
  const required = proof.migrated ? metadata : metadata.slice(0, 2)
  if (required.some(name => !job.evidence.some(item => item.name === name))) fail('COPY_EVIDENCE_CHANGED')
  const preserved = checkAbsentEvidence(store, job, context)
  if (job.cache && JSON.stringify(preserved) !== JSON.stringify(proof.root)) fail('CACHE_PARENT_IDENTITY_CHANGED')
  checkAbsentManifest(job, readInventoryManifest(store, job, context, mounts), proof)
  return { pathState: 'absent', outcome: 'unknown', preserved }
}
// A manual review can only park work. It never creates deletion authority.
// Bind both the old receipt and the current keepers to a read-only preview.
function retentionSubject(state, store, id, keep) {
  const { root, context, mounts } = state
  const entries = fs.readdirSync(store).filter(name => name.startsWith(id)).sort()
  const receipt = path.join(store, id + '.jsonl'), isolated = path.join(store, id)
  let partialReceipt
  if (stat(receipt)) {
    owned(receipt, context, 'isFile')
    const bytes = bounded(receipt)
    if (!bytes.includes(10)) partialReceipt = digest(bytes)
  }
  if (stat(receipt) && !partialReceipt) {
    const record = readJob(receipt, id, context), { job, last, progress } = record
    if (terminal.has(last.state) || entries.some(name => ![id, id + '.jsonl', id + '.evidence', job.manifest?.name].includes(name))) fail('COPY_REVIEW_NOT_PENDING')
    const parent = path.join(root, job.name)
    noMount(parent, mounts)
    if (job.cache && !sameIdentity(owned(parent, context, 'isDirectory'), job)) fail('CACHE_PARENT_IDENTITY_CHANGED')
    const source = job.cache ? path.join(parent, 'node_modules') : parent
    const found = [source, isolated].filter(file => stat(file))
    const subject = { name: job.name, scope: job.cache ? 'node_modules_only' : 'application_copy', progress,
      reason: last.reason ?? 'COPY_REVIEW_REQUESTED', receiptSha256: digest(bounded(receipt)), manifestSha256: job.manifest?.sha256 ?? null, entries }
    if (!found.length && progress === 'deleting') return { ...subject, ...reviewAbsent(state, store, keep, record, isolated) }
    if (found.length !== 1 || (found[0] === source && progress !== 'started')) fail('COPY_PATHS_AMBIGUOUS')
    if (!sameIdentity(owned(found[0], context, 'isDirectory'), job.cache ?? job)) fail('COPY_IDENTITY_CHANGED')
    let legacyTreeSha256
    if (job.manifest) verifyInventory(found[0], readInventoryManifest(store, job, context, mounts), context, mounts, progress === 'deleting', job, true)
    else {
      // Bind a manual hold to the observed legacy tree without opening
      // unknown files or turning this observation into deletion authority.
      const snapshot = createHash('sha256')
      treeSafe(found[0], context, mounts, (file, value) => {
        snapshot.update(JSON.stringify([path.relative(found[0], file), directoryIdentity(value), String(value.size), String(value.ctimeNs)]))
      })
      legacyTreeSha256 = snapshot.digest('hex')
    }
    return { ...subject, pathState: found[0] === source ? 'source' : 'isolated', ...(legacyTreeSha256 ? { legacyTreeSha256 } : {}) }
  }
  // Crash after manifest fsync but before registering the operation. The old
  // format has no source name. Match exactly one canonical root and all bytes.
  const cache = entries[0] === id + '.cache-manifest.json'
  if (entries.length !== (partialReceipt ? 2 : 1) || !cache && entries[0] !== id + '.copy-manifest.json.gz') fail('COPY_QUARANTINE_UNKNOWN')
  const file = path.join(store, entries[0]), value = owned(file, context, 'isFile')
  if (value.size > BigInt(cacheManifestLimit)) fail('CACHE_MANIFEST_LIMIT')
  const bytes = fs.readFileSync(file)
  const manifest = JSON.parse((cache ? bytes : gunzipSync(bytes, { maxOutputLength: cacheManifestLimit })).toString('utf8'))
  if (manifest.operationId !== id || !manifest.root) fail('COPY_ORPHAN_UNVERIFIED')
  const matches = fs.readdirSync(root).filter(name => {
    if (!previous.test(name)) return false
    const parent = path.join(root, name)
    if (!stat(parent)?.isDirectory()) return false
    noMount(parent, mounts)
    return sameIdentity(stat(cache ? path.join(parent, 'node_modules') : parent), manifest.root)
  })
  if (matches.length !== 1) fail('COPY_ORPHAN_UNVERIFIED')
  const name = matches[0], parent = path.join(root, name)
  const candidate = { name, ...identity(owned(parent, context, 'isDirectory')), ...(cache ? { cache: manifest.root } : {}) }
  if (manifest.releaseProof !== undefined) {
    const original = marker(parent, context)
    if (previous.exec(name)[1] !== original.revision || !/^[a-f0-9]{64}$/.test(manifest.releaseProof)) fail('COPY_ORPHAN_UNVERIFIED')
    Object.assign(candidate, { revision: original.revision, markerSha256: original.sha256, releaseProof: manifest.releaseProof })
  }
  if (!prepareInventory(candidate, root, context, mounts, id).bytes.equals(bytes)) fail('COPY_ORPHAN_UNVERIFIED')
  return { name, scope: cache ? 'node_modules_only' : 'application_copy', progress: 'unregistered',
    reason: partialReceipt ? 'COPY_RECEIPT_INCOMPLETE' : 'COPY_RECEIPT_MISSING',
    pathState: 'source', receiptSha256: partialReceipt ?? null, manifestSha256: digest(bytes), entries }
}
function reviewRetention(state, store, keep, id, approval) {
  if (!uuid.test(id)) fail('COPY_REVIEW_INVALID')
  const name = id + '.retained.json'
  if (stat(path.join(store, name))) fail('COPY_ALREADY_RETAINED')
  const subject = retentionSubject(state, store, id, keep)
  const review = { version: 1, operationId: id, action: 'retain', keep, subject }
  const reviewSha256 = digest(JSON.stringify(review))
  if (!approval) return { status: 'preview', ...review, reviewSha256 }
  if (approval !== reviewSha256) fail('COPY_REVIEW_CHANGED')
  writeDurable(store, name, JSON.stringify({ ...review, reviewSha256, at: new Date().toISOString() }) + '\n')
  return { status: 'retained', operationId: id, reviewSha256, name: subject.name, ...(subject.outcome ? { outcome: subject.outcome } : {}) }
}
function retainedCopies(store, entries, context, mounts) {
  const retained = new Map()
  for (const name of entries.filter(name => name.endsWith('.retained.json'))) {
    const id = name.slice(0, 36), file = path.join(store, name)
    if (!uuid.test(id) || name !== id + '.retained.json') fail('COPY_REVIEW_INVALID')
    owned(file, context, 'isFile')
    const { reviewSha256, at, ...review } = JSON.parse(bounded(file))
    const subject = review.subject
    if (review.version !== 1 || review.operationId !== id || review.action !== 'retain' || !Number.isFinite(Date.parse(at))
      || !previous.test(subject?.name) || reviewSha256 !== digest(JSON.stringify(review))
      || JSON.stringify(entries.filter(item => item.startsWith(id) && item !== name).sort()) !== JSON.stringify(subject.entries)) fail('COPY_REVIEW_INVALID')
    for (const item of subject.entries) {
      const evidencePath = path.join(store, item)
      if (item === id || item === id + '.evidence') { owned(evidencePath, context, 'isDirectory');continue }
      const value = owned(evidencePath, context, 'isFile')
      if (fileDigest(evidencePath, value) !== (item === id + '.jsonl' ? subject.receiptSha256 : subject.manifestSha256)) fail('COPY_REVIEW_CHANGED')
    }
    if (subject.pathState === 'absent') {
      const { job } = readJob(path.join(store, id + '.jsonl'), id, context)
      noMount(path.join(context.root, job.name), mounts)
      if (subject.outcome !== 'unknown' || job.name !== subject.name
        || JSON.stringify(checkAbsentEvidence(store, job, context)) !== JSON.stringify(subject.preserved)) fail('COPY_REVIEW_CHANGED')
    }
    retained.set(id, subject.name)
  }
  return retained
}
/** Root/process/mount providers are injectable for temporary-directory tests.
 * Production CLI below accepts no root option and requires the deployment lock.
 * A read-only run never creates a store, registers work or resumes an old UUID. */
export function pruneApplicationCopies(options) {
  const operations = [], apply = options.apply === true
  try {
    const state = environment(options), { root, context } = state, store = path.join(root, '.retired-copies')
    const exists = stat(store)
    if (exists) { owned(store, context, 'isDirectory');noMount(store, state.mounts) }
    if (options.reviewId || options.approval) {
      if (!exists || apply) fail('COPY_REVIEW_INVALID')
      return reviewRetention(state, store, keeperState(root, context, state.mounts), options.reviewId, options.approval)
    }
    const allEntries = exists ? fs.readdirSync(store) : []
    const retained = retainedCopies(store, allEntries, context, state.mounts)
    const entries = allEntries.filter(name => !retained.has(name.slice(0, 36)))
    const receipts = entries.filter(name => uuid.test(name.slice(0, -6)) && name.endsWith('.jsonl'))
    const known = new Set(receipts.map(name => name.slice(0, -6)))
    if (entries.some(name => !known.has(name.slice(0, 36)))) fail('COPY_QUARANTINE_UNKNOWN')
    const records = new Map(receipts.map(name => [name.slice(0, -6), readJob(path.join(store, name), name.slice(0, -6), context)]))
    for (const name of entries) {
      const id = name.slice(0, 36), record = records.get(id)
      if (!record || ![id, id + '.jsonl', id + '.evidence', record.job.manifest?.name].includes(name)) fail('COPY_QUARANTINE_UNKNOWN')
      if (terminal.has(record.last.state) && name === id) fail('COPY_QUARANTINE_UNKNOWN')
    }
    const pending = [...records.values()].filter(record => !terminal.has(record.last.state))
    if (pending.length) {
      if (!apply) return { status: 'preview', keep: keeperState(root, context, state.mounts), candidates: [], pending: pending.map(({ job, last }) => ({
        operationId: job.operationId, kind: job.kind ?? 'application_copy', state: last.state, reason: last.reason,
      })) }
      for (const { job } of pending) {
        operations.push(resume(path.join(store, job.operationId + '.jsonl'), job.operationId, options))
        if (operations.at(-1).state === 'deferred') break
      }
      return { status: 'recovered', operations }
    }
    const keep = keeperState(root, context, state.mounts)
    const recreated = new Map([...retained.values()].map(name => [name, 'COPY_RETAINED_BY_REVIEW']))
    for (const { job } of records.values()) {
      const source = path.join(root, job.name), value = stat(source)
      if (!value) continue
      if (!job.cache) recreated.set(job.name, 'COPY_RECREATED_AFTER_TERMINAL')
      else if (value.isSymbolicLink() || !sameIdentity(value, job) || stat(path.join(source, 'node_modules'))) recreated.set(job.name, 'CACHE_RECREATED_AFTER_TERMINAL')
    }
    const plan = planApplicationCopies(options)
    const full = new Set(plan.candidates.map(candidate => candidate.name))
    const needsCachePlan = fs.readdirSync(root).some(name => previous.test(name) && name !== plan.keep.baseline.name
      && !full.has(name) && !stat(path.join(root, name))?.isSymbolicLink() && stat(path.join(root, name, 'node_modules')))
    const caches = needsCachePlan ? planDependencyCaches(options) : { keep: plan.keep, candidates: [], skipped: [] }
    if (!sameKeepers(plan.keep, keep) || !sameKeepers(caches.keep, keep)) fail('COPY_KEEPERS_CHANGED')
    const skipped = [...plan.skipped, ...caches.skipped, ...[...recreated].map(([name, reason]) => ({ name, reason }))]
    const candidates = []
    for (const candidate of [...plan.candidates, ...caches.candidates.filter(item => !full.has(item.name))]) {
      if (recreated.has(candidate.name)) continue
      const id = apply ? (options.uuid ?? randomUUID)() : '00000000-0000-0000-0000-000000000000'
      if (!uuid.test(id) || records.has(id) || retained.has(id)) fail('COPY_OPERATION_ID_INVALID')
      const source = path.join(root, candidate.name), evidence = candidate.evidence ?? []
      if (!candidate.cache) for (const name of metadata) if (stat(path.join(source, name))) {
        owned(path.join(source, name), context, 'isFile')
        evidence.push({ name, sha256: digest(bounded(path.join(source, name))), preservedAt: path.join(store, id + '.evidence', name) })
      }
      const fresh = environment(options)
      const { bytes, manifest } = prepareInventory({ ...candidate, evidence }, root, context, fresh.mounts, id)
      if (!apply) {
        candidates.push({ name: candidate.name, scope: candidate.cache ? 'node_modules_only' : 'application_copy',
          entries: manifest.entries, logicalFileBytes: manifest.logicalFileBytes })
        continue
      }
      if (!stat(store)) { fs.mkdirSync(store, { mode: 0o700 });syncDirectory(root) }
      owned(store, context, 'isDirectory');noMount(store, fresh.mounts)
      const format = candidate.cache ? { version: 1, kind: 'dependency_cache' } : { version: 2 }
      const job = { ...format, state: 'started', operationId: id, ...candidate, initialKeep: keep, evidence, manifest, at: new Date().toISOString() }
      writeDurable(store, manifest.name, bytes)
      writeDurable(store, id + '.jsonl', JSON.stringify(job) + '\n')
      operations.push(resume(path.join(store, id + '.jsonl'), id, options))
      if (operations.at(-1).state === 'deferred') break
    }
    return apply ? { status: 'inspected', keep, operations, skipped } : { status: 'preview', keep, candidates, skipped, pending: [] }
  } catch (error) { return { status: 'skipped', reason: code(error), ...(operations.length ? { operations } : {}) } }
}
export function lockIsHeld(text, pid, value) {
  const major = ((value.dev >> 8n) & 0xfffn) | ((value.dev >> 32n) & 0xfffff000n)
  const minor = (value.dev & 0xffn) | ((value.dev >> 12n) & 0xffffff00n)
  return text.split('\n').some(line => {
    const row = line.trim().split(/\s+/), parts = row[5]?.split(':')
    return row[1] === 'FLOCK' && row[3] === 'WRITE' && row[4] === String(pid) && parts?.length === 3
      && BigInt('0x' + parts[0]) === major && BigInt('0x' + parts[1]) === minor && parts[2] === String(value.ino)
  })
}
export function pruneArguments(args) {
  const held = args[0] === '--held-release-lock', mode = args[held ? 1 : 0] ?? '--dry-run'
  if (mode === '--review' || mode === '--retain') {
    const params = args.slice(held ? 2 : 1), [reviewId, approval] = params
    if (!uuid.test(reviewId) || params.length !== (mode === '--review' ? 1 : 2)
      || mode === '--retain' && !/^[0-9a-f]{64}$/.test(approval)) fail('COPY_CLI_ARGUMENTS_INVALID')
    return { held, apply: false, reviewId, approval, childArgs: ['--held-release-lock', mode, ...params] }
  }
  if (args.length > (held ? 2 : 1) || !['--apply', '--dry-run'].includes(mode)) fail('COPY_CLI_ARGUMENTS_INVALID')
  return { held, apply: mode === '--apply', childArgs: ['--held-release-lock', mode] }
}
function main() {
  try {
    const { held, apply, reviewId, approval, childArgs } = pruneArguments(process.argv.slice(2))
    if (process.platform !== 'linux' || process.env.APP_ENV !== 'production' || process.version !== 'v22.23.2'
      || userInfo().username !== 'ubuntu' || process.getuid() !== 1000
      || fs.realpathSync(process.execPath) !== '/opt/chevoink/runtime/node-v22.23.2-linux-x64/bin/node') fail('COPY_PRODUCTION_HOST_MISMATCH')
    const script = fileURLToPath(import.meta.url), context = { uid: 1000, dev: String(stat(productionRoot)?.dev) }
    if (script !== productionRoot + '/current/scripts/prune-application-copies.mjs') fail('COPY_PRODUCTION_SOURCE_MISMATCH')
    owned(productionRoot, context, 'isDirectory');const lock = path.join(productionRoot, '.release.lock');owned(lock, context, 'isFile')
    const flock = '/usr/bin/flock', argumentsForChild = ['-n', '-E', '75', lock, process.execPath, script, ...childArgs]
    if (!held) {
      const result = spawnSync(flock, argumentsForChild, { encoding: 'utf8', windowsHide: true })
      if (result.status === 75) { process.stdout.write(JSON.stringify({ status: 'skipped', reason: 'release_lock_busy' }) + '\n');return }
      if (result.stdout) process.stdout.write(result.stdout)
      if (result.error || result.status !== 0) { process.exitCode = 1; if (!result.stdout) fail('COPY_LOCK_COMMAND_FAILED') }
      return
    }
    if (fs.realpathSync(`/proc/${process.ppid}/exe`) !== fs.realpathSync(flock)
      || JSON.stringify(fs.readFileSync(`/proc/${process.ppid}/cmdline`).toString('utf8').split('\0').filter(Boolean)) !== JSON.stringify([flock, ...argumentsForChild])
      || !lockIsHeld(fs.readFileSync('/proc/locks', 'utf8'), process.ppid, stat(lock))) fail('COPY_RELEASE_LOCK_UNVERIFIED')
    const result = pruneApplicationCopies({ root: productionRoot, uid: 1000, apply, reviewId, approval,
      processes: () => readProcessReferences(1000, '/proc', verifyProtectedServices), mountinfo: () => fs.readFileSync('/proc/self/mountinfo', 'utf8') })
    process.stdout.write(JSON.stringify(result) + '\n')
    if (result.status === 'skipped' || result.operations?.some(item => item.state === 'deferred')) process.exitCode = 1
  } catch (error) { process.stdout.write(JSON.stringify({ status: 'skipped', reason: code(error) }) + '\n');process.exitCode = 1 }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
