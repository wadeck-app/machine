import { build } from 'esbuild';

// CommonJS twin of dist/esm/index.js; the daemon kit stays a runtime dependency.
await build({
  entryPoints: ['dist/esm/index.js'],
  outfile: 'dist/cjs/index.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['@wadeck-app/singleton-daemon-kit'],
});
