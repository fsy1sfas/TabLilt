import { isolatedExtension, browser, fakeLogin } from '../rig.mjs';
import { grantForTests, attachPanel, voiceTrack } from '../side.mjs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
const name = process.argv[2] || 'pilot';
if (!/^[a-z0-9-]+$/.test(name)) throw Error('invalid case');
const label = name + (process.env.MATRIX_LABEL || '');
if (!/^[a-z0-9-]+$/i.test(label)) throw Error('Invalid test label');
await mkdir('.work/reports', { recursive: true });
const input = resolve('.work/qa/runs/' + name);
const plan = JSON.parse(await readFile(input + '.json', 'utf8'));

const fixture = await isolatedExtension();
await grantForTests(fixture);
const { start, context, base, errors } = await browser({ ...fixture, audio: input + '.wav' });
const out = resolve('.work/reports/matrix-' + label + '.json');
const report = {
  name,
  label,
  date: new Date().toISOString(),
  wallSeconds: plan.ms / 1000,
  events: [],
  status: 'setup',
  snapshots: [],
  errors: [],
};
const save = () => writeFile(out, JSON.stringify(report));
try {
  const tone = join(fixture.root, 'silence.wav');
  await voiceTrack([125000], tone);
  const quiet = await readFile(tone);
  const data = (await readFile('tests/fixtures/books.html', 'utf8')).replace(
    '<section>',
    '<video src="/test-silence.wav" style="width:150px;height:65px" preload="auto"></video><section>',
  );
  for (const domain of [
    'books.test',
    'search.bilibili.com',
    'www.bilibili.com',
    'www.baidu.com',
    'www.bing.com',
  ]) {
    await context.route('https://' + domain + '/**', async (r) => {
      if (new URL(r.request().url()).pathname === '/test-silence.wav') {
        const range = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] || '');
        const start = Number(range?.[1] || 0),
          end = Number(range?.[2] || quiet.length - 1);
        return r.fulfill({
          contentType: 'audio/wav',
          status: range ? 206 : 200,
          body: quiet.subarray(start, end + 1),
          headers: {
            'Accept-Ranges': 'bytes',
            ...(range
              ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + quiet.length }
              : {}),
          },
        });
      }
      return r.fulfill({ contentType: 'text/html; charset=utf-8', body: data });
    });
  }
  const login = await fakeLogin(context, () => start.locator('#connect').click());
  await login.close();
  const target = await context.newPage();
  await target.goto('https://books.test/shelf');
  await start.bringToFront();
  await start.evaluate(
    async (prefs) => {
      await chrome.storage.local.set({ settings: prefs });
      for (const [word, path] of [
        ['剪辑教程', 'editing'],
        ['星空摄影', 'sky'],
        ['中文教程', 'language'],
      ])
        await chrome.bookmarks.create({
          title: word + ' · 书桌',
          url: 'https://books.test/' + path,
        });
    },
    {
      speak: false,
      shareText: true,
      sharePicture: true,
      mode: 'smart',
      newTabs: false,
      pace: process.env.PACE || 'smart',
      strict: process.env.STRICT === '1',
      perCall: 200,
    },
  );
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await target.bringToFront();
  await panel.waitFor('document.getElementById("site").innerText.includes("books.test")');
  await panel.waitFor('document.querySelector("#modelLabel").textContent.includes("Luna")');
  await panel.evaluate(
    '(' +
      (() => {
        const data = (globalThis.testLog = { events: [], start: performance.now() });
        const seen = new WeakMap();
        const listener = new MutationObserver(() => {
          const last = document.querySelector('.turn:last-child');
          if (!last) return;
          let current = seen.get(last);
          if (!current) {
            current = {
              start: Math.round(performance.now() - data.start),
              request: last.querySelector('.bubble')?.innerText,
            };
            seen.set(last, current);
            data.events.push(current);
          }
          const pending = last.querySelector('.answerText.pending');
          if (current.done == null && !pending) {
            current.done = Math.round(performance.now() - data.start);
            current.text = last.querySelector('.answerText')?.innerText;
            current.meta = last.querySelector('.meta small')?.innerText;
          }
        });
        listener.observe(document.querySelector('#thread'), {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        });
        return true;
      }).toString() +
      ')()',
  );
  await panel.click('#call');
  await panel.waitFor('document.body.dataset.mic==="call"');
  report.status = 'listening';
  report.started = new Date().toISOString();
  const startTime = Date.now();
  await panel.cmd('Performance.enable');
  await save();
  let lastSample = -61000;
  while (Date.now() - startTime < plan.ms + 2000) {
    const info = await panel.evaluate(
      '({mode:document.body.dataset.mic, meter:document.getElementById("meter").textContent, events:testLog.events, blocked:!document.getElementById("decision").hidden})',
    );
    if (info.mode !== 'call') throw Error('call was interrupted: ' + info.mode);
    if (info.blocked) await panel.click('#reject');
    report.events = info.events;
    report.meter = info.meter;
    report.elapsed = Date.now() - startTime;
    if (report.elapsed - lastSample >= 60000) {
      const { metrics } = await panel.cmd('Performance.getMetrics');
      const stats = Object.fromEntries(
        metrics
          .filter((m) =>
            ['TaskDuration', 'JSHeapUsedSize', 'Nodes', 'Documents', 'LayoutCount'].includes(
              m.name,
            ),
          )
          .map((m) => [m.name, m.value]),
      );
      report.snapshots.push({ at: report.elapsed, stats });
      lastSample = report.elapsed;
      await save();
    }
    await sleep(1400);
  }
  await panel.click('#end');
  report.status = 'passed';
  report.finished = new Date().toISOString();
  report.errors = [...errors, ...panel.events];
  report.items = plan.marks.map((m, i) => {
    const byOrder = report.events.length === plan.marks.length ? report.events[i] : undefined;
    const observed =
      byOrder && byOrder.start >= m.start - 450 && byOrder.start <= m.end + 2000
        ? byOrder
        : report.events.find(
            (e) =>
              e.start >= m.start - 190 && e.start < (plan.marks[i + 1]?.start ?? plan.ms) - 130,
          );
    return {
      ...m,
      observed,
      match: new RegExp(m.expect).test(observed?.text || ''),
      delay: observed ? observed.done - m.end : null,
    };
  });
  const matches = report.items.filter((e) => e.match);
  const latency = matches
    .filter((m) => !m.expect.includes('TEST ONLY'))
    .map((m) => m.delay)
    .sort((a, b) => a - b);
  const q = (r) => latency[Math.floor(latency.length * r)];
  report.summary = {
    hits: matches.length,
    tested: plan.marks.length,
    turns: report.events.length,
    median: q(0.5),
    p95: q(0.95),
    counts: report.meter,
    errors: report.errors.length,
  };
  console.log(label, JSON.stringify(report.summary));
  assert(!report.errors.length);
} catch (e) {
  report.status = 'failed';
  report.failure = String(e);
  throw e;
} finally {
  await save();
  await context.close();
}
