import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
await build({
  entryPoints: [`${root}renderer/index.js`],
  outfile: `${root}dist/renderer.js`,
  bundle: true,
  format: 'iife',
  minify: true,
  target: 'chrome130',
});
