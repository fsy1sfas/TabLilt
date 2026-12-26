import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { isolatedExtension, browser } from './rig.mjs';
import { voiceTrack } from './side.mjs';
const fixture = await isolatedExtension();
const file = join(fixture.root, 'microphone-trial.wav');
await voiceTrack(
  [750, join(process.env.SPEECH_FIXTURES || '.work/qa/speech', 'zh-0-1-001.wav'), 3000],
  file,
);
const { context, start, errors } = await browser({ ...fixture, audio: file });
try {
  const network = [];
  context.on('request', (r) => {
    if (/^https?:/.test(r.url())) network.push(new URL(r.url()).hostname);
  });
  await start.waitForFunction(() =>
    document.getElementById('allowMic').textContent.includes('试说一句'),
  );
  await start.locator('#allowMic').click();
  await start.locator('#trialRetry:visible').waitFor({ timeout: 18000 });
  const value = await start.locator('#trialText').textContent();
  const timing = await start.locator('#trialInfo').textContent();
  assert(value.includes('机械键盘'), value + ' / ' + timing);
  assert(timing.includes('已关闭'));
  await start.screenshot({ path: resolve('.work/reports/trial.png'), animations: 'disabled' });
  await start.locator('#trialDone').click();
  assert.equal(await start.locator('#trialText').textContent(), '');
  const stored = await start.evaluate(async () =>
    JSON.stringify([await chrome.storage.local.get(), await chrome.storage.session.get()]),
  );
  assert(!stored.includes('机械键盘'));
  assert(!stored.includes('"requests":1'));
  assert.deepEqual(network, []);
  assert.deepEqual(errors, []);
  assert(!context.pages().some((tab) => tab.url().includes('bilibili.com')));
  console.log(
    'Local voice check passed without model requests, navigation or stored transcript.',
    timing,
  );
} finally {
  await context.close();
}
