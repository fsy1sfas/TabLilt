// Long, real-time microphone test. The first hour crosses the synthetic
// provider's normal 3600-second expiry boundary. Between commands the file
// alternates between digital silence, fan noise and short keyboard-like clicks.
import assert from 'node:assert/strict';
import { readFile, writeFile, open, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedExtension, browser, fakeLogin } from './rig.mjs';
import { grantForTests, attachPanel, voiceTrack } from './side.mjs';

const seconds = Number(process.argv[2] || 100);
if (!Number.isSafeInteger(seconds) || seconds < 88 || seconds > 16900)
  throw Error('Duration must be 88–16900 seconds.');
const rootSamples = process.env.SPEECH_FIXTURES || '.work/qa/speech';
const fixture = await isolatedExtension();
await grantForTests(fixture);
const audio = join(fixture.root, 'timeline.wav');
const cuts = [];
const step = seconds < 900 ? Math.floor((seconds - 42) / 2) : 610;
const commands = [
  [0, '剪辑教程'],
  [4, '往下翻了'],
  [5, '到页首|到顶了'],
  [9, 'TEST ONLY'],
  [25, '标出'],
  [27, '找到'],
  [5, '顶|页首'],
  [17, '停下'],
];
const samples = new Map();
for (const id of [...commands.map((item) => item[0]), 51]) {
  const filename = join(fixture.root, 'trimmed-' + id + '.wav');
  const track = await voiceTrack(
    [join(rootSamples, 'zh-0-1-' + String(id).padStart(3, '0') + '.wav')],
    filename,
  );
  samples.set(id, { pcm: (await readFile(filename)).subarray(44), end: track.marks[0].end });
}
for (let t = 8, cycle = 0; t <= seconds - 30; t += step, cycle++) {
  const group = cycle % 2 === 0 ? commands.slice(0, 4) : [...commands.slice(4, 7), commands[3]];
  for (let i = 0; i < group.length; i++)
    cuts.push({ at: t + i * 5, id: group[i][0], want: group[i][1] });
}
cuts.push(
  { at: seconds - 12, id: 9, want: 'TEST ONLY' },
  { at: seconds - 5, id: 51, want: '通话结束' },
);
await voiceTrack([1], audio);
const header = (await readFile(audio)).subarray(0, 44);
header.writeUInt32LE(seconds * 32000 + 36, 4);
header.writeUInt32LE(seconds * 32000, 40);
const disk = await open(audio, 'w');
let seed = 190036;
const rand = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32 - 0.5;
};
const steady = Buffer.alloc(32000 * 5);
let colored = 0;
for (let n = 0; n < steady.length / 2; n++) {
  colored = colored * 0.982 + rand() * 18;
  const hum = Math.sin((2 * Math.PI * 60 * n) / 16000) * 32;
  const tap = n % 16000 < 400 ? Math.exp(-(n % 16000) / 68) * rand() * 3600 : 0;
  steady.writeInt16LE(Math.round(hum + colored + tap), n * 2);
}
try {
  await disk.write(header, 0, header.length, 0);
  await disk.truncate(44 + seconds * 32000);
  for (let t = 3; t < seconds - 5; t += 15) {
    // Keep the recognizable commands separate from artificial background.
    if (cuts.some((c) => c.at < t + 6 && c.at + 4 > t)) continue;
    await disk.write(steady, 0, steady.length, 44 + 32000 * t);
  }
  for (const c of cuts) {
    const { pcm, end } = samples.get(c.id);
    c.end = c.at * 1000 + end;
    await disk.write(pcm, 0, pcm.length, 44 + c.at * 32000);
  }
} finally {
  await disk.close();
}

