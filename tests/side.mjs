import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

export async function grantForTests(fixture) {
  const path = join(fixture.ext, 'manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  manifest.permissions.push(...manifest.optional_permissions);
  delete manifest.optional_permissions;
  manifest.host_permissions.push(...manifest.optional_host_permissions);
  delete manifest.optional_host_permissions;
  await writeFile(path, JSON.stringify(manifest));
}

// Playwright does not expose SIDE_PANEL as a normal Tab. Attach to exactly
// our test extension's panel in an ephemeral Chromium profile.
export async function attachPanel(host, base) {
  const connection = await host.context().newCDPSession(host);
  let target;
  for (let i = 0; i < 70 && !target; i++) {
    const { targetInfos } = await connection.send('Target.getTargets');
    target = targetInfos.find((t) => t.type === 'page' && t.url === base + '/panel.html');
    if (!target) await wait(100);
  }
  assert(target, 'Side panel not created');
  const channel = await connection.send('Target.attachToTarget', {
    targetId: target.targetId,
    flatten: false,
  });
  const callbacks = new Map(),
    events = [];
  let serial = 0;
  connection.on('Target.receivedMessageFromTarget', (e) => {
    if (e.sessionId !== channel.sessionId) return;
    const msg = JSON.parse(e.message);
    if (msg.method === 'Runtime.exceptionThrown') events.push(msg.params.exceptionDetails.text);
    if (!msg.id) return;
    const callback = callbacks.get(msg.id);
    if (!callback) return;
    callbacks.delete(msg.id);
    if (msg.error) callback.reject(new Error(msg.error.message));
    else callback.resolve(msg.result);
  });
  async function cmd(method, params = {}) {
    const id = ++serial;
    let timer;
    const response = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        callbacks.delete(id);
        reject(new Error('Panel timed out: ' + method));
      }, 15000);
      callbacks.set(id, { resolve, reject });
    });
    try {
      await connection.send('Target.sendMessageToTarget', {
        ...channel,
        message: JSON.stringify({ id, method, params }),
      });
      return await response;
    } finally {
      clearTimeout(timer);
    }
  }
  await cmd('Runtime.enable');
  const evaluate = async (expression) => {
    const data = await cmd('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (data.exceptionDetails)
      throw new Error(data.exceptionDetails.exception?.description ?? data.exceptionDetails.text);
    return data.result.value;
  };
  const waitFor = async (expression, timeout = 8000) => {
    const t = Date.now();
    do {
      const val = await evaluate(expression);
      if (val) return val;
      await wait(80);
    } while (Date.now() - t < timeout);
    throw new Error('Panel condition timed out: ' + expression);
  };
  const pointer = async (selector, type) => {
    const point = await evaluate(
      '(()=>{const el=document.querySelector(' +
        JSON.stringify(selector) +
        ');if(!el)return null;el.scrollIntoView({block:"nearest"});const r=el.getBoundingClientRect();if(!r.width||!r.height)return null;return{x:r.x+r.width/2,y:r.y+r.height/2}})()',
    );
    assert(point, 'not a visible element: ' + selector);
    await cmd('Input.dispatchMouseEvent', {
      ...point,
      type,
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: 1,
    });
    return point;
  };
  const click = async (selector) => {
    const point = await pointer(selector, 'mousePressed');
    await cmd('Input.dispatchMouseEvent', {
      ...point,
      type: 'mouseReleased',
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  };
  const send = async (text) => {
    await evaluate(
      '(()=>{const p=document.querySelector("#prompt");p.value=' +
        JSON.stringify(text) +
        ';p.dispatchEvent(new InputEvent("input",{bubbles:true}));p.form.requestSubmit();})()',
    );
  };
  const screenshot = async (path) => {
    const { data } = await cmd('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
    });
    await writeFile(path, Buffer.from(data, 'base64'));
  };
  await waitFor('document.body?.dataset.mic');
  return {
    cmd,
    evaluate,
    click,
    pointer,
    send,
    screenshot,
    events,
    waitFor,
    detach: () => connection.detach(),
  };
}

export async function voiceTrack(entries, target) {
  const chunks = [];
  const marks = [];
  let samples = 0;
  for (const part of entries) {
    if (typeof part === 'number') {
      chunks.push(Buffer.alloc(2 * 16 * part));
      samples += 16 * part;
      continue;
    }
    const wav = await readFile(part);
    const i = wav.indexOf('data', 12);
    if (
      i === -1 ||
      wav.readUInt16LE(22) !== 1 ||
      wav.readUInt32LE(24) !== 16000 ||
      wav.readUInt16LE(34) !== 16
    )
      throw Error('Expected 16 kHz mono PCM16 fixture');
    const pcm = wav.subarray(i + 8, i + 8 + wav.readUInt32LE(i + 4));
    let first = 0,
      last = pcm.length / 2 - 1;
    while (first < last && Math.abs(pcm.readInt16LE(first * 2)) < 220) first++;
    while (last > first && Math.abs(pcm.readInt16LE(last * 2)) < 220) last--;
    const lead = Math.max(0, first - 1120),
      end = Math.min(last + 1280, pcm.length / 2);
    marks.push({
      name: part.split(/[\\/]/).pop(),
      start: (samples + first - lead) / 16,
      end: (samples + last - lead) / 16,
    });
    const block = pcm.subarray(2 * lead, 2 * end);
    chunks.push(block);
    samples += block.length / 2;
  }
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + samples * 2, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(2 * samples, 40);
  await writeFile(target, Buffer.concat([header, ...chunks]));
  return { marks, ms: samples / 16 };
}
