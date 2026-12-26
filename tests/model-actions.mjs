import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { isolatedExtension, browser, fakeLogin } from './rig.mjs';
import { attachPanel, grantForTests } from './side.mjs';

const fixture = await isolatedExtension();
await grantForTests(fixture);
const { context, start, base, errors } = await browser(fixture);
try {
  const html = await readFile('tests/fixtures/books.html', 'utf8');
  for (const origin of ['books.test', 'search.bilibili.com'])
    await context.route('https://' + origin + '/**', (r) =>
      r.fulfill({ body: html, contentType: 'text/html; charset=utf-8' }),
    );
  await start.waitForSelector('#setupStatus:not(:empty)');
  const auth = await fakeLogin(context, () => start.locator('#connect').click());
  await auth.locator('#done:visible').waitFor();
  await auth.close();
  const tab = await context.newPage();
  await tab.goto('https://books.test/library');
  await start.bringToFront();
  await start.evaluate(() =>
    chrome.storage.local.set({
      settings: {
        mode: 'chat',
        shareText: true,
        sharePicture: true,
        speak: false,
        newTabs: false,
        steps: 3,
      },
    }),
  );
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await tab.bringToFront();
  await panel.waitFor('document.querySelector("#modelLabel").textContent.includes("Luna")');
  const meter = () => panel.evaluate('document.querySelector("#meter").textContent');
  const run = async (text, approval = false) => {
    const old = await panel.evaluate('document.querySelectorAll(".turn").length');
    await panel.send(text);
    await panel.waitFor('document.querySelectorAll(".turn").length>' + old);
    if (approval) {
      await panel.waitFor('!document.getElementById("decision").hidden', 4500);
      const preview = await panel.evaluate('document.querySelector("#decisionDetail").textContent');
      const proceed = await approval(preview);
      await panel.click(proceed ? '#approve' : '#reject');
    }
    await panel.waitFor(
      'document.querySelector(".turn:last-child .answerText:not(.pending)")!==null',
    );
    return panel.evaluate('document.querySelector(".turn:last-child .answerText").textContent');
  };
  const startUrl = tab.url();
  const first = await run('在B站搜机械键盘');
  assert.match(first, /机械键盘/);
  await tab.waitForURL((u) => u.hostname === 'search.bilibili.com', { timeout: 6000 });
  assert.equal(new URL(tab.url()).searchParams.get('keyword'), '机械键盘');
  assert.equal(
    await meter(),
    '本地 0 · GPT 1',
    'model-first must actually use the subscribed route',
  );
  await tab.goto(startUrl);
  const ask = await run('帮我点开得分最高的一个 follow fixture');
  assert.match(ask, /TEST ONLY/);
  assert.equal(await tab.evaluate(() => document.body.dataset.last), 'more');
  assert.equal(
    await meter(),
    '本地 0 · GPT 3',
    'model uses one verified operation and one readback',
  );
  await tab.evaluate(() => delete document.body.dataset.last);
  assert.match(await run('帮我点开最合适的链接 unbound fixture'), /对不上/);
  assert.match(await run('请总结页面 unrequested fixture'), /只允许回答/);
  assert.equal(await tab.evaluate(() => document.body.dataset.last), undefined);
  const cancelled = await run('帮我点开最合适的操作 review fixture', async (preview) => {
    assert(preview.includes('发送'));
    assert.equal(await tab.evaluate(() => document.body.dataset.last), undefined);
    return false;
  });
  assert.match(cancelled, /取消/);
  assert.equal(await tab.evaluate(() => document.body.dataset.last), undefined);
  const changed = await run('帮我点开最合适的操作 review fixture', async (preview) => {
    assert(preview.includes('发送'));
    await tab.evaluate(() => {
      document.querySelector('#send').textContent = '删除订单';
    });
    return true;
  });
  assert.match(changed, /变了/);
  assert.equal(await tab.evaluate(() => document.body.dataset.last), undefined);
  await tab.goto(startUrl);
  assert.match(
    await run('帮我填写这里的空格 fill fixture', async (preview) => {
      assert(preview.includes('一份可检查的示范草稿'));
      assert.equal(await tab.locator('#box').inputValue(), '');
      return true;
    }),
    /未提交/,
  );
  assert.equal(await tab.locator('#box').inputValue(), '一份可检查的示范草稿');
  assert.match(await run('撤销上一步'), /撤销/);
  assert.equal(await tab.locator('#box').inputValue(), '');
  const visual = await run('帮我标出画面里的按钮 screen fixture');
  assert.match(visual, /标出/);
  assert.equal(await tab.locator('[data-tablilt-ui]').count(), 1);
  const looping = await run('帮我找到最合适的项目 loop fixture');
  assert.match(looping, /重复/);
  const stats = await meter();
  assert.equal(stats, '本地 1 · GPT 11');
  assert.deepEqual(errors, []);
  assert.deepEqual(panel.events, []);
  await wait(150);
  console.log(
    'Model-only operation, readback, cancellation, stale and unbound targets, review, draft recovery, screen grounding and loop guards passed.',
    stats,
  );
} finally {
  await context.close();
}
