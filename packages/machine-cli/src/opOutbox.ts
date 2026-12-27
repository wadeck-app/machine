import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertPolicyOpBody, OP_ID_PATTERN, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { writeFileAtomic } from './fsutil.js';
import { policiesDir } from './policyRecord.js';

// The restriction ops signed on THIS machine (policy-deltas-candidate.md 3.1, "signed"): `<configDir>/policies/ops/<target uuid>/<op id>.json`, the signed op as sent. A copy
// of a public document, no secret. It lets `machine admin policy ops` ask the target what became of each op and send again the ones it does not know. Never a base of an edit.

export const opsDir = (configDir: string, target: string): string => join(policiesDir(configDir), 'ops', target);
export const opFile = (configDir: string, target: string, id: string): string => join(opsDir(configDir, target), `${id}.json`);

const text = (op: SignedPolicyOp): string => `${JSON.stringify(op, null, 2)}\n`;

/** Written BEFORE the delivery. The same op again changes nothing; another content under an id already recorded is refused (ids are never reused, 2.3). */
export function recordOp(configDir: string, op: SignedPolicyOp): void {
  const file = opFile(configDir, op.body.target, op.body.id);
  if (existsSync(file)) {
    if (readFileSync(file, 'utf8') === text(op)) {
      return;
    }
    throw new Error(`${file} already holds a different restriction with the id ${op.body.id}: ids are never reused. Nothing was sent; sign the restriction again (a new id is drawn)`);
  }
  mkdirSync(opsDir(configDir, op.body.target), { recursive: true });
  writeFileAtomic(file, text(op), 0o644);
}

/** The ops signed here for `target`, oldest first. An unreadable file is an error naming it (a restriction that silently vanished from the list would look applied or lost). */
export function listOps(configDir: string, target: string): SignedPolicyOp[] {
  const dir = opsDir(configDir, target);
  if (!existsSync(dir)) {
    return [];
  }
  const ops: SignedPolicyOp[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json') && OP_ID_PATTERN.test(n.slice(0, -'.json'.length)))) {
    const file = join(dir, name);
    const fix = 'move it aside (it is only a copy of what was sent); the restriction itself is not affected on the machine';
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`${file} is not valid JSON (${(e as Error).message}): ${fix}`);
    }
    try {
      if (typeof raw !== 'object' || raw === null || typeof (raw as { signature?: unknown }).signature !== 'string') {
        throw new Error('no signature');
      }
      assertPolicyOpBody((raw as { body: unknown }).body, { allowWrites: true });
    } catch (e) {
      throw new Error(`${file} is not a valid restriction (${(e as Error).message}): ${fix}`);
    }
    ops.push(raw as SignedPolicyOp);
  }
  return ops.sort((a, b) => a.body.issuedAt - b.body.issuedAt || (a.body.id < b.body.id ? -1 : 1));
}
