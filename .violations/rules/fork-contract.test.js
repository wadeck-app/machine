import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { rule } from './fork-contract.js'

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

const BLOCK = '/**\n * @fork\n * @upstream none\n * @lacks a domain specific drawing that no dsl-ui component does\n * @considered Text\n */\n'

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'violations-fork-'))
})

after(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('dsl-renderer/fork-contract', () => {
  it('has an id', () => {
    assert.equal(rule.id, 'dsl-renderer/fork-contract')
  })

  it('accepts a complete @fork block in forks/', async () => {
    const file = write('dsl-lib-x/src/components/forks/Good.tsx', `${BLOCK}export function Good() {\n  return <div>x</div>\n}\n`)
    assert.deepEqual(await rule.check([file], config), [])
  })

  it('reports a component in forks/ without a @fork block', async () => {
    const file = write('dsl-lib-x/src/components/forks/NoBlock.tsx', 'export function NoBlock() {\n  return <div>x</div>\n}\n')
    assert.ok((await rule.check([file], config)).length >= 1)
  })

  it('reports a @lacks that is too short', async () => {
    const file = write('dsl-lib-x/src/components/forks/Short.tsx', '/**\n * @fork\n * @upstream none\n * @lacks short\n * @considered Text\n */\nexport function Short() {\n  return <div>x</div>\n}\n')
    assert.ok((await rule.check([file], config)).length >= 1)
  })

  it('reports a @fork block outside forks/', async () => {
    const file = write('dsl-lib-x/src/components/Misplaced.tsx', `${BLOCK}export function Misplaced() {\n  return <div>x</div>\n}\n`)
    assert.ok((await rule.check([file], config)).length >= 1)
  })
})
