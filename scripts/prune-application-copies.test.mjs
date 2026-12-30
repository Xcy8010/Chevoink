import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { gzipSync, gunzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { parseMountinfo, planApplicationCopies, planDependencyCaches, pruneApplicationCopies, readProcessReferences, lockIsHeld, pruneArguments, independentFile, recordRuntimeProof, inspectInstalledDependencies } from './prune-application-copies.mjs'

const sha = character => character.repeat(40)
const ids = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002']
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const oldName = `previous-${sha('b')}-for-${sha('c')}`
const baseline = `previous-${sha('c')}-for-${sha('d')}`
const oldestName = `previous-${sha('a')}-for-${sha('b')}`
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + '\n', { mode: 0o600 })
const mount = directory => `1 0 0:1 / ${directory.replaceAll('\\', '\\134').replaceAll(' ', '\\040')} rw - ext4 fixture rw\n`
const link = (target, destination) => fs.symlinkSync(target, destination, process.platform === 'win32' ? 'junction' : 'dir')
// Generate each synthetic release in place. Avoid recursively copying a long,
// non-ASCII Windows path or sharing any baseline file with a deletion candidate.
function populateRuntime(stage) {
  for (const file of ['.node-version', 'tsconfig.json', 'ecosystem.config.cjs', 'api/server.ts', 'api/app.ts',
    'shared/contracts.ts', 'prisma/schema.prisma', 'node_modules/tsx/dist/loader.mjs', 'node_modules/@prisma/client/default.js',
    'node_modules/.prisma/client/index.js', 'node_modules/.prisma/client/libquery_engine-debian-openssl-3.0.x.so.node',
    'node_modules/express/index.js', 'node_modules/pkg/index.js', 'dist/index.html', 'dist/assets/script.js']) {
    const filename = path.join(stage, file)
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 })
    fs.writeFileSync(filename, 'baseline fixture', { mode: 0o600 })
  }
  fs.mkdirSync(path.join(stage, 'node_modules/empty'))
  // Linux esbuild installs two directory entries for the same executable.
  fs.linkSync(path.join(stage, 'node_modules/pkg/index.js'), path.join(stage, 'node_modules/pkg/internal-executable'))
  const packages = {}
  for (const pkg of ['express', '@prisma/client', 'tsx']) {
    packages['node_modules/' + pkg] = { version: '1.0.0' }
    json(path.join(stage, 'node_modules', pkg, 'package.json'), { name: pkg, version: '1.0.0' })
  }
  json(path.join(stage, 'package.json'), { dependencies: { express: '1', '@prisma/client': '1' } })
  json(path.join(stage, 'package-lock.json'), { packages })
}
// Independent tiny deployment evidence for receipt/state-machine tests. The
// full build tests below exercise recordRuntimeProof with real staging layout.
function miniatureRelease(root, directory, revision) {
  const attrs = s => ({ dev: String(s.dev), ino: String(s.ino), uid: Number(s.uid), gid: Number(s.gid), mode: Number(s.mode) })
  const entries = []
  function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      if (name === '.chevoink-release.json' || name === '.release-health.json') continue
      const file = path.join(dir, name), rel = path.relative(directory, file).split(path.sep).join('/')
      const s = fs.lstatSync(file, { bigint: true })
      if (s.isDirectory()) { entries.push([rel, 'dir', Number(s.mode), attrs(s)]);walk(file) }
      else if (s.isSymbolicLink()) entries.push([rel, 'link', fs.readlinkSync(file), attrs(s)])
      else entries.push([rel, 'file', Number(s.mode), String(s.size), hash(fs.readFileSync(file)), null, { ...attrs(s), mtimeNs: String(s.mtimeNs) }])
    }
  }
  walk(directory)
  const marker = { revision, sha256: hash(fs.readFileSync(path.join(directory, '.chevoink-release.json'))) }
  const bytes = gzipSync(JSON.stringify({ version: 3, marker, entries, root: attrs(fs.lstatSync(directory, { bigint: true })) }))
  fs.writeFileSync(path.join(root, '.release-' + revision + '.runtime.json.gz'), bytes, { flag: 'wx', mode: 0o600 })
  const rows = ['preparing', 'prepared', 'stopping', 'stopped', 'switched', 'healthy', 'completed'].map(phase =>
    JSON.stringify({ revision, phase, at: '2026-11-07T00:00:00Z', ...(phase === 'prepared' ? { runtimeSha256: hash(bytes) } : {}) }))
  fs.writeFileSync(path.join(root, '.release-' + revision + '.jsonl'), rows.join('\n') + '\n', { flag: 'wx', mode: 0o600 })
}
function fixture(t, oldest = false, cache = false, linked = false) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chevoink-copy-test-')))
  t.after(() => {
    assert.equal(path.dirname(base), fs.realpathSync(os.tmpdir()))
    assert.match(path.basename(base), /^chevoink-copy-test-/)
    fs.rmSync(base, { recursive: true, force: true })
  })
  const root = path.join(base, 'app');fs.mkdirSync(root)
  const copy = (name, revision) => {
    const directory = path.join(root, name);fs.mkdirSync(directory)
    json(path.join(directory, '.chevoink-release.json'), { revision, archiveSha256: 'f'.repeat(64) })
    json(path.join(directory, '.release-health.json'), { success: true })
    if (!name.startsWith('release-')) fs.writeFileSync(path.join(directory, 'source.js'), 'export const version = 1\n')
    return directory
  }
  const journal = (revision, phases = ['switched', 'healthy', 'completed']) => fs.writeFileSync(path.join(root, `.release-${revision}.jsonl`), phases.map(phase => JSON.stringify({ revision, phase, at: '2026-11-07T00:00:00Z' })).join('\n') + '\n', { mode: 0o600 })
  let next = 0
  const options = { root, apply: true, uid: Number(fs.lstatSync(root).uid), processes: () => [], mountinfo: () => mount(path.parse(root).root), uuid: () => ids[next++] }
  const ordinary = (name, revision, withCache = false) => {
    const directory = copy(name, revision)
    fs.mkdirSync(path.join(directory, 'api'))
    if (withCache) {
      const modules = path.join(directory, 'node_modules')
      fs.mkdirSync(path.join(modules, 'pkg'), { recursive: true, mode: 0o700 })
      fs.writeFileSync(path.join(modules, 'pkg/index.js'), 'dependency bytes')
      fs.mkdirSync(path.join(modules, 'empty'), { mode: 0o700 })
      if (linked) link(path.join(modules, 'pkg'), path.join(modules, 'linked-package'))
    }
    miniatureRelease(root, directory, revision)
  }
  copy('current', sha('d'));ordinary(oldName, sha('b'), cache)
  const stage = copy('release-' + sha('c'), sha('c')), config = path.join(base, 'shared', 'app.env')
  fs.mkdirSync(path.dirname(config));fs.writeFileSync(config, 'synthetic-configuration')
  // Windows developer machines may not allow unprivileged file symlinks.
  if (process.platform === 'win32') options.readConfigLink = () => config
  else fs.symlinkSync(config, path.join(stage, '.env'))
  populateRuntime(stage)
  journal(sha('d'));journal(sha('c'), ['preparing'])
  const runtimeSha256 = recordRuntimeProof(options, sha('c'))
  fs.renameSync(stage, path.join(root, baseline))
  json(path.join(root, baseline, '.release-health.json'), { success: true, data: { appEnv: 'production' } })
  for (const phase of ['prepared', 'stopping', 'stopped', 'switched', 'healthy', 'completed']) {
    fs.appendFileSync(path.join(root, '.release-' + sha('c') + '.jsonl'), JSON.stringify({ revision: sha('c'), phase,
      ...(phase === 'prepared' ? { runtimeSha256 } : {}), at: '2026-11-07T00:00:00Z' }) + '\n')
  }
  if (oldest) ordinary(oldestName, sha('a'))
  return { base, root, options, copy, journal, ordinary, old: path.join(root, oldName), store: path.join(root, '.retired-copies') }
}
function preparedJob(f, state, partial = false) {
  const candidate = planApplicationCopies(f.options).candidates.find(item => item.name === oldName)
  delete candidate.releaseProof // Historical v1 jobs predate both inventories.
  fs.mkdirSync(f.store, { mode: 0o700 })
  const evidencePath = path.join(f.store, ids[0] + '.evidence');fs.mkdirSync(evidencePath, { mode: 0o700 })
  const evidence = ['.chevoink-release.json', '.release-health.json'].map(name => {
    const bytes = fs.readFileSync(path.join(f.old, name));fs.writeFileSync(path.join(evidencePath, name), bytes, { mode: 0o600 })
    return { name, sha256: hash(bytes), preservedAt: path.join(evidencePath, name) }
  })
  const job = { version: 1, operationId: ids[0], state: 'started', ...candidate, evidence }
  const rows = [job]
  if (state !== 'started') {
    fs.renameSync(f.old, path.join(f.store, ids[0]))
    rows.push({ operationId: ids[0], state: 'isolated' })
    if (state === 'deleting') rows.push({ operationId: ids[0], state: 'deleting' })
    if (partial) fs.unlinkSync(path.join(f.store, ids[0], '.chevoink-release.json'))
  }
  const receipt = path.join(f.store, ids[0] + '.jsonl')
  fs.writeFileSync(receipt, rows.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 })
  return { receipt, isolated: path.join(f.store, ids[0]), evidencePath }
}

test('retains current + exact baseline; deletes only proven older copies with raw external evidence', t => {
  const f = fixture(t, true), bytes = fs.readFileSync(path.join(f.old, '.chevoink-release.json'))
  const journal = fs.readFileSync(path.join(f.root, `.release-${sha('c')}.jsonl`))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.status, 'inspected', JSON.stringify(result));assert.deepEqual(result.operations.map(row => row.state), ['deleted', 'deleted'])
  assert(fs.existsSync(path.join(f.root, 'current')));assert(fs.existsSync(path.join(f.root, baseline)))
  assert(!fs.existsSync(f.old));assert(!fs.existsSync(path.join(f.root, oldestName)))
  assert.deepEqual(fs.readFileSync(path.join(f.root, `.release-${sha('c')}.jsonl`)), journal)
  const receipt = fs.readFileSync(path.join(f.store, ids[1] + '.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(receipt[0].name, oldName);assert.deepEqual(receipt.map(row => row.state), ['started', 'isolated', 'deleting', 'deleted'])
  const preserved = receipt[0].evidence.find(item => item.name === '.chevoink-release.json')
  assert.deepEqual(fs.readFileSync(preserved.preservedAt), bytes);assert.equal(preserved.sha256, hash(bytes))
})

test('unknown release, maintenance and migrated-original symlinks remain opaque and untouched', t => {
  const f = fixture(t), target = path.join(f.base, 'migrated-original');fs.mkdirSync(target);fs.writeFileSync(path.join(target, 'sentinel'), 'keep')
  const migrated = `previous-${sha('e')}-for-${sha('b')}`;link(target, path.join(f.root, migrated))
  fs.mkdirSync(path.join(f.root, 'release-' + sha('e')));fs.mkdirSync(path.join(f.root, 'maintenance-' + sha('f')))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.status, 'inspected', JSON.stringify(result));assert.equal(result.operations[0].state, 'deleted')
  assert.equal(result.skipped.find(item => item.name === migrated).reason, 'migrated_or_symbolic_link')
  assert.equal(result.skipped.find(item => item.name.startsWith('maintenance')).reason, 'maintenance_not_implemented')
  assert.equal(fs.readFileSync(path.join(target, 'sentinel'), 'utf8'), 'keep');assert(fs.lstatSync(path.join(f.root, migrated)).isSymbolicLink())
})

for (const field of ['marker', 'journal']) test(`rejects unproven ${field} without mutation`, t => {
  const f = fixture(t)
  if (field === 'marker') json(path.join(f.old, '.chevoink-release.json'), { revision: sha('a'), archiveSha256: 'f'.repeat(64) })
  else {
    fs.renameSync(f.old, path.join(f.root, `previous-${sha('b')}-for-${sha('f')}`))
    f.old = path.join(f.root, `previous-${sha('b')}-for-${sha('f')}`)
    f.journal(sha('f'), ['switched', 'healthy'])
  }
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert(fs.existsSync(f.old));assert.equal(result.skipped.length, 1)
})

test('ambiguous current baseline blocks the whole round', t => {
  const f = fixture(t);f.copy(`previous-${sha('e')}-for-${sha('d')}`, sha('e'))
  assert.deepEqual(pruneApplicationCopies(f.options), { status: 'skipped', reason: 'COPY_BASELINE_AMBIGUOUS' });assert(fs.existsSync(f.old))
})

