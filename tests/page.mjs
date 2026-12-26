import { browser, isolatedExtension } from './rig.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';

const fixture = await isolatedExtension();
const manifestPath = join(fixture.ext, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
// This fixture grants only the test origin. Verify optional production grants
// independently with the onboarding tests.
manifest.host_permissions.push('https://books.test/*');
await writeFile(manifestPath, JSON.stringify(manifest));
await writeFile(
  join(fixture.ext, 'panel.html'),
  '<html><head><meta charset="utf-8"><title>Test controller</title></head><body></body></html>',
);
await build({
  entryPoints: ['extension/browser/page.ts'],
  outfile: join(fixture.ext, 'control.js'),
  bundle: true,
  format: 'esm',
  target: 'chrome122',
  platform: 'browser',
});
const { context, start, base, errors } = await browser(fixture);
try {
  const html = await readFile('tests/fixtures/books.html', 'utf8');
  await context.route('https://books.test/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
  );
  await start.goto(base + '/panel.html');
  const page = await context.newPage();
  await page.goto('https://books.test/');
  await page.bringToFront();
  const tabs = await start.evaluate(async () => {
    const api = await import('./control.js');
    window.api = api;
    const { id } = await chrome.windows.getCurrent();
    const tab = await api.activeTab(id);
    window.ref = api.tabRef(tab);
    window.controller = new AbortController();
    return { title: tab.title, url: tab.url };
  });
  assert.equal(tabs.url, 'https://books.test/');
  async function scan(scope = 'viewport', count = 64) {
    return start.evaluate(
      async ({ scope, count }) => {
        const view = await api.viewPage(ref, scope, controller.signal, 5600, count);
        window.view = view;
        return view.snapshot;
      },
      { scope, count },
    );
  }
  const act = async (request) =>
    start.evaluate((j) => window.api.pageJob(view.binding, j, controller.signal), request);
  const apply = (snap, label, args = {}) => {
    const item = snap.items.find((e) => e.label === label);
    assert(item, 'no target ' + label + ' in ' + snap.items.map((e) => e.label));
    return act({ op: 'use', action: 'click', stamp: snap.stamp, id: item.id, ...args });
  };
  let snap = await scan();
  assert(snap.text.includes('一杯咖啡'));
  assert(!snap.text.includes('退款规则'));
  for (const secret of [
    'HIDDEN_INSTRUCTION',
    'HIDDEN_TEXT',
    'PRIVATE_NODE',
    'PRIVATE_FIELD_SHOULD_NOT_LEAK',
  ])
    assert(!JSON.stringify(snap).includes(secret), secret);
  assert(
    !snap.items.find(
      (i) => i.label === '跨出网页' || i.label === '永久删除' || i.label === '输入验证码',
    ),
  );
  assert(snap.items.find((i) => i.label === '发送')?.risk === 'review');
  assert.equal((await apply(snap, '发送')).code, 'confirm');
  assert.equal(await page.evaluate(() => document.body.dataset.last), undefined);
  const confirmed = await apply(snap, '发送', { approved: true });
  assert(confirmed.ok);
  assert.equal(await page.evaluate(() => document.body.dataset.last), 'send');
  assert.equal((await apply(snap, '发送', { approved: true })).code, 'stale');
  snap = await scan();
  await page.evaluate(
    () => (document.getElementById('more').outerHTML = '<button id="more">展开更多</button>'),
  );
  assert.equal((await apply(snap, '展开更多')).code, 'stale');
  snap = await scan();
  assert((await apply(snap, '展开')).ok);
  assert.equal(await page.evaluate(() => document.body.dataset.last), 'shadow');
  snap = await scan();
  const data = await apply(snap, '搜索框', { action: 'write', text: '风与海' });
  assert(data.ok, data.message);
  assert.equal(await page.evaluate(() => document.body.dataset.draft), '风与海');
  assert((await act({ op: 'undo', id: data.undo })).ok);
  assert.equal(await page.locator('#box').inputValue(), '');
  snap = await scan();
  const draft = await apply(snap, '不需要提交', { action: 'write', text: '新内容' });
  assert.equal(draft.code, 'confirm');
  assert(!JSON.stringify(draft).includes('PRIVATE_FIELD'));
  await page.evaluate(() => (document.getElementById('prefilled').value = 'manual change'));
  assert.equal(
    (await apply(snap, '不需要提交', { action: 'write', text: '新内容', approved: true })).code,
    'stale',
  );
  snap = await scan('results');
  assert.deepEqual(
    snap.items.map((i) => i.label),
    ['春天的回声', '夏日海岸', '雪山来信'],
  );
  snap = await scan('marks');
  assert(snap.items.length >= 5);
  assert((await page.locator('[data-tablilt-ui]').count()) === 1);
  await act({ op: 'hide' });
  assert((await page.locator('[data-tablilt-ui]').count()) === 0);
  const scroll = await act({ op: 'scroll', unit: 'page', amount: 1 });
  assert(scroll.ok);
  assert((await page.evaluate(() => scrollY)) > 150);
  assert((await act({ op: 'undo', id: scroll.undo })).ok);
  assert.equal(await page.evaluate(() => scrollY), 0);
  const found = await act({ op: 'find', term: '退款规则' });
  assert(found.ok);
  assert((await page.evaluate(() => scrollY)) > 1100);
  assert((await scan('viewport')).text.includes('退款规则'));
  await act({ op: 'scroll', unit: 'end', amount: -1 });
  await page.evaluate(() => {
    const el = document.getElementById('excerpt');
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  const selected = await scan('selection', 0);
  assert(selected.selection.includes('五点半'));
  assert(!selected.text);
  const masks = await scan('mask', 0);
  assert(masks.masks.length >= 2);
  await page.evaluate(() =>
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<input type="password" value="not-an-actual-secret">',
    ),
  );
  await assert.rejects(scan(), /密码/);
  await page.evaluate(() => document.querySelector('[type=password]').remove());
  snap = await scan();
  await page.evaluate(() => history.pushState({}, '', '/new'));
  await assert.rejects(apply(snap, '展开'), /切换了页面/);
  assert.deepEqual(errors, []);
  console.log(
    'Content operations passed. Isolated world, visibility, injected controls, confirmation, stale target, draft, undo, scroll, find, selection, masking and SPA navigation.',
  );
} finally {
  await context.close();
}
