import { browser, isolatedExtension, fakeLogin } from './rig.mjs';
import assert from 'node:assert/strict';

const fixture = await isolatedExtension();
const client = 'oaiapp_persist';
const state = async (start) =>
  start.evaluate(async () => {
    const registered = await new Promise((resolve, reject) => {
      const db = indexedDB.open('tablilt.accounts.v1', 1);
      db.onerror = () => reject(db.error);
      db.onsuccess = () => {
        const read = db.result
          .transaction('registry', 'readonly')
          .objectStore('registry')
          .get('accounts');
        read.onsuccess = () => {
          db.result.close();
          resolve(read.result);
        };
        read.onerror = () => reject(read.error);
      };
    });
    const storage = [
      await chrome.storage.local.get(),
      await chrome.storage.session.get(),
      registered,
    ];
    return {
      meta:
        registered?.profiles?.map((p) => ({
          client: p.client,
          remembered: !!p.file,
          extractable: p.file?.key?.extractable,
        })) ?? [],
      host: registered?.host,
      hasToken:
        JSON.stringify(storage).includes('simulation_') ||
        JSON.stringify(storage).includes('access_token'),
    };
  });
const io = async (start) =>
  start.evaluate(async () => {
    const raw = await (
      await (await navigator.storage.getDirectory()).getFileHandle('fixture.tabkey')
    ).getFile();
    const bytes = await raw.text();
    return {
      bytes: raw.size,
      header: bytes.startsWith('TabLilt secure session v1'),
      rawToken: bytes.includes('simulation_'),
    };
  });
let installation;
{
  const { context, start, errors } = await browser(fixture);
  try {
    const flow = await fakeLogin(context, () => start.locator('#connect').click(), { client });
    await flow.locator('#primary').waitFor({ state: 'visible' });
    // Provide a disposable test file handle rather than showing a native Save
    // dialog. Production code never opens the origin-private test location.
    await flow.evaluate(() => {
      Object.defineProperty(window, 'showSaveFilePicker', {
        value: async () =>
          (await navigator.storage.getDirectory()).getFileHandle('fixture.tabkey', {
            create: true,
          }),
      });
    });
    await flow.locator('#primary').click();
    await flow
      .waitForFunction(() => document.querySelector('#primary').hidden, undefined, {
        timeout: 6000,
      })
      .catch(async () => {
        throw Error(await flow.locator('#remember-note').textContent());
      });
    const stored = await io(flow);
    assert(stored.bytes > 100 && stored.header && !stored.rawToken);
    const before = await state(start);
    assert(!before.hasToken);
    assert.equal(before.meta[0].remembered, true);
    assert.equal(before.meta[0].extractable, false);
    installation = before.host;
    await flow.close();
    await start.evaluate(() => (location.hash = 'account'));
    assert.equal(await start.locator('.profile').count(), 1);
    const identity = await fakeLogin(context, () => start.locator('#addAccount').click(), {
      client: 'oaiapp_second',
      identityOnly: true,
    });
    assert.match(await identity.locator('h1').innerText(), /订阅未授权/);
    await identity.close();
    await start.waitForFunction(() => document.querySelectorAll('.profile').length === 2);
    await start.getByRole('button', { name: '切换账号', exact: true }).click();
    await start.waitForFunction(() =>
      document.querySelector('#model').textContent.includes('Luna fixture'),
    );
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
{
  const { context, start, errors } = await browser(fixture);
  try {
    await start.waitForFunction(
      () => document.querySelector('#model').textContent.includes('Luna fixture'),
      undefined,
      { timeout: 8000 },
    );
    const after = await state(start);
    assert.equal(after.host, installation);
    assert.equal(after.meta.length, 2);
    assert(!after.hasToken);
    assert.equal(after.meta[0].remembered, true);
    await start.evaluate(() => (location.hash = 'account'));
    const reauth = await fakeLogin(
      context,
      () => start.getByRole('button', { name: '重新授权', exact: true }).click(),
      { client, existing: true },
    );
    assert.equal(await reauth.locator('h1').innerText(), '已连接 ChatGPT');
    await reauth.close();
    await start.getByRole('button', { name: '退出登录', exact: true }).click();
    await start.locator('#decisionYes').click();
    await start.waitForFunction(
      () => !document.querySelector('#accounts').innerText.includes('退出登录'),
    );
    const cleared = await io(start);
    assert.equal(cleared.bytes, 0);
    const final = await state(start);
    assert(!final.hasToken);
    assert.equal(final.meta[0].client, client);
    assert.equal(final.meta[0].remembered, false);
    assert.equal(final.host, installation);
    assert.deepEqual(errors, []);
    console.log(
      'Encrypted test file survived restart, grants stayed separate, reauth reused registration and sign-out removed the session.',
    );
  } finally {
    await context.close();
  }
}