test('noncanonical root and changed owner are rejected', t => {
  const f = fixture(t)
  assert.equal(pruneApplicationCopies({ ...f.options, root: f.root + path.sep }).reason, 'COPY_ROOT_INVALID')
  assert.equal(pruneApplicationCopies({ ...f.options, uid: f.options.uid + 1 }).reason, 'COPY_ROOT_INVALID')
})

test('nested same-device bind mount rejects old source copy', t => {
  const f = fixture(t);fs.mkdirSync(path.join(f.old, 'mounted'))
  const options = { ...f.options, mountinfo: () => f.options.mountinfo() + mount(path.join(f.old, 'mounted')) }
  const result = pruneApplicationCopies(options)
  assert.equal(result.operations.length, 0);assert.equal(result.skipped[0].reason, 'COPY_NESTED_MOUNT');assert(fs.existsSync(f.old))
})

for (const entry of ['.env', 'uploads', 'native', 'logs', 'PGDATA', 'unrecognized-runtime.log', 'backup-data']) test(`protects runtime data ${entry}`, t => {
  const f = fixture(t), destination = path.join(f.old, entry)
  if (entry === '.env' || entry.endsWith('.log')) fs.writeFileSync(destination, 'private')
  else fs.mkdirSync(destination)
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert.equal(result.skipped[0].reason, 'COPY_PROTECTED_DATA');assert(fs.existsSync(destination))
})

for (const kind of ['cwd', 'argument', 'other-user-readable']) test(`protects running ${kind} reference without leaking command line`, t => {
  const f = fixture(t), secret = 'DO_NOT_OUTPUT_CREDENTIAL'
  const processRow = { pid: 42, cwd: kind === 'cwd' ? f.old : f.base, args: kind === 'cwd' ? [secret] : ['node', '--import=' + path.join(f.old, 'source.js'), secret], node: kind !== 'other-user-readable' }
  const result = pruneApplicationCopies({ ...f.options, processes: () => [processRow] })
  assert.equal(result.operations.length, 0);assert.equal(result.skipped[0].reason, 'COPY_PROCESS_REFERENCE');assert(!JSON.stringify(result).includes(secret))
})

test('dependency symlink from kept current protects target copy', t => {
  const f = fixture(t);link(f.old, path.join(f.root, 'current', 'node_modules'))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert.equal(result.skipped[0].reason, 'COPY_DEPENDENCY_REFERENCE');assert(fs.existsSync(f.old))
})

test('external Node cwd dependency symlink protects target copy', t => {
  const f = fixture(t), cwd = path.join(f.base, 'external-node');fs.mkdirSync(cwd);link(f.old, path.join(cwd, 'node_modules'))
  const result = pruneApplicationCopies({ ...f.options, processes: () => [{ pid: 42, cwd, args: ['node'], node: true }] })
  assert.equal(result.operations.length, 0);assert.equal(result.skipped[0].reason, 'COPY_DEPENDENCY_REFERENCE')
})

test('changing keepers after preparation defers the original UUID before any rename', t => {
  const f = fixture(t);let calls = 0
  const options = { ...f.options, processes: () => {
    if (++calls === 4) json(path.join(f.root, 'current', '.chevoink-release.json'), { revision: sha('d'), archiveSha256: 'e'.repeat(64) })
    return []
  } }
  const result = pruneApplicationCopies(options)
  assert.equal(result.operations[0].state, 'deferred');assert.equal(result.operations[0].reason, 'COPY_KEEPERS_CHANGED');assert(fs.existsSync(f.old))
  assert(fs.existsSync(path.join(f.store, ids[0] + '.jsonl')))
})

for (const progress of ['started', 'isolated', 'deleting']) test(`unproven legacy UUID defers ${progress} before enumerating any new copies`, t => {
  const f = fixture(t, true), job = preparedJob(f, progress, progress === 'deleting')
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.status, 'recovered');assert.deepEqual(result.operations, [{ operationId: ids[0], state: 'deferred', reason: 'COPY_FULL_PROOF_REQUIRED' }])
  assert(fs.existsSync(progress === 'started' ? f.old : job.isolated));assert(fs.existsSync(path.join(f.root, oldestName)))
  assert(fs.existsSync(path.join(job.evidencePath, '.chevoink-release.json')))
})

test('rename-before-isolated-record crash is reconciled under the same UUID', t => {
  const f = fixture(t), job = preparedJob(f, 'started');fs.renameSync(f.old, job.isolated)
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.status, 'recovered');assert.equal(result.operations[0].reason, 'COPY_FULL_PROOF_REQUIRED');assert(fs.existsSync(job.isolated))
})

test('after-delete-before-terminal-record crash reconciles absence only with preserved evidence', t => {
  const f = fixture(t), job = preparedJob(f, 'deleting');fs.rmSync(job.isolated, { recursive: true })
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations[0].state, 'absent_reconciled')
})

test('missing quarantine evidence prevents absent reconciliation', t => {
  const f = fixture(t), job = preparedJob(f, 'deleting');fs.rmSync(job.isolated, { recursive: true });fs.unlinkSync(path.join(job.evidencePath, '.chevoink-release.json'))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations[0].state, 'deferred');assert.notEqual(result.operations[0].reason, undefined)
})

test('mounted quarantine or evidence tree defers recovery without following it', t => {
  const f = fixture(t), job = preparedJob(f, 'isolated')
  const result = pruneApplicationCopies({ ...f.options, mountinfo: () => f.options.mountinfo() + mount(job.evidencePath) })
  assert.equal(result.status, 'skipped');assert.equal(result.reason, 'COPY_NESTED_MOUNT');assert(fs.existsSync(job.isolated))
})

test('unknown quarantine entry and corrupt/torn receipt remain untouched', t => {
  const f = fixture(t), job = preparedJob(f, 'isolated');fs.appendFileSync(job.receipt, '{"operationId":')
  assert.equal(pruneApplicationCopies(f.options).status, 'skipped');assert(fs.existsSync(job.isolated))
  fs.mkdirSync(path.join(f.store, 'unknown-target'))
  assert.equal(pruneApplicationCopies(f.options).reason, 'COPY_QUARANTINE_UNKNOWN');assert(fs.existsSync(job.isolated))
})

test('process reference appearing after isolation defers deletion', t => {
  const f = fixture(t), job = preparedJob(f, 'isolated')
  const result = pruneApplicationCopies({ ...f.options, processes: () => [{ pid: 10, cwd: job.isolated, args: ['node'], node: true }] })
  assert.equal(result.operations[0].reason, 'COPY_PROCESS_REFERENCE');assert(fs.existsSync(job.isolated))
})

test('recognizable live Node with unreadable cwd blocks snapshot; readable same-UID nonNode protects refs', t => {
  const f = fixture(t), proc = path.join(f.base, 'proc');fs.mkdirSync(proc)
  const pid = path.join(proc, '42');fs.mkdirSync(pid)
  fs.writeFileSync(path.join(pid, 'status'), `State:\tS\nUid:\t${f.options.uid}\t${f.options.uid}\n`)
  fs.writeFileSync(path.join(pid, 'comm'), 'node\n');fs.writeFileSync(path.join(pid, 'cmdline'), 'node\0source.js\0')
  assert.throws(() => readProcessReferences(f.options.uid, proc), { code: 'COPY_NODE_PROCESS_UNREADABLE' })
  fs.writeFileSync(path.join(pid, 'comm'), 'bash\n');fs.writeFileSync(path.join(pid, 'cmdline'), 'bash\0');link(f.old, path.join(pid, 'cwd'))
  fs.mkdirSync(path.join(pid, 'fd'));fs.writeFileSync(path.join(pid, 'maps'), '')
  const rows = readProcessReferences(f.options.uid, proc)
  assert.equal(rows[0].node, false);assert.equal(rows[0].cwd, f.old)
  assert.equal(pruneApplicationCopies({ ...f.options, processes: () => rows }).skipped[0].reason, 'COPY_PROCESS_REFERENCE')
})

test('mountinfo requires a parseable complete snapshot and decodes escaped paths', () => {
  assert.throws(() => parseMountinfo(''), { code: 'COPY_MOUNTS_UNAVAILABLE' })
  assert.throws(() => parseMountinfo('garbage'), { code: 'COPY_MOUNTS_UNAVAILABLE' })
  assert.deepEqual(parseMountinfo(mount(path.resolve(os.tmpdir(), 'with space'))), [path.resolve(os.tmpdir(), 'with space')])
})

test('kernel lock proof binds flock type, owning parent PID and exact device/inode', () => {
  const value = { dev: 0x801n, ino: 456n }, line = '1: FLOCK ADVISORY WRITE 123 08:01:456 0 EOF\n'
  assert.equal(lockIsHeld(line, 123, value), true);assert.equal(lockIsHeld(line, 124, value), false)
  assert.equal(lockIsHeld(line.replace('FLOCK', 'POSIX'), 123, value), false)
  assert.equal(lockIsHeld(line, 123, { ...value, ino: 457n }), false)
})

test('production CLI rejects arbitrary root options before reading host state', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./prune-application-copies.mjs', import.meta.url)), '--root', os.tmpdir()], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 1);assert.deepEqual(JSON.parse(result.stdout), { status: 'skipped', reason: 'COPY_CLI_ARGUMENTS_INVALID' })
})


test('an unregistered dependency link protects the source and external target', t => {
  const f = fixture(t), target = path.join(f.base, 'external-dependency');fs.mkdirSync(target)
  fs.writeFileSync(path.join(target, 'keep.js'), 'keep')
  link(target, path.join(f.old, 'node_modules'))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert(fs.existsSync(f.old))
  assert.equal(fs.readFileSync(path.join(target, 'keep.js'), 'utf8'), 'keep')
})

test('completed receipt with an unexpected surviving quarantine remains unknown', t => {
  const f = fixture(t), job = preparedJob(f, 'isolated')
  fs.appendFileSync(job.receipt, JSON.stringify({ operationId: ids[0], state: 'deleted' }) + '\n')
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.reason, 'COPY_QUARANTINE_UNKNOWN');assert(fs.existsSync(job.isolated))
})


for (const entry of ['backups', 'uploads', 'logs', 'PGDATA', 'investigation', 'evidence', 'local-diagnostics', 'native', '.env']) test(`nested runtime or investigation data ${entry} preserves the entire copy`, t => {
  const f = fixture(t), directory = path.join(f.old, 'api', entry)
  fs.mkdirSync(path.dirname(directory), { recursive: true })
  const sentinel = entry === '.env' ? directory : path.join(directory, 'sentinel')
  if (entry !== '.env') fs.mkdirSync(directory)
  fs.writeFileSync(sentinel, 'preserve original bytes')
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert.equal(result.skipped[0].reason, 'COPY_PROTECTED_DATA')
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'preserve original bytes');assert(fs.existsSync(f.old))
})

for (const entry of ['evidence', 'investigation', 'local-diagnostics']) test(`top-level ${entry} is evidence, not disposable metadata`, t => {
  const f = fixture(t), directory = path.join(f.old, entry);fs.mkdirSync(directory)
  fs.writeFileSync(path.join(directory, 'sentinel'), 'keep')
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert.equal(result.skipped[0].reason, 'COPY_PROTECTED_DATA')
  assert.equal(fs.readFileSync(path.join(directory, 'sentinel'), 'utf8'), 'keep')
})

for (const progress of ['isolated', 'deleting']) test(`nested protected data blocks same-UUID ${progress} recovery`, t => {
  const f = fixture(t), job = preparedJob(f, progress, progress === 'deleting')
  const directory = path.join(job.isolated, 'api', 'evidence');fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(path.join(directory, 'sentinel'), 'keep after isolation')
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.status, 'recovered');assert.equal(result.operations[0].state, 'deferred')
  assert.equal(result.operations[0].reason, 'COPY_PROTECTED_DATA')
  assert.equal(fs.readFileSync(path.join(directory, 'sentinel'), 'utf8'), 'keep after isolation')
})

test('root-link-mediated dependency remains opaque and blocks deletion of its real source target', t => {
  const f = fixture(t), module = path.join(f.old, 'node_modules');fs.mkdirSync(module)
  fs.writeFileSync(path.join(module, 'sentinel.js'), 'still imported')
  const alias = path.join(f.root, 'alias');link(f.old, alias)
  link(path.join(alias, 'node_modules'), path.join(f.root, 'current', 'node_modules'))
  const result = pruneApplicationCopies(f.options)
  assert.deepEqual(result, { status: 'skipped', reason: 'COPY_DEPENDENCY_ROOT_LINK_UNVERIFIED' })
  assert.equal(fs.readFileSync(path.join(module, 'sentinel.js'), 'utf8'), 'still imported')
  assert(fs.lstatSync(alias).isSymbolicLink());assert(fs.existsSync(f.old))
})


