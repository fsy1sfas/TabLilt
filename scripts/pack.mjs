import { readFile, writeFile, mkdir, copyFile, stat, lstat, readdir } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';
import { variant, hashFile } from './assets.mjs';

process.argv.push('--pack-only');
const { outdir } = await import('./build.mjs');
const manifest = JSON.parse(await readFile(join(outdir, 'manifest.json'), 'utf8'));
const name = 'TabLilt-' + manifest.version + (variant === 'zh' ? '-lite' : '');
const output = resolve('out');
await mkdir(output, { recursive: true });
const root = dirname(outdir);
const setup = [
  ['delivery/install.html', '从这里开始.html'],
  ['delivery/install.txt', '安装说明.txt'],
];
for (const [from, to] of setup) await copyFile(from, join(root, to));
const allowed = new Set([
  'background.js',
  'bridge.html',
  'bridge.js',
  'capture.js',
  'flow.js',
  'manifest.json',
  'panel.html',
  'panel.js',
  'return.html',
  'session.js',
  'sign-in.html',
  'surface.js',
  'voice.js',
  'welcome.html',
  'welcome.js',
  'base.css',
  'panel.css',
  'connect.css',
  'welcome.css',
  'mark.svg',
  'vad.onnx',
  'speech/encoder.onnx',
  'speech/joiner.onnx',
  'speech/decoder.onnx',
  'speech/tokens.txt',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
  'licenses/TabLilt.txt',
  'licenses/Third-party.md',
  'licenses/Lucide.txt',
  'licenses/jose.md',
  'licenses/pinyin-pro.txt',
  'licenses/Apache-2.0.txt',
  'licenses/ONNX-Runtime.txt',
  'licenses/ONNX-notices.txt',
  'licenses/voice-assets.json',
  'licenses/silero-license.txt',
  ...Object.values(manifest.icons),
]);
const files = [...allowed]
  .sort()
  .map((item) => 'TabLilt/' + item)
  .concat(setup.map((pair) => pair[1]));
async function verifyTree(base, expected) {
  const list = await readdir(base, { recursive: true, withFileTypes: true });
  for (const entry of list) {
    if (entry.isSymbolicLink()) throw Error('Unexpected symlink: ' + entry.name);
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && !expected.has(path))
      throw Error('Unexpected release file: ' + entry.name);
  }
}
await verifyTree(root, new Set(files.map((name) => join(root, name))));
const zip = {};
const sums = [];
for (const file of files) {
  const source = join(root, file);
  const s = await lstat(source);
  if (!s.isFile() || s.isSymbolicLink()) throw Error('Unrecognized file: ' + file);
  const content = await readFile(source);
  if (/\.(?:js|mjs|html|json|css)$/.test(file)) {
    const text = content.toString('utf8');
    if (
      /TEST ONLY|access_synthetic|fake[-_]provider|oaiapp_test|[a-z]:[\\/]+Users[\\/]+[\w.-]+|\.work\/qa\//i.test(
        text,
      )
    )
      throw Error('Private or test data in ' + file);
  }
  zip[file] = [content, { level: file.endsWith('.onnx') ? 4 : 6, mtime: new Date(2026, 0, 1) }];
  sums.push(createHash('sha256').update(content).digest('hex') + '  ' + file);
}
const data = zipSync(zip);
const archive = join(output, name + '.zip');
await writeFile(archive, data);
const digest = await hashFile(archive);
await writeFile(join(output, name + '.sha256'), digest + '  ' + name + '.zip\n');
await writeFile(join(output, name + '-files.sha256'), sums.join('\n') + '\n');
console.log(
  'Verified set: ' +
    sums.length +
    ' files · ' +
    ((await stat(archive)).size / 1048576).toFixed(1) +
    ' MiB',
);
console.log(digest + '  ' + name + '.zip');
