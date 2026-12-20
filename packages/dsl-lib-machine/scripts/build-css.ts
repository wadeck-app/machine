/**
 * Builds the module's stylesheet: src/dsl-components/style.css in app-module-machine.
 *
 *   npm run css --workspace=packages/dsl-lib-machine
 *
 * `app-core-cli package` copies that file as built (it runs no CSS tool), so this must run first.
 * The file is generated and gitignored.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import autoprefixer from 'autoprefixer';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import baseTailwind from '../tailwind.config.js';
import { MODULE_STYLE_CSS, MODULE_VIEWS_DIR, LIB_CSS, SRC_DIR } from '../src/paths.js';

const toGlob = (p: string): string => p.replace(/\\/g, '/');

/**
 * The stylesheet of the library: machine's own colour tokens and the utilities its components
 * (and the module's YAML) use. dsl-ui's utilities come from its own stylesheet, which the shell
 * imports (CLI >= 430): they are not rebuilt here.
 *
 * Built from src/styles/machine.css and tailwind.config.ts: no preflight (the shell has it), and the
 * dark tokens apply under the shell's `.dark` class as well as `data-theme="dark"`.
 */
export async function buildCss(outfile: string = MODULE_STYLE_CSS): Promise<void> {
  const source = fs.readFileSync(LIB_CSS, 'utf8');

  const config = {
    ...baseTailwind,
    content: [
      toGlob(path.join(SRC_DIR, '**', '*.{ts,tsx}')),
      `!${toGlob(path.join(SRC_DIR, '**', '*.{test,stories}.{ts,tsx}'))}`,
      // The generated entries hold no component markup, only wrappers; the scan used to read the components alone.
      `!${toGlob(path.join(SRC_DIR, 'generated', '**'))}`,
      toGlob(path.join(MODULE_VIEWS_DIR, '*.yaml')),
    ],
  };
  const result = await postcss([tailwindcss(config), autoprefixer]).process(source, { from: LIB_CSS, to: outfile });
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  fs.writeFileSync(outfile, result.css);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await buildCss();
  process.stdout.write(`built ${path.relative(process.cwd(), MODULE_STYLE_CSS)}\n`);
}
