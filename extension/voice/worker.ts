import { configureRuntime, Transcriber, VoiceDetector } from './recognizer.ts';
import { Utterances } from './endpoint.ts';
import type { VoiceOptions } from './endpoint.ts';

export type VoiceIn =
  | { kind: 'load' }
  | { kind: 'start'; session: number; options: VoiceOptions }
  | { kind: 'packet'; session: number; pcm: Float32Array; at: number }
  | { kind: 'finish'; session: number; at: number }
  | { kind: 'discard'; session: number };

let controller: Utterances | undefined;
let active = 0;
let generation = 0;
const send = (data: object) => self.postMessage({ session: active, ...data });

async function load() {
  configureRuntime(location.href);
  const [vad, transcriber] = await Promise.all([
    VoiceDetector.create(location.href),
    Transcriber.create(location.href),
  ]);
  controller = new Utterances(vad, transcriber, { pace: 'quick', strict: false }, (event) =>
    send(event),
  );
  send({ type: 'ready' });
}

async function step(job: VoiceIn) {
  if (job.kind === 'load') {
    if (!controller) await load();
    return;
  }
  if (!controller) throw new Error('Speech engine not loaded');
  if (job.kind === 'start') {
    controller.reset();
    controller.options = job.options;
    active = job.session;
    return;
  }
  if (active !== job.session) return;
  if (job.kind === 'discard') {
    controller.reset();
    active = 0;
    return;
  }
  if (job.kind === 'finish') {
    await controller.finish(job.at);
    send({ type: 'done' });
    active = 0;
    return;
  }
  if (job.session !== generation) return;
  await controller.push(job.pcm, job.at);
}

// Process a single ordered stream. A new session invalidates stale queued PCM
// immediately, even if a slow device is still finishing an older utterance.
let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<VoiceIn>) => {
  if (data.kind === 'start') generation = data.session;
  if (data.kind === 'discard' && data.session === generation) generation = 0;
  queue = queue
    .then(() => step(data))
    .catch(() => {
      send({ type: 'failure' });
      controller = undefined;
      active = 0;
      generation = 0;
    });
};
