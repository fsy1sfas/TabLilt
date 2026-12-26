import { build } from 'esbuild';
import { Resvg } from '@resvg/resvg-js';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { prepare, variant, models, verified } from './assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
export const outdir = process.argv.includes('--pack-only')
  ? path.join(root, '.work', 'release-stage', variant, 'TabLilt')
  : path.join(root, 'dist');
const assets = await prepare(!process.argv.includes('--offline'));
await mkdir(outdir, { recursive: true });
await cp('extension/static', outdir, { recursive: true });
await cp('extension/static/return.html', path.join(outdir, 'sign-in.html'));
const entryPoints = {
  voice: 'extension/voice/worker.ts',
  capture: 'extension/voice/capture.ts',
  background: 'extension/background.ts',
  bridge: 'extension/auth/bridge.ts',
  session: 'extension/auth/session.ts',
  flow: 'extension/auth/flow.ts',
  welcome: 'extension/ui/welcome.ts',
  panel: 'extension/ui/panel.ts',
};
await build({
  entryPoints: ['extension/content/main.ts'],
  outfile: path.join(outdir, 'surface.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome122',
  charset: 'utf8',
  logLevel: 'warning',
});
const bundle = await build({
  entryPoints,
  outdir,
  bundle: true,
  format: 'esm',
  target: 'chrome122',
  platform: 'browser',
  legalComments: 'eof',
  logLevel: 'warning',
  charset: 'utf8',
  metafile: true,
});
await mkdir(path.join(outdir, 'speech'), { recursive: true });
const licenses = path.join(outdir, 'licenses');
await cp('licenses', licenses, { recursive: true });
for (const [source, title] of [
  ['LICENSE', 'TabLilt.txt'],
  ['THIRD_PARTY.md', 'Third-party.md'],
  ['node_modules/lucide/LICENSE', 'Lucide.txt'],
  ['node_modules/pinyin-pro/LICENSE', 'pinyin-pro.txt'],
  ['node_modules/jose/LICENSE.md', 'jose.md'],
])
  await cp(source, path.join(licenses, title));
await writeFile(path.join(licenses, 'voice-assets.json'), JSON.stringify(assets, null, 2) + '\n');
for (const entry of assets) {
  const name = entry.name
    .replace(variant + '/', 'speech/')
    .replace('shared/', '')
    .replace('decoder.fp32.onnx', 'decoder.onnx');
  const output = path.join(name === 'silero-license.txt' ? licenses : outdir, name);
  if (!(await verified(output, entry))) await cp(path.join(models, entry.name), output);
}
for (const runtime of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs'])
  await cp(path.join('node_modules/onnxruntime-web/dist', runtime), path.join(outdir, runtime));
const manifest = JSON.parse(await readFile('extension/static/manifest.json', 'utf8'));
const mark = await readFile('extension/static/mark.svg');
const icons = {};
for (const size of [16, 24, 32, 48, 128]) {
  const file = 'icon-' + size + '.png';
  const result = new Resvg(mark, { fitTo: { mode: 'width', value: size } }).render();
  await writeFile(path.join(outdir, file), result.asPng());
  icons[String(size)] = file;
}
manifest.icons = icons;
manifest.action.default_icon = icons;
await writeFile(path.join(outdir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(
  'TabLilt ' +
    manifest.version +
    ' · ' +
    (Object.keys(bundle.metafile.outputs).length + 1) +
    ' scripts · ' +
    variant +
    ' → ' +
    path.relative(root, outdir),
);