for (const argument of ['entry', 'require-equals', 'require-next', 'import-equals', 'short-require']) test(`relative Node ${argument} path protects its original source copy`, t => {
  const f = fixture(t), relative = path.join(oldName, 'api', 'server.js')
  fs.mkdirSync(path.join(f.old, 'api'), { recursive: true });fs.writeFileSync(path.join(f.old, 'api', 'server.js'), 'keep active code')
  const args = argument === 'entry' ? ['node', relative]
    : argument === 'require-equals' ? ['node', '--require=' + relative, '-e', 'void 0']
      : argument === 'require-next' ? ['node', '--require', relative, '-e', 'void 0']
        : argument === 'short-require' ? ['node', '-r' + relative, '-e', 'void 0']
          : ['node', '--import=' + relative, '-e', 'void 0']
  const result = pruneApplicationCopies({ ...f.options, processes: () => [{ pid: 42, cwd: f.root, args, node: true }] })
  assert.equal(result.operations.length, 0);assert.equal(result.skipped[0].reason, 'COPY_PROCESS_REFERENCE')
  assert.equal(fs.readFileSync(path.join(f.old, 'api', 'server.js'), 'utf8'), 'keep active code')
})

test('relative Node entry through opaque root alias also fails closed without following its target', t => {
  const f = fixture(t);link(f.old, path.join(f.root, 'alias'))
  const result = pruneApplicationCopies({ ...f.options, processes: () => [{ pid: 42, cwd: f.root, args: ['node', path.join('alias', 'source.js')], node: true }] })
  assert.equal(result.operations.length, 0)
  assert.equal(result.skipped.find(item => item.name === oldName).reason, 'COPY_PROCESS_ROOT_LINK_UNVERIFIED')
  assert.equal(fs.readFileSync(path.join(f.old, 'source.js'), 'utf8'), 'export const version = 1\n')
})


function cacheFixture(t, linked = false) {
  const f = fixture(t, false, true, linked), cache = path.join(f.old, 'node_modules')
  fs.mkdirSync(path.join(f.old, 'plan', 'evidence'), { recursive: true })
  fs.writeFileSync(path.join(f.old, 'plan', 'evidence', 'sentinel.json'), '{"preserve":true}\n')
  fs.chmodSync(path.join(f.old, 'api'), 0o775)
  fs.writeFileSync(path.join(f.old, 'api', 'source.js'), 'source must remain')
  json(path.join(f.old, '.release-migration-before.json'), { catalog: 'before' })
  json(path.join(f.old, '.release-migration-after.json'), { catalog: 'after' })
  for (const directory of [path.join(f.root, 'current', 'node_modules')]) {
    fs.mkdirSync(path.join(directory, 'pkg'), { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(directory, 'pkg', 'index.js'), 'dependency bytes')
    fs.mkdirSync(path.join(directory, 'empty'), { mode: 0o700 })
  }
  return { ...f, cache }
}
function retainedSource(directory) {
  const records = []
  function walk(directory) {
    for (const name of fs.readdirSync(directory).filter(name => name !== 'node_modules')) {
      const file = path.join(directory, name), value = fs.lstatSync(file, { bigint: true })
      records.push({ path: file, dev: String(value.dev), ino: String(value.ino), mode: String(value.mode), ...(value.isFile() ? { sha256: hash(fs.readFileSync(file)) } : {}) })
      if (value.isDirectory() && !value.isSymbolicLink()) walk(file)
    }
  }
  walk(directory);return records
}
function cacheJournal(f) {
  const receipt = path.join(f.store, ids[0] + '.jsonl')
  return { receipt, rows: fs.readFileSync(receipt, 'utf8').trim().split('\n').map(JSON.parse), isolated: path.join(f.store, ids[0]), manifest: path.join(f.store, ids[0] + '.cache-manifest.json') }
}
function preparedCacheJob(f, progress = 'isolated') {
  const receipt = path.join(f.store, ids[0] + '.jsonl'), isolated = path.join(f.store, ids[0])
  const processes = () => (progress === 'started' ? fs.existsSync(receipt) : fs.existsSync(isolated))
    ? [{ pid: 43, cwd: progress === 'started' ? f.old : isolated, args: ['node'], node: true }] : []
  const result = pruneApplicationCopies({ ...f.options, processes })
  assert.equal(result.operations?.[0]?.state, 'deferred', JSON.stringify(result))
  assert.equal(result.operations[0].reason, 'COPY_PROCESS_REFERENCE')
  const job = cacheJournal(f)
  if (progress === 'deleting') fs.appendFileSync(job.receipt, JSON.stringify({ operationId: ids[0], kind: 'dependency_cache', state: 'deleting' }) + '\n')
  return { ...job, progress }
}

test('cache-only deletion leaves source, protected evidence and four metadata files at their original paths and hashes', t => {
  const f = cacheFixture(t), original = retainedSource(f.old)
  const current = retainedSource(path.join(f.root, 'current', 'node_modules')), keptBaseline = retainedSource(path.join(f.root, baseline, 'node_modules'))
  assert.equal(planApplicationCopies(f.options).candidates.length, 0)
  assert.equal(planDependencyCaches(f.options).candidates[0].cache.name, 'node_modules')
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.status, 'inspected', JSON.stringify(result));assert.equal(result.operations.length, 1)
  assert.equal(result.operations[0].kind, 'dependency_cache');assert.equal(result.operations[0].scope, 'node_modules_only')
  assert.equal(result.operations[0].state, 'deleted');assert.equal(result.operations[0].cacheLogicalFileBytes, String(Buffer.byteLength('dependency bytes')))
  assert.equal(result.operations[0].sourceRetained, true);assert(!fs.existsSync(f.cache));assert.deepEqual(retainedSource(f.old), original)
  assert.deepEqual(retainedSource(path.join(f.root, 'current', 'node_modules')), current)
  assert.deepEqual(retainedSource(path.join(f.root, baseline, 'node_modules')), keptBaseline)
  const journal = cacheJournal(f), manifest = JSON.parse(fs.readFileSync(journal.manifest, 'utf8'))
  assert.deepEqual(journal.rows.map(row => row.state), ['started', 'isolated', 'deleting', 'deleted'])
  assert(journal.rows.every(row => row.kind === 'dependency_cache'))
  assert.equal(journal.rows[0].manifest.sha256, hash(fs.readFileSync(journal.manifest)))
  assert.equal(journal.rows[0].evidence.length, 4);assert.equal(manifest.entries.length, 3)
  assert(fs.statSync(journal.receipt).size < 2097152)
})

for (const kind of ['marker', 'journal', 'process', 'cross-dependency']) test(`cache-only common ${kind} qualification cannot be bypassed by a full-copy failure`, t => {
  const f = cacheFixture(t);let options = f.options
  if (kind === 'marker') json(path.join(f.old, '.chevoink-release.json'), { revision: sha('a'), archiveSha256: 'f'.repeat(64) })
  const candidate = kind === 'journal' ? `previous-${sha('b')}-for-${sha('f')}` : oldName
  if (kind === 'journal') {
    fs.renameSync(f.old, path.join(f.root, candidate))
    f.cache = path.join(f.root, candidate, 'node_modules')
    f.journal(sha('f'), ['switched', 'healthy'])
  }
  if (kind === 'process') options = { ...options, processes: () => [{ pid: 42, cwd: f.root, args: ['node', path.join(oldName, 'api', 'source.js')], node: true }] }
  if (kind === 'cross-dependency') { const destination = path.join(f.root, 'current', 'node_modules');fs.rmSync(destination, { recursive: true });link(f.cache, destination) }
  const result = pruneApplicationCopies(options)
  assert.equal(result.operations.length, 0);assert(fs.existsSync(path.join(f.cache, 'pkg', 'index.js')))
  assert(result.skipped.some(item => item.name === candidate && item.kind === 'dependency_cache'))
})

test('cache-only keeps current and exact-baseline caches and skips unknown and migrated roots', t => {
  const f = cacheFixture(t), unknown = path.join(f.root, 'release-' + sha('e'));fs.mkdirSync(unknown)
  const target = path.join(f.base, 'original-copy');fs.mkdirSync(target);fs.mkdirSync(path.join(target, 'node_modules'))
  link(target, path.join(f.root, `previous-${sha('e')}-for-${sha('b')}`))
  const plan = planDependencyCaches(f.options)
  assert.deepEqual(plan.candidates.map(item => item.name), [oldName])
  assert(fs.existsSync(path.join(target, 'node_modules')));assert(fs.existsSync(unknown))
})

test('cache-only never follows a node_modules root symlink', t => {
  const f = cacheFixture(t), target = path.join(f.base, 'external-cache');fs.renameSync(f.cache, target);link(target, f.cache)
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert(result.skipped.some(item => item.kind === 'dependency_cache' && item.reason === 'COPY_OWNER_OR_PATH_CHANGED'))
  assert.equal(fs.readFileSync(path.join(target, 'pkg', 'index.js'), 'utf8'), 'dependency bytes')
})

test('cache-only refuses nested same-device mounts without traversing or renaming the cache', t => {
  const f = cacheFixture(t), options = { ...f.options, mountinfo: () => f.options.mountinfo() + mount(path.join(f.cache, 'pkg')) }
  const result = pruneApplicationCopies(options)
  assert.equal(result.operations.length, 0);assert(result.skipped.some(item => item.kind === 'dependency_cache' && item.reason === 'COPY_NESTED_MOUNT'))
  assert(fs.existsSync(f.cache))
})

for (const name of ['evidence', 'investigation', 'logs', '.git', 'PGDATA', '.env']) test(`cache-only strict recursive guard preserves nested ${name}`, t => {
  const f = cacheFixture(t), file = path.join(f.cache, 'pkg', name)
  if (name === '.env') fs.writeFileSync(file, 'private fixture')
  else { fs.mkdirSync(file);fs.writeFileSync(path.join(file, 'sentinel'), 'preserve') }
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert(result.skipped.some(item => item.kind === 'dependency_cache' && item.reason === 'COPY_PROTECTED_DATA'))
  assert(fs.existsSync(file))
})

for (const kind of ['parent', 'cache']) test(`cache-only binds the ${kind} inode before isolation`, t => {
  const f = cacheFixture(t);let changed = false
  const processes = () => {
    if (!changed && fs.existsSync(path.join(f.store, ids[0] + '.jsonl'))) {
      changed = true
      if (kind === 'cache') { fs.renameSync(f.cache, path.join(f.base, 'original-cache'));fs.mkdirSync(f.cache) }
      else {
        const saved = path.join(f.base, 'original-source');fs.renameSync(f.old, saved);fs.mkdirSync(f.old)
        for (const name of ['.chevoink-release.json', '.release-health.json', '.release-migration-before.json', '.release-migration-after.json']) fs.copyFileSync(path.join(saved, name), path.join(f.old, name))
      }
    }
    return []
  }
  const result = pruneApplicationCopies({ ...f.options, processes })
  assert.equal(result.operations[0].state, 'deferred')
  assert.equal(result.operations[0].reason, kind === 'cache' ? 'CACHE_IDENTITY_CHANGED' : 'CACHE_PARENT_IDENTITY_CHANGED')
  assert(fs.existsSync(kind === 'cache' ? path.join(f.base, 'original-cache') : path.join(f.base, 'original-source')))
})

test('cache-only binds the quarantine inode after isolation', t => {
  const f = cacheFixture(t);let changed = false
  const isolated = path.join(f.store, ids[0])
  const result = pruneApplicationCopies({ ...f.options, processes: () => {
    if (!changed && fs.existsSync(isolated)) { changed = true;fs.renameSync(isolated, path.join(f.base, 'original-cache'));fs.mkdirSync(isolated);fs.writeFileSync(path.join(isolated, 'sentinel'), 'replacement') }
    return []
  } })
  assert.equal(result.operations[0].state, 'deferred');assert.equal(result.operations[0].reason, 'CACHE_IDENTITY_CHANGED')
  assert.equal(fs.readFileSync(path.join(isolated, 'sentinel'), 'utf8'), 'replacement')
})

