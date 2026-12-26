import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedExtension, browser, fakeLogin } from './rig.mjs';
import { attachPanel, voiceTrack, grantForTests } from './side.mjs';
const fixture = await isolatedExtension();
await grantForTests(fixture);
const track = join(fixture.root, 'stop.wav');
const source = process.env.SPEECH_FIXTURES || '.work/qa/speech';
const script = await voiceTrack(
  [5400, join(source, 'zh-0-1-017.wav'), 1800, join(source, 'zh-0-1-004.wav'), 2000],
  track,
);
const { context, start, base, errors } = await browser({ ...fixture, audio: track });
try {
  const html = await readFile('tests/fixtures/books.html', 'utf8');
  await context.route('https://books.test/**', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
  );
  const auth = await fakeLogin(context, () => start.locator('#connect').click());
  await auth.close();
  await start.evaluate(() =>
    chrome.storage.local.set({ settings: { shareText: true, speak: false, newTabs: false } }),
  );
  const page = await context.newPage();
  await page.goto('https://books.test/qa');
  await start.bringToFront();
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await page.bringToFront();
  await panel.waitFor('document.querySelector("#modelLabel").textContent.includes("Luna")');
  const query = (expression) => panel.evaluate(expression);
  const invoke = async (text) => {
    const count = await query('document.querySelectorAll(".turn").length');
    await panel.send(text);
    await panel.waitFor(
      'document.querySelectorAll(".turn").length>' +
        count +
        '&&document.querySelector(".turn:last-child .answer.plan")!==null',
    );
  };
  await invoke('帮我点击最左边的选项 slow fixture step fixture');
  await page.mouse.click(705, 145);
  await panel.waitFor('document.querySelector(".turn:last-child .stopped")!==null', 1600);
  await invoke('帮我看看这页 slow fixture');
  await page.keyboard.press('Escape');
  await panel.waitFor('document.querySelector(".turn:last-child .stopped")!==null', 1600);
  assert.equal(await page.locator('[data-tablilt-ui]').count(), 0);
  assert.equal(await page.evaluate(() => document.body.dataset.last), undefined);
  await query(
    'window.probe={t0:performance.now()};new MutationObserver(()=>{if(!probe.stopped&&document.querySelectorAll(".stopped").length===3)probe.stopped=performance.now()-probe.t0;}).observe(document.querySelector("#thread"),{childList:true,subtree:true,attributes:true});true',
  );
  await panel.click('#call');
  await panel.waitFor('document.body.dataset.mic==="call"');
  const started = Date.now();
  await wait(4600);
  await invoke('帮我看看这个网页 slow fixture');
  await panel.waitFor('!!probe.stopped', 4000);
  const stop = await query('probe.stopped');
  await panel.waitFor(
    'document.querySelectorAll(".turn").length>=5 && document.querySelector(".turn:last-child .answerText:not(.pending)")!==null',
    7000,
  );
  await panel.click('#end');
  await wait(350);
  const log = await query(
    'Array.from(document.querySelectorAll(".turn")).map(t=>[t.querySelector(".bubble").innerText,t.querySelector(".answerText").innerText,t.querySelector(".meta small")?.innerText])',
  );
  assert.equal(log.length, 5);
  assert(log.slice(0, 3).every((item) => item[1].includes('已停止')));
  assert(!log.slice(0, 3).some((item) => item[1].includes('refresh')));
  assert.equal(log[3][1], '已停下。');
  assert(log[4][1].includes('往下'));
  assert((await page.evaluate(() => scrollY)) > 200);
  assert.deepEqual(panel.events, []);
  assert.deepEqual(errors, []);
  const details = {
    provider: 'offline fixture',
    sampleOnset: Math.round(script.marks[0].start),
    stopped: Math.round(stop),
    approximateBargeIn: Math.round(stop - script.marks[0].start),
    elapsed: Date.now() - started,
    log,
  };
  await writeFile('.work/reports/interrupt.json', JSON.stringify(details, null, 2));
  console.log(
    'Mouse takeover, Esc, mid-response speech interruption and immediate continuation passed. Approximate barge-in:',
    details.approximateBargeIn,
    'ms',
  );
} finally {
  await context.close();
}
