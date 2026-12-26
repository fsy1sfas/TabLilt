// Bounded real-wall-clock test. Only the synthetic provider in an isolated
// extension is present. No dependency on a ChatGPT account, mic or network.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { join, resolve } from 'node:path';
import { writeFile, mkdir } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedExtension, browser, fakeLogin } from './rig.mjs';

const hours = Number(process.argv[2] || 1);
if (!Number.isInteger(hours) || hours < 1 || hours > 6) throw Error('Choose 1 to 6 hours');
const fixture = await isolatedExtension();
await build({
  entryPoints: ['tests/controller-entry.ts'],
  outfile: join(fixture.ext, 'qa.js'),
  bundle: true,
  format: 'esm',
  target: 'chrome122',
  platform: 'browser',
});
const { context, start, base, errors } = await browser(fixture);
const result = { hours, status: 'starting', samples: [] };
const dir = resolve('.work/reports');
await mkdir(dir, { recursive: true });
const store = () =>
  writeFile(join(dir, 'session-age-' + hours + '.json'), JSON.stringify(result, null, 2));
try {
  start.setDefaultTimeout(9000);
  await start.waitForFunction(() => !!document.querySelector('#setupStatus')?.textContent);
  await store();
  const flow = await fakeLogin(context, () => start.locator('#connect').click());
  assert.equal(await flow.locator('h1').innerText(), '已启用 ChatGPT 订阅');
  await flow.locator('#done:visible').waitFor({ timeout: 5000 });
  await start.waitForFunction(
    () => document.querySelector('#model').textContent.includes('Luna fixture'),
    undefined,
    { timeout: 8000 },
  );
  await flow.close();
  result.started = new Date().toISOString();
  result.status = 'running';
  await store();
  const other = await context.newPage();
  await other.goto('about:blank');
  const sample = async (round) => {
    const p = await context.newPage();
    await p.goto(base + '/panel.html', { timeout: 8000 });
    const current = await p.evaluate(async () => {
      const { rpc } = await import('./qa.js');
      const s = await rpc('state', {});
      const connected = s.accounts.find((a) => a.client === s.selected)?.subscribed === true;
      const open = (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }))
        .length;
      const req = {
        profile: s.selected,
        selection: { model: 'gpt-6-luna', effort: 'low' },
        prompt: 'offline lifetime probe',
        canAct: false,
        voice: false,
      };
      const [a, b, c] = await Promise.all([
        rpc('infer', req),
        rpc('infer', req),
        rpc('models', { client: s.selected }),
      ]);
      const refresh = [a.text, b.text].map((t) => Number(/refresh (\d+)/.exec(t)?.[1]));
      return { connected, open, refresh, available: c.length };
    });
    result.samples.push({ at: new Date().toISOString(), ...current });
    await store();
    assert.equal(current.connected, true);
    assert.equal(current.open, 1);
    assert.equal(current.available, 2);
    assert.deepEqual(current.refresh, [round, round]);
    await p.close();
  };
  await sample(0);
  await start.close();
  for (let n = 1; n <= hours; n++) {
    // Exceed a normal one-hour token lifetime, with no extensions views open.
    await wait(3_615_000);
    await sample(n);
  }
  assert.deepEqual(errors, []);
  result.status = 'passed';
  console.log(
    'Browser session survived',
    hours,
    'hourly expiry boundaries. Exactly one rotation per window.',
  );
} catch (e) {
  result.status = 'failed';
  result.error = e.message;
  throw e;
} finally {
  await store();
  await context.close();
}
