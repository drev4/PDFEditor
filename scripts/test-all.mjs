#!/usr/bin/env node
/**
 * Every check a change has to pass, side by side, one line each.
 *
 * A passing check prints its time and nothing else; a failing one also prints
 * the end of its output. The full logs are in node_modules/.cache/test-all/.
 */

import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const logs = join(root, 'node_modules', '.cache', 'test-all')
const TAIL_LINES = 80
mkdirSync(logs, { recursive: true })

function run(name, command) {
  const started = Date.now()
  const file = join(logs, `${name}.log`)
  const output = createWriteStream(file)
  return new Promise(resolve => {
    const child = spawn(command, {
      cwd: root,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined }
    })
    child.stdout.pipe(output, { end: false })
    child.stderr.pipe(output, { end: false })
    child.on('close', code => {
      output.end(() => {
        const seconds = Math.round((Date.now() - started) / 1000)
        console.log(`${code === 0 ? 'ok  ' : 'FAIL'} ${name} (${seconds}s)`)
        if (code !== 0) {
          console.log(readFileSync(file, 'utf8').trimEnd().split('\n').slice(-TAIL_LINES).join('\n'))
          console.log(`full log: ${file}`)
        }
        resolve(code === 0)
      })
    })
  })
}

const results = await Promise.all([
  run('frontend-build', 'npm run -s build --workspace=frontend'),
  run('backend-types', 'npm exec --workspace=backend -- tsc --noEmit && npm run -s typecheck:tests --workspace=backend'),
  run('frontend', 'npm run -s test:run --workspace=frontend'),
  run('backend', 'npm run -s test --workspace=backend -- --run'),
  run('integration', 'npm run -s test:integration --workspace=backend')
])

// On its own: it drives two dev servers against real time limits, and a machine
// busy with the suites above makes it time out.
results.push(await run('e2e', 'npm run -s test:e2e'))

process.exit(results.every(Boolean) ? 0 : 1)
