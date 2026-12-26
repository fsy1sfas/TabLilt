// Real-time, isolated idle-call endurance test. Audio comes from an explicitly
// supplied WAV, not the system microphone. No requests leave this profile.
import { isolatedExtension, browser, fakeLogin } from './rig.mjs';
import { attachPanel, grantForTests, voiceTrack } from './side.mjs';
import { join, resolve } from 'node:path';
import { readFile, writeFile, open, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

const seconds = Number(process.argv[2] || 75);
if (!Number.isInteger(seconds) || seconds < 12 || seconds > 20000)
  throw Error('Choose between 12 and 20000 seconds');
const fixture = await isolatedExtension();
await grantForTests(fixture);
const file = join(fixture.root, 'quiet.wav'),
  post = join(fixture.root, 'probe.wav');
const folder = process.env.SPEECH_FIXTURES || '.work/qa/speech';
const label = process.env.SOAK_LABEL || String(seconds);
if (!/^[\w-]+$/.test(label)) throw Error('Invalid run label');
const track = await voiceTrack(
  [join(folder, 'zh-0-1-004.wav'), 1600, join(folder, 'zh-0-1-051.wav'), 2500],
  post,
);
const tail = await readFile(post);
const size = 32000 * seconds;
tail.writeUInt32LE(tail.length - 8 + size, 4);
tail.writeUInt32LE(tail.length - 44 + size, 40);
const f = await open(file, 'wx');
try {
  await f.write(tail, 0, 44, 0);
  await f.write(tail, 44, tail.length - 44, 44 + size);
} finally {
  await f.close();
}
const dir = resolve('.work/reports');
await mkdir(dir, { recursive: true });
const resultFile = join(dir, 'soak-' + label + '.json');
const report = { duration: seconds, marker: track.marks, observations: [], status: 'starting' };
const save = () => writeFile(resultFile, JSON.stringify(report, null, 2));
await save();
const { context, start, base, sw, errors } = await browser({ ...fixture, audio: file });
try {
  const html = await readFile('tests/fixtures/books.html', 'utf8');
  await context.route('https://books.test/**', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
  );
  const login = await fakeLogin(context, () => start.locator('#connect').click());
  assert.equal(await login.locator('h1').innerText(), '已启用 ChatGPT 订阅');
  await login.close();
  const target = await context.newPage();
  await target.goto('https://books.test/test');
  await start.bringToFront();
  await start.evaluate(() =>
    chrome.storage.local.set({ settings: { speak: false, shareText: true } }),
  );
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await target.bringToFront();
  await panel.waitFor('document.querySelector("#site").textContent==="books.test"');
  await panel.waitFor('document.querySelector("#modelLabel").textContent.includes("Luna")');
  await panel.cmd('Performance.enable');
  await panel.click('#call');
  await panel.waitFor('document.body.dataset.mic==="call"');
  const t0 = Date.now();
  report.started = new Date(t0).toISOString();
  report.status = 'listening';
  async function sample() {
    const data = await panel.evaluate(
      '({mic:document.body.dataset.mic, phase:document.querySelector("#voiceState").textContent,clock:document.querySelector("#duration").textContent,meter:document.querySelector("#meter").textContent,turns:document.querySelectorAll(".turn").length})',
    );
    const { metrics } = await panel.cmd('Performance.getMetrics');
    const perf = Object.fromEntries(
      metrics
        .filter((m) =>
          [
            'JSHeapUsedSize',
            'TaskDuration',
            'Nodes',
            'Documents',
            'LayoutCount',
            'ScriptDuration',
          ].includes(m.name),
        )
        .map(({ name, value }) => [name, Math.trunc(100 * value) / 100]),
    );
    const entry = { seconds: Math.round((Date.now() - t0) / 10) / 100, ...data, ...perf };
    report.observations.push(entry);
    await save();
    return entry;
  }
  const interval = seconds < 240 ? 4000 : 60000;
  do {
    const observation = await sample();
    assert.equal(observation.turns, 0, 'silence produced a transcript');
    assert.equal(observation.mic, 'call');
    assert.equal(observation.meter, '本地 0 · GPT 0');
    const left = t0 + seconds * 1000 - Date.now();
    if (left <= 1200) break;
    await wait(Math.min(interval, left - 650));
  } while (Date.now() - t0 < seconds * 1000);
  report.silenceVerifiedAt = new Date().toISOString();
  await panel.waitFor('document.body.dataset.mic==="off"', 17000);
  const final = await sample();
  report.finished = new Date().toISOString();
  report.scrolled = await target.evaluate(() => window.scrollY);
  report.meter = await start.evaluate(() => chrome.storage.local.get('counters'));
  report.errors = [...errors, ...panel.events];
  assert.equal(final.turns, 2);
  assert.equal(final.meter, '本地 2 · GPT 0');
  assert(report.scrolled > 200);
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
  console.log(
    'Verified ' + seconds + ' s of silence, followed by a voice scroll and hang-up.',
    final.meter,
    report.scrolled,
  );
} catch (e) {
  report.status = 'failed';
  report.problem = e.message;
  throw e;
} finally {
  await save();
  await context.close();
}
