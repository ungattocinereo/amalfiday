import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = new URL('../src', import.meta.url).pathname

// Astro scopes a bare [data-theme='night'] to the component's own elements, but the
// attribute sits on <html>, so the rule never matches. It must be wrapped in :global().
test('night theme selectors in scoped styles are global', () => {
  const broken = []
  for (const file of readdirSync(src, { recursive: true }).filter((name) => name.endsWith('.astro'))) {
    const text = readFileSync(join(src, file), 'utf8')
    for (const [, attrs, css] of text.matchAll(/<style([^>]*)>([\s\S]*?)<\/style>/g)) {
      if (attrs.includes('is:global')) continue
      const unwrapped = css.replace(/:global\([^)]*\)/g, '')
      if (/\[data-theme/.test(unwrapped)) broken.push(file)
    }
  }
  assert.deepEqual(broken, [])
})
