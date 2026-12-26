export interface VoiceSettings {
  voiceId: string;
  rate: number;
  volume: number;
}
export type VoiceChoice = { id: string; name: string; lang: string };

export function spokenText(text: string) {
  return text
    .replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60/g, ' 代码见面板。')
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s，。！？、]+/gi, '链接')
    .replace(/^[\s#>*\-•]+/gm, '')
    .replace(/[_*~\x60|]/g, '')
    .replace(/\bGPT\b/gi, 'G P T')
    .replace(/\n+/g, '。')
    .replace(/([。！？；，])。/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function echoChars(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

// Suppress the assistant's own speech if it leaks through speakerphone echo
// cancellation. Compare adjacent pairs as well as exact substrings.
export function probableEcho(input: string, spoken: string) {
  const a = echoChars(input),
    b = echoChars(spoken);
  if (!a || !b) return false;
  if (b.includes(a)) return true;
  if (a.length < 5) return false;
  const pairs = new Set<string>();
  for (let i = 1; i < b.length; i++) pairs.add(b.slice(i - 1, i + 1));
  let hits = 0;
  for (let i = 1; i < a.length; i++) if (pairs.has(a.slice(i - 1, i + 1))) hits++;
  return hits / (a.length - 1) > 0.72;
}

export class Speaker {
  private engine = window.speechSynthesis;
  private previous = '';
  private until = 0;
  private session = 0;
  private buffer = '';
  private busy = false;
  private parts: string[] = [];
  private timer?: number;
  private options: VoiceSettings = { voiceId: '', rate: 1.1, volume: 0.9 };
  private changed: (speaking: boolean) => void;
  private unavailable: () => void;
  private warned = false;
  constructor(onChange: (speaking: boolean) => void, onUnavailable: () => void) {
    this.changed = onChange;
    this.unavailable = onUnavailable;
    this.engine?.getVoices();
  }

  private voices() {
    return (this.engine?.getVoices() ?? []).filter((v) => v.localService);
  }
  choices(): VoiceChoice[] {
    return this.voices().map((v) => ({ id: v.voiceURI, name: v.name, lang: v.lang }));
  }
  configure(options: VoiceSettings) {
    this.options = options;
  }
  get speaking() {
    return this.busy || this.parts.length > 0;
  }

  echoReference() {
    return this.speaking || performance.now() < this.until ? this.previous : '';
  }

  isEcho(input: string) {
    return (this.speaking || performance.now() < this.until) && probableEcho(input, this.previous);
  }

  say(text: string) {
    this.stop();
    this.append(text.slice(0, 2400), true);
  }

  append(delta: string, end = false) {
    this.buffer += delta;
    while (this.buffer) {
      const punctuation = this.buffer.search(/[。！？!\n?；]/);
      const slice =
        punctuation >= 0
          ? punctuation + 1
          : end
            ? this.buffer.length
            : this.buffer.length > 68
              ? 56
              : 0;
      if (!slice) break;
      const cleaned = spokenText(this.buffer.slice(0, slice));
      if (cleaned) this.parts.push(cleaned);
      this.buffer = this.buffer.slice(slice);
    }
    this.play();
  }

  private play() {
    if (this.busy || !this.parts.length) return;
    const text = this.parts.shift()!;
    const list = this.voices();
    const selected = list.find((v) => v.voiceURI === this.options.voiceId);
    const language = /[\u3400-\u9fff]/.test(text) ? /^zh(-|_)/i : /^en(-|_)/i;
    const match =
      selected ??
      list.find((v) => language.test(v.lang) && /Huihui|Yaoyao|Xiaoxiao/i.test(v.name)) ??
      list.find((v) => language.test(v.lang));
    if (!match || !this.engine) {
      this.parts = [];
      if (!this.warned) {
        this.warned = true;
        this.unavailable();
      }
      this.changed(false);
      return;
    }
    this.busy = true;
    this.changed(true);
    const job = ++this.session;
    this.previous = (this.previous + text).slice(-280);
    const phrase = new SpeechSynthesisUtterance(text);
    phrase.voice = match;
    phrase.lang = match.lang;
    phrase.rate = Math.max(0.65, Math.min(1.8, this.options.rate));
    phrase.volume = Math.max(0, Math.min(1, this.options.volume));
    const next = () => {
      if (this.session !== job) return;
      this.session++;
      clearTimeout(this.timer);
      this.busy = false;
      this.until = performance.now() + 850;
      if (this.parts.length) this.play();
      else this.changed(false);
    };
    phrase.onend = next;
    phrase.onerror = next;
    this.timer = window.setTimeout(
      () => {
        if (job === this.session) {
          this.engine.cancel();
          next();
        }
      },
      Math.max(8000, text.length * 620),
    );
    this.engine.speak(phrase);
  }

  stop() {
    this.session++;
    this.buffer = '';
    this.parts = [];
    clearTimeout(this.timer);
    if (this.busy) {
      this.until = performance.now() + 900;
      this.busy = false;
      this.engine?.cancel();
      this.changed(false);
    }
  }
}
