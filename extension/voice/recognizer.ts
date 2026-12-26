import * as ort from 'onnxruntime-web/wasm';
import { Features } from './filterbank.ts';

type ORT = ort.InferenceSession;
type Inputs = Record<string, ort.Tensor>;
const HOPS = 32;
const WINDOW = 39;
const fftBins = 80;
const sr = new ort.Tensor('int64', BigInt64Array.of(16000n), []);

export function configureRuntime(base: string) {
  ort.env.wasm.proxy = false;
  const cpu = navigator.hardwareConcurrency || 2;
  const threads =
    globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined'
      ? Math.min(4, Math.max(1, Math.floor(cpu / 2)))
      : 1;
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.wasmPaths = {
    wasm: new URL('ort-wasm-simd-threaded.wasm', base).href,
    ...(threads > 1 ? { mjs: new URL('ort-wasm-simd-threaded.mjs', base).href } : {}),
  };
  ort.env.logLevel = 'error';
}

async function openModel(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('missing offline voice model');
  const buffer = await res.arrayBuffer();
  return ort.InferenceSession.create(buffer, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
    executionMode: 'sequential',
    logSeverityLevel: 3,
    extra: { session: { 'intra_op.allow_spinning': '0', 'inter_op.allow_spinning': '0' } },
  });
}

function emptyTensor(type: string, shape: ReadonlyArray<string | number>) {
  const dims = shape.map((d) => (typeof d === 'number' ? d : 1));
  const size = dims.reduce((a, b) => a * b, 1);
  if (type === 'int64') return new ort.Tensor('int64', new BigInt64Array(size), dims);
  if (type === 'float32') return new ort.Tensor('float32', new Float32Array(size), dims);
  throw new Error('unexpected streaming model state');
}

/** Silero VAD, one 32 ms packet with a 4 ms left context. */
export class VoiceDetector {
  private samples = new Float32Array(576);
  private state: ort.Tensor = emptyTensor('float32', [2, 1, 128]);
  private model: ORT;
  constructor(model: ORT) {
    this.model = model;
  }

  static async create(base: string) {
    return new VoiceDetector(await openModel(new URL('vad.onnx', base).href));
  }
  reset() {
    this.state = emptyTensor('float32', [2, 1, 128]);
    this.samples.fill(0);
  }
  async probability(block: Float32Array) {
    if (block.length !== 512) throw new Error('expected a 512-sample packet');
    this.samples.set(block, 64);
    const input = new ort.Tensor('float32', this.samples, [1, 576]);
    const result = await this.model.run({ input, sr, state: this.state });
    this.state = result.stateN;
    this.samples.copyWithin(0, 512, 576);
    return Number(result.output.data[0]);
  }
}

export interface Transcript {
  text: string;
  confidence: number;
}
type Candidate = { id: number; probability: number };

function best(logits: Float32Array): Candidate {
  let id = 0;
  for (let i = 1; i < logits.length; i++) if (logits[i] > logits[id]) id = i;
  if (id < 3) return { id: 0, probability: 0 };
  let total = 0;
  const max = logits[id];
  for (let i = 0; i < logits.length; i++) total += Math.exp(logits[i] - max);
  return { id, probability: 1 / total };
}

export class Transcriber {
  private encoder: ORT;
  private decoder: ORT;
  private joiner: ORT;
  private vocab: string[];
  private features = new Features();
  private frames: Float32Array[] = [];
  private emitted: number[] = [-1, 0];
  private scores: number[] = [];
  private initial: Inputs = {};
  private state: Inputs = {};
  private prediction?: ort.Tensor;
  private blankPrediction?: ort.Tensor;

  constructor(encoder: ORT, decoder: ORT, joiner: ORT, tokens: string) {
    this.encoder = encoder;
    this.decoder = decoder;
    this.joiner = joiner;
    this.vocab = [];
    for (const line of tokens.split(/\r?\n/)) {
      const entry = /^(.+?)\s+(\d+)$/.exec(line);
      if (entry) this.vocab[Number(entry[2])] = entry[1];
    }
    if (this.vocab[0] !== '<blk>') throw new Error('missing token table');
    for (const meta of encoder.inputMetadata) {
      if (!meta.isTensor || meta.name === 'x') continue;
      this.initial[meta.name] = emptyTensor(meta.type, meta.shape);
    }
    if (!this.initial.cached_len_0) throw new Error('missing Zipformer state metadata');
    this.reset();
  }

