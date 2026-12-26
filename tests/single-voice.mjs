import { isolatedExtension, browser } from './rig.mjs';
import { attachPanel, grantForTests, voiceTrack } from './side.mjs';
import { join, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const directory = process.env.SPEECH_FIXTURES || '.work/qa/speech';
const reports = [];
async function once(kind) {
  const fixture = await isolatedExtension();
  await grantForTests(fixture);
  const file = join(fixture.root, 'clip.wav');
  const clip = join(directory, 'zh-0-1-004.wav');
  const track = await voiceTrack(
    kind === 'hold' ? [400, clip, 900, join(directory, 'zh-0-1-005.wav'), 2400] : [180, clip, 3800],
    file,
  );
  const { context, start, base, errors } = await browser({ ...fixture, audio: file });
  try {
    const data = await readFile('tests/fixtures/books.html', 'utf8');
    await context.route('https://books.test/**', (r) =>
      r.fulfill({ body: data, contentType: 'text/html; charset=utf-8' }),
    );
    await start.waitForFunction(
      () => document.getElementById('setupStatus')?.textContent?.length > 0,
    );
    const target = await context.newPage();
    await target.goto('https://books.test/book');
    await start.bringToFront();
    await start.evaluate(
      (approve) =>
        chrome.storage.local.set({
          settings: { oneShot: approve ? 'review' : 'send', speak: false },
        }),
      kind === 'review',
    );
    await start.locator('#finish').click();
    const panel = await attachPanel(start, base);
    await target.bringToFront();
    await panel.waitFor('document.getElementById("site").innerText.includes("books.test")');
    if (process.env.WARMUP_MS) await wait(Number(process.env.WARMUP_MS));
    const t0 = Date.now();
    if (kind === 'hold') {
      const p = await panel.pointer('#clip', 'mousePressed');
      await panel.waitFor('document.body.dataset.mic==="clip"');
      await wait(track.marks[1].end + 230);
      assert.equal(
        await panel.evaluate('document.querySelectorAll(".turn").length'),
        0,
        'while held',
      );
      await panel.cmd('Input.dispatchMouseEvent', {
        ...p,
        type: 'mouseReleased',
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
    } else {
      await panel.click('#clip');
      await panel.waitFor('document.body.dataset.mic==="clip"');
    }
    if (kind === 'cancel') {
      await wait(400);
      await panel.click('#cancelClip');
    }
    await panel.waitFor('document.body.dataset.mic==="off"', 13000);
    const delay = Date.now() - t0;
    if (kind === 'review') {
      assert.equal(await panel.evaluate('document.querySelector("#prompt").value'), '往下翻一页');
      assert.equal(await target.evaluate(() => scrollY), 0);
      assert.equal(await panel.evaluate('document.querySelectorAll(".turn").length'), 0);
      await panel.click('#send');
    }
    if (kind === 'cancel') {
      await wait(3500);
      assert.equal(await panel.evaluate('document.querySelectorAll(".turn").length'), 0);
      assert.equal(await target.evaluate(() => scrollY), 0);
    } else {
      await panel.waitFor('document.querySelector(".answerText")?.textContent');
      if (kind !== 'hold') assert((await target.evaluate(() => scrollY)) > 200);
    }
    const state = await panel.evaluate(
      '({input:document.querySelector(".bubble")?.innerText,answer:document.querySelector(".answerText")?.innerText,meter:document.querySelector("#meter").textContent,mic:document.body.dataset.mic})',
    );
    if (kind === 'hold') {
      assert.match(state.input, /往下翻一页/);
      assert.match(state.input, /回到顶部/);
      assert.equal(state.meter, '本地 2 · GPT 0');
      assert.equal(await target.evaluate(() => scrollY), 0);
    }
    assert(state.meter.endsWith('GPT 0'));
    assert.equal(state.mic, 'off');
    assert.deepEqual(errors, []);
    assert.deepEqual(panel.events, []);
    reports.push({ kind, delay, tail: Math.round(delay - track.marks.at(-1).end), ...state });
    console.log(kind, JSON.stringify(state), delay + 'ms');
  } finally {
    await writeFile(
      resolve('.work/reports/clips' + (process.env.WARMUP_MS ? '-warm' : '') + '.json'),
      JSON.stringify(reports, null, 2),
    );
    await context.close();
  }
}
for (const kind of process.argv.length > 2
  ? process.argv.slice(2)
  : ['tap', 'review', 'cancel', 'hold'])
  await once(kind);
