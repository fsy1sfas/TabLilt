import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { isolatedExtension, browser, fakeLogin } from './rig.mjs';

const fixture = await isolatedExtension();
const json = join(fixture.ext, 'manifest.json');
const manifest = JSON.parse(await readFile(json, 'utf8'));
manifest.permissions.push(...manifest.optional_permissions);
delete manifest.optional_permissions;
manifest.host_permissions.push(...manifest.optional_host_permissions);
delete manifest.optional_host_permissions;
await writeFile(json, JSON.stringify(manifest));
await build({
  entryPoints: ['tests/controller-entry.ts'],
  outfile: join(fixture.ext, 'tools.js'),
  platform: 'browser',
  format: 'esm',
  target: 'chrome122',
  bundle: true,
});
await writeFile(
  join(fixture.ext, 'panel.html'),
  '<html><head><meta charset="utf-8"><title>Test controller</title></head><body></body></html>',
);
const { context, start, base, errors } = await browser(fixture);
const html = await readFile('tests/fixtures/books.html', 'utf8');
let active;
try {
  await context.route('https://books.test/**', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
  );
  await context.route('https://search.bilibili.com/**', (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body:
        '<!doctype html><title>Offline search fixture</title><header><a href="/sort">其他</a></header>' +
        '<main><h3><a href="https://www.bilibili.com/video/BV0000000001">模拟视频一</a></h3><h3><a href="https://www.bilibili.com/video/BV0000000002">模拟视频二</a></h3></main>',
    }),
  );
  await context.route('https://www.bilibili.com/**', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
  );
  await start.goto(base + '/panel.html');
  await start.evaluate(async () => {
    const tools = await import('./tools.js');
    const { id } = await chrome.windows.getCurrent();
    const account = new tools.AccountStatus();
    const env = (window.harness = {
      tools,
      account,
      id,
      settings: { ...tools.initialSettings(), shareText: true, sharePicture: true },
      counters: tools.emptyMeter(),
      logs: [],
      approvals: [],
      allow: false,
    });
    env.assistant = new tools.Assistant(id, {
      account,
      settings: () => env.settings,
      progress: (text) => env.logs.push(text),
      delta: () => {},
      confirm: async (info) => {
        env.approvals.push(info);
        return env.allow;
      },
      count: (patch) => (env.counters = tools.increment(env.counters, patch)),
      control: () => {},
      panel: () => {},
      pinned: () => {},
    });
    await account.refresh();
    await chrome.bookmarks.create({
      title: '剪辑教程 · 从零开始',
      url: 'https://books.test/video-editing',
    });
    await chrome.bookmarks.create({ title: '摄影构图', url: 'https://books.test/photo-one' });
    await chrome.bookmarks.create({ title: '摄影入门', url: 'https://books.test/photo-two' });
    await chrome.history.addUrl({ url: 'https://books.test/camera-review' });
  });
  const run = async (prompt, options = {}) =>
    start.evaluate(
      async ([text, options]) => {
        const h = window.harness;
        const controller = (h.c = new AbortController());
        try {
          const result = await h.assistant.run(
            text,
            { source: 'text', ...options },
            controller.signal,
          );
          return {
            text: result.text,
            source: result.details,
            choices: result.choices?.length,
            tabId: result.tabId,
            canUndo: !!result.undo,
          };
        } catch (e) {
          return { code: e.code || e.name, message: e.message };
        }
      },
      [prompt, options],
    );
  const stats = () => start.evaluate(() => window.harness.counters);
  const live = () =>
    start.evaluate(async () => (await window.harness.tools.activeTab(window.harness.id)).url);
  const activePage = async () => {
    const url = await live();
    const page = context.pages().find((p) => p.url() === url);
    assert(page, 'expected a browser tab ' + url);
    return page;
  };
  const main = await context.newPage();
  await main.goto('https://books.test/');
  await main.bringToFront();

  let out = await run('打开我收藏的剪辑教程');
  assert(!out.code, JSON.stringify(out));
  await start.waitForTimeout(210);
  assert.equal(await live(), 'https://books.test/video-editing');
  assert((await run('撤销')).text.includes('关闭'));
  await main.bringToFront();
  assert.equal((await run('打开我收藏的摄影')).choices, 2);
  await run('第二个');
  await start.waitForTimeout(160);
  assert((await live()).includes('/photo-'));
  await main.bringToFront();
  const original = await live();
  assert((await run('收藏这篇文章')).text.includes('已收藏'));
  assert((await run('收藏这篇文章')).text.includes('已经在'));
  // A navigation that starts before Playwright attaches to a brand-new tab
  // may miss offline routes. Exercise same-tab search in an attached tab.
  const attached = await context.newPage();
  await attached.goto('https://books.test/search-start');
  await attached.bringToFront();
  await start.evaluate(() => (window.harness.settings.newTabs = false));
  const search = await run('帮我在B站上直接搜索机械键盘');
  assert(!search.code, JSON.stringify(search));
  await start.waitForTimeout(230);
  const bUrl = new URL(await live());
  assert.equal(bUrl.hostname, 'search.bilibili.com');
  assert.equal(bUrl.searchParams.get('keyword'), '机械键盘');
  assert.equal((await stats()).requests, 0);
  if (process.env.DEBUG_TEST)
    console.log(
      'fixture document',
      await start.evaluate(async () => {
        const t = await window.harness.tools.activeTab(window.harness.id);
        try {
          return await chrome.scripting.executeScript({
            target: { tabId: t.id },
            func: () => [location.origin, document.title, document.body?.innerText?.slice(0, 100)],
          });
        } catch (e) {
          return [t.status, t.title, e.message];
        }
      }),
      context.pages().map((p) => p.url()),
    );
  out = await run('打开第二个视频');
  assert(!out.code, JSON.stringify(out));
  await start.waitForTimeout(180);
  assert.equal(await live(), 'https://www.bilibili.com/video/BV0000000002');
  out = await run('打开B站，然后搜索摄影教程，再打开第一个视频');
  assert(!out.code, JSON.stringify(out));
  await start.waitForTimeout(150);
  assert.equal(await live(), 'https://www.bilibili.com/video/BV0000000001');
  assert((await run('后退')).text.includes('返回'));
  await start.waitForTimeout(200);
  assert.equal(new URL(await live()).searchParams.get('keyword'), '摄影教程');
  assert((await run('前进')).text.includes('前进'));
  await start.waitForTimeout(150);
  assert((await run('下一个标签页')).text.includes('切换'));
  assert((await run('上一个标签页')).text.includes('切换'));
  await main.bringToFront();
  assert.equal(await live(), original);
  assert((await run('放大一点')).text.includes('110%'));
  assert((await run('撤销')).text.includes('恢复'));
  assert((await run('显示编号')).text.includes('标出'));
  assert((await run('隐藏编号')).text.includes('收起'));
  assert((await run('在搜索框里输入风和海')).text.includes('已填入'));
  assert.equal(await main.locator('#box').inputValue(), '风和海');
  assert((await run('撤销')).text.includes('撤销'));
  assert.equal(await main.locator('#box').inputValue(), '');
  assert.equal((await run('列出前三个搜索结果')).choices, 3);
  assert((await run('点击发送')).text.includes('取消'));
  assert.equal(await main.evaluate(() => document.body.dataset.last), undefined);
  assert.equal((await run('往下翻一页')).code, undefined);
  assert((await main.evaluate(() => scrollY)) > 220);
  await run('回到顶部');
  assert.equal(await main.evaluate(() => scrollY), 0);
  assert.equal((await run('帮我看看这个网页讲了什么')).code, 'sign_in');
  assert.equal((await stats()).requests, 0);
  console.log('Local operations:', await stats());

  const login = await fakeLogin(
    context,
    () => start.evaluate(() => window.harness.account.signIn()),
    { renew: true },
  );
  assert.equal(await login.locator('h1').innerText(), '已启用 ChatGPT 订阅');
  await login.close();
  await main.bringToFront();
  await start.waitForFunction(() => window.harness.account.ready, {}, { timeout: 10000 });
  const initialAI = await run('帮我看看这个网页讲了什么');
  assert.match(initialAI.text, /gpt-6-luna · none · text · [1-9]\d* · refresh 1/);
  assert.equal((await stats()).requests, 1);
  assert.equal((await stats()).input, 72);
  const image = await run('看看当前画面的布局');
  assert(image.text?.includes('image'), JSON.stringify(image));
  assert.equal((await stats()).pictures, 1);
  await start.evaluate(
    () =>
      (window.harness.settings.models[window.harness.account.active.client] = {
        model: 'gpt-6.2-sol',
        effort: 'high',
      }),
  );
  assert((await run('今天心情怎么样')).text.includes('gpt-6.2-sol · high · text · 0'));
  await run('记住这页');
  const other = await context.newPage();
  await other.goto('https://books.test/another');
  await other.bringToFront();
  const compare = await run('把这两个网页对比一下');
  assert(compare.source?.includes('两页对比'), JSON.stringify(compare));
  const implicit = await run('哪个更适合通勤，为什么？');
  assert(implicit.source?.includes('两页对比'), JSON.stringify(implicit));
  assert.equal((await run('点一下最左边的链接 step fixture')).code, undefined);
  assert.equal(await other.locator('[data-tablilt-ui]').count(), 1);
  assert.equal((await run('incomplete fixture')).code, 'interrupted');
  const cross = run('看看这个网页 slow fixture');
  await start.waitForTimeout(210);
  await main.bringToFront();
  await other.bringToFront();
  assert.equal((await cross).code, 'changed');
  const late = run('slow fixture');
  await start.waitForTimeout(80);
  await start.evaluate(() => window.harness.c.abort());
  const stopped = await late;
  assert([20, 'AbortError', 'stopped'].includes(stopped.code), JSON.stringify(stopped));
  assert.equal((await run('limit fixture')).code, 'limit');
  const total = (await stats()).requests;
  assert.equal((await run('普通问题')).code, 'limit');
  assert.equal((await stats()).requests, total);
  await start.evaluate(async () => {
    const h = window.harness;
    await h.tools.rpc('resume', { client: h.account.active.client });
    h.assistant.call(true);
    h.settings.perCall = 1;
  });
  assert(!(await run('普通问题')).code);
  assert.equal((await run('再来一条')).code, 'budget');
  assert(!(await run('回到顶部')).code);
  await start.evaluate(async () => {
    const h = window.harness;
    const result = await h.tools.rpc('signOut', { client: h.account.active.client, forget: false });
    if (!result.revoked) throw Error('revocation failed');
  });
  await start.waitForFunction(() => !window.harness.account.active.connected);
  assert.equal((await run('你好')).code, 'sign_in');
  assert.deepEqual(errors, []);
  active = await activePage();
  console.log(
    'Subscription fixture passed including image, two-page comparison, model/effort, abort, limit, per-call budget and logout.',
    active.url(),
  );
} finally {
  await context.close();
}
