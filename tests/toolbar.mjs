import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { grantForTests, attachPanel, voiceTrack } from './side.mjs';
import { isolatedExtension, browser } from './rig.mjs';
const root = process.env.SPEECH_FIXTURES || '.work/qa/speech';
const fixture = await isolatedExtension();
await grantForTests(fixture);
const wave = join(fixture.root, 'gesture.wav');
await voiceTrack(
  [1200, join(root, 'zh-0-1-004.wav'), 2500, join(root, 'zh-0-1-005.wav'), 3500],
  wave,
);
const { context, start, errors, base } = await browser({ ...fixture, audio: wave });
try {
  const contents = await readFile('tests/fixtures/books.html', 'utf8');
  await context.route('https://books.test/**', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: contents }),
  );
  const page = await context.newPage();
  await page.goto('https://books.test/');
  await start.bringToFront();
  await start.evaluate(() =>
    chrome.storage.local.set({ settings: { speak: false, autoCall: true } }),
  );
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await page.bringToFront();
  await panel.waitFor('document.querySelector("#site").textContent==="books.test"');
  const permission = await panel.evaluate(
    'navigator.permissions.query({name:"microphone"}).then(p=>p.state)',
  );
  assert.equal(permission, 'granted');
  // Simulate only the extension activation message. Do not grant the side panel
  // a synthetic user press before it resumes its own audio context.
  const activate = () =>
    start.evaluate(async () => {
      const w = await chrome.windows.getCurrent();
      await chrome.storage.session.set({
        ['intent:' + w.id]: { type: 'call', at: Date.now(), key: crypto.randomUUID() },
      });
    });
  await wait(5500);
  await activate();
  await panel.waitFor('document.body.dataset.mic==="call"', 5000);
  await panel.waitFor('document.querySelector(".answerText")?.textContent.includes("往下")', 11000);
  assert((await page.evaluate(() => scrollY)) > 0);
  await panel.click('#mute');
  await panel.waitFor('document.body.dataset.mic==="muted"');
  await wait(5200);
  assert.equal(await panel.evaluate('document.querySelectorAll(".turn").length'), 1);
  assert((await page.evaluate(() => scrollY)) > 0);
  await activate();
  await panel.waitFor('document.body.dataset.mic==="off"', 3000);
  const tests = await panel.evaluate(
    '(' +
      (async () => {
        const local = speechSynthesis
          .getVoices()
          .filter((v) => v.localService && /^zh/i.test(v.lang));
        if (!local.length) return { voices: 0 };
        const result = await new Promise((resolve) => {
          const u = new SpeechSynthesisUtterance('浏览器');
          u.voice = local[0];
          u.lang = local[0].lang;
          u.volume = 0;
          u.rate = 1.1;
          let started = false;
          u.onstart = () => (started = true);
          u.onerror = (e) => resolve({ started, error: e.error });
          u.onend = () => resolve({ started, ended: true });
          setTimeout(() => {
            speechSynthesis.cancel();
            resolve({ started, timeout: true });
          }, 7000);
          speechSynthesis.speak(u);
        });
        return { voices: local.length, result };
      }).toString() +
      ')()',
  );
  assert.equal(
    await panel.evaluate('document.getElementById("meter").textContent'),
    '本地 1 · GPT 0',
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(panel.events, []);
  const kind = process.env.BROWSER_PATH?.includes('Edge') ? 'edge' : 'chromium';
  await writeFile(
    '.work/reports/toolbar-' + kind + '.json',
    JSON.stringify({ permission, tests, passed: true }),
  );
  console.log(
    'Toolbar activation, mute, ignored audio and hangup passed. Silent TTS capability:',
    JSON.stringify(tests),
  );
} finally {
  await context.close();
}
