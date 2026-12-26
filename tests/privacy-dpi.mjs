import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { browser, isolatedExtension } from './rig.mjs';
import { grantForTests, attachPanel } from './side.mjs';

const proof = [];
for (const dpr of [1, 1.25, 1.5, 2]) {
  const fixture = await isolatedExtension();
  await grantForTests(fixture);
  await build({
    entryPoints: ['extension/browser/page.ts'],
    outfile: join(fixture.ext, 'photo-qa.js'),
    bundle: true,
    format: 'esm',
    target: 'chrome122',
    platform: 'browser',
  });
  const { context, start, base, errors } = await browser({
    ...fixture,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: dpr,
  });
  try {
    const body =
      '<!doctype html><html><head><meta charset=utf-8><title>Crop and field test</title>' +
      '<style>*{box-sizing:border-box}body{margin:0;min-height:4500px;background:#fff}input,textarea,[contenteditable],iframe{width:172px;height:66px;position:fixed;background:rgb(252,30,61);border:0}#a{left:8px;top:7px}#b{left:370px;top:280px}#c{left:85%;bottom:20px}#d{left:35%;top:60%}#e{left:6%;top:80%}</style></head>' +
      '<body><input id="a" value="a"><textarea id="b">b</textarea><input id="c" value="c"><div id="d" contenteditable>editable</div><iframe id="e" src="https://frame.test/form"></iframe><div id="shadow"></div>' +
      '<script>document.querySelector("#shadow").attachShadow({mode:"open"}).innerHTML=\'<input style="position:fixed;left:200px;top:180px;width:186px;height:78px;border:0;background:#fc1e3d" value="demo">\';</script></body></html>';
    await context.route('https://crop.test/**', (r) =>
      r.fulfill({ contentType: 'text/html', body }),
    );
    await context.route('https://frame.test/**', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: '<body style="background:#fc1e3d">frame</body>',
      }),
    );
    const page = await context.newPage();
    await page.goto('https://crop.test/test');
    await start.bringToFront();
    await start.waitForSelector('#setupStatus:not(:empty)');
    await start.locator('#finish').click();
    const side = await attachPanel(start, base);
    await page.bringToFront();
    await side.waitFor('document.getElementById("site").innerText.includes("crop.test")');
    await side.evaluate('import("./photo-qa.js").then(m=>{window.check=m;return true})');
    for (const zoom of [0.8, 1, 1.25, 1.75]) {
      await start.evaluate(async (zoom) => {
        const tab = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
        await chrome.tabs.setZoom(tab.id, zoom);
      }, zoom);
      await wait(780);
      const info = await side.evaluate(
        '(' +
          (async () => {
            const ref = check.tabRef(await check.activeTab((await chrome.windows.getCurrent()).id));
            const image = await check.picture(ref, new AbortController().signal);
            const photo = document.createElement('img');
            photo.src = image;
            await photo.decode();
            const c = document.createElement('canvas');
            c.width = photo.naturalWidth;
            c.height = photo.naturalHeight;
            const ctx = c.getContext('2d');
            ctx.drawImage(photo, 0, 0);
            const px = ctx.getImageData(0, 0, c.width, c.height).data;
            let red = 0,
              dark = 0;
            for (let j = 0; j < px.length; j += 4) {
              if (px[j] > 184 && px[j + 1] < 109 && px[j + 2] < 137) red++;
              if (
                Math.abs(px[j] - 36) < 13 &&
                Math.abs(px[j + 1] - 50) < 13 &&
                Math.abs(px[j + 2] - 54) < 13
              )
                dark++;
            }
            return { red, dark, width: c.width, height: c.height };
          }).toString() +
          ')()',
      );
      const layout = await page.evaluate(() => ({
        d: devicePixelRatio,
        w: innerWidth,
        h: innerHeight,
      }));
      proof.push({ dpr, zoom, ...layout, ...info });
      await writeFile('.work/reports/mask-dpi.json', JSON.stringify(proof));
      if (info.red > 0) console.log('Pixels requiring review:', proof.at(-1));
      assert(info.dark > 1000);
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(side.events, []);
  } finally {
    await context.close();
  }
}
assert.equal(
  proof.reduce((n, entry) => n + entry.red, 0),
  0,
  'sensitive test pixels remained in a preview',
);
console.log(
  proof.length,
  'browser zoom and display-scale combinations passed without red test pixels.',
);
