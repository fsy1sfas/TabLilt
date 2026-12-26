import { chromium } from 'playwright-core';
import { build } from 'esbuild';
import { cp, mkdir, mkdtemp, access, link, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

export async function isolatedExtension() {
  const scratch = resolve('.work/qa');
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, 'isolated-'));
  const ext = join(root, 'extension');
  const sourceDir = process.env.TABLILT_TEST_DIST || 'dist';
  await cp(sourceDir, ext, {
    recursive: true,
    filter: (source) => !source.endsWith('.wasm') && !source.endsWith('.onnx'),
  });
  for (const folder of ['', 'speech']) {
    for (const name of await readdir(join(sourceDir, folder))) {
      if (!/\.(?:onnx|wasm)$/.test(name)) continue;
      const src = join(sourceDir, folder, name),
        dest = join(ext, folder, name);
      await link(src, dest).catch(() => cp(src, dest));
    }
  }
  await build({
    entryPoints: ['extension/auth/session.ts'],
    outfile: join(ext, 'session.js'),
    inject: ['tests/fake-provider.ts'],
    bundle: true,
    format: 'esm',
    target: 'chrome122',
    platform: 'browser',
    charset: 'utf8',
    logLevel: 'warning',
  });
  return { root, ext };
}

async function executable() {
  if (process.env.BROWSER_PATH) return process.env.BROWSER_PATH;
  const choices = [chromium.executablePath()];
  if (process.env.LOCALAPPDATA)
    choices.push(
      join(process.env.LOCALAPPDATA, 'ms-playwright/chromium-1254/chrome-win64/chrome.exe'),
    );
  for (const item of choices) {
    try {
      await access(item);
      return item;
    } catch {
      /* try the next local install */
    }
  }
  throw Error('Install Playwright Chromium, or set BROWSER_PATH to Chrome for Testing.');
}

export async function browser({
  root,
  ext,
  profile = join(root, 'user-data'),
  audio,
  extra = [],
  headless = true,
  viewport = { width: 1240, height: 860 },
  deviceScaleFactor = 1,
} = {}) {
  const args = [
    '--disable-extensions-except=' + ext,
    '--load-extension=' + ext,
    '--no-first-run',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-default-apps',
    '--mute-audio',
    '--disable-features=MediaRouter',
    ...extra,
  ];
  if (audio)
    args.push(
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--use-file-for-fake-audio-capture=' + resolve(audio) + '%noloop',
    );
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: await executable(),
    args,
    headless,
    viewport,
    deviceScaleFactor,
    locale: 'zh-CN',
  });
  const errors = [];
  function monitor(page) {
    page.on('pageerror', (e) => errors.push(e.message));
  }
  context.pages().forEach(monitor);
  context.on('page', monitor);
  try {
    const sw =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent('serviceworker', { timeout: 12000 }));
    const base = 'chrome-extension://' + new URL(sw.url()).host;
    const start =
      context.pages().find((p) => p.url().endsWith('welcome.html')) ||
      (await context
        .waitForEvent('page', { predicate: (p) => p.url().endsWith('welcome.html'), timeout: 1500 })
        .catch(() => null)) ||
      context.pages()[0];
    if (!start.url().endsWith('/welcome.html')) await start.goto(base + '/welcome.html');
    await start.waitForLoadState();
    return { context, sw, base, start, errors };
  } catch (e) {
    await context.close();
    throw e;
  }
}

export async function fakeLogin(
  context,
  from,
  {
    client = 'oaiapp_test',
    identityOnly = false,
    renew = false,
    mode = 'allow',
    existing = false,
  } = {},
) {
  const route = 'https://auth.openai.com/api/accounts/authorize**';
  const simulate = async (r) => {
    const source = new URL(r.request().url());
    const q = source.searchParams;
    assert.equal(q.get('client_id'), existing ? client : 'dynamic_agent_client');
    assert.equal(q.get('agent_name_hint'), existing ? null : 'TabLilt');
    assert.match(q.get('ext_agent_host_id'), /^urn:uuid:/);
    assert.equal(q.get('resource'), 'https://api.openai.com/v1');
    assert.equal(q.get('code_challenge_method'), 'S256');
    const fixture = {
      client,
      nonce: q.get('nonce'),
      challenge: q.get('code_challenge'),
      redirect: q.get('redirect_uri'),
      identityOnly,
      renew,
    };
    const callback = new URL(fixture.redirect);
    const state = q.get('state');
    callback.search = new URLSearchParams(
      mode === 'deny'
        ? { state, error: 'access_denied' }
        : {
            code: Buffer.from(JSON.stringify(fixture)).toString('base64'),
            state: mode === 'bad-state' ? 'bad' : state,
            ...(existing ? {} : { client_id: client }),
          },
    );
    return r.fulfill({
      contentType: 'text/html',
      body:
        '<!doctype html><title>Offline test</title><a href="' +
        callback +
        '">Simulate result (no network)</a>',
    });
  };
  await context.route(route, simulate);
  try {
    const [login] = await Promise.all([context.waitForEvent('page', { timeout: 8000 }), from()]);
    await login.getByText('Simulate result').click({ timeout: 9000 });
    await login.waitForURL((u) => u.pathname === '/return.html', { timeout: 5000 });
    await login.locator('#done:visible').waitFor({ timeout: 8000 });
    return login;
  } finally {
    await context.unroute(route, simulate);
  }
}
