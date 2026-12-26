// Smoke test the unmodified release in a new profile. No pre-granted optional
// permissions, provider shim or real account. The destination is an offline page.
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { readFile, writeFile, mkdtemp, mkdir } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { browser } from './rig.mjs';
import { attachPanel, voiceTrack } from './side.mjs';

const ext = resolve(process.argv.slice(2).find((s) => !s.startsWith('--')) || 'dist');
const { version, optional_permissions: optional } = JSON.parse(
  await readFile(join(ext, 'manifest.json'), 'utf8'),
);
assert(optional.includes('bookmarks') && optional.includes('history'));
await mkdir('.work/qa', { recursive: true });
await mkdir('.work/reports', { recursive: true });
const root = await mkdtemp(resolve('.work/qa/first-call-'));
const audio = join(root, 'speech.wav');
const engine = process.env.BROWSER_PATH?.toLowerCase().includes('edge') ? 'edge' : 'chrome';
const variant = process.env.VOICE || '0-1';
assert(/^\d+--?\d+$/.test(variant));
const inputs = resolve(process.env.SPEECH_FIXTURES || '.work/qa/speech');
const immediate = process.argv.includes('--immediate');
const reportName = immediate ? 'immediate-call-' : 'first-call-';
const save = resolve('.work/reports', reportName + engine + '-' + variant + '.json');
const cues = [1, 0, 30, 9, 4, 11, 1, 51];
const schedule = await voiceTrack(
  [
    immediate ? 0 : 6900,
    ...cues.flatMap((i) => [
      join(inputs, 'zh-' + variant + '-' + String(i).padStart(3, '0') + '.wav'),
      2200,
    ]),
    4000,
  ],
  audio,
);
const { context, base, start, errors } = await browser({ ext, root, audio });
const run = {
  engine,
  version,
  variant,
  cues,
  immediate,
  firstSpeechMs: schedule.marks[0].start,
  events: [],
  providerRequests: 0,
  errors,
};
try {
  context.on('request', (request) => {
    const host = new URL(request.url()).hostname;
    if (host === 'openai.com' || host.endsWith('.openai.com')) run.providerRequests++;
  });
  await context.route('https://search.bilibili.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><title>Offline fixture</title><h1>机械键盘</h1><main style="height:3000px">测试网页</main>',
    }),
  );
  await start.waitForSelector('#setupStatus:not(:empty)');
  const permissions = () => start.evaluate(() => chrome.permissions.getAll());
  const before = await permissions();
  assert(!before.origins.includes('<all_urls>'));
  assert(optional.every((permission) => !before.permissions.includes(permission)));
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  // A side-panel target can exist before Chromium has painted its final size.
  // Hit-test the actual button and require stable bounds before a single click.
  const target =
    '(' +
    (() => {
      const el = document.getElementById('call');
      if (!el || el.disabled || !el.onclick || document.visibilityState !== 'visible') return null;
      const { x, y, width, height } = el.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return width && height && hit && el.contains(hit) ? [x, y, width, height].join(',') : null;
    }).toString() +
    ')()';
  const deadline = Date.now() + 8000;
  let last = null;
  for (;;) {
    const bounds = await panel.evaluate(target);
    if (bounds && bounds === last) break;
    assert(Date.now() < deadline, 'Start button did not stabilize');
    last = bounds;
    await wait(75);
  }
  await panel.click('#call');
  try {
    await panel.waitFor('document.body.dataset.mic==="call"');
  } catch (error) {
    run.startFailure = await panel.evaluate(
      '({mic: document.body.dataset.mic, visible:document.visibilityState, issue:document.querySelector(".answerText")?.innerText})',
    );
    throw error;
  }
  const began = Date.now();
  const state = () =>
    panel.evaluate(
      '(' +
        (() => ({
          mic: document.body.dataset.mic,
          meter: document.querySelector('#meter').textContent,
          turns: [...document.querySelectorAll('.turn')].map((row) => ({
            spoken: row.querySelector('.bubble')?.innerText,
            answer: row.querySelector('.answerText:not(.pending)')?.innerText,
            buttons: [...row.querySelectorAll('button')]
              .filter((el) => el.getBoundingClientRect().width)
              .map((el) => el.textContent.trim())
              .filter(Boolean),
          })),
        })).toString() +
        ')()',
    );
  while (Date.now() - began < schedule.ms + 3200) {
    const now = await state();
    while (run.events.length < now.turns.length) {
      const idx = run.events.length;
      const row = now.turns[idx];
      if (!row.answer) break;
      assert(schedule.marks[idx], 'Unexpected extra voice turn');
      run.events.push({
        ...row,
        meter: now.meter,
        elapsedAfterSpeechMs: Math.round(Date.now() - began - schedule.marks[idx].end),
      });
    }
    if (now.mic === 'off') break;
    await wait(90);
  }
  const final = await state();
  run.meter = final.meter;
  run.mic = final.mic;
  run.errors.push(...panel.events);
  const after = await permissions();
  assert.deepEqual(after.permissions.sort(), before.permissions.sort());
  assert.deepEqual(after.origins.sort(), before.origins.sort());
  assert.equal(run.providerRequests, 0);
  assert.equal(run.events.length, cues.length);
  const [first, bookmarks, history, subscription, site, newTab, again, stop] = run.events;
  for (const turn of [first, again]) assert.match(turn.answer, /哔哩哔哩搜索.*机械键盘/);
  assert.match(bookmarks.answer, /允许读取书签/);
  assert.match(history.answer, /允许读取历史记录/);
  for (const turn of [bookmarks, history]) assert(turn.buttons.includes('允许并继续'));
  assert(subscription.buttons.includes('Continue with ChatGPT'));
  assert(site.buttons.includes('仅此网站') && site.buttons.includes('允许跨站访问'));
  assert.match(newTab.answer, /已打开新标签页/);
  assert.match(stop.answer, /通话结束/);
  assert.equal(run.mic, 'off');
  assert.equal(run.meter, '本地 4 · GPT 0');
  const searches = context.pages().filter((page) => {
    const url = new URL(page.url());
    return url.hostname === 'search.bilibili.com' && url.searchParams.get('keyword') === '机械键盘';
  });
  assert.equal(searches.length, 2);
  assert.deepEqual(run.errors, []);
  run.passed = true;
  console.log(engine, version, 'Fresh call passed. Eight turns, no optional grants, no inference.');
} finally {
  await writeFile(save, JSON.stringify(run, null, 2));
  await context.close();
}