for (const kind of ['keeper', 'marker', 'fourth-metadata']) test(`cache-only refuses a ${kind} change after registration`, t => {
  const f = cacheFixture(t);let changed = false
  const result = pruneApplicationCopies({ ...f.options, processes: () => {
    if (!changed && fs.existsSync(path.join(f.store, ids[0] + '.jsonl'))) {
      changed = true
      if (kind === 'keeper') json(path.join(f.root, 'current', '.chevoink-release.json'), { revision: sha('d'), archiveSha256: 'e'.repeat(64) })
      if (kind === 'marker') json(path.join(f.old, '.chevoink-release.json'), { revision: sha('b'), archiveSha256: 'e'.repeat(64) })
      if (kind === 'fourth-metadata') json(path.join(f.old, '.release-migration-after.json'), { catalog: 'changed' })
    }
    return []
  } })
  assert.equal(result.operations[0].state, 'deferred');assert.equal(result.operations[0].reason, kind === 'keeper' ? 'COPY_KEEPERS_CHANGED' : 'CACHE_PARENT_METADATA_CHANGED')
  assert(fs.existsSync(f.cache))
})

for (const progress of ['started', 'isolated', 'deleting']) test(`cache-only same UUID resumes ${progress} and retains protected source`, t => {
  const f = cacheFixture(t), original = retainedSource(f.old), job = preparedCacheJob(f, progress)
  if (progress === 'deleting') fs.unlinkSync(path.join(job.isolated, 'pkg', 'index.js'))
  f.ordinary(oldestName, sha('a'))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.status, 'recovered');assert.equal(result.operations.length, 1);assert.equal(result.operations[0].operationId, ids[0])
  assert.equal(result.operations[0].kind, 'dependency_cache');assert.equal(result.operations[0].state, 'deleted')
  assert(!fs.existsSync(f.cache));assert(!fs.existsSync(job.isolated));assert.deepEqual(retainedSource(f.old), original)
  assert(fs.existsSync(path.join(f.root, oldestName)))
})

for (const change of ['missing-before-deleting', 'unknown-entry', 'content', 'file-inode']) test(`cache-only recovery rejects ${change}`, t => {
  const f = cacheFixture(t), job = preparedCacheJob(f, change === 'missing-before-deleting' ? 'isolated' : 'deleting')
  const file = path.join(job.isolated, 'pkg', 'index.js')
  if (change === 'missing-before-deleting') fs.unlinkSync(file)
  if (change === 'unknown-entry') fs.writeFileSync(path.join(job.isolated, 'unknown.js'), 'not registered')
  if (change === 'content') fs.writeFileSync(file, 'changed content')
  if (change === 'file-inode') { fs.renameSync(file, path.join(f.base, 'original-module.js'));fs.writeFileSync(file, 'dependency bytes') }
  const result = pruneApplicationCopies(f.options)
  const expected = { 'missing-before-deleting': 'COPY_RUNTIME_ENTRY_MISSING', 'unknown-entry': 'COPY_RUNTIME_UNKNOWN_ENTRY', content: 'COPY_RUNTIME_FILE_CHANGED', 'file-inode': 'COPY_RUNTIME_FILE_CHANGED' }
  assert.equal(result.operations[0].state, 'deferred');assert.equal(result.operations[0].reason, expected[change]);assert(fs.existsSync(job.isolated))
})

test('cache-only recovery rechecks new process references and bind mounts', t => {
  const f = cacheFixture(t), job = preparedCacheJob(f)
  const busy = pruneApplicationCopies({ ...f.options, processes: () => [{ pid: 44, cwd: job.isolated, args: ['node'], node: true }] })
  assert.equal(busy.operations[0].reason, 'COPY_PROCESS_REFERENCE')
  const mounted = pruneApplicationCopies({ ...f.options, mountinfo: () => f.options.mountinfo() + mount(path.join(job.isolated, 'pkg')) })
  assert.equal(mounted.reason ?? mounted.operations[0].reason, 'COPY_NESTED_MOUNT');assert(fs.existsSync(job.isolated))
})

test('cache-only after-delete crash reconciles absence with unchanged original metadata and manifest', t => {
  const f = cacheFixture(t), original = retainedSource(f.old), job = preparedCacheJob(f, 'deleting');fs.rmSync(job.isolated, { recursive: true })
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations[0].state, 'absent_reconciled');assert.equal(result.operations[0].kind, 'dependency_cache')
  assert.deepEqual(retainedSource(f.old), original)
})

test('cache-only never deletes a cache recreated after its terminal receipt', t => {
  const f = cacheFixture(t);assert.equal(pruneApplicationCopies(f.options).operations[0].state, 'deleted')
  fs.mkdirSync(f.cache);fs.writeFileSync(path.join(f.cache, 'sentinel'), 'new unknown cache')
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert(result.skipped.some(item => item.reason === 'CACHE_RECREATED_AFTER_TERMINAL'))
  assert.equal(fs.readFileSync(path.join(f.cache, 'sentinel'), 'utf8'), 'new unknown cache')
  assert.equal(cacheJournal(f).rows.filter(row => row.state === 'started').length, 1)
})

test('cache-only manifest may exceed the legacy 2 MiB receipt limit but is separately pinned and bounded', t => {
  const f = cacheFixture(t), job = preparedCacheJob(f)
  const bytes = Buffer.concat([fs.readFileSync(job.manifest), Buffer.alloc(2097152, 0x20)]);fs.writeFileSync(job.manifest, bytes)
  const rows = job.rows;rows[0].manifest.sha256 = hash(bytes);fs.writeFileSync(job.receipt, rows.map(JSON.stringify).join('\n') + '\n')
  assert(fs.statSync(job.manifest).size > 2097152);assert(fs.statSync(job.receipt).size < 2097152)
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations[0].state, 'deleted', JSON.stringify(result))
})

for (const kind of ['digest', 'size']) test(`cache-only refuses changed manifest ${kind}`, t => {
  const f = cacheFixture(t), job = preparedCacheJob(f)
  if (kind === 'digest') fs.appendFileSync(job.manifest, ' ')
  else {
    // Extending with truncate creates a hole on Linux, exercising the sparse
    // file guard before the manifest size limit. Allocate every byte instead.
    const size = 32 * 1024 * 1024 + 1
    fs.appendFileSync(job.manifest, Buffer.alloc(size - fs.statSync(job.manifest).size, 0x20))
    const stat = fs.statSync(job.manifest, { bigint: true })
    assert.equal(stat.size, BigInt(size))
    if (process.platform === 'linux') assert(stat.blocks * 512n >= stat.size)
  }
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations[0].state, 'deferred');assert.equal(result.operations[0].reason, kind === 'digest' ? 'CACHE_MANIFEST_CHANGED' : 'CACHE_MANIFEST_LIMIT')
  assert(fs.existsSync(job.isolated))
})

test('legacy full-copy receipts cannot be reinterpreted by adding a cache manifest field', t => {
  const f = fixture(t), job = preparedJob(f, 'isolated')
  const rows = fs.readFileSync(job.receipt, 'utf8').trim().split('\n').map(JSON.parse);rows[0].cache = { name: 'node_modules', dev: rows[0].dev, ino: rows[0].ino }
  fs.writeFileSync(job.receipt, rows.map(JSON.stringify).join('\n') + '\n')
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.reason, 'COPY_RECEIPT_INVALID');assert(fs.existsSync(job.isolated))
})


test('an unregistered nested dependency link protects the cache and external target', t => {
  const f = cacheFixture(t), external = path.join(f.base, 'external-dependency');fs.mkdirSync(external)
  fs.writeFileSync(path.join(external, 'sentinel'), 'external bytes');link(external, path.join(f.cache, 'linked-package'))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 0);assert(fs.existsSync(f.cache))
  assert.equal(fs.readFileSync(path.join(external, 'sentinel'), 'utf8'), 'external bytes')
})

test('cache-only recovery refuses a changed registered symlink', t => {
  const f = cacheFixture(t, true), second = path.join(f.base, 'link-second')
  fs.mkdirSync(second)
  const job = preparedCacheJob(f, 'deleting'), saved = path.join(job.isolated, 'linked-package')
  fs.unlinkSync(saved);link(second, saved)
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations[0].state, 'deferred');assert(fs.existsSync(job.isolated))
  assert(fs.existsSync(path.join(job.isolated, 'pkg')));assert(fs.existsSync(second))
})

test('cache-only recovery refuses a replacement parent even when its metadata bytes match', t => {
  const f = cacheFixture(t), job = preparedCacheJob(f), saved = path.join(f.base, 'original-parent');fs.renameSync(f.old, saved);fs.mkdirSync(f.old)
  for (const name of ['.chevoink-release.json', '.release-health.json', '.release-migration-before.json', '.release-migration-after.json']) fs.copyFileSync(path.join(saved, name), path.join(f.old, name))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations[0].reason, 'CACHE_PARENT_IDENTITY_CHANGED');assert(fs.existsSync(job.isolated));assert(fs.existsSync(saved))
})

test('cache-only recovery refuses missing original metadata before reconciling a deleted cache', t => {
  const f = cacheFixture(t), job = preparedCacheJob(f, 'deleting');fs.rmSync(job.isolated, { recursive: true });fs.unlinkSync(path.join(f.old, '.release-migration-after.json'))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations[0].state, 'deferred');assert.equal(result.operations[0].reason, 'CACHE_PARENT_METADATA_CHANGED')
})

test('an orphan cache manifest never authorizes fresh cache deletion', t => {
  const f = cacheFixture(t);fs.mkdirSync(f.store, { mode: 0o700 })
  json(path.join(f.store, ids[0] + '.cache-manifest.json'), { version: 1, kind: 'dependency_cache' })
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.reason, 'COPY_QUARANTINE_UNKNOWN');assert(fs.existsSync(f.cache))
})

test('default mode survives the flock round trip and conflicting arguments are rejected', () => {
  for (const args of [[], ['--dry-run'], ['--apply']]) {
    const parent = pruneArguments(args), child = pruneArguments(parent.childArgs)
    assert.equal(parent.held, false);assert.equal(child.held, true)
    assert.equal(parent.apply, args[0] === '--apply');assert.equal(child.apply, parent.apply)
    assert.deepEqual(child.childArgs, parent.childArgs)
  }
  for (const args of [['--apply', '--dry-run'], ['--force'], ['--held-release-lock', '--apply', '--root']]) {
    assert.throws(() => pruneArguments(args), { code: 'COPY_CLI_ARGUMENTS_INVALID' })
  }
})

for (const scope of ['application_copy', 'node_modules_only']) test('preview leaves no receipt or quarantine for ' + scope, t => {
  const f = scope === 'application_copy' ? fixture(t) : cacheFixture(t)
  const before = retainedSource(f.root), options = { ...f.options, uuid: () => assert.fail('preview allocated a UUID') }
  delete options.apply
  const result = pruneApplicationCopies(options)
  assert.equal(result.status, 'preview', JSON.stringify(result));assert.equal(result.candidates.length, 1)
  assert.equal(result.candidates[0].scope, scope);assert.equal(result.candidates[0].name, oldName)
  assert(BigInt(result.candidates[0].logicalFileBytes) > 0n)
  assert.deepEqual(retainedSource(f.root), before);assert.equal(fs.existsSync(f.store), false)
  if (f.cache) assert.equal(fs.readFileSync(path.join(f.cache, 'pkg', 'index.js'), 'utf8'), 'dependency bytes')
})

test('preview reports the pending UUID without a resume or a new plan', t => {
  const f = fixture(t, true), job = preparedJob(f, 'isolated'), before = retainedSource(f.root)
  const result = pruneApplicationCopies({ ...f.options, apply: false })
  assert.equal(result.status, 'preview');assert.deepEqual(result.candidates, [])
  assert.equal(result.pending[0].operationId, ids[0]);assert.equal(result.pending[0].state, 'isolated')
  assert.deepEqual(retainedSource(f.root), before);assert(fs.existsSync(job.isolated))
})

for (const change of ['missing', 'shared', 'symlink', 'empty', 'unhealthy']) test('incomplete independent rollback stops both scopes: ' + change, t => {
  const f = cacheFixture(t), file = path.join(f.root, baseline, 'node_modules/tsx/dist/loader.mjs')
  if (change === 'missing') fs.unlinkSync(file)
  if (change === 'shared') fs.linkSync(file, path.join(f.old, 'alias.js'))
  if (change === 'symlink') {
    const saved = path.join(f.base, 'original-loader')
    fs.renameSync(path.dirname(file), saved);link(saved, path.dirname(file))
  }
  if (change === 'empty') fs.truncateSync(file)
  if (change === 'unhealthy') json(path.join(f.root, baseline, '.release-health.json'), { success: false })
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.status, 'skipped');assert(fs.existsSync(f.cache));assert(!fs.existsSync(f.store))
})

