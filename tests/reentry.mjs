// Repeated cold and warm voice starts in the same browser. Keep the actual
// offscreen worker's idle lifetime intact and verify release between bursts.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browser, isolatedExtension } from './rig.mjs';
import { attachPanel, grantForTests, voiceTrack } from './side.mjs';

const rounds = Number(process.argv[2] || 1);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 90) throw Error('Expected 1 to 90 bursts');
const label = process.env.REENTRY_NAME || 'local';
if (!/^[a-z0-9-]+$/.test(label)) throw Error('Invalid label');
const standby = process.argv.includes('--standby');
const fixture = await isolatedExtension();
await grantForTests(fixture);
const file = join(fixture.root, 'short-command.wav');
const sample = await voiceTrack(
  [350, join(process.env.SPEECH_FIXTURES || '.work/qa/speech', 'zh-0-1-004.wav'), 1800],
  file,
);
const { context, start, base, errors } = await browser({ ...fixture, audio: file });
const report = {
  rounds,
  label,
  standby,
  start: new Date().toISOString(),
  stage: 'starting',
  events: [],
  releases: [],
};
const save = () =>
  writeFile('.work/reports/reentry-' + label + '.json', JSON.stringify(report, null, 2));
try {
  const html = await readFile('tests/fixtures/books.html', 'utf8');
  await context.route('https://books.test/**', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
  );
  const page = await context.newPage();
  await page.goto('https://books.test/');
  await start.bringToFront();
  await start.waitForSelector('#setupStatus:not(:empty)');
  await start.evaluate(
    (enabled) =>
      chrome.storage.local.set({
        settings: {
          speak: false,
          autoCall: false,
          mode: 'smart',
          pace: 'smart',
          holdReady: enabled,
        },
      }),
    standby,
  );
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  const cdp = await context.newCDPSession(start);
  await page.bringToFront();
  await panel.waitFor('document.querySelector("#site").innerText.includes("books.test")');
  async function workers() {
    const { targetInfos } = await cdp.send('Target.getTargets');
    return targetInfos
      .filter((t) => t.type === 'worker')
      .map((t) => [
        t.url.startsWith(base) ? t.url.split('/').at(-1) : 'unknown',
        t.title.startsWith(base) ? t.title.split('/').at(-1) : t.title.slice(0, 36),
      ]);
  }
  if (standby) await wait(6800);
  const before = await workers();
  report.before = before;
  const state = async () =>
    panel.evaluate(
      '({mic:document.body.dataset.mic,count:document.querySelector("#meter").textContent})',
    );
  const waitForEnd = async () => {
    const until = Date.now() + 22000;
    do {
      if ((await state()).mic === 'off') return;
      await wait(65);
    } while (Date.now() < until);
    throw Error('microphone did not close');
  };
  report.stage = 'running';
  await save();
  for (let i = 0; i < rounds; i++) {
    for (const position of ['cold', 'warm']) {
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      const origin = Date.now();
      await panel.click('#clip');
      await panel.waitFor('document.body.dataset.mic==="clip"', 3000);
      await waitForEnd();
      const finished = Date.now();
      await wait(400);
      const event = await panel.evaluate(
        '({text:document.querySelector(".turn:last-child .bubble")?.innerText,answer:document.querySelector(".turn:last-child .answerText")?.innerText,meta:document.querySelector(".turn:last-child .meta small")?.innerText})',
      );
      const status = await state();
      const y = await page.evaluate(() => scrollY);
      report.events.push({
        i,
        position: standby && position === 'cold' ? 'standby' : position,
        rawMs: finished - origin,
        approxAfterVoice: Math.round(finished - origin - sample.marks[0].end),
        ...event,
        ...status,
        y,
      });
      await save();
      assert(event.answer?.includes('往下翻'), JSON.stringify(event));
      assert(y > 100);
      assert.equal(status.count, '本地 ' + report.events.length + ' · GPT 0');
      await wait(750);
    }
    const running = await workers();
    // Reproduce a pointer re-entering the voice button just after hangup.
    await panel.evaluate(
      'document.querySelector("#clip").dispatchEvent(new PointerEvent("pointerenter"))',
    );
    report.running = running;
    report.waitingSince = new Date().toISOString();
    await save();
    await wait(169000);
    const current = await workers();
    report.releases.push({ i, at: new Date().toISOString(), current, mode: await state() });
    await save();
    if (standby)
      assert(current.length >= running.length, 'the standby worker was unexpectedly lost');
    else assert(current.length < running.length, 'idle recognizer was not released after hover');
    assert.equal((await state()).mic, 'off');
    assert.equal((await state()).count, '本地 ' + report.events.length + ' · GPT 0');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(panel.events, []);
  if (standby) {
    await start.evaluate(async () => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, holdReady: false } });
    });
    await wait(169000);
    report.afterOff = await workers();
    assert(
      report.afterOff.length < report.running.length,
      'disabling standby did not release dictation',
    );
  }
  report.stage = 'passed';
  report.end = new Date().toISOString();
  console.log(
    label,
    report.events.length,
    'voice inputs,',
    report.releases.length,
    'idle checks. No model call.',
  );
} catch (e) {
  report.error = e.message;
  report.stage = 'failed';
  throw e;
} finally {
  await save();
  await context.close();
}
