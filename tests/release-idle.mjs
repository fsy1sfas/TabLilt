// Use the exact unpacked distribution, with no grant overrides and no mock
// provider. The only test input is a browser-supplied synthetic microphone.
import { mkdtemp, readFile, writeFile, open, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { browser } from './rig.mjs';
import { attachPanel, voiceTrack } from './side.mjs';

const ext = resolve(process.argv[2] || 'dist');
const seconds = Number(process.argv[3] || 60);
assert(Number.isSafeInteger(seconds) && seconds >= 25 && seconds <= 18000);
const manifest = JSON.parse(await readFile(join(ext, 'manifest.json'), 'utf8'));
const name = 'TabLilt-' + manifest.version;
const expected = new Map(
  (await readFile('out/' + name + '-files.sha256', 'utf8'))
    .trim()
    .split('\n')
    .map((line) => line.split('  ').reverse()),
);
const inputs = process.env.SPEECH_FIXTURES || '.work/qa/speech';
const engine = process.env.BROWSER_PATH?.toLowerCase().includes('edge') ? 'edge' : 'chromium';
const dir = resolve('.work/reports');
await mkdir(dir, { recursive: true });
await mkdir('.work/qa', { recursive: true });
const root = await mkdtemp(resolve('.work/qa/release-idle-'));
const wav = join(root, 'two-commands.wav');
const header = join(root, 'beginning.wav'),
  trailer = join(root, 'ending.wav');
const command = join(inputs, 'zh-0-1-011.wav'),
  endCall = join(inputs, 'zh-0-1-051.wav');
await voiceTrack([8200, command, 1300], header);
await voiceTrack([1100, command, 2600, endCall, 5500], trailer);
const prefix = await readFile(header);
const suffix = (await readFile(trailer)).subarray(44);
const bytes = prefix.length + seconds * 32000 + suffix.length;
prefix.writeUInt32LE(bytes - 8, 4);
prefix.writeUInt32LE(bytes - 44, 40);
const f = await open(wav, 'wx');
try {
  await f.write(prefix, 0, prefix.length, 0);
  await f.write(suffix, 0, suffix.length, bytes - suffix.length);
} finally {
  await f.close();
}

const report = { engine, version: manifest.version, seconds, events: [], stage: 'starting' };
const save = () =>
  writeFile(
    join(dir, 'release-idle-' + engine + '-' + seconds + '.json'),
    JSON.stringify(report, null, 2),
  );
async function verify() {
  let n = 0;
  for (const [path, hash] of expected) {
    if (!path.startsWith('TabLilt/')) continue;
    const data = await readFile(resolve(ext, path.slice('TabLilt/'.length)));
    assert.equal(createHash('sha256').update(data).digest('hex'), hash, path);
    n++;
  }
  return n;
}
report.count = await verify();
assert(report.count > 30);
await save();
const { context, start, base, errors } = await browser({ root, ext, audio: wav });
try {
  await start.waitForSelector('#setupStatus:not(:empty)');
  const tabs = async () =>
    start.evaluate(async () => (await chrome.tabs.query({ currentWindow: true })).length);
  const initialCount = await tabs();
  const grants = await start.evaluate(() => chrome.permissions.getAll());
  assert(!grants.origins.includes('<all_urls>'));
  assert(!grants.permissions.includes('bookmarks'));
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await panel.click('#call');
  await panel.waitFor('document.body.dataset.mic==="call"');
  const t = Date.now();
  report.started = new Date(t).toISOString();
  report.stage = 'running';
  await save();
  const read = async () =>
    panel.evaluate(
      '({mic:document.body.dataset.mic,clock:document.getElementById("duration").innerText,meter:document.getElementById("meter").textContent,turns:Array.from(document.querySelectorAll(".turn")).map(t=>({words:t.querySelector(".bubble").innerText,reply:t.querySelector(".answerText").textContent,time:t.querySelector(".meta small")?.textContent}))})',
    );
  await panel.waitFor('document.getElementById("meter").innerText==="本地 1 · GPT 0"', 22500);
  const first = await read();
  assert.match(first.turns[0].reply, /已打开新标签/);
  assert.equal(await tabs(), initialCount + 1);
  const quietUntil = t + prefix.length / 32 + seconds * 1000;
  while (Date.now() < quietUntil - 600) {
    const state = await read();
    const elapsed = Date.now() - t;
    report.events.push({
      elapsed,
      mic: state.mic,
      meter: state.meter,
      clock: state.clock,
      turns: state.turns.length,
    });
    await save();
    assert.equal(state.turns.length, 1);
    assert.equal(state.mic, 'call');
    assert.equal(state.meter, '本地 1 · GPT 0');
    await wait(Math.min(60001, Math.max(150, quietUntil - Date.now() - 550)));
  }
  await panel.waitFor('document.body.dataset.mic==="off"', 23000);
  await wait(350);
  report.final = await read();
  report.finished = new Date().toISOString();
  report.errors = [...errors, ...panel.events];
  assert.equal(report.final.turns.length, 3);
  assert.equal(report.final.meter, '本地 3 · GPT 0');
  assert.match(report.final.turns[1].reply, /已打开新标签/);
  assert.match(report.final.turns[2].reply, /通话结束/);
  assert.equal(await tabs(), initialCount + 2);
  assert.equal(await verify(), report.count);
  assert.deepEqual(report.errors, []);
  report.stage = 'passed';
  console.log(
    engine,
    seconds,
    's of digital silence between two voice commands, three local turns, no GPT requests. Every packaged file matched.',
  );
} catch (e) {
  report.stage = 'failed';
  report.issue = e.message;
  throw e;
} finally {
  await save();
  await context.close();
}
