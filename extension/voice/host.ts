import { decodePCM, voicePort } from './channel.ts';
import type { EngineEvent, PipeMessage } from './channel.ts';
import type { VoiceIn } from './worker.ts';

type Owner = { port: chrome.runtime.Port; session: number; serial: number };
let active: Owner | undefined;
let sequence = 0;
let worker: Worker | undefined;
let ready = false;
let timer: number | undefined;
let loadTimer: number | undefined;
const waiting = new Set<chrome.runtime.Port>();
const connected = new Set<chrome.runtime.Port>();

function post(port: chrome.runtime.Port, message: object) {
  try {
    port.postMessage(message);
  } catch {
    /* disconnected */
  }
}

function shutdown(error = false) {
  worker?.terminate();
  worker = undefined;
  ready = false;
  active = undefined;
  clearTimeout(timer);
  clearTimeout(loadTimer);
  if (error) for (const p of connected) post(p, { type: 'failure', session: 0 });
  waiting.clear();
}

function idle() {
  clearTimeout(timer);
  if (!active)
    timer = window.setTimeout(() => {
      // If a panel still owns an idle pipe, let it release that pipe before
      // terminating the worker. Live voice data never survives hangup.
      if (active) return;
      if (connected.size > 0) {
        idle();
        return;
      }
      shutdown();
    }, 150000);
}

function load(port: chrome.runtime.Port) {
  idle();
  if (ready) {
    post(port, { type: 'ready', session: 0 });
    return;
  }
  waiting.add(port);
  if (worker) return;
  try {
    const engine = new Worker('voice.js', { type: 'module', name: 'TabLilt offline dictation' });
    worker = engine;
    loadTimer = window.setTimeout(() => shutdown(true), 30000);
    engine.onerror = () => shutdown(true);
    engine.onmessage = ({ data }: MessageEvent<EngineEvent>) => {
      if (engine !== worker) return;
      if (data.type === 'failure') {
        shutdown(true);
        return;
      }
      if (data.type === 'ready') {
        clearTimeout(loadTimer);
        ready = true;
        for (const p of waiting) post(p, data);
        waiting.clear();
        idle();
        return;
      }
      if (!active || active.serial !== data.session) return;
      post(active.port, { ...data, session: active.session });
      if (data.type === 'done') {
        active = undefined;
        idle();
      }
    };
    engine.postMessage({ kind: 'load' });
  } catch {
    shutdown(true);
  }
}

function release(port: chrome.runtime.Port) {
  if (active?.port === port) {
    worker?.postMessage({ kind: 'discard', session: active.serial });
    active = undefined;
    idle();
  }
}

function handle(port: chrome.runtime.Port, job: PipeMessage, canRecord: boolean) {
  if (job.kind === 'hello') {
    post(port, { type: 'hello', clone: job.sample instanceof Uint8Array && job.sample[0] === 37 });
    return;
  }
  if (job.kind === 'load' || job.kind === 'warm') {
    load(port);
    return;
  }
  if (!worker || !canRecord) return;
  if (job.kind === 'start') {
    if (active && active.port !== port) {
      post(port, { type: 'failure', session: 0 });
      return;
    }
    clearTimeout(timer);
    active = { port, session: job.session, serial: ++sequence };
    worker.postMessage({ ...job, session: active.serial });
    return;
  }
  if (!active || active.port !== port || active.session !== job.session) return;
  if (job.kind === 'discard') {
    release(port);
    return;
  }
  if (job.kind === 'packet') {
    const pcm =
      job.pcm instanceof Float32Array ? job.pcm : job.encoded ? decodePCM(job.encoded) : undefined;
    if (!pcm || pcm.length !== 512 || !Number.isFinite(job.at)) return;
    const message: VoiceIn = { kind: 'packet', pcm, session: active.serial, at: job.at };
    worker.postMessage(message, [pcm.buffer]);
    return;
  }
  if (job.kind === 'finish') worker.postMessage({ ...job, session: active.serial });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== voicePort) return;
  const sender = port.sender;
  const path = sender?.url?.split(/[?#]/, 1)[0];
  const canRecord =
    path === chrome.runtime.getURL('panel.html') || path === chrome.runtime.getURL('welcome.html');
  const trusted =
    sender?.id === chrome.runtime.id &&
    !sender.frameId &&
    (canRecord || (!sender.tab && (!path || path === chrome.runtime.getURL('background.js'))));
  if (!trusted) {
    port.disconnect();
    return;
  }
  connected.add(port);
  port.onMessage.addListener((job: PipeMessage) => handle(port, job, canRecord));
  port.onDisconnect.addListener(() => {
    connected.delete(port);
    waiting.delete(port);
    release(port);
    if (!connected.size && worker) idle();
  });
});
