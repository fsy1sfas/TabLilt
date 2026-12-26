import { pauseFrames } from './pace.ts';
import type { Transcript } from './recognizer.ts';

export interface OnlineRecognizer {
  reset(): void;
  result(): Transcript;
  accept(block: Float32Array): Promise<boolean>;
  finish(): Promise<Transcript>;
  preview?(): Promise<Transcript>;
}
export interface Detector {
  reset(): void;
  probability(block: Float32Array): Promise<number>;
}

export type Sensitivity = 'smart' | 'relaxed' | 'balanced' | 'quick';
export type VoiceOptions = { pace: Sensitivity; strict: boolean };
export type SpeechEvent =
  | { type: 'onset'; at: number }
  | { type: 'partial'; at: number; text: string }
  | { type: 'empty'; at: number }
  | { type: 'overflow'; at: number; text: string }
  | {
      type: 'final';
      at: number;
      speechEnd: number;
      text: string;
      confidence: number;
      voiceMs: number;
      flushMs: number;
    };

const packetMs = 32;
const maxDuration = 30000;
const trail = { relaxed: 27, balanced: 15, quick: 8, smart: 8 };
const frameOfSilence = new Float32Array(512);

export function rms(pcm: Float32Array) {
  let energy = 0;
  for (let i = 0; i < pcm.length; i++) energy += pcm[i] * pcm[i];
  return Math.sqrt(energy / pcm.length);
}

export class Utterances {
  private detector: Detector;
  private recognizer: OnlineRecognizer;
  private send: (event: SpeechEvent) => void;
  options: VoiceOptions;
  private pre: Float32Array[] = [];
  private shortClip: Float32Array[] = [];
  private pendingSilence: Float32Array[] = [];
  private preview?: Transcript;
  private boundary = 0;
  private frames = 0;
  private positives = 0;
  private hits = 0;
  private gap = 0;
  private lastSpeech = 0;
  private blocked = false;
  private silentFrames = 0;
  private confidenceSum = 0;

  constructor(
    detector: Detector,
    recognizer: OnlineRecognizer,
    options: VoiceOptions,
    send: (event: SpeechEvent) => void,
  ) {
    this.detector = detector;
    this.recognizer = recognizer;
    this.send = send;
    this.options = options;
  }

  get speaking() {
    return this.frames > 0;
  }
  get paused() {
    return this.blocked;
  }

  reset() {
    this.pre = [];
    this.preview = undefined;
    this.boundary = 0;
    this.pendingSilence = [];
    this.shortClip = [];
    this.positives =
      this.hits =
      this.frames =
      this.gap =
      this.lastSpeech =
      this.silentFrames =
      this.confidenceSum =
        0;
    this.blocked = false;
    this.detector.reset();
    this.recognizer.reset();
  }

  async push(block: Float32Array, at: number) {
    const energy = rms(block);
    // Keep the pre-roll, but avoid even a VAD inference on digital silence
    // after its short recurrent tail has drained.
    this.silentFrames = energy < 0.00012 ? this.silentFrames + 1 : 0;
    let prob = 0;
    if (this.silentFrames < 8 || this.speaking || this.blocked) {
      prob = await this.detector.probability(block);
    } else if (this.silentFrames === 8) this.detector.reset();
    const threshold = this.options.strict ? 0.67 : 0.44;
    const positive = prob >= threshold && energy > (this.options.strict ? 0.003 : 0.00085);
    if (this.blocked) {
      this.gap = positive ? 0 : this.gap + 1;
      if (this.gap > 16) this.reset();
      return;
    }
    if (!this.speaking) {
      this.pre.push(block);
      if (this.pre.length > 7) this.pre.shift();
      this.hits = positive ? this.hits + 1 : 0;
      if (this.hits < (this.options.strict ? 3 : 2)) return;
      this.send({ type: 'onset', at });
      this.frames = this.hits;
      this.positives = this.hits;
      this.lastSpeech = at;
      this.confidenceSum = this.hits * prob;
      this.gap = 0;
      this.shortClip = this.pre;
      for (const pcm of this.pre) await this.recognizer.accept(pcm);
      this.pre = [];
      return;
    }
    this.frames++;
    if (positive) {
      this.positives++;
      this.confidenceSum += prob;
    }
    if (prob > (this.options.strict ? 0.38 : 0.23) && energy > 0.00065) {
      this.lastSpeech = at;
      this.gap = 0;
    } else this.gap++;
    if (this.shortClip.length < 64) this.shortClip.push(block);
    // Work on likely word endings during the silence threshold. If the user
    // resumes, discard the speculation and continue from the exact old state.
    if (this.preview) {
      this.pendingSilence.push(block);
      if (!this.gap) {
        for (const buffered of this.pendingSilence) await this.recognizer.accept(buffered);
        this.pendingSilence = [];
        this.preview = undefined;
        this.boundary = 0;
        const current = this.recognizer.result();
        if (current.text) this.send({ type: 'partial', text: current.text, at });
      }
    } else {
      if (await this.recognizer.accept(block))
        this.send({ type: 'partial', text: this.recognizer.result().text, at });
      if (
        this.gap === trail[this.options.pace] - 5 &&
        this.positives >= 4 &&
        this.recognizer.preview
      ) {
        this.preview = await this.recognizer.preview();
        if (this.options.pace === 'smart')
          this.boundary = pauseFrames(this.preview.text, this.positives * packetMs);
      }
    }
    if (this.gap >= (this.boundary || trail[this.options.pace])) await this.commit(at);
    else if (this.frames * packetMs >= maxDuration) {
      const draft = this.recognizer.result();
      this.reset();
      this.blocked = true;
      this.send({
        type: 'overflow',
        at,
        text: draft.confidence >= 0.38 ? draft.text.slice(0, 1800) : '',
      });
    }
  }

  async finish(at: number) {
    if (this.speaking) await this.commit(at);
    else if (this.pre.length) {
      // Give the detector two tail frames for a very short push-to-talk clip.
      for (let i = 0; i < 2; i++) await this.push(frameOfSilence, at);
      if (this.speaking) await this.commit(at);
    }
    this.reset();
  }

  private async commit(at: number) {
    const started = performance.now();
    const voiceMs = this.positives * packetMs;
    if (
      voiceMs >= (this.options.strict ? 192 : 128) &&
      this.confidenceSum / this.positives >= 0.55
    ) {
      let { text, confidence } = this.preview ?? (await this.recognizer.finish());
      if (!text && this.shortClip.length < 64 && this.positives >= 5) {
        // A short word may land entirely in an encoder boundary. Give it one
        // different alignment, only when VAD heard speech but emitted no word.
        this.recognizer.reset();
        await this.recognizer.accept(new Float32Array(3 * 512));
        for (const pcm of this.shortClip) await this.recognizer.accept(pcm);
        ({ text, confidence } = await this.recognizer.finish());
      }
      if (text && confidence >= (this.options.strict ? 0.38 : 0.23)) {
        this.send({
          type: 'final',
          at,
          speechEnd: this.lastSpeech,
          text,
          confidence,
          voiceMs,
          flushMs: performance.now() - started,
        });
        this.reset();
        return;
      }
    }
    this.send({ type: 'empty', at });
    this.reset();
  }
}
