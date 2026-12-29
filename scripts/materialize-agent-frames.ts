import { createReadStream, createWriteStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'

// Import the application validator only after disabling application env files.
// No database client methods are called. Never print diagnostics with user data.
async function main() {
  const [, , input, output] = process.argv
  if (!input || !output || process.argv.length !== 4) throw new Error('arguments')
  process.env.DOTENV_PATH = process.platform === 'win32' ? 'NUL' : '/dev/null'
  delete process.env.DATABASE_URL
  const { materializeExecutionFrames } = await import('./lib/materialize-agent-frames.js')
  const lines = createInterface({ input: createReadStream(input, 'utf8'), crlfDelay: Infinity })
  let count = 0
  await pipeline(async function* () {
    for await (const line of materializeExecutionFrames(lines)) {
      yield line + '\n'
      count++
    }
  }, createWriteStream(output, { flags: 'wx', mode: 0o600 }))
  console.info('Verified and expanded frames', count)
}

main().catch(() => {
  console.error('Offline frame verification failed. Do not import any partial output.')
  process.exitCode = 1
})
