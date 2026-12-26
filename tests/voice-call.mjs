import { isolatedExtension, browser, fakeLogin } from './rig.mjs';
import { attachPanel, grantForTests, voiceTrack } from './side.mjs';
import { join, resolve } from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const fixture = await isolatedExtension();
await grantForTests(fixture);
const stall = Number(process.env.SIMULATE_COLD_MS || '0');
if (stall > 0 && stall < 18000) {
  const path = join(fixture.ext, 'voice.js');
  const voiceFile = await readFile(path, 'utf8');
  const marker = 'async function load() {';
  assert(voiceFile.includes(marker));
  await writeFile(
    path,
    voiceFile.replace(
      marker,
      marker + '\n  await new Promise(done=>setTimeout(done,' + stall + '));',
    ),
  );
}
const folder = process.env.SPEECH_FIXTURES || '.work/qa/speech';
const track = join(fixture.root, 'test.wav');
const indices = (process.env.CLIPS || '0,4,5,25,27,5,1,6,9,17,51').split(',').map(Number);
const voice = process.env.VOICE || '0-1';
const schedule = await voiceTrack(
  [
    5000,
    ...indices.flatMap((i) => [
      join(folder, 'zh-' + voice + '-' + String(i).padStart(3, '0') + '.wav'),
      1250,
    ]),
    2000,
  ],
  track,
);
const { context, start, sw, base, errors } = await browser({ ...fixture, audio: track });
const report = resolve('.work/reports');
await mkdir(report, { recursive: true });
let panel;
const events = [];
try {
  const data = await readFile('tests/fixtures/books.html', 'utf8');
  await context.route('https://books.test/**', (r) =>
    r.fulfill({ body: data, contentType: 'text/html; charset=utf-8' }),
  );
  await context.route('https://search.bilibili.com/**', (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><title>Offline fixture</title><main><div class="bili-video-card"><a href="https://www.bilibili.com/zh-Hans/video/BV0000000001/">123次 05:32</a><a href="https://www.bilibili.com/zh-Hans/video/BV0000000001/"><h3>模拟视频一</h3></a></div><div class="bili-video-card"><a href="https://www.bilibili.com/zh-Hans/video/BV0000000002/">324次 12:34</a><a href="https://www.bilibili.com/zh-Hans/video/BV0000000002/"><h3>模拟视频二</h3></a></div></main>',
    }),
  );
  await context.route('https://www.bilibili.com/**', (r) =>
    r.fulfill({ body: data, contentType: 'text/html; charset=utf-8' }),
  );
  const login = await fakeLogin(context, () => start.locator('#connect').click());
  assert.equal(await login.locator('h1').innerText(), '已启用 ChatGPT 订阅');
  await login.close();
  const target = await context.newPage();
  await target.goto('https://books.test/reading');
  await start.bringToFront();
  await start.evaluate(async () => {
    await chrome.bookmarks.create({
      title: '剪辑教程 · 独立书店',
      url: 'https://books.test/editing',
    });
    await chrome.storage.local.set({
      settings: { newTabs: false, speak: false, shareText: true, autoCall: true },
    });
  });
  await start.locator('#finish').click();
  panel = await attachPanel(start, base);
  await target.bringToFront();
  await panel.waitFor('document.querySelector("#site").textContent==="books.test"');
  await panel.screenshot(join(report, 'real-panel.png'));
  await panel.evaluate(
    'globalThis.speechTest={events:[],t0:performance.now()};new MutationObserver(()=>{const t=globalThis.speechTest;const turns=Array.from(document.querySelectorAll(".turn"));for (let i=0;i<turns.length;i++){const r=turns[i];if(!t.events[i])t.events[i]={start:performance.now()-t.t0};const e=t.events[i];e.request=r.querySelector(".bubble")?.textContent;e.response=r.querySelector(".answerText")?.textContent;if(!r.querySelector(".pending")&&!e.done)e.done=performance.now()-t.t0;}}).observe(document.getElementById("thread"),{childList:true,subtree:true,characterData:true,attributes:true});true',
  );
  await panel.click('#call');
  await panel.waitFor('document.body.dataset.mic==="call"');
  const t = Date.now();
  console.log('Real extension side panel + test microphone started, fixture ' + voice + '.');
  let idleChecked = false;
  while (Date.now() - t < schedule.ms + 4500) {
    const info = await panel.evaluate(
      '({mode:document.body.dataset.mic, state:document.querySelector("#voiceState").textContent, meter:document.querySelector("#meter").textContent, turns:speechTest.events})',
    );
    if (Date.now() - t >= 4100 && !idleChecked) {
      assert.equal(info.turns.length, 0, 'quiet warmup should not submit anything');
      assert.equal(info.meter, '本地 0 · GPT 0');
      await panel.screenshot(join(report, 'real-call.png'));
      idleChecked = true;
    }
    for (let n = events.length; n < info.turns.length; n++) {
      const turn = info.turns[n];
      if (!turn.done) break;
      const expected = schedule.marks[n];
      turn.finishEstimate = expected ? Math.round(turn.done - expected.end) : null;
      console.log(
        n + 1 + '.',
        turn.request,
        '→',
        turn.response?.slice(0, 90),
        '~' + turn.finishEstimate + ' ms',
        info.meter,
      );
      events.push(turn);
      if (n === 2 || n === 7) await panel.screenshot(join(report, 'real-turn-' + n + '.png'));
    }
    if (info.mode === 'off' && Date.now() - t > 1000) break;
    await wait(130);
  }
  await wait(400);
  const final = await panel.evaluate(
    '({mode:document.body.dataset.mic,meter:document.querySelector("#meter").textContent,turns:speechTest.events})',
  );
  const summary = {
    voice,
    stall,
    schedule,
    events,
    final,
    errors,
    sideErrors: panel.events,
    stats: await sw.evaluate(() => chrome.storage.local.get('counters')),
  };
  await writeFile(
    join(report, 'call-' + voice + (stall ? '-delayed' : '') + '.json'),
    JSON.stringify(summary, null, 2),
  );
  await panel.screenshot(join(report, 'real-call-end.png'));
  console.log(
    'Ended:',
    final.mode,
    final.meter,
    'turns',
    final.turns.length,
    'errors',
    errors,
    panel.events,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(panel.events, []);
  assert.equal(final.mode, 'off', 'voice hangup');
  assert.equal(final.turns.length, indices.length);
  assert.equal(final.meter, '本地 ' + (indices.length - 1) + ' · GPT 1');
  assert((await target.url()).includes('/video/BV0000000002'));
  assert(final.turns.some((t) => t.response.includes('TEST ONLY')));
} finally {
  await context.close();
}