for (const scope of ['copy', 'cache']) test('shared inode prevents reclamation: ' + scope, t => {
  const f = scope === 'copy' ? fixture(t) : cacheFixture(t)
  const target = f.cache ? path.join(f.cache, 'pkg', 'index.js') : path.join(f.old, 'source.js')
  fs.linkSync(target, path.join(f.base, 'held'))
  const result = pruneApplicationCopies(f.options)
  assert(result.skipped.some(row => row.reason === 'COPY_SHARED_FILE'));assert(fs.existsSync(target))
})

test('sparse artifacts are never counted as reclaimable regular files', t => {
  for (const blocks of [undefined, 0n, 1n]) {
    assert.throws(() => independentFile({ isFile: () => true, nlink: 1n, size: 8192n, blocks }, 'linux'), { code: 'COPY_SPARSE_OR_UNVERIFIED' })
  }
  if (process.platform !== 'linux') return
  const f = fixture(t), file = path.join(f.old, 'hole.bin')
  fs.writeFileSync(file, '');fs.truncateSync(file, 16 * 1024 * 1024)
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.skipped[0].reason, 'COPY_SPARSE_OR_UNVERIFIED');assert(fs.existsSync(file))
})

for (const field of ['fd', 'maps', 'unreadable']) test('process snapshot accounts for ' + field + ' without recording its contents', t => {
  const f = fixture(t), proc = path.join(f.base, 'proc'), pid = path.join(proc, '49')
  fs.mkdirSync(path.join(pid, 'fd'), { recursive: true })
  fs.writeFileSync(path.join(pid, 'status'), 'State:\tS\nUid:\t' + f.options.uid + '\n')
  fs.writeFileSync(path.join(pid, 'comm'), 'node\n');fs.writeFileSync(path.join(pid, 'cmdline'), 'node\0secret-path\0')
  link(f.base, path.join(pid, 'cwd'))
  if (field === 'fd') link(f.old, path.join(pid, 'fd', '7'))
  if (field !== 'unreadable') fs.writeFileSync(path.join(pid, 'maps'), field === 'maps' ? '100-200 r-xp 0 08:01 123 ' + path.join(f.old, 'source.js') : '')
  const result = pruneApplicationCopies({ ...f.options, processes: () => readProcessReferences(f.options.uid, proc) })
  if (field === 'unreadable') assert.equal(result.reason, 'COPY_PROCESS_SNAPSHOT_UNAVAILABLE')
  else assert.equal(result.skipped[0].reason, 'COPY_PROCESS_REFERENCE')
  assert(!JSON.stringify(result).includes('secret-path'));assert(fs.existsSync(f.old))
})

test('a runtime source link outside node_modules protects its old target', t => {
  const f = fixture(t)
  link(f.old, path.join(f.root, 'current', 'api'))
  assert.equal(pruneApplicationCopies(f.options).skipped[0].reason, 'COPY_DEPENDENCY_REFERENCE')
  assert(fs.existsSync(f.old))
})

for (const change of ['content', 'new', 'manifest', 'partial', 'keep']) test('full-copy inventory survives interruption: ' + change, t => {
  const f = fixture(t), isolated = path.join(f.store, ids[0]), receipt = isolated + '.jsonl'
  const first = pruneApplicationCopies({ ...f.options, processes: () => fs.existsSync(isolated)
    ? [{ pid: 7, node: false, args: [], cwd: isolated }] : [] })
  assert.equal(first.operations[0].reason, 'COPY_PROCESS_REFERENCE')
  const job = JSON.parse(fs.readFileSync(receipt, 'utf8').split('\n')[0])
  assert.equal(job.version, 2);assert.equal(job.manifest.name, ids[0] + '.copy-manifest.json.gz')
  assert.equal(hash(fs.readFileSync(path.join(f.store, job.manifest.name))), job.manifest.sha256)
  if (change === 'content') fs.writeFileSync(path.join(isolated, 'source.js'), 'replacement')
  if (change === 'new') fs.writeFileSync(path.join(isolated, 'extra.js'), 'new file')
  if (change === 'manifest') fs.appendFileSync(path.join(f.store, job.manifest.name), ' ')
  if (change === 'keep') fs.writeFileSync(path.join(f.root, baseline, 'dist/index.html'), 'modified')
  if (change === 'partial') {
    fs.appendFileSync(receipt, JSON.stringify({ operationId: ids[0], state: 'deleting' }) + '\n')
    fs.unlinkSync(path.join(isolated, 'source.js'))
  }
  const recovered = pruneApplicationCopies(f.options)
  assert.equal(recovered.status, 'recovered');assert.equal(recovered.operations[0].operationId, ids[0])
  if (change === 'partial') {
    assert.equal(recovered.operations[0].state, 'deleted');assert(!fs.existsSync(isolated))
  } else {
    const reason = { content: 'COPY_RUNTIME_FILE_CHANGED', new: 'COPY_RUNTIME_UNKNOWN_ENTRY', manifest: 'CACHE_MANIFEST_CHANGED', keep: 'COPY_KEEPERS_CHANGED' }
    assert.equal(recovered.operations[0].reason, reason[change]);assert(fs.existsSync(isolated))
  }
})

test('a re-created release path cannot receive fresh deletion authority', t => {
  const f = fixture(t)
  assert.equal(pruneApplicationCopies(f.options).operations[0].state, 'deleted')
  f.copy(oldName, sha('b'))
  const again = pruneApplicationCopies(f.options)
  assert.equal(again.operations.length, 0);assert(again.skipped.some(row => row.reason === 'COPY_RECREATED_AFTER_TERMINAL'))
  assert(fs.existsSync(f.old))
})

for (const missing of ['api/app.ts', 'dist/assets/script.js', 'shared/contracts.ts', 'node_modules/express/index.js',
  'node_modules/express/package.json', 'node_modules/.prisma/client/libquery_engine-debian-openssl-3.0.x.so.node',
  'node_modules/pkg/index.js', 'config', 'proof', 'journal']) test('runtime evidence is mandatory for both scopes: ' + missing, t => {
  const f = cacheFixture(t)
  f.ordinary(oldestName, sha('a'))
  if (missing === 'config') fs.unlinkSync(path.join(f.base, 'shared/app.env'))
  else if (missing === 'journal') f.journal(sha('c'))
  else if (missing === 'proof') fs.unlinkSync(path.join(f.root, '.release-' + sha('c') + '.runtime.json.gz'))
  else fs.unlinkSync(path.join(f.root, baseline, missing))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.status, 'skipped', JSON.stringify(result))
  assert(fs.existsSync(f.cache));assert(fs.existsSync(path.join(f.root, oldestName)));assert(!fs.existsSync(f.store))
})

test('runtime verification rejects altered dependencies and foreign configuration links without storing config bytes', t => {
  const f = fixture(t), config = path.join(f.base, 'shared/app.env')
  assert.equal(pruneApplicationCopies({ ...f.options, readConfigLink: () => config + '.other' }).reason, 'COPY_CONFIG_UNVERIFIED')
  fs.writeFileSync(config, 'synthetic-rotated-value')
  assert.equal(pruneApplicationCopies({ ...f.options, apply: false }).status, 'preview')
  fs.writeFileSync(path.join(f.root, baseline, 'node_modules/pkg/index.js'), 'modified')
  assert.equal(pruneApplicationCopies(f.options).reason, 'COPY_KEEPERS_CHANGED')
  assert(!fs.existsSync(f.store))
})

