import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, test } from 'bun:test'

const root = join(import.meta.dir, '..')

/** The first ```ts block after `heading` in the README. */
function readmeBlock(heading: string): string {
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  const at = readme.indexOf(heading)
  expect(at).toBeGreaterThanOrEqual(0)
  const open = readme.indexOf('```ts\n', at) + '```ts\n'.length
  return readme.slice(open, readme.indexOf('\n```', open))
}

describe('README', () => {
  test('the quickstart matches the compiled copy under test/types', () => {
    const compiled = readFileSync(join(root, 'test/types/readme-quickstart.typecheck.ts'), 'utf8')
    const body = compiled.slice(
      compiled.indexOf('// --- README quickstart ---\n') + '// --- README quickstart ---\n'.length
    )
    expect(body.trim()).toBe(
      readmeBlock('## Quickstart: open a 2x long').replace("from '@uniswap/margin-sdk'", "from '../../src/index.js'")
    )
  })
})
