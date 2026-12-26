import { readFile, mkdir, mkdtemp, writeFile, lstat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { browser } from './rig.mjs';
import { attachPanel } from './side.mjs';

const name =
  process.argv[2] || 'TabLilt-' + JSON.parse(await readFile('package.json', 'utf8')).version;
if (!/^TabLilt-[\d.]+(-lite)?$/.test(name)) throw new Error('Expected a release name.');
const scratch = resolve('.work/qa');
await mkdir(scratch, { recursive: true });
const root = await mkdtemp(join(scratch, 'package-'));
const outer = join(root, '声页 test');
const ext = join(outer, 'TabLilt');
const expected = (await readFile('out/' + name + '.sha256', 'utf8')).split(' ')[0];
const all = new Map(
  (await readFile('out/' + name + '-files.sha256', 'utf8'))
    .trim()
    .split('\n')
    .map((row) => row.split('  ').reverse()),
);
const digest = (data) => createHash('sha256').update(data).digest('hex');
async function extract() {
  const raw = await readFile('out/' + name + '.zip');
  assert.equal(digest(raw), expected);
  const archive = unzipSync(raw);
  assert.equal(Object.keys(archive).length, all.size);
  for (const [filename, data] of Object.entries(archive)) {
    assert(all.has(filename) && digest(data) === all.get(filename), 'invalid file ' + filename);
    const output = resolve(outer, filename);
    assert(output.startsWith(outer + sep));
    await mkdir(resolve(output, '..'), { recursive: true });
    await writeFile(output, data);
  }
}
await extract();
const { context, start, base, errors } = await browser({ root, ext });
try {
  await start.waitForSelector('#setupStatus:not(:empty)');
  const connects = await start.evaluate(async () => {
    const granted = await chrome.permissions.getAll();
    const manifest = chrome.runtime.getManifest();
    return {
      count: document.querySelector('#setupStatus').textContent,
      granted,
      version: manifest.version,
      icon: manifest.icons['128'],
      captcha: manifest.permissions.includes('debugger'),
      native: manifest.permissions.includes('nativeMessaging'),
    };
  });
  assert.equal(connects.native, false);
  assert.equal(connects.captcha, false);
  assert(
    !connects.granted.permissions.some((x) =>
      ['bookmarks', 'history', 'tabs', 'cookies'].includes(x),
    ),
  );
  assert(!connects.granted.origins.includes('<all_urls>'));
  assert((await lstat(join(ext, connects.icon))).size > 1000);
  const guide = await context.newPage();
  await guide.goto(pathToFileURL(join(outer, '从这里开始.html')).href);
  assert.equal(await guide.locator('#location').inputValue(), ext);
  for (const who of ['chrome', 'edge']) {
    await guide.locator('[data-browser="' + who + '"]').click();
    assert.equal(await guide.locator('#address').inputValue(), who + '://extensions/');
  }
  await guide.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (v) => (window.staged = v) },
    }),
  );
  await guide.locator('[data-copy="location"]').click();
  assert.equal(await guide.evaluate(() => window.staged), ext);
  for (const width of [360, 768, 1366]) {
    await guide.setViewportSize({ width, height: 780 });
    assert(await guide.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  await guide.close();
  await start.bringToFront();
  for (const width of [375, 720, 960, 1280]) {
    await start.setViewportSize({ width, height: 820 });
    for (const page of ['start', 'voice', 'account', 'access', 'shortcuts', 'usage', 'guide']) {
      await start.evaluate((value) => (location.hash = value), page);
      await start.waitForFunction((value) => !document.getElementById(value).hidden, page);
      const spill = await start.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert(spill < 2, 'overflow ' + page + ' ' + width + ': ' + spill);
    }
  }
  await start.evaluate(() => (location.hash = 'start'));
  await start.locator('#finish').click();
  const panel = await attachPanel(start, base);
  await panel.send('打开我收藏的教程');
  await panel.waitFor('document.querySelector(".answerText")?.textContent');
  assert(
    (await panel.evaluate('document.querySelector(".answerText").textContent')).includes('书签'),
  );
  assert.equal(
    await panel.evaluate('document.querySelector("#meter").innerText'),
    '本地 0 · GPT 0',
  );
  await panel.send('为什么天空是蓝色的');
  await panel.waitFor(
    'document.querySelector(".turn:nth-child(2) .answerText:not(.pending)")!==null',
  );
  assert.match(
    await panel.evaluate('document.querySelector(".turn:last-child .answerText").textContent'),
    /ChatGPT/,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(panel.events, []);
  const evidence = {
    version: connects.version,
    archive: expected,
    files: all.size,
    guide: true,
    layout: true,
    firstRun: true,
    activatedWithoutAccount: true,
    optionalPermissionsOff: true,
    errors: [],
  };
  await mkdir(resolve('.work/reports'), { recursive: true });
  await writeFile(
    resolve('.work/reports/install-' + name + '.json'),
    JSON.stringify(evidence, null, 2),
  );
  console.log(
    'Fresh archive, file integrity, Unicode install path, first launch, optional permissions and help UI passed.',
    expected,
  );
} finally {
  await context.close();
}
