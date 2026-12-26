import assert from 'node:assert/strict';
import { isolatedExtension, browser, fakeLogin } from './rig.mjs';
const fixture = await isolatedExtension();
const { context, sw, start, errors } = await browser(fixture);
try {
  await start.locator('#setupStatus:not(:empty)').waitFor({ timeout: 7000 });
  const sign = () => start.locator('#connect').click();
  for (const mode of ['deny', 'bad-state']) {
    const failure = await fakeLogin(context, sign, { mode });
    assert.equal(await failure.locator('h1').innerText(), '没有完成连接');
    await failure.close();
  }
  const login = await fakeLogin(context, sign, { renew: true });
  const heading = await login.locator('h1').innerText();
  assert.equal(heading, '已启用 ChatGPT 订阅', await login.locator('body').innerText());
  assert(!login.url().includes('#'));
  await start.waitForFunction(
    () => document.getElementById('model').textContent.includes('Luna fixture'),
    undefined,
    { timeout: 6000 },
  );
  const text = await start.locator('#model').textContent();
  assert(!text.includes('Hidden'));
  const details = await sw.evaluate(async () => ({
    rules: await chrome.declarativeNetRequest.getSessionRules(),
    storage: JSON.stringify([await chrome.storage.session.get(), await chrome.storage.local.get()]),
  }));
  assert.equal(details.rules.length, 0);
  assert(!details.storage.includes('simulation_'));
  assert.deepEqual(errors, []);
  console.log(
    'Chromium MV3 fixture passed: denied consent, wrong state, sign-in, refresh, catalog, cleanup.',
  );
} finally {
  await context.close();
}
