// Bundles the site into site/dist (static files only: no game data). usage: node site/build.mjs [--watch]
import * as esbuild from 'esbuild';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, 'dist');
fs.mkdirSync(DIST, { recursive: true });
for (const f of ['index.html', 'public/schema.json']) fs.copyFileSync(path.join(HERE, f), path.join(DIST, path.basename(f)));
const opts = {
  entryPoints: [path.join(HERE, 'src/app.js'), path.join(HERE, 'src/worker.js')],
  outdir: DIST, bundle: true, format: 'esm', target: 'es2022', minify: true, sourcemap: true,
  platform: 'browser', external: ['module'],  // ooz-wasm's Node-only branch
  nodePaths: [path.join(HERE, '..', 'node_modules')], logLevel: 'info',
};
if (process.argv.includes('--watch')) await (await esbuild.context(opts)).watch();
else await esbuild.build(opts);
