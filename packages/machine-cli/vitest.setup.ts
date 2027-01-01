import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

// Every test file: the queue SDK sends, starts and reports nothing (MAP-TEST-SAFETY). A test of the queue adapter unsets it on purpose and talks to a fake daemon.
process.env.QUEUE_SDK_OFF = '1';

// PBKDF2 with the real admin key parameters was 85% of the time of the slowest files: the same derivation is computed once per test file.
// Results are the real ones, and product code and key files keep their iteration count.
const derive = crypto.pbkdf2Sync;
const derived = new Map<string, Buffer>();
crypto.pbkdf2Sync = (password, salt, iterations, keylen, digest) => {
  const bytes = (v: typeof password) => Buffer.from(v as string).toString('base64');
  const id = [bytes(password), bytes(salt), iterations, keylen, digest].join(' ');
  let key = derived.get(id);
  if (!key) derived.set(id, (key = derive(password, salt, iterations, keylen, digest)));
  // A copy: a caller may wipe the key it got.
  return Buffer.from(key);
};
// Makes `import { pbkdf2Sync } from 'node:crypto'` see the replacement.
syncBuiltinESMExports();