  static async create(base: string) {
    const root = new URL('speech/', base);
    const vocab = await (await fetch(new URL('tokens.txt', root))).text();
    const encoder = await openModel(new URL('encoder.onnx', root).href);
    const decoder = await openModel(new URL('decoder.onnx', root).href);
    const joiner = await openModel(new URL('joiner.onnx', root).href);
    return new Transcriber(encoder, decoder, joiner, vocab);
  }

  reset() {
    this.features.reset();
    this.frames = [];
    this.emitted = [-1, 0];
    this.scores = [];
    this.state = { ...this.initial };
    this.prediction = this.blankPrediction;
  }

  result(): Transcript {
    const raw = this.emitted
      .slice(2)
      .map((i) => this.vocab[i] ?? '')
      .join('');
    const text = raw
      .replace(/▁/g, ' ')
      .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
      .trim();
    const confidence = this.scores.length
      ? this.scores.reduce((a, b) => a + b, 0) / this.scores.length
      : 0;
    return { text, confidence };
  }

  async accept(samples: Float32Array) {
    this.features.push(samples, (f) => this.frames.push(f));
    let changed = false;
    while (this.frames.length >= WINDOW) {
      const matrix = new Float32Array(WINDOW * fftBins);
      for (let n = 0; n < WINDOW; n++) matrix.set(this.frames[n], n * fftBins);
      this.frames.splice(0, HOPS);
      if (await this.decode(matrix)) changed = true;
    }
    return changed;
  }

  async finish() {
    // Supply acoustic look-ahead right away instead of waiting for microphone
    // silence to fill the final 320 ms encoder window.
    const n = Math.max(0, WINDOW - this.frames.length);
    await this.accept(new Float32Array((n + HOPS) * 160));
    return this.result();
  }

  async preview(): Promise<Transcript> {
    // The recurrent tensors are immutable outputs. Only copy their map, the
    // small look-ahead queue and the overlapping analysis window, not weights.
    const { state, features, frames, emitted, scores, prediction } = this;
    this.state = { ...state };
    this.features = features.fork();
    this.frames = frames.slice();
    this.emitted = emitted.slice();
    this.scores = scores.slice();
    try {
      return await this.finish();
    } finally {
      this.state = state;
      this.features = features;
      this.frames = frames;
      this.emitted = emitted;
      this.scores = scores;
      this.prediction = prediction;
    }
  }

  private async predict(): Promise<ort.Tensor> {
    const ids = BigInt64Array.from(this.emitted.slice(-2), BigInt);
    const { decoder_out } = await this.decoder.run({ y: new ort.Tensor('int64', ids, [1, 2]) });
    if (this.emitted.length === 2) this.blankPrediction = decoder_out;
    return decoder_out;
  }

  private async decode(matrix: Float32Array) {
    const x = new ort.Tensor('float32', matrix, [1, WINDOW, fftBins]);
    const result = await this.encoder.run({ ...this.state, x });
    for (const key in this.initial) this.state[key] = result['new_' + key];
    const encoded = result.encoder_out;
    const values = encoded.data as Float32Array;
    const width = encoded.dims[2];
    let changed = false;
    for (let frame = 0; frame < encoded.dims[1]; frame++) {
      this.prediction ??= await this.predict();
      const vector = values.subarray(frame * width, (frame + 1) * width);
      const logits = await this.joiner.run({
        encoder_out: new ort.Tensor('float32', vector, [1, width]),
        decoder_out: this.prediction,
      });
      const scores = logits.logit.data as Float32Array;
      scores[0] -= 0.35;
      const token = best(scores);

      if (token.id > 2 && this.vocab[token.id] !== undefined) {
        this.emitted.push(token.id);
        this.scores.push(token.probability);
        this.prediction = undefined;
        changed = true;
      }
    }
    return changed;
  }
}