const migrationFile = 'prisma/migrations/20261227080000_ink_assistant/migration.sql'
const iconFile = 'node_modules/lucide-react/dist/esm/icons/database-backup.js'
const executable = 'node_modules/tsx/node_modules/@esbuild/linux-x64/bin/esbuild'
const linkedBinary = 'node_modules/tsx/node_modules/esbuild/bin/esbuild'
function builtRelease(t, { cacheOnly = false, sibling = false, extra, configure } = {}) {
  const f = fixture(t), revision = sha('a'), stage = f.copy('release-' + revision, revision)
  const target = path.join(f.root, oldestName), proof = path.join(f.root, '.release-' + revision + '.runtime.json.gz')
  const journal = path.join(f.root, '.release-' + revision + '.jsonl')
  if (!sibling) fs.mkdirSync(path.join(f.old, 'uploads'))
  if (process.platform !== 'win32') fs.symlinkSync(path.join(f.base, 'shared/app.env'), path.join(stage, '.env'))
  populateRuntime(stage)
  fs.mkdirSync(path.join(stage, 'src'))
  fs.writeFileSync(path.join(stage, 'src/index.ts'), 'export const example = true')
  for (const file of [migrationFile, 'prisma/migrations/20261001_example/rollback.sql', iconFile, iconFile + '.map', executable, ...(extra ? [extra] : [])]) {
    fs.mkdirSync(path.dirname(path.join(stage, file)), { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(stage, file), 'synthetic build output ' + file, { mode: 0o600 })
  }
  fs.mkdirSync(path.dirname(path.join(stage, linkedBinary)), { recursive: true, mode: 0o700 })
  fs.linkSync(path.join(stage, executable), path.join(stage, linkedBinary))
  configure?.(stage)
  f.journal(revision, ['preparing'])
  const runtimeSha256 = recordRuntimeProof(f.options, revision)
  fs.renameSync(stage, target)
  json(path.join(target, '.release-health.json'), { success: true, data: { appEnv: 'production' } })
  json(path.join(target, '.release-migration-before.json'), { catalog: 'before' })
  json(path.join(target, '.release-migration-after.json'), { catalog: 'after' })
  for (const phase of ['prepared', 'migrating', 'migrated', 'stopping', 'stopped', 'switched', 'healthy', 'completed']) {
    fs.appendFileSync(journal, JSON.stringify({ revision, phase, ...(phase === 'prepared' ? { runtimeSha256 } : {}), at: '2026-11-07T00:00:00Z' }) + '\n')
  }
  if (cacheOnly) fs.mkdirSync(path.join(target, 'uploads'))
  return { ...f, target, proof, journalPath: journal, preview: () => pruneApplicationCopies({ ...f.options, apply: false }) }
}

const checkout = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
function withVendor(stage) {
  const pkg = readJson(path.join(checkout, 'package.json')), { packages } = readJson(path.join(checkout, 'package-lock.json'))
  const deps = { braces: pkg.devDependencies.braces }
  const synthetic = readJson(path.join(stage, 'package.json')), lock = readJson(path.join(stage, 'package-lock.json'))
  json(path.join(stage, 'package.json'), { ...synthetic, devDependencies: deps, overrides: { braces: pkg.overrides.braces } })
  Object.assign(lock.packages, { '': { devDependencies: { braces: packages[''].devDependencies.braces } },
    'vendor/braces': packages['vendor/braces'], 'node_modules/braces': packages['node_modules/braces'] })
  json(path.join(stage, 'package-lock.json'), lock)
  fs.cpSync(path.join(checkout, 'vendor/braces'), path.join(stage, 'vendor/braces'), { recursive: true })
  fs.symlinkSync('../vendor/braces', path.join(stage, 'node_modules/braces'))
  fs.mkdirSync(path.join(stage, 'node_modules/.bin'))
  fs.symlinkSync('../tsx/dist/loader.mjs', path.join(stage, 'node_modules/.bin/tsx'))
}

if (process.platform === 'linux') {
  const generatedPrismaEngines = [
    'node_modules/prisma/libquery_engine-debian-openssl-3.0.x.so.node',
    'node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x',
    'node_modules/@prisma/engines/libquery_engine-debian-openssl-3.0.x.so.node',
    'node_modules/.prisma/client/libquery_engine-debian-openssl-3.0.x.so.node',
  ]
  test('seals freshly generated Prisma engines after removing only group/other write bits', t => {
    const contents = new Map()
    const f = builtRelease(t, { configure: stage => {
      for (const relative of generatedPrismaEngines) {
        const file = path.join(stage, relative)
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
        fs.writeFileSync(file, 'generated engine ' + relative)
        fs.chmodSync(file, 0o775)
        contents.set(relative, hash(fs.readFileSync(file)))
      }
    } })
    const rows = new Map(JSON.parse(gunzipSync(fs.readFileSync(f.proof))).entries.map(row => [row[0], row]))
    for (const relative of generatedPrismaEngines) {
      const file = path.join(f.target, relative)
      assert.equal(fs.statSync(file).mode & 0o777, 0o755)
      assert.equal(rows.get(relative)[2] & 0o777, 0o755)
      assert.equal(rows.get(relative)[4], contents.get(relative))
      assert.equal(hash(fs.readFileSync(file)), contents.get(relative))
    }
  })
  test('still rejects unlisted writable runtime files', t => {
    assert.throws(() => builtRelease(t, { configure: stage => {
      fs.chmodSync(path.join(stage, 'node_modules/pkg/index.js'), 0o775)
    } }), { code: 'COPY_RUNTIME_WRITABLE' })
  })
  for (const linkType of ['symbolic', 'hard']) test('rejects a generated engine path linked outside its fresh stage: ' + linkType, t => {
    let outside
    assert.throws(() => builtRelease(t, { configure: stage => {
      const file = path.join(stage, generatedPrismaEngines[3])
      outside = path.join(path.dirname(stage), 'untouched-engine')
      fs.writeFileSync(outside, 'outside fixture')
      fs.chmodSync(outside, 0o775)
      fs.unlinkSync(file)
      if (linkType === 'symbolic') fs.symlinkSync(outside, file)
      else fs.linkSync(outside, file)
    } }), { code: 'COPY_RUNTIME_UNVERIFIED' })
    assert.equal(fs.statSync(outside).mode & 0o777, 0o775)
    assert.equal(fs.readFileSync(outside, 'utf8'), 'outside fixture')
  })

  test('the CI npm ci installation passes the same vendor, dependency and file checks before client build', () => {
    const entries = inspectInstalledDependencies(checkout)
    assert.deepEqual(entries.find(row => row[0] === 'node_modules/braces')?.slice(1, 3), ['link', '../vendor/braces'])
    assert(entries.some(([name, type]) => name === 'node_modules/.bin/tsx' && type === 'link'))
    assert(entries.some(([name, type]) => name === 'node_modules/.prisma/client/index.js' && type === 'file'))
    assert(entries.some(([name, type]) => /^node_modules\/\.prisma\/client\/libquery_engine-.+\.so\.node$/.test(name) && type === 'file'))
    assert(entries.some(([name, type]) => name === 'vendor/braces/INTEGRITY.json' && type === 'file'))
  })

  test('v3 binds the canonical vendor link and every original byte through a whole-copy rename and resume', t => {
    const f = builtRelease(t, { configure: withVendor }), inventory = JSON.parse(gunzipSync(fs.readFileSync(f.proof)))
    const rows = new Map(inventory.entries.map(row => [row[0], row]))
    assert.equal(inventory.version, 3)
    assert.deepEqual(rows.get('node_modules/braces').slice(1, 3), ['link', '../vendor/braces'])
    for (const [name, digest] of Object.entries(readJson(path.join(f.target, 'vendor/braces/INTEGRITY.json')).files)) {
      assert.equal(rows.get('vendor/braces/' + name)[4], digest)
    }
    const isolated = path.join(f.store, ids[0])
    const first = pruneApplicationCopies({ ...f.options, processes: () => fs.existsSync(isolated)
      ? [{ pid: 7, node: false, args: [], cwd: isolated }] : [] })
    assert.equal(first.operations[0].reason, 'COPY_PROCESS_REFERENCE')
    assert.equal(fs.realpathSync(path.join(isolated, 'node_modules/braces')), path.join(isolated, 'vendor/braces'))
    assert.deepEqual(pruneApplicationCopies(f.options).operations, [{ operationId: ids[0], state: 'deleted' }])
  })

  test('a cache requiring vendor stays with its source and does not stall a separate copy', t => {
    const f = builtRelease(t, { cacheOnly: true, sibling: true, configure: withVendor })
    const preview = f.preview()
    assert.deepEqual(preview.candidates.map(item => item.name), [oldName])
    assert(preview.skipped.some(item => item.name === oldestName && item.reason === 'CACHE_REQUIRES_WHOLE_RELEASE'))
    assert.deepEqual(pruneApplicationCopies(f.options).operations, [{ operationId: ids[0], state: 'deleted' }])
    assert.equal(fs.realpathSync(path.join(f.target, 'node_modules/braces')), path.join(f.target, 'vendor/braces'))
    assert.equal(f.preview().status, 'preview')
    assert(!fs.existsSync(path.join(f.store, ids[0] + '.cache-manifest.json')))
  })

  test('retaining the entire isolated vendor copy keeps its link resolvable during subsequent planning', t => {
    const f = builtRelease(t, { configure: withVendor }), isolated = path.join(f.store, ids[0])
    const result = pruneApplicationCopies({ ...f.options, processes: () => fs.existsSync(isolated)
      ? [{ pid: 8, node: false, args: [], cwd: isolated }] : [] })
    assert.equal(result.operations[0].state, 'deferred')
    const options = { ...f.options, apply: false, reviewId: ids[0] }, review = pruneApplicationCopies(options)
    assert.equal(review.subject.pathState, 'isolated')
    assert.equal(pruneApplicationCopies({ ...options, approval: review.reviewSha256 }).status, 'retained')
    assert.equal(f.preview().status, 'preview')
    assert.equal(fs.realpathSync(path.join(isolated, 'node_modules/braces')), path.join(isolated, 'vendor/braces'))
  })

  for (const change of ['wrong-path', 'absolute', 'alias', 'vendor-link', 'leaf-link', 'internal-chain', 'missing-link', 'replacement',
    'lock-version', 'lock-target', 'lock-root', 'lock-flag', 'extra-lock-link', 'package', 'override', 'tampered', 'resigned',
    'additional-file', 'additional-package', 'shared', 'writable', 'writable-vendor', 'private']) {
    test('rejects invalid local dependency at proof creation: ' + change, t => {
      let proof
      const configure = stage => {
        withVendor(stage)
        proof = path.join(path.dirname(stage), '.release-' + sha('a') + '.runtime.json.gz')
        const modules = path.join(stage, 'node_modules'), link = path.join(modules, 'braces'), vendor = path.join(stage, 'vendor')
        const leaf = path.join(vendor, 'braces'), source = path.join(leaf, 'index.js'), integrity = path.join(leaf, 'INTEGRITY.json')
        const lockFile = path.join(stage, 'package-lock.json'), pkgFile = path.join(stage, 'package.json')
        const lock = readJson(lockFile), pkg = readJson(pkgFile)
        if (['wrong-path', 'absolute', 'missing-link', 'replacement'].includes(change)) fs.unlinkSync(link)
        if (change === 'wrong-path') fs.symlinkSync('../vendor/./braces', link)
        if (change === 'absolute') fs.symlinkSync(leaf, link)
        if (change === 'replacement') fs.mkdirSync(link)
        if (change === 'alias') fs.symlinkSync('../vendor/braces', path.join(modules, 'other'))
        if (change === 'internal-chain') fs.symlinkSync('.bin/tsx', path.join(modules, 'other'))
        if (change === 'vendor-link' || change === 'leaf-link') {
          const dir = change === 'vendor-link' ? vendor : leaf
          fs.renameSync(dir, dir + '-saved');fs.symlinkSync(dir + '-saved', dir)
        }
        if (change === 'lock-version') lock.packages['vendor/braces'].version = '3.0.3'
        if (change === 'lock-target') lock.packages['node_modules/braces'].resolved = 'vendor/other'
        if (change === 'lock-root') delete lock.packages[''].devDependencies.braces
        if (change === 'lock-flag') delete lock.packages['node_modules/braces'].link
        if (change === 'extra-lock-link') lock.packages['node_modules/other'] = lock.packages['node_modules/braces']
        if (change === 'package') pkg.devDependencies.braces = '3.0.3'
        if (change === 'override') pkg.overrides.braces = 'file:vendor/braces'
        json(lockFile, lock);json(pkgFile, pkg)
        if (change === 'tampered' || change === 'resigned') fs.writeFileSync(source, 'not the archive')
        if (change === 'resigned') {
          const manifest = readJson(integrity)
          manifest.files['index.js'] = hash(fs.readFileSync(source));json(integrity, manifest)
        }
        if (change === 'additional-file') fs.writeFileSync(path.join(leaf, 'extra.js'), 'extra')
        if (change === 'additional-package') fs.mkdirSync(path.join(modules, 'pkg/node_modules/braces'), { recursive: true })
        if (change === 'shared') fs.linkSync(source, path.join(stage, 'src/shared-file'))
        if (change === 'writable') fs.chmodSync(source, 0o666)
        if (change === 'writable-vendor') fs.chmodSync(vendor, 0o777)
        if (change === 'private') fs.writeFileSync(path.join(leaf, '.env'), 'fixture')
      }
      assert.throws(() => builtRelease(t, { configure }), error => error.code?.startsWith('COPY_') && Boolean(proof))
      assert(!fs.existsSync(proof))
    })
  }
}

for (const entry of ['nightly-20261228.zip', 'precutover.sql.gpg', 'notes', 'src/arbitrary.dat', 'node_modules/.cache/unknown']) {
  test('an unregistered path is never authorized by its name or owner: ' + entry, t => {
    const f = builtRelease(t), file = path.join(f.target, entry)
    fs.mkdirSync(path.dirname(file), { recursive: true });fs.writeFileSync(file, 'keep these bytes')
    const preview = f.preview()
    assert.equal(preview.status, 'preview')
    assert(!preview.candidates.some(item => item.name === oldestName && item.scope === 'application_copy'))
    assert(preview.skipped.some(item => item.name === oldestName && item.reason === 'COPY_RUNTIME_UNKNOWN_ENTRY'))
    const result = pruneApplicationCopies(f.options)
    if (entry.startsWith('node_modules/')) assert.equal(result.operations.length, 0)
    else assert.equal(result.operations[0].scope, 'node_modules_only')
    assert.equal(fs.readFileSync(file, 'utf8'), 'keep these bytes')
    assert(fs.existsSync(path.join(f.target, 'src/index.ts')))
  })
}

test('legacy quarantine with an added ordinary file can only be reviewed and retained', t => {
  const f = fixture(t), job = preparedJob(f, 'isolated'), file = path.join(job.isolated, 'unregistered.data')
  fs.writeFileSync(file, 'first')
  assert.equal(pruneApplicationCopies(f.options).operations[0].reason, 'COPY_FULL_PROOF_REQUIRED')
  const options = { ...f.options, apply: false, reviewId: ids[0] }
  const preview = pruneApplicationCopies(options)
  assert.equal(preview.status, 'preview');assert.match(preview.subject.legacyTreeSha256, /^[a-f0-9]{64}$/)
  fs.writeFileSync(file, 'later data')
  assert.equal(pruneApplicationCopies({ ...options, approval: preview.reviewSha256 }).reason, 'COPY_REVIEW_CHANGED')
  const next = pruneApplicationCopies(options)
  assert.equal(pruneApplicationCopies({ ...options, approval: next.reviewSha256 }).status, 'retained')
  assert.equal(pruneApplicationCopies(f.options).operations.length, 0)
  assert.equal(fs.readFileSync(file, 'utf8'), 'later data')
})

test('a runtime-only v2 proof cannot retire an entire release but may verify a complete cache', t => {
  const f = builtRelease(t), bytes = fs.readFileSync(f.proof), data = JSON.parse(gunzipSync(bytes))
  data.version = 2
  delete data.root
  data.entries = data.entries.filter(([name]) => name !== '.env' && name !== 'src' && !name.startsWith('src/'))
  for (const row of data.entries) if (row[1] !== 'file') row.pop()
  const reduced = gzipSync(JSON.stringify(data))
  fs.writeFileSync(f.proof, reduced)
  fs.writeFileSync(f.journalPath, fs.readFileSync(f.journalPath, 'utf8').replace(hash(bytes), hash(reduced)))
  const preview = f.preview()
  assert.deepEqual(preview.candidates.map(item => item.scope), ['node_modules_only'])
  assert(preview.skipped.some(row => row.reason === 'COPY_FULL_PROOF_REQUIRED'))
  fs.unlinkSync(f.proof)
  assert.deepEqual(f.preview().candidates, [])
  assert(fs.existsSync(path.join(f.target, 'src/index.ts')))
})

for (const progress of ['started', 'rename-interrupted', 'isolated']) test('full original inventory can resume under the registered UUID after ' + progress, t => {
  const f = builtRelease(t), isolated = path.join(f.store, ids[0]), receipt = isolated + '.jsonl'
  const initial = pruneApplicationCopies({ ...f.options, processes: () => {
    const check = progress === 'started' ? receipt : isolated
    return fs.existsSync(check) ? [{ pid: 15, node: false, args: [], cwd: progress === 'started' ? f.target : isolated }] : []
  } })
  assert.equal(initial.operations[0].reason, 'COPY_PROCESS_REFERENCE')
  if (progress === 'rename-interrupted') {
    const first = fs.readFileSync(receipt, 'utf8').split('\n')[0]
    fs.writeFileSync(receipt, first + '\n')
  }
  const result = pruneApplicationCopies(f.options)
  assert.deepEqual(result.operations, [{ operationId: ids[0], state: 'deleted' }])
  assert(!fs.existsSync(isolated));assert(!fs.existsSync(f.target))
})

for (const cacheOnly of [false, true]) test('prepared runtime authorizes only its own verified migration, icon and local link group, cacheOnly=' + cacheOnly, t => {
  const f = builtRelease(t, { cacheOnly }), target = cacheOnly ? path.join(f.target, 'node_modules') : f.target
  const before = f.preview()
  assert.equal(before.candidates.length, 1, JSON.stringify(before))
  assert.equal(before.candidates[0].scope, cacheOnly ? 'node_modules_only' : 'application_copy')
  assert(!fs.existsSync(f.store))
  const unique = new Map()
  for (const name of fs.readdirSync(target, { recursive: true })) {
    const value = fs.lstatSync(path.join(target, name), { bigint: true })
    if (value.isFile()) unique.set(value.ino, value.size)
  }
  assert.equal(BigInt(before.candidates[0].logicalFileBytes), [...unique.values()].reduce((a, b) => a + b, 0n))
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations[0].state, 'deleted', JSON.stringify(result))
  assert(!fs.existsSync(target));assert(fs.existsSync(f.proof));assert(fs.existsSync(f.journalPath))
  assert.equal(fs.existsSync(path.join(f.target, migrationFile)), cacheOnly)
  const receipt = JSON.parse(fs.readFileSync(path.join(f.store, ids[0] + '.jsonl'), 'utf8').split('\n')[0])
  assert.match(receipt.releaseProof, /^[a-f0-9]{64}$/)
  const bytes = fs.readFileSync(path.join(f.store, receipt.manifest.name))
  assert.equal(JSON.parse(cacheOnly ? bytes : gunzipSync(bytes)).releaseProof, receipt.releaseProof)
})

