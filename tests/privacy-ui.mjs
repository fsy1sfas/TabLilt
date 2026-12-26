import { isolatedExtension, browser, fakeLogin } from './rig.mjs';
import { attachPanel, grantForTests } from './side.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const fixture = await isolatedExtension();
await grantForTests(fixture);
const { context, start, sw, base, errors } = await browser(fixture);
try {
  const html = await readFile('tests/fixtures/books.html', 'utf8');
  await context.route('https://books.test/**', (r) => {
    const article = new URL(r.request().url()).pathname.slice(1);
    return r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: html
        .replaceAll('本周新书', '本周新书 ' + article)
        .replace('独立书店 · 本周新书</title>', '独立书店 · 本周新书 ' + article + '</title>')
        .replace('车站的钟', '联系我们 support@example.test。车站的钟'),
    });
  });
  const login = await fakeLogin(context, () => start.locator('#connect').click());
  await login.close();
  await start.evaluate(() =>
    chrome.storage.local.set({
      settings: { preview: true, speak: false, shareText: true, sharePicture: true },
    }),
  );
  const page = await context.newPage();
  await page.goto('https://books.test/one');
  await start.bringToFront();
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await page.bringToFront();
  await panel.waitFor('document.querySelector("#modelLabel").textContent.includes("Luna")');
  const read = (expr) => panel.evaluate(expr);
  const meter = () => read('document.querySelector("#meter").textContent');
  const count = () => read('document.querySelectorAll(".turn").length');
  const last = () => read('document.querySelector(".turn:last-child .answerText")?.textContent');
  const finish = () =>
    panel.waitFor('!!document.querySelector(".turn:last-child .answerText:not(.pending)")');
  const settled = async (text) => {
    const n = await count();
    await panel.send(text);
    await panel.waitFor('document.querySelectorAll(".turn").length===' + (n + 1));
    await finish();
    return last();
  };
  const show = async (text) => {
    await panel.send(text);
    await panel.waitFor('!document.querySelector("#decision").hidden');
    return read('document.querySelector("#decisionDetail").textContent');
  };
  const respond = async (value) => {
    await panel.click(value ? '#approve' : '#reject');
    await finish();
    return last();
  };
  const excerpt = await show('帮我总结这篇文章');
  assert(!excerpt.includes('PRIVATE_'));
  assert(!excerpt.includes('support@example.test'));
  assert(excerpt.includes('退款规则'));
  assert.equal(await meter(), '本地 0 · GPT 0');
  await respond(false);
  assert.equal(await meter(), '本地 0 · GPT 0');
  assert.equal(await read('document.querySelector("#decisionDetail").innerText'), '');
  await show('看一下这个画面');
  const redaction = await read(
    '(' +
      (async () => {
        const img = document.getElementById('decisionImage');
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let red = 0,
          masked = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] > 200 && pixels[i + 1] < 120 && pixels[i + 2] < 140) red++;
          if (
            Math.abs(pixels[i] - 36) < 10 &&
            Math.abs(pixels[i + 1] - 50) < 10 &&
            Math.abs(pixels[i + 2] - 54) < 10
          )
            masked++;
        }
        return { red, masked, width: canvas.width, height: canvas.height };
      }).toString() +
      ')()',
  );
  if (process.env.DEBUG_TEST) {
    const url = await read('document.querySelector("#decisionImage").src');
    await writeFile(
      resolve('.work/reports/field-mask.jpg'),
      Buffer.from(url.split(',')[1], 'base64'),
    );
    console.log(
      'viewport',
      await page.evaluate(() => ({
        inner: [innerWidth, innerHeight],
        visual: [
          visualViewport.width,
          visualViewport.height,
          visualViewport.scale,
          visualViewport.offsetTop,
        ],
        ratio: devicePixelRatio,
        outer: [outerWidth, outerHeight],
        rects: [...document.querySelectorAll('input')].map((e) =>
          e.getBoundingClientRect().toJSON(),
        ),
      })),
    );
  }
  assert(redaction.masked > 3000, JSON.stringify(redaction));
  assert(redaction.red < 70, JSON.stringify(redaction));
  assert(redaction.width <= 1280 && redaction.height <= 1000);
  await panel.screenshot(resolve('.work/reports/preview-panel.png'));
  const reply = await respond(true);
  assert.match(reply, /image/);
  assert.equal(await meter(), '本地 0 · GPT 1');
  assert(!(await read('document.querySelector("#decisionImage").getAttribute("src")')));
  console.log('Image proof', JSON.stringify(redaction));
  for (const name of ['one', 'two', 'three']) {
    await page.goto('https://books.test/' + name);
    const answer = await settled('记住这页');
    assert.match(answer, /已临时记住/, answer);
  }
  await page.goto('https://books.test/four');
  assert.match(await settled('记住这页'), /已记住三页/);
  const preview = await show('请把这几个网页比较一下');
  for (const name of ['one', 'two', 'three', 'four'])
    assert(preview.includes('本周新书 ' + name), name);
  assert(!preview.includes('PRIVATE_FIELD'));
  assert.match(await respond(true), /TEST ONLY/);
  assert.equal(await meter(), '本地 3 · GPT 2');
  await panel.click('#pinnedLabel');
  await panel.waitFor('document.querySelectorAll("#content .note").length===3');
  await panel.click('#content .note button');
  await panel.waitFor('document.querySelectorAll("#content .note").length===2');
  await panel.click('#dismiss');
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<input type="password" placeholder="Demo credential field">',
    );
  });
  assert.match(await settled('总结这页'), /密码/);
  assert.equal(await meter(), '本地 3 · GPT 2');
  await page.goto('https://books.test/checkout');
  assert.match(await settled('总结这页'), /受保护/);
  assert.equal(await meter(), '本地 3 · GPT 2');
  await page.goto('https://books.test/topic');
  const first = await show('帮我看看这页');
  assert(first.includes('topic'));
  await page.goto('https://books.test/changed');
  assert.match(await respond(true), /切换了页面/);
  assert.equal(await meter(), '本地 3 · GPT 2');
  const stats = await sw.evaluate(() => chrome.storage.local.get('counters'));
  assert(!JSON.stringify(stats).includes('books'));
  assert.deepEqual(errors, []);
  assert.deepEqual(panel.events, []);
  await writeFile(join(fixture.root, 'privacy-summary.json'), JSON.stringify({ redaction, stats }));
  console.log(
    'Passed consent preview, masked JPEG, cancel, four-page compare, removal, credential form, protected URL and stale-page checks.',
  );
  await wait(150);
} finally {
  await context.close();
}
