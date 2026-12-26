/**
 * Incremental 16 kHz log Mel features for the K2 streaming Zipformer models.
 * One 25 ms Povey window every 10 ms. Keep only the incomplete window across
 * chunks, so voice calls have constant audio-buffer cost.
 */
const DFT = 512;
const HALF = DFT / 2;
const WINDOW = 400;
const HOP = 160;
const BINS = 80;
const left = (WINDOW - HOP) / 2;
const minPower = 2 ** -23;
const mel = (hz: number) => 1127 * Math.log1p(hz / 700);
const low = mel(20),
  high = mel(7600),
  span = (high - low) / (BINS + 1);
const reverse = Uint16Array.from({ length: DFT }, (_, i) => {
  let j = 0;
  for (let b = 1; b < DFT; b *= 2) {
    j = j * 2 + (i & 1);
    i >>= 1;
  }
  return j;
});
const taper = Float64Array.from({ length: WINDOW }, (_, i) =>
  Math.pow((1 - Math.cos((2 * Math.PI * i) / (WINDOW - 1))) * 0.5, 0.85),
);
const cosine = Float64Array.from({ length: HALF }, (_, i) => Math.cos((-2 * Math.PI * i) / DFT));
const sine = Float64Array.from({ length: HALF }, (_, i) => Math.sin((-2 * Math.PI * i) / DFT));
const filters = Array.from({ length: BINS }, (_, b) => {
  const mid = low + span * (b + 1);
  let start = -1;
  const weights = [];
  for (let j = 0; j < HALF; j++) {
    const weight = 1 - Math.abs(mel((16000 * j) / DFT) - mid) / span;
    if (weight > 0) {
      if (start < 0) start = j;
      weights.push(weight);
    }
  }
  return { start, weights: Float64Array.from(weights) };
});

export class Features {
  private frame = new Float32Array(WINDOW);
  private count = left;
  private first = true;
  private re = new Float64Array(DFT);
  private im = new Float64Array(DFT);

  fork() {
    const twin = new Features();
    twin.count = this.count;
    twin.first = this.first;
    twin.frame.set(this.frame);
    return twin;
  }

  reset() {
    this.count = left;
    this.first = true;
    this.frame.fill(0);
  }

  push(pcm: Float32Array, emit: (f: Float32Array) => void) {
    let cursor = 0;
    while (cursor < pcm.length) {
      const take = Math.min(pcm.length - cursor, WINDOW - this.count);
      this.frame.set(pcm.subarray(cursor, cursor + take), this.count);
      this.count += take;
      cursor += take;
      if (this.count === WINDOW) {
        if (this.first) {
          for (let i = 0; i < left; i++) this.frame[i] = this.frame[left * 2 - 1 - i];
          this.first = false;
        }
        emit(this.measure());
        this.frame.copyWithin(0, HOP);
        this.count = WINDOW - HOP;
      }
    }
  }

  private measure() {
    const { frame, re, im } = this;
    let mean = 0;
    for (let i = 0; i < WINDOW; i++) mean += frame[i];
    mean /= WINDOW;
    re.fill(0);
    im.fill(0);
    let previous = frame[0] - mean;
    for (let i = 0; i < WINDOW; i++) {
      const current = frame[i] - mean;
      re[reverse[i]] = (current - 0.97 * previous) * taper[i];
      previous = current;
    }
    // Radix-2 butterflies on the bit-reversed, zero-padded input.
    for (let half = 1; half < DFT; half <<= 1) {
      const stride = HALF / half;
      for (let base = 0; base < DFT; base += half * 2) {
        for (let a = base, k = 0; a < base + half; a++, k += stride) {
          const b = a + half;
          const x = cosine[k] * re[b] - sine[k] * im[b];
          const y = sine[k] * re[b] + cosine[k] * im[b];
          re[b] = re[a] - x;
          im[b] = im[a] - y;
          re[a] += x;
          im[a] += y;
        }
      }
    }
    for (let i = 0; i < HALF; i++) re[i] = re[i] ** 2 + im[i] ** 2;
    const out = new Float32Array(BINS);
    for (let b = 0; b < BINS; b++) {
      const { start, weights } = filters[b];
      let sum = 0;
      for (let j = 0; j < weights.length; j++) sum += re[start + j] * weights[j];
      out[b] = Math.log(Math.max(minPower, sum));
    }
    return out;
  }
}