for (const change of ['missing', 'old-proof', 'wrong-marker', 'bad-journal', 'proof-digest', 'foreign-link', 'internal-extra-link',
  'same-byte-icon', 'renamed-icon', 'extra-file', 'wrong-icon', 'cache-backup', 'wal']) test('proof failure preserves the source and cache but not a parallel ordinary candidate: ' + change, t => {
  const extra = { 'wrong-icon': 'node_modules/another-package/database-backup.js', 'cache-backup': 'node_modules/pkg/backup.tar.gz',
    wal: 'node_modules/pkg/0000000100000000000000AF' }[change]
  const f = builtRelease(t, { sibling: true, extra }), icon = path.join(f.target, iconFile), binary = path.join(f.target, executable)
  if (change === 'missing') fs.unlinkSync(f.proof)
  if (change === 'old-proof') {
    const data = JSON.parse(gunzipSync(fs.readFileSync(f.proof)))
    data.version = 1
    for (const row of data.entries) if (row[1] === 'file') row.pop()
    const before = fs.readFileSync(f.proof), after = gzipSync(JSON.stringify(data))
    fs.writeFileSync(f.proof, after)
    fs.writeFileSync(f.journalPath, fs.readFileSync(f.journalPath, 'utf8').replace(hash(before), hash(after)))
  }
  if (change === 'wrong-marker') json(path.join(f.target, '.chevoink-release.json'), { revision: sha('a'), archiveSha256: '1'.repeat(64) })
  if (change === 'bad-journal') fs.writeFileSync(f.journalPath, fs.readFileSync(f.journalPath, 'utf8').replace('"migrated"', '"unknown"'))
  if (change === 'proof-digest') fs.appendFileSync(f.proof, 'x')
  if (change === 'foreign-link') fs.linkSync(binary, path.join(f.base, 'external-binary'))
  if (change === 'internal-extra-link') fs.linkSync(binary, path.join(f.target, 'node_modules/pkg/extra'))
  if (change === 'same-byte-icon') { fs.renameSync(icon, path.join(f.base, 'saved-icon'));fs.copyFileSync(path.join(f.base, 'saved-icon'), icon) }
  if (change === 'renamed-icon') fs.renameSync(icon, icon + '.other')
  if (change === 'extra-file') fs.writeFileSync(path.join(f.target, 'node_modules/pkg/unknown'), 'new')
  const preview = f.preview()
  assert.deepEqual(preview.candidates.map(item => item.name), [oldName], JSON.stringify(preview))
  assert(!fs.existsSync(f.store));assert(fs.existsSync(binary))
})

for (const change of ['changed', 'wrong-path', 'unrelated-backup']) test('migration exception never covers a database backup or a replacement: ' + change, t => {
  const f = builtRelease(t, { extra: change === 'wrong-path' ? 'prisma/migrations/other/migration.sql' : change === 'unrelated-backup' ? 'prisma/db.sql' : undefined })
  if (change === 'changed') fs.writeFileSync(path.join(f.target, migrationFile), 'replacement')
  assert.deepEqual(f.preview().candidates.map(item => item.scope), ['node_modules_only'])
  assert(fs.existsSync(path.join(f.target, migrationFile)));assert(!fs.existsSync(f.store))
})

for (const cacheOnly of [false, true]) for (const change of ['partial', 'split-group', 'changed-proof', 'new-backup']) {
  test('isolated UUID rechecks the original runtime before resuming ' + change + ', cacheOnly=' + cacheOnly, t => {
    const f = builtRelease(t, { cacheOnly }), isolated = path.join(f.store, ids[0]), receipt = isolated + '.jsonl'
    const first = pruneApplicationCopies({ ...f.options, processes: () => fs.existsSync(isolated)
      ? [{ pid: 7, node: false, args: [], cwd: isolated }] : [] })
    assert.equal(first.operations[0].reason, 'COPY_PROCESS_REFERENCE', JSON.stringify(first))
    const root = cacheOnly ? isolated : path.join(isolated, 'node_modules')
    fs.appendFileSync(receipt, JSON.stringify({ operationId: ids[0], state: 'deleting', ...(cacheOnly ? { kind: 'dependency_cache' } : {}) }) + '\n')
    fs.unlinkSync(path.join(root, linkedBinary.slice('node_modules/'.length)))
    if (change === 'split-group') fs.linkSync(path.join(root, executable.slice('node_modules/'.length)), path.join(f.base, 'external-binary'))
    if (change === 'changed-proof') fs.appendFileSync(f.proof, 'changed')
    if (change === 'new-backup') fs.writeFileSync(path.join(root, 'db.sql'), 'hold')
    const resumed = pruneApplicationCopies(f.options)
    assert.equal(resumed.operations[0].operationId, ids[0])
    assert.equal(resumed.operations[0].state, change === 'partial' ? 'deleted' : 'deferred', JSON.stringify(resumed))
    assert.equal(fs.existsSync(isolated), change !== 'partial')
  })
}

for (const entry of ['backup.tar.gz', 'db.sql', 'audit.dump.gz', 'db.sql.zst', 'archive.wal', 'pg_wal.tar', '0000000100000000000000AF',
  '0000000100000000000000AF.lz4', '00000002.history']) test('ordinary protected files remain in both scopes: ' + entry, t => {
  for (const f of [fixture(t), cacheFixture(t)]) {
    const file = path.join(f.cache ?? f.old, entry)
    fs.writeFileSync(file, 'protected fixture')
    const result = pruneApplicationCopies(f.options)
    assert.equal(result.operations.length, 0)
    assert(result.skipped.some(row => row.reason === 'COPY_PROTECTED_DATA'))
    assert.equal(fs.readFileSync(file, 'utf8'), 'protected fixture')
  }
})

