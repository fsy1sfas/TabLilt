import type { VoiceIn } from './worker.ts';
import type { SpeechEvent } from './endpoint.ts';

export const voicePort = 'tablilt.offline.dictation.1';
export type EngineEvent = (SpeechEvent | { type: 'ready' | 'done' | 'failure' }) & {
  session: number;
};
export type PipeMessage =
  | Exclude<VoiceIn, { kind: 'packet' }>
  | {
      kind: 'packet';
      session: number;
      at: number;
      pcm?: Float32Array;
      encoded?: string;
    }
  | { kind: 'hello'; sample: Uint8Array }
  | { kind: 'warm' };

export function decodePCM(raw: string) {
  if (raw.length > 2800) return;
  const decoded = atob(raw);
  if (decoded.length !== 2048) return;
  const bytes = new Uint8Array(2048);
  for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

/**
 * Only a trusted extension page can connect. The PCM stream has a single
 * recipient, never a tabs broadcast or a content-script receiver.
 */
export class SpeechPipe extends EventTarget {
  private port?: chrome.runtime.Port;
  private ended = false;
  private canClone = false;
  private waiting: VoiceIn[] = [];
  private handshake = false;

  constructor() {
    super();
    void this.connect().catch(this.failed);
  }

  private failed = () => {
    if (this.ended) return;
    this.ended = true;
    this.waiting = [];
    this.dispatchEvent(new Event('error'));
  };

  private async connect() {
    const ok = await chrome.runtime.sendMessage({ kind: 'wake' });
    if (this.ended) return;
    if (!ok) throw new Error('offline host unavailable');
    const port = chrome.runtime.connect({ name: voicePort });
    this.port = port;
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      this.failed();
    });
    port.onMessage.addListener((msg) => {
      if (this.ended) return;
      if (msg.type === 'hello') {
        this.canClone = msg.clone;
        this.handshake = true;
        for (const pending of this.waiting) this.postMessage(pending);
        this.waiting = [];
      } else this.dispatchEvent(new MessageEvent('message', { data: msg }));
    });
    port.postMessage({ kind: 'hello', sample: new Uint8Array([37]) });
  }

  postMessage(message: VoiceIn) {
    if (this.ended) return;
    if (!this.handshake || !this.port) {
      if (this.waiting.length > 760) {
        this.failed();
        return;
      }
      this.waiting.push(message);
      return;
    }
    try {
      if (message.kind !== 'packet' || this.canClone) this.port.postMessage(message);
      else {
        // Older Chromium editions serialize ports with JSON. Preserve every
        // sample while avoiding an array of stringified floating point values.
        this.port.postMessage({
          kind: 'packet',
          at: message.at,
          session: message.session,
          encoded: btoa(String.fromCharCode(...new Uint8Array(message.pcm.buffer))),
        });
      }
    } catch {
      this.failed();
    }
  }

  terminate() {
    this.ended = true;
    this.waiting = [];
    this.port?.disconnect();
  }
}

export async function primeSpeech() {
  const available = await chrome.runtime.sendMessage({ kind: 'wake' });
  if (!available) return;
  const connection = chrome.runtime.connect({ name: voicePort });
  const limit = setTimeout(() => connection.disconnect(), 10000);
  connection.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    clearTimeout(limit);
  });
  connection.onMessage.addListener(() => connection.disconnect());
  connection.postMessage({ kind: 'warm' });
}