const { context, start, base, errors } = await browser({ ...fixture, audio });
const dir = resolve('.work/reports');
await mkdir(dir, { recursive: true });
const data = { version: 1, duration: seconds, cuts, state: 'starting', checks: [], events: [] };
const save = () => writeFile(join(dir, 'long-call-' + seconds + '.json'), JSON.stringify(data));
try {
  const pageSource = await readFile('tests/fixtures/books.html', 'utf8');
  await context.route('https://books.test/**', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: pageSource }),
  );
  const flow = await fakeLogin(context, () => start.locator('#connect').click());
  await flow.locator('#done:visible').waitFor();
  await start.waitForFunction(
    () => document.getElementById('model').textContent.includes('Luna fixture'),
    undefined,
    { timeout: 10000 },
  );
  await flow.close();
  const page = await context.newPage();
  await page.goto('https://books.test/reading');
  await start.bringToFront();
  await start.evaluate(async () => {
    await chrome.storage.local.set({
      settings: {
        speak: false,
        shareText: true,
        pace: 'smart',
        strict: false,
        newTabs: false,
        perCall: 200,
      },
    });
    await chrome.bookmarks.create({ title: '剪辑教程 · 书桌', url: 'https://books.test/editing' });
  });
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await page.bringToFront();
  await panel.waitFor('document.querySelector("#modelLabel").textContent.includes("Luna")');
  await panel.cmd('Performance.enable');
  await panel.evaluate(
    '(' +
      (() => {
        const log = (globalThis.probeLog = { start: performance.now(), events: [] });
        const map = new WeakMap();
        const watcher = new MutationObserver(() => {
          const el = document.querySelector('.turn:last-child');
          if (!el) return;
          let record = map.get(el);
          if (!record) {
            record = {
              start: Math.round(performance.now() - log.start),
              input: el.querySelector('.bubble')?.textContent,
            };
            map.set(el, record);
            log.events.push(record);
          }
          if (!record.done && el.querySelector('.answerText:not(.pending)')) {
            record.done = Math.round(performance.now() - log.start);
            record.answer = el.querySelector('.answerText').textContent;
            record.meta = el.querySelector('.meta small')?.innerText;
          }
        });
        watcher.observe(document.getElementById('thread'), {
          childList: true,
          attributes: true,
          subtree: true,
          characterData: true,
        });
        return true;
      }).toString() +
      ')()',
  );
  await panel.click('#call');
  const t0 = Date.now();
  data.started = new Date(t0).toISOString();
  data.state = 'running';
  await panel.waitFor('document.body.dataset.mic==="call"');
  let last = -60000;
  while (Date.now() - t0 < seconds * 1000 + 15000) {
    const status = await panel.evaluate(
      '({mode:document.body.dataset.mic,clock:document.getElementById("duration").textContent,meter:document.getElementById("meter").innerText,events:probeLog.events,waiting:!document.getElementById("decision").hidden})',
    );
    const elapsed = Date.now() - t0;
    data.events = status.events;
    if (status.waiting) throw Error('Unexpected confirmation pending');
    if (elapsed - last > 58000 || status.mode !== 'call') {
      const { metrics } = await panel.cmd('Performance.getMetrics');
      const perf = Object.fromEntries(
        metrics
          .filter((m) => ['JSHeapUsedSize', 'TaskDuration', 'Nodes'].includes(m.name))
          .map((m) => [m.name, Math.round(m.value)]),
      );
      data.checks.push({
        elapsed,
        mode: status.mode,
        meter: status.meter,
        clock: status.clock,
        n: status.events.length,
        perf,
      });
      last = elapsed;
      await save();
    }
    if (status.mode === 'off') break;
    const next = cuts.find((c) => c.at * 1000 > elapsed);
    await wait(next ? Math.min(30000, Math.max(500, next.at * 1000 - elapsed + 1000)) : 650);
  }
  data.finished = new Date().toISOString();
  data.errors = [...errors, ...panel.events];
  data.meter = await start.evaluate(() => chrome.storage.local.get('counters'));
  const found = data.events;
  const matches = cuts.map((expected, i) => ({
    id: expected.id,
    got: found[i]?.answer || '',
    pass: new RegExp(expected.want).test(found[i]?.answer || ''),
    latency: found[i]?.done - expected.end,
  }));
  const responses = found.filter((e) => e.answer?.includes('TEST ONLY'));
  const rotations = responses.map((e) => Number(/refresh (\d+)/.exec(e.answer)?.[1]));
  data.summary = {
    expected: cuts.length,
    actual: found.length,
    passed: matches.filter((m) => m.pass).length,
    questions: responses.length,
    refreshes: [...new Set(rotations)],
    falseTurns: Math.max(0, found.length - cuts.length),
  };
  assert.equal(data.checks.at(-1).mode, 'off');
  assert.equal(found.length, cuts.length);
  assert.equal(data.summary.questions, cuts.filter((c) => c.id === 9).length);
  assert.equal(data.summary.passed, cuts.length);
  assert.equal(data.errors.length, 0);
  if (seconds > 3800) assert(data.summary.refreshes.length >= 2);
  assert.deepEqual(data.summary.refreshes, [...data.summary.refreshes.keys()]);
  data.state = 'passed';
  console.log(JSON.stringify(data.summary));
} catch (e) {
  data.state = 'failed';
  data.problem = e.message;
  throw e;
} finally {
  await save();
  await context.close();
}
