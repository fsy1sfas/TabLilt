import { build } from 'esbuild';
import { readFile, writeFile, cp, mkdir, mkdtemp, link } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { browser } from './rig.mjs';
import { createHash } from 'node:crypto';

const pack = process.argv[2] || 'zh';
if (!['zh', 'bilingual'].includes(pack)) throw Error('Unknown pack');
const dir = resolve(process.env.SPEECH_FIXTURES || '.work/qa/speech');
const n = Number(process.argv[3] || 9999);
const pace = process.argv[4] || 'quick';
const strict = process.argv.includes('--strict');
const index = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'));
const hashset = new Set();
const items = [];
for (const entry of index) {
  const hash = createHash('sha256')
    .update(await readFile(join(dir, entry.name + '.wav')))
    .digest('hex');
  if (!hashset.has(hash)) items.push(entry);
  hashset.add(hash);
  if (items.length >= n) break;
}
await mkdir('.work/qa', { recursive: true });
const root = await mkdtemp(resolve('.work/qa/bench-'));
const ext = join(root, 'extension');
await mkdir(ext);
await mkdir(join(ext, 'clips'));
await mkdir(join(ext, 'speech'));
await writeFile(
  join(ext, 'manifest.json'),
  JSON.stringify({
    name: 'Offline speech benchmark',
    manifest_version: 3,
    version: '1',
    background: { service_worker: 'sw.js' },
    cross_origin_embedder_policy: { value: 'require-corp' },
    cross_origin_opener_policy: { value: 'same-origin' },
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; connect-src 'self'",
    },
  }),
);
await writeFile(join(ext, 'sw.js'), 'chrome.runtime.onInstalled.addListener(()=>{});');
await writeFile(join(ext, 'welcome.html'), '<!doctype html><title>Benchmark</title>');
for (const item of items)
  await link(join(dir, item.name + '.wav'), join(ext, 'clips', item.name + '.wav'));
for (const file of ['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt'])
  await link(
    resolve('.work/models', pack, file === 'decoder.onnx' ? 'decoder.fp32.onnx' : file),
    join(ext, 'speech', file),
  );
await cp('.work/models/shared/vad.onnx', join(ext, 'vad.onnx'));
for (const wasm of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs'])
  await link(resolve('node_modules/onnxruntime-web/dist', wasm), join(ext, wasm));
await build({
  entryPoints: ['tests/bench-worker.ts'],
  outfile: join(ext, 'bench.js'),
  platform: 'browser',
  format: 'esm',
  target: 'chrome122',
  bundle: true,
});
const { context, start } = await browser({ root, ext });
const observations = { pack, pace, strict, init: null, items: [] };
const out = resolve(
  '.work/reports/bench-' +
    pack +
    '-' +
    pace +
    (strict ? '-strict' : '') +
    (process.env.BENCH_LABEL || '') +
    '.json',
);
try {
  await start.exposeFunction('report', async (msg) => {
    if (msg.type === 'init') {
      observations.init = msg.init;
      console.log(pack, 'init', Math.round(msg.init), 'ms');
    }
    if (msg.type === 'item') {
      const row = { ...msg, ...items[observations.items.length] };
      observations.items.push(row);
      if (observations.items.length <= 12 || observations.items.length % 20 === 0) {
        const finals = msg.events.filter((x) => x.type === 'final');
        console.log(
          observations.items.length,
          row.transcript,
          '→',
          finals.map((x) => x.text).join(' / '),
          (msg.elapsed / msg.duration).toFixed(3),
          Math.round(msg.slowest),
          'ms',
        );
        await writeFile(out, JSON.stringify(observations));
      }
    }
  });
  start.on('console', (s) => console.log(s.text().slice(0, 240)));
  await start.evaluate(
    ({ items, options }) =>
      new Promise((resolve, reject) => {
        const worker = new Worker('bench.js', { type: 'module' });
        worker.onmessage = async ({ data }) => {
          if (data.type === 'error') return reject(new Error(data.error + data.stack));
          if (data.type === 'done') {
            worker.terminate();
            resolve();
            return;
          }
          await window.report(data);
        };
        worker.onerror = (e) => reject(new Error(e.message));
        worker.postMessage({ items, options });
      }),
    { items: items.map((i) => i.name), options: { pace, strict } },
  );
  await writeFile(out, JSON.stringify(observations));
  console.log('unique samples', observations.items.length);
} finally {
  await context.close();
}
