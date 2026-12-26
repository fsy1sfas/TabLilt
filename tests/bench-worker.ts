import { VoiceDetector, Transcriber, configureRuntime } from '../extension/voice/recognizer.ts';
import { Utterances } from '../extension/voice/endpoint.ts';
import type { VoiceOptions, SpeechEvent } from '../extension/voice/endpoint.ts';

function mono(raw: ArrayBuffer) {
  const bytes = new Uint8Array(raw);
  const view = new DataView(raw);
  let i = 12;
  while (i + 8 < bytes.length) {
    const size = view.getUint32(i + 4, true);
    if (view.getUint32(i, false) === 0x64617461)
      return Float32Array.from(new Int16Array(raw, i + 8, size / 2), (n) => n / 32768);
    i += 8 + size + (size % 2);
  }
  throw new Error('no PCM data chunk');
}

async function run({ items, options }: { items: string[]; options: VoiceOptions }) {
  const start = performance.now();
  configureRuntime(location.href);
  const vad = await VoiceDetector.create(location.href);
  const asr = await Transcriber.create(location.href);
  const init = performance.now() - start;
  self.postMessage({ type: 'init', init });
  let events: SpeechEvent[] = [];
  const endpoint = new Utterances(vad, asr, options, (e) => events.push(e));
  for (const item of items) {
    events = [];
    const pcm = mono(await (await fetch('clips/' + item + '.wav')).arrayBuffer());
    let end = pcm.length - 1;
    while (end > 0 && Math.abs(pcm[end]) < 0.01068) end--;
    const t0 = performance.now();
    let slowest = 0,
      clock = 0,
      finalClock = 0;
    for (let i = 0; i < pcm.length + 16000; i += 512) {
      const data = new Float32Array(512);
      data.set(pcm.subarray(i, i + 512));
      const now = performance.now();
      const count = events.length;
      await endpoint.push(data, (i + 512) / 16);
      const work = performance.now() - now;
      slowest = Math.max(slowest, work);
      clock = Math.max(clock, (i + 512) / 16) + work;
      for (const event of events.slice(count)) if (event.type === 'final') finalClock = clock;
    }
    const elapsed = performance.now() - t0;
    self.postMessage({
      type: 'item',
      item,
      duration: pcm.length / 16,
      end: end / 16,
      elapsed,
      slowest,
      finalClock,
      events,
    });
    endpoint.reset();
  }
  self.postMessage({ type: 'done' });
}
self.onmessage = ({ data }) =>
  run(data).catch((e) => self.postMessage({ type: 'error', error: e.message, stack: e.stack }));
