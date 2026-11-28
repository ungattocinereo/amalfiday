// Production build without a 404 window.
//
// `astro build` empties its output directory first, and Caddy serves `dist/`
// directly, so building in place made every page answer 404 for about a
// minute on each deploy and each Ghost rebuild. This builds and precompresses
// into a temporary directory, then swaps it into place with two renames.
// If any step fails, the live `dist/` is left untouched.
import { execFileSync } from 'node:child_process'
import { existsSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const live = path.join(root, 'dist')
// The pid keeps a deploy and a Ghost rebuild from sharing a directory.
const next = path.join(root, `dist.next-${process.pid}`)
const old = path.join(root, `dist.old-${process.pid}`)

const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' })

try {
  run('node', ['scripts/update-calendars.mjs'])
  run('npx', ['astro', 'build', '--outDir', next])
  run('node', ['scripts/precompress.mjs', next])

  if (!existsSync(path.join(next, 'index.html'))) {
    throw new Error('Build produced no index.html; keeping the live dist')
  }

  if (existsSync(live)) renameSync(live, old)
  renameSync(next, live)
  rmSync(old, { recursive: true, force: true })
} catch (error) {
  rmSync(next, { recursive: true, force: true })
  console.error(error.message)
  process.exit(1)
}
