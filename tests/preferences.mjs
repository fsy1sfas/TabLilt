import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { isolatedExtension, browser, fakeLogin } from './rig.mjs';
import { grantForTests, attachPanel } from './side.mjs';

const fixture = await isolatedExtension();
await grantForTests(fixture);
const { context, start, base, errors } = await browser(fixture);
try {
  await start.waitForSelector('#setupStatus:not(:empty)');
  const login = await fakeLogin(context, () => start.locator('#connect').click());
  await login.locator('#done:visible').waitFor();
  await login.close();
  const open = (id) => start.locator('nav a[href="#' + id + '"]').click();
  const selected = async (name, value) => {
    await start.locator('#' + name).selectOption(value);
    await start.waitForFunction(
      async ({ name, value }) => {
        const settings = (await chrome.storage.local.get('settings')).settings;
        return settings && String(settings[name]) === value;
      },
      { name, value },
      { timeout: 3500 },
    );
  };
  await open('account');
  await start.locator('#model').selectOption('gpt-6.2-sol');
  await start.waitForFunction(
    () => document.querySelectorAll('#effort option').length === 3,
    undefined,
    { timeout: 5000 },
  );
  await start.locator('#effort').selectOption('high');
  await start.waitForFunction(
    async () => {
      const { settings } = await chrome.storage.local.get('settings');
      return settings.models.oaiapp_test?.effort === 'high';
    },
    null,
    { timeout: 5000 },
  );
  await open('voice');
  await selected('pace', 'smart');
  await selected('oneShot', 'review');
  await start.locator('#speak').uncheck();
  await open('shortcuts');
  await selected('search', 'baidu');
  await start.locator('#newTabs').uncheck();
  await start.locator('#phrase').fill('晚间阅读');
  await start.locator('#command').fill('https://books.test/reading');
  await start.locator('#shortcutForm button').click();
  await start.waitForSelector('#shortcutsRows .pair');
  await start.locator('#heard').fill('声夜');
  await start.locator('#replace').fill('声页');
  await start.locator('#correctionForm button').click();
  await start.waitForSelector('#correctionsRows .pair');
  await open('access');
  await start.locator('#shareText').check();
  await open('usage');
  await selected('steps', '3');
  await selected('theme', 'dark');
  await start.reload();
  await start.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  const { settings } = await start.evaluate(() => chrome.storage.local.get('settings'));
  assert.equal(settings.speak, false);
  assert.equal(settings.search, 'baidu');
  assert.equal(settings.oneShot, 'review');
  assert.equal(settings.models.oaiapp_test.model, 'gpt-6.2-sol');
  assert.equal(settings.models.oaiapp_test.effort, 'high');
  assert.equal(settings.shortcuts.length, 1);
  assert.equal(settings.corrections.length, 1);
  assert.equal(settings.steps, 3);
  assert(settings.shareText);
  const html = await readFile('tests/fixtures/books.html', 'utf8');
  await context.route('https://books.test/**', (request) =>
    request.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
  );
  const tab = await context.newPage();
  await tab.goto('https://books.test/home');
  await start.bringToFront();
  await open('start');
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await tab.bringToFront();
  await panel.waitFor('document.querySelector("#modelLabel").textContent==="Sol fixture"');
  assert.equal(await panel.evaluate('document.documentElement.dataset.theme'), 'dark');
  assert.equal(await panel.evaluate('document.querySelector("#effortLabel").textContent'), '高');
  const action = async (text) => {
    const n = await panel.evaluate('document.querySelectorAll(".turn").length');
    await panel.send(text);
    await panel.waitFor(
      'document.querySelectorAll(".turn").length>' +
        n +
        ' && !!document.querySelector(".turn:last-child .answerText:not(.pending)")',
    );
    return panel.evaluate('document.querySelector(".turn:last-child .answerText").textContent');
  };
  await action('晚间阅读');
  await tab.waitForURL('https://books.test/reading', { timeout: 5000 });
  assert.match(await action('帮我总结这篇文章'), /gpt-6\.2-sol · high/);
  await panel.click('#thinking');
  await panel.waitFor('document.querySelector("#sheet").open');
  await panel.click('#content button.menuItem:nth-of-type(2)');
  await panel.waitFor('document.querySelector("#effortLabel").textContent==="低"');
  assert.match(await action('简单讲讲这个网页'), /gpt-6\.2-sol · low/);
  await action('把上条回复存到笔记');
  const notes = await start.evaluate(async () => (await chrome.storage.local.get('notes')).notes);
  assert.equal(notes.length, 1);
  assert(notes[0].text.includes('TEST ONLY'));
  await panel.click('#newChat');
  assert.equal(await panel.evaluate('document.querySelectorAll(".turn").length'), 0);
  const after = await start.evaluate(async () => (await chrome.storage.local.get('notes')).notes);
  assert.equal(after.length, 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(panel.events, []);
  console.log(
    'Persisted settings, model and reasoning changes, custom commands, corrections, notes and conversation reset passed.',
  );
} finally {
  await context.close();
}
