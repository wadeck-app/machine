import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { rule } from './no-duplicate-of-dsl-ui.js'

// Exercises check() on fixture files. node:test, because `violations test` runs `node --test`.

// The fixtures live in a temp folder, where dsl-ui cannot be resolved: the rule is given the manifest of the installed one.
const config = { dslUiKeysFile: createRequire(import.meta.url).resolve('@wadeck-app/dsl-ui/known-keys.json') }

let dir

function write(rel, content) {
  const full = path.join(dir, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
  return full
}

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'violations-dup-'))
})

after(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('dsl-renderer/no-duplicate-of-dsl-ui', () => {
  it('has an id', () => {
    assert.equal(rule.id, 'dsl-renderer/no-duplicate-of-dsl-ui')
  })

  it('reports an exported component named like a dsl-ui one', async () => {
    const file = write('dsl-lib-x/src/components/Badge.tsx', 'export function Badge() {\n  return null\n}\n')
    const found = await rule.check([file], config)
    assert.equal(found.length, 1)
    assert.match(found[0].message, /Badge/)
  })

  it('reports nothing for a name dsl-ui does not have', async () => {
    const file = write('dsl-lib-x/src/components/MachineOnlyThing.tsx', 'export function MachineOnlyThing() {\n  return null\n}\n')
    assert.deepEqual(await rule.check([file], config), [])
  })
})