// Synthesize a crash at the final journal boundary from an otherwise real
// temporary operation. No production path or user-controlled UUID is accepted.
function interruptedAfterDeletion(t, cacheOnly) {
  const f = builtRelease(t, { cacheOnly })
  const result = pruneApplicationCopies(f.options)
  assert.equal(result.operations.length, 1);assert.equal(result.operations[0].state, 'deleted')
  const { rows, receipt, isolated } = cacheJournal(f)
  assert.equal(rows.pop().state, 'deleted');assert.equal(rows.at(-1).state, 'deleting')
  assert.deepEqual(rows.at(-1).verifiedKeep, rows[0].initialKeep)
  fs.writeFileSync(receipt, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  const changeCurrent = digit => json(path.join(f.root, 'current/.chevoink-release.json'), { revision: sha('d'), archiveSha256: digit.repeat(64) })
  changeCurrent('e')
  const deferred = pruneApplicationCopies(f.options)
  assert.equal(deferred.operations[0].reason, 'COPY_KEEPERS_CHANGED')
  const source = cacheOnly ? path.join(f.target, 'node_modules') : f.target
  const evidence = cacheOnly ? f.target : isolated + '.evidence'
  const options = { ...f.options, apply: false, reviewId: ids[0] }
  assert(!fs.existsSync(source));assert(!fs.existsSync(isolated))
  return { ...f, source, evidence, receipt, isolated, changeCurrent, review: approval => pruneApplicationCopies({ ...options, approval }) }
}
for (const cacheOnly of [false, true]) {
  test('changed keepers after rm permit an audited unknown outcome only, cacheOnly=' + cacheOnly, t => {
    const f = interruptedAfterDeletion(t, cacheOnly)
    const original = fs.readFileSync(f.receipt), first = f.review()
    assert.equal(first.status, 'preview', JSON.stringify(first))
    assert.equal(first.subject.pathState, 'absent');assert.equal(first.subject.outcome, 'unknown')
    assert.equal(first.subject.progress, 'deleting')
    assert.equal(f.review('f'.repeat(64)).reason, 'COPY_REVIEW_CHANGED')
    f.changeCurrent('a')
    assert.equal(f.review(first.reviewSha256).reason, 'COPY_REVIEW_CHANGED')
    assert(!fs.existsSync(f.isolated + '.retained.json'))
    const preview = f.review(), retained = f.review(preview.reviewSha256)
    assert.equal(retained.status, 'retained');assert.equal(retained.outcome, 'unknown')
    assert.equal(readJson(f.isolated + '.retained.json').subject.outcome, 'unknown')
    assert.equal(f.review(preview.reviewSha256).reason, 'COPY_ALREADY_RETAINED')
    assert.deepEqual(fs.readFileSync(f.receipt), original)
    assert.deepEqual(f.preview().pending, [])
    const other = 'previous-' + sha('e') + '-for-' + sha('b')
    f.ordinary(other, sha('e'))
    assert.deepEqual(pruneApplicationCopies(f.options).operations, [{ operationId: ids[1], state: 'deleted' }])
    assert.deepEqual(fs.readFileSync(f.receipt), original)
    assert(!fs.existsSync(f.source));assert(!fs.existsSync(f.isolated))
    fs.unlinkSync(path.join(f.evidence, '.release-migration-after.json'))
    assert.equal(f.preview().status, 'skipped')
  })

  for (const change of ['missing-evidence', 'missing-proof', 'manifest', 'incomplete-inventory', 'verified-keep', 'no-deleting',
    'journal', 'process', 'mount', 'source', 'both', 'torn', 'identity']) {
    test('missing-path review fails closed on ' + change + ', cacheOnly=' + cacheOnly, t => {
      const f = interruptedAfterDeletion(t, cacheOnly)
      const preview = f.review()
      assert.equal(preview.status, 'preview', JSON.stringify(preview))
      const rows = fs.readFileSync(f.receipt, 'utf8').trim().split('\n').map(JSON.parse)
      const manifest = path.join(f.store, rows[0].manifest.name)
      if (change === 'missing-evidence') fs.unlinkSync(path.join(f.evidence, '.release-migration-before.json'))
      if (change === 'missing-proof') fs.unlinkSync(f.proof)
      if (change === 'manifest') fs.appendFileSync(manifest, 'corrupt')
      if (change === 'incomplete-inventory') {
        const bytes = fs.readFileSync(manifest), contents = JSON.parse(cacheOnly ? bytes : gunzipSync(bytes))
        const index = contents.entries.findIndex(item => item.type === 'directory')
        assert(index >= 0);contents.entries.splice(index, 1)
        const reduced = Buffer.from(JSON.stringify(contents) + '\n')
        fs.writeFileSync(manifest, cacheOnly ? reduced : gzipSync(reduced))
        rows[0].manifest.entries--;rows[0].manifest.sha256 = hash(fs.readFileSync(manifest))
      }
      if (change === 'verified-keep') delete rows.find(row => row.state === 'deleting').verifiedKeep
      if (change === 'no-deleting') rows.splice(rows.findIndex(row => row.state === 'deleting'), 1)
      if (change === 'identity') rows[0].ino = '0'
      if (change === 'journal') f.journal(sha('b'))
      if (change === 'source' || change === 'both') fs.mkdirSync(f.source)
      if (change === 'both') fs.mkdirSync(f.isolated)
      fs.writeFileSync(f.receipt, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
      if (change === 'torn') fs.appendFileSync(f.receipt, '{"state":')
      const review = { ...f.options, reviewId: ids[0], apply: false }
      if (change === 'process') review.processes = () => [{ cwd: f.isolated, pid: 10, args: [], node: false }]
      if (change === 'mount') review.mountinfo = () => mount(f.evidence)
      const before = fs.readFileSync(f.receipt)
      assert.equal(pruneApplicationCopies(review).status, 'skipped')
      assert.equal(pruneApplicationCopies({ ...review, approval: preview.reviewSha256 }).status, 'skipped')
      assert(!fs.existsSync(f.isolated + '.retained.json'))
      assert.deepEqual(fs.readFileSync(f.receipt), before)
    })
  }
}

test('an old receipt without a registered complete manifest cannot park a missing target', t => {
  const f = fixture(t), job = preparedJob(f, 'deleting')
  fs.rmSync(job.isolated, { recursive: true })
  assert.equal(pruneApplicationCopies({ ...f.options, apply: false, reviewId: ids[0] }).reason, 'COPY_RECEIPT_INVALID')
  assert(!fs.existsSync(job.isolated + '.retained.json'))
})

test('review and retain have distinct non-deleting lock argument round trips', () => {
  for (const args of [['--review', ids[0]], ['--retain', ids[0], 'f'.repeat(64)]]) {
    const parsed = pruneArguments(args)
    assert.equal(parsed.apply, false);assert.equal(parsed.reviewId, ids[0]);assert.equal(parsed.approval, args[2])
    assert.deepEqual(pruneArguments(parsed.childArgs), { ...parsed, held: true })
  }
  for (const args of [['--review'], ['--review', '../outside'], ['--retain', ids[0]], ['--retain', ids[0], '--apply']]) {
    assert.throws(() => pruneArguments(args), { code: 'COPY_CLI_ARGUMENTS_INVALID' })
  }
})

for (const interrupted of ['orphan', 'partial', 'changed-keeper', 'isolated']) test('same UUID parking preserves originals and unblocks other releases: ' + interrupted, t => {
  const f = cacheFixture(t), isolated = interrupted === 'isolated'
  const job = preparedCacheJob(f, isolated ? 'isolated' : 'started')
  if (interrupted === 'orphan') fs.unlinkSync(job.receipt)
  else if (interrupted === 'partial') fs.truncateSync(job.receipt, 16)
  else json(path.join(f.root, 'current', '.chevoink-release.json'), { revision: sha('d'), archiveSha256: 'e'.repeat(64) })
  const blocked = pruneApplicationCopies(f.options)
  if (interrupted === 'orphan' || interrupted === 'partial') assert.equal(blocked.status, 'skipped')
  else assert.equal(blocked.operations[0].reason, 'COPY_KEEPERS_CHANGED')
  const before = retainedSource(f.store), options = { ...f.options, apply: false, reviewId: ids[0] }
  const review = pruneApplicationCopies(options)
  assert.equal(review.status, 'preview', JSON.stringify(review));assert.equal(review.subject.name, oldName)
  assert.equal(pruneApplicationCopies({ ...options, approval: 'a'.repeat(64) }).reason, 'COPY_REVIEW_CHANGED')
  assert.deepEqual(retainedSource(f.store), before)
  assert.equal(pruneApplicationCopies({ ...options, approval: review.reviewSha256 }).status, 'retained')
  assert.equal(pruneApplicationCopies({ ...options, approval: review.reviewSha256 }).reason, 'COPY_ALREADY_RETAINED')
  f.ordinary(oldestName, sha('a'))
  const next = pruneApplicationCopies(f.options)
  assert.equal(next.operations.length, 1, JSON.stringify(next))
  assert.equal(next.operations[0].operationId, ids[1]);assert.equal(next.operations[0].state, 'deleted')
  assert.equal(fs.readFileSync(path.join(isolated ? job.isolated : f.cache, 'pkg/index.js'), 'utf8'), 'dependency bytes')
  assert(fs.existsSync(job.manifest));assert(fs.existsSync(f.old));assert(!fs.existsSync(path.join(f.root, oldestName)))
  assert.deepEqual(retainedSource(f.store).filter(item => before.some(original => original.path === item.path)), before)
})

test('orphan review refuses mismatched source and never infers authority from a torn later row', t => {
  const f = cacheFixture(t), job = preparedCacheJob(f, 'started')
  const options = { ...f.options, apply: false, reviewId: ids[0] }
  fs.appendFileSync(job.receipt, '{"state":')
  assert.equal(pruneApplicationCopies(options).reason, 'COPY_RECEIPT_INCOMPLETE')
  fs.unlinkSync(job.receipt)
  fs.writeFileSync(path.join(f.cache, 'pkg/index.js'), 'modified')
  assert.equal(pruneApplicationCopies(options).reason, 'COPY_RUNTIME_FILE_CHANGED')
  assert(fs.existsSync(f.cache))
})

if (process.platform === 'linux') test('protected-service checker rejects unknown executables, stale inodes, open files and mappings', t => {
  const script = fileURLToPath(new URL('../deploy/check-copy-references.py', import.meta.url))
  const f = fixture(t)
  const probe = spawnSync('/usr/bin/python3', ['-I', '-S', '-c', `
import mmap, os, runpy, sys
check = runpy.run_path(sys.argv[1])['check']
scope = check.__globals__
pid = str(os.getpid()).encode()
inode = os.stat('/proc/self').st_ino
os.chdir('/')
assert not check(pid, inode)
scope['SERVICE_UID'] = os.getuid()
scope['SERVICES'] = {os.readlink(b'/proc/self/exe')}
scope['ROOT'] = os.fsencode(sys.argv[2])
assert not check(pid, inode + 1)
assert check(pid, inode)
with open(sys.argv[2] + '/sample', 'wb+') as stream:
    stream.write(b'x')
    stream.flush()
    assert not check(pid, inode)
    mapping = mmap.mmap(stream.fileno(), 1, access=mmap.ACCESS_READ)
assert not check(pid, inode)
mapping.close()
assert check(pid, inode)
`, script, f.old], { encoding: 'utf8' })
  assert.equal(probe.status, 0, probe.stderr)
  assert.equal(probe.stdout, '')
})

test('only a verified protected service can supplement a denied same-uid read', async t => {
  const { syncBuiltinESMExports } = await import('node:module')
  const { default: native } = await import('node:fs')
  const f = fixture(t), proc = path.join(f.base, 'proc'), pid = path.join(proc, '237')
  fs.mkdirSync(pid, { recursive: true })
  fs.writeFileSync(path.join(pid, 'status'), 'State:\tS\nUid:\t' + f.options.uid + '\n')
  fs.writeFileSync(path.join(pid, 'comm'), 'sshd')
  fs.writeFileSync(path.join(pid, 'cmdline'), 'sshd\0' + f.old + '\0')
  let denyCwd = true
  const original = native.readlinkSync
  const stub = t.mock.method(native, 'readlinkSync', (pathName, ...args) => {
    if (pathName === path.join(pid, 'cwd') && denyCwd) throw Object.assign(new Error(), { code: 'EACCES' })
    if (pathName === path.join(pid, 'fd', '4')) throw Object.assign(new Error(), { code: 'EPERM' })
    return original(pathName, ...args)
  })
  syncBuiltinESMExports()
  try {
    const read = verify => readProcessReferences(f.options.uid, proc, verify)
    assert.throws(() => read(), { code: 'COPY_PROCESS_SNAPSHOT_UNAVAILABLE' })
    assert.throws(() => read(() => false), { code: 'COPY_PROTECTED_SERVICE_UNVERIFIED' })
    const snapshot = read(rows => {
      assert.deepEqual(rows, ['237 ' + fs.statSync(pid, { bigint: true }).ino])
      return true
    })
    assert.equal(pruneApplicationCopies({ ...f.options, processes: () => snapshot }).skipped[0].reason, 'COPY_PROCESS_REFERENCE')
    fs.writeFileSync(path.join(pid, 'comm'), 'node')
    assert.throws(() => read(() => true), { code: 'COPY_NODE_PROCESS_UNREADABLE' })
    fs.writeFileSync(path.join(pid, 'comm'), 'sshd')
    fs.writeFileSync(path.join(pid, 'cmdline'), 'sshd\0')
    link(f.old, path.join(pid, 'cwd'))
    fs.mkdirSync(path.join(pid, 'fd'))
    fs.writeFileSync(path.join(pid, 'fd', '4'), '')
    denyCwd = false
    assert.equal(read(() => true)[0].cwd, f.old)
  } finally {
    stub.mock.restore()
    syncBuiltinESMExports()
  }
})

for (const otherUid of [true, false]) test('cannot ignore unreadable live ' + (otherUid ? 'foreign Node' : 'same uid') + ' references', t => {
  const f = fixture(t), proc = path.join(f.base, 'proc'), pid = path.join(proc, '237')
  fs.mkdirSync(pid, { recursive: true })
  fs.writeFileSync(path.join(pid, 'status'), 'State:\tS\nUid:\t' + (f.options.uid + Number(otherUid)) + '\n')
  fs.writeFileSync(path.join(pid, 'comm'), otherUid ? 'node' : 'sh')
  fs.writeFileSync(path.join(pid, 'cmdline'), otherUid ? 'node\0' : 'sh\0')
  const result = pruneApplicationCopies({ ...f.options, processes: () => readProcessReferences(f.options.uid, proc) })
  assert.equal(result.reason, otherUid ? 'COPY_NODE_PROCESS_UNREADABLE' : 'COPY_PROCESS_SNAPSHOT_UNAVAILABLE')
  assert(!fs.existsSync(f.store))
})

if (process.platform === 'linux') test('Linux kernel flock contention, live child cwd and open fd block preview without touching copies', async t => {
  const f = fixture(t), lock = path.join(f.base, 'test.lock'), flock = '/usr/bin/flock'
  const mountinfo = () => fs.readFileSync('/proc/self/mountinfo', 'utf8')
  const options = { ...f.options, apply: false, mountinfo }
  assert.equal(pruneApplicationCopies(options).candidates.length, 1)
  const child = spawn(flock, ['-n', '-E', '75', lock, process.execPath, '-e', `
    const fs = require('node:fs')
    fs.openSync('source.js', 'r')
    process.stdout.write(String(process.pid) + '\\n')
    process.stdin.resume()
    setTimeout(() => process.exit(1), 15000).unref()
  `], { cwd: f.old, stdio: ['pipe', 'pipe', 'inherit'] })
  const closed = once(child, 'close')
  t.after(async () => { child.stdin.end();await closed })
  const ready = await Promise.race([once(child.stdout, 'data'), closed.then(() => { throw new Error('flock helper closed before ready') })])
  const pid = String(ready[0]).trim()
  assert.match(pid, /^[1-9]\d*$/)
  assert.equal(spawnSync(flock, ['-n', '-E', '75', lock, '/usr/bin/true']).status, 75)
  assert(lockIsHeld(fs.readFileSync('/proc/locks', 'utf8'), child.pid, fs.statSync(lock, { bigint: true })))
  const proc = path.join(f.base, 'proc');fs.mkdirSync(proc)
  fs.symlinkSync('/proc/' + pid, path.join(proc, pid))
  const rows = readProcessReferences(f.options.uid, proc)
  assert.equal(rows[0].cwd, f.old);assert(rows[0].paths.includes(path.join(f.old, 'source.js')))
  for (const row of [{ ...rows[0], cwd: f.base }, { ...rows[0], paths: [] }]) {
    const preview = pruneApplicationCopies({ ...options, processes: () => [row] })
    assert.equal(preview.skipped[0].reason, 'COPY_PROCESS_REFERENCE')
    assert.equal(preview.candidates.length, 0)
  }
  assert(!fs.existsSync(f.store));assert(fs.existsSync(f.old))
})
