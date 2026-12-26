import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { isolatedExtension, browser } from './rig.mjs';
import { grantForTests, attachPanel, voiceTrack } from './side.mjs';

const fixture = await isolatedExtension();
await grantForTests(fixture);
const file = join(fixture.root, 'quiet.wav');
await voiceTrack([105000], file);
const wav = await readFile(file);
const { context, start, base, errors } = await browser(fixture);
try {
  const inline =
    '<html lang="zh"><title>Test player</title><body><video id="player" style="width:560px;height:300px" preload="auto" src="/quiet.wav"></video></body></html>';
  const framed =
    '<html lang="zh"><title>Test media</title><body><h1>播放器测试</h1><iframe style="width:640px;height:355px" allow="autoplay" src="https://player.test/embedded"></iframe></body></html>';
  const serve = (r) => {
    if (r.request().url().endsWith('/quiet.wav')) {
      const range = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] || '');
      const begin = Number(range?.[1] || 0),
        end = Number(range?.[2] || wav.length - 1);
      return r.fulfill({
        status: range ? 206 : 200,
        contentType: 'audio/wav',
        body: wav.subarray(begin, end + 1),
        headers: {
          'Accept-Ranges': 'bytes',
          ...(range ? { 'Content-Range': 'bytes ' + begin + '-' + end + '/' + wav.length } : {}),
        },
      });
    }
    return r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: r.request().url().endsWith('frames') ? framed : inline,
    });
  };
  await context.route('https://demo.test/**', serve);
  await context.route('http://demo.test/**', serve);
  await context.route('https://player.test/**', serve);
  const page = await context.newPage();
  await page.goto('https://demo.test/inline');
  await start.bringToFront();
  await start.evaluate(() =>
    chrome.storage.local.set({ settings: { speak: false, mode: 'offline' } }),
  );
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  const run = async (text) => {
    const length = await panel.evaluate('document.querySelectorAll(".turn").length');
    await panel.send(text);
    await panel.waitFor(
      'document.querySelectorAll(".turn").length>' +
        length +
        '&&document.querySelector(".turn:last-child .answerText:not(.pending)")!==null',
    );
    const result = await panel.evaluate(
      'document.querySelector(".turn:last-child .answerText").textContent',
    );
    return result;
  };
  for (const mode of ['inline', 'frames']) {
    await page.bringToFront();
    await page.goto((mode === 'inline' ? 'http' : 'https') + '://demo.test/' + mode);
    const player =
      mode === 'inline'
        ? page.mainFrame()
        : page.frames().find((f) => f.url().includes('player.test'));
    await player.waitForFunction(
      () => Number.isFinite(document.querySelector('video')?.duration),
      undefined,
      { timeout: 7000 },
    );
    const read = (key) => player.evaluate((k) => document.querySelector('#player')[k], key);
    assert.match(await run('跳到一分二十秒'), /1 分 20/);
    assert(Math.abs((await read('currentTime')) - 80) < 0.4);
    await run('往回退十秒');
    assert(Math.abs((await read('currentTime')) - 70) < 0.4);
    await run('音量调到百分之六十');
    assert(Math.abs((await read('volume')) - 0.6) < 0.001);
    await run('声音小一点');
    assert(Math.abs((await read('volume')) - 0.5) < 0.001);
    await run('撤销上一步');
    assert(Math.abs((await read('volume')) - 0.6) < 0.001);
    await run('把视频调成一点五倍速');
    assert.equal(await read('playbackRate'), 1.5);
    await run('静音');
    assert(await read('muted'));
    const play = await run('播放视频');
    assert.equal(await read('paused'), false, play);
    await wait(400);
    assert((await read('currentTime')) > 70.3);
    await run('暂停一下');
    assert(await read('paused'));
    await run('恢复正常速度');
    assert.equal(await read('playbackRate'), 1);
    await run('取消静音');
    assert.equal(await read('muted'), false);
    console.log(mode, 'seek, volume, undo, speed, mute, play, pause and restore passed.');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(panel.events, []);
  assert((await panel.evaluate('document.querySelector("#meter").innerText')).endsWith('GPT 0'));
} finally {
  await context.close();
}
