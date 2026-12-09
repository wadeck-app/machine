import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { rule } from './no-styling-in-business.js'

// Exercises check() on fixture files: a rule that reports nothing would satisfy an id test while catching no defect. node:test, because `violations test` runs `node --test`.

let dir

function write(rel, content) {
  const full = path.join(dir, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
  return full
}

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'violations-styling-'))
})

after(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('dsl-renderer/no-styling-in-business', () => {
  it('has an id and runs on its own', () => {
    assert.equal(rule.id, 'dsl-renderer/no-styling-in-business')
  })

  it('reports markup and a className in a business component of a dsl-lib', async () => {
    const file = write('dsl-lib-x/src/components/Bad.tsx', "export function Bad() {\n  return <div className=\"p-2\">x</div>\n}\n")
    const found = await rule.check([file])
    assert.ok(found.length >= 1, 'a div with a className in a business component must be reported')
    assert.ok(found.every((v) => v.file === file && v.line === 2))
  })

  it('reports nothing for a component that only composes components', async () => {
    const file = write('dsl-lib-x/src/components/Good.tsx', "import { Text } from '@wadeck-app/dsl-ui'\nexport function Good() {\n  return <Text>x</Text>\n}\n")
    assert.deepEqual(await rule.check([file]), [])
  })

  it('does not look at forks/', async () => {
    const file = write('dsl-lib-x/src/components/forks/Draw.tsx', "export function Draw() {\n  return <div className=\"p-2\">x</div>\n}\n")
    assert.deepEqual(await rule.check([file]), [])
  })
})
