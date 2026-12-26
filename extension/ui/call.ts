import { meaningfulSpeech, duringPlayback, afterWake } from '../voice/address.ts';
import { VoiceInput } from '../voice/input.ts';
import type { MicState, InputMode } from '../voice/input.ts';
import type { SpeechEvent } from '../voice/endpoint.ts';
import { probableEcho } from '../voice/speaker.ts';
import type { Speaker } from '../voice/speaker.ts';
import { corrected } from '../shared/settings.ts';
import type { Settings } from '../shared/settings.ts';
import { cleanSpeech } from '../intent/route.ts';
import { seemsSecret } from '../browser/privacy.ts';
import type { Fault } from '../shared/errors.ts';
import { $, node, icon, duration, setLabel, toast } from './dom.ts';
import type { Orbit } from './orbit.ts';

interface CallHooks {
  settings: () => Settings;
  speaker: Speaker;
  orbit: Orbit;
  error: (fault: Fault) => void;
  interrupt: (onsetAt?: number) => void;
  submit: (text: string, source: InputMode, speechEnd: number) => void;
  inject: (text: string) => void;
  call: (enabled: boolean) => void;
  busy: () => boolean;
  waiting: () => boolean;
  visible: () => boolean;
  audible: () => boolean;
}

export class CallUI {
  private audio: VoiceInput;
  private hooks: CallHooks;
  private startTime = 0;
  private statusTimer?: number;
  private clipTimer?: number;
  private focusTimer?: number;
  private utterance = '';
  private echo = '';
  private activeSpeech = false;
  private typing = false;
  private press = 0;
  private openedPress = false;
  private commitAfterRelease = false;
  private locked?: () => void;
  private acquiring = false;
  private clipParts: string[] = [];
  private latestEnd = 0;
  private levels: number[] = [];
  private ticks: HTMLElement[] = [];
  private heardWake = false;
  private ignoreUntilEnd = false;
  private waitingForClip = false;
  private preventUntil = 0;
  private checkPlayback = false;
  private lastQuiet = false;
  private resumeAfterApproval = false;

  constructor(hooks: CallHooks, windowId: number) {
    this.hooks = hooks;
    this.audio = new VoiceInput({
      status: (phase, mode) => this.status(phase, mode),
      meter: (v) => this.meter(v),
      event: (e, mode) => this.event(e, mode),
      error: hooks.error,
    });
    for (let i = 0; i < 34; i++) {
      const tick = node('b');
      $('wave').append(tick);
      this.ticks.push(tick);
    }
    $('halo').onclick = $('call').onclick = () => void this.toggleCall();
    $('end').onclick = () => this.end();
    $('mute').onclick = () => this.mute();
    $('type').onclick = () => {
      this.typing = !this.typing;
      this.draw();
      if (this.typing) $('prompt').focus();
    };
    $('cancelClip').onclick = () => this.end();
    $('sendClip').onclick = () => this.sendClip();
    const clip = $('clip');
    clip.oncontextmenu = (e) => e.preventDefault();
    clip.onpointerdown = (e) => {
      if (e.button !== 0 || this.on) return;
      e.preventDefault();
      clip.setPointerCapture(e.pointerId);
      this.press = performance.now();
      this.openedPress = true;
      void this.begin('clip');
    };
    clip.onpointerup = (e) => {
      e.preventDefault();
      this.releasePress();
    };
    clip.onpointercancel = () => {
      if (this.openedPress) this.end();
    };
    clip.onkeydown = (e) => {
      if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        void this.toggleClip();
      }
    };
    clip.onclick = (e) => {
      if (e.detail === 0 && !this.on) void this.toggleClip();
    };
    // Hidden buttons can lose pointer capture when the voice footer is shown.
    window.addEventListener('pointerup', () => this.releasePress(), true);
    for (const target of ['halo', 'clip', 'call']) {
      $(target).addEventListener(
        'pointerenter',
        () => {
          if (!this.on) this.audio.warm();
        },
        { passive: true },
      );
    }
    chrome.windows.onFocusChanged.addListener((id) => {
      clearTimeout(this.focusTimer);
      if (id === windowId || !this.on) return;
      this.focusTimer = window.setTimeout(async () => {
        if (!this.on) return;
        const current = await chrome.windows.get(windowId).catch(() => null);
        if (current?.focused) return;
        if (this.clipMode) this.end();
        else if (this.audio.state === 'listening') {
          this.mute();
          toast('窗口失去焦点，已暂停聆听。');
        }
      }, 1400);
    });
    window.addEventListener('pagehide', () => this.destroy());
  }

  keepReady(enabled: boolean) {
    this.audio.keepReady(enabled);
  }

  get on() {
    return this.audio.state !== 'off';
  }
  get clipMode() {
    return this.audio.inputMode === 'clip' && this.on;
  }
  get muted() {
    return this.audio.state === 'muted';
  }

  toggleCall() {
    if (this.on) {
      this.end();
      return;
    }
    return this.begin('call');
  }
  toggleClip() {
    if (this.clipMode) {
      this.sendClip();
      return;
    }
    if (this.on) {
      toast('正在通话，可以直接说。');
      return;
    }
    return this.begin('clip');
  }
  private releasePress() {
    if (!this.openedPress) return;
    const held = performance.now() - this.press;
    this.openedPress = false;
    if (held >= 420 || this.waitingForClip) {
      if (this.clipMode) this.sendClip();
      else this.commitAfterRelease = true;
    }
  }

  private async begin(mode: InputMode) {
    if (this.on || this.acquiring) return;
    if (this.hooks.waiting()) {
      toast('请先确认或取消待办的操作。');
      return;
    }
    this.hooks.interrupt();
    this.commitAfterRelease = false;
    this.waitingForClip = false;
    this.acquiring = true;
    try {
      await navigator.locks.request('tablilt-audio-input', { ifAvailable: true }, async (lock) => {
        if (!this.acquiring) return;
        this.acquiring = false;
        if (!lock) {
          toast('另一个声页窗口正在使用麦克风。');
          return;
        }
        const released = new Promise<void>((done) => (this.locked = done));
        const prefs = this.hooks.settings();
        this.clipParts = [];
        this.activeSpeech = false;
        this.utterance = this.echo = '';
        this.latestEnd = 0;
        this.typing = false;
        this.ignoreUntilEnd = false;
        this.heardWake = false;
        this.startTime = performance.now();
        this.hooks.call(mode === 'call');
        await this.audio.start(mode, { pace: prefs.pace, strict: prefs.strict }, prefs.micId);
        if (this.commitAfterRelease && this.clipMode) this.sendClip();
        await released;
      });
    } finally {
      this.acquiring = false;
    }
  }

  private event(event: SpeechEvent, mode: InputMode) {
    if (event.type === 'onset') {
      this.activeSpeech = true;
      this.echo = this.hooks.speaker.echoReference();
      this.utterance = '';
      this.ignoreUntilEnd =
        this.hooks.waiting() || !this.hooks.visible() || performance.now() < this.preventUntil;
      this.heardWake = !this.hooks.settings().wake || mode === 'clip';
      this.checkPlayback =
        mode === 'call' &&
        this.heardWake &&
        this.hooks.audible() &&
        this.hooks.settings().mediaGuard;
      if (this.heardWake && !this.ignoreUntilEnd && !this.checkPlayback)
        this.hooks.interrupt(event.at);
      this.draw();
      return;
    }
    if (event.type === 'overflow') {
      this.activeSpeech = false;
      this.utterance = '';
      const settings = this.hooks.settings();
      const words = mode === 'call' ? afterWake(event.text, settings.wake) : event.text;
      const draft = [...this.clipParts, words].filter(Boolean).join('，');
      if (
        draft &&
        words !== undefined &&
        !this.ignoreUntilEnd &&
        !seemsSecret(draft) &&
        !this.checkPlayback
      ) {
        this.end();
        this.hooks.inject(draft);
        toast('连续说话较长，已把转写放到输入框。确认后再发送。');
      } else {
        toast('连续声音超过 30 秒，已暂停识别，安静片刻后继续。');
        if (mode === 'clip') this.end();
      }
      this.draw();
      return;
    }
    if (event.type === 'empty') {
      this.activeSpeech = false;
      this.utterance = '';
      this.draw();
      return;
    }
    const final = event.type === 'final';
    if (final) this.activeSpeech = false;
    if (this.ignoreUntilEnd || this.hooks.waiting() || !this.hooks.visible()) {
      this.utterance = '';
      this.draw();
      return;
    }
    const prefs = this.hooks.settings();
    let words = corrected(event.text, prefs);
    if (prefs.wake && mode === 'call') {
      const remainder = afterWake(words, prefs.wake);
      if (remainder === undefined) {
        this.utterance = '';
        this.draw();
        return;
      }
      if (!this.heardWake) this.hooks.interrupt(event.at);
      this.heardWake = true;
      words = remainder;
    }
    if (!words || seemsSecret(words)) {
      this.utterance = '';
      if (words && final) toast('检测到疑似敏感信息，未发送。');
      this.draw();
      return;
    }
    words = cleanSpeech(words);
    if (!final) {
      this.utterance = words;
      this.draw();
      return;
    }
    this.utterance = '';
    if (probableEcho(words, this.echo) || this.hooks.speaker.isEcho(words)) {
      this.draw();
      return;
    }
    if (!meaningfulSpeech(words) || (this.checkPlayback && !duringPlayback(words, prefs))) {
      this.draw();
      return;
    }
    if (event.confidence < 0.36 && !/^(?:停|等一下|停止|暂停|别动|取消)/.test(words)) {
      if (mode === 'clip') this.end();
      this.hooks.inject(words);
      toast('这句没听清，确认文字后再发送。');
      return;
    }
    if (mode === 'clip') {
      this.clipParts.push(words);
      this.latestEnd = event.speechEnd;
      if (this.openedPress) this.waitingForClip = true;
      else if (this.audio.state !== 'finishing') this.sendClip();
    } else this.hooks.submit(words, 'call', event.speechEnd);
    this.draw();
  }

  private status(phase: MicState, mode: InputMode) {
    if (phase === 'off') {
      const post = mode === 'clip' && this.waitingForClip && this.clipParts.length > 0;
      const words = this.clipParts.join('，');
      const speechEnd = this.latestEnd;
      this.clipParts = [];
      this.utterance = '';
      this.openedPress = false;
      this.waitingForClip = false;
      this.hooks.call(false);
      if (this.locked) {
        this.locked();
        this.locked = undefined;
      }
      clearTimeout(this.clipTimer);
      clearInterval(this.statusTimer);
      this.statusTimer = undefined;
      if (post) {
        if (this.hooks.settings().oneShot === 'review') this.hooks.inject(words);
        else this.hooks.submit(words, 'clip', speechEnd);
      }
    } else if (phase === 'starting' && !this.statusTimer) {
      this.statusTimer = window.setInterval(() => this.timer(), 250);
      if (mode === 'clip')
        this.clipTimer = window.setTimeout(() => {
          if (this.clipMode) {
            if (this.activeSpeech || this.clipParts.length) this.sendClip();
            else {
              this.end();
              toast('没有听到说话，录制已结束。');
            }
          }
        }, 30000);
    }
    this.timer();
    this.draw();
  }

  private timer() {
    const clock = duration((performance.now() - this.startTime) / 1000);
    if ($('duration').textContent !== clock) $('duration').textContent = clock;
  }
  private meter(level: number) {
    const quiet = level < 0.0002;
    if (
      quiet &&
      this.lastQuiet &&
      this.levels.length === this.ticks.length &&
      this.levels.every((n) => n <= 0.2)
    )
      return;
    this.lastQuiet = quiet;
    this.hooks.orbit.volume(quiet ? 0 : level);
    this.levels.push(Math.min(1, 0.19 + Math.sqrt(level) * 3.1));
    if (this.levels.length > this.ticks.length) this.levels.shift();
    this.ticks.forEach(
      (b, i) =>
        (b.style.transform =
          'scaleY(' + (this.levels[i + this.levels.length - this.ticks.length] ?? 0.18) + ')'),
    );
  }

  draw() {
    const { on, clipMode, muted } = this;
    const { speaker, orbit } = this.hooks;
    const busy = this.hooks.busy(),
      speaking = speaker.speaking;
    const waiting = this.hooks.waiting();
    const start = this.audio.state === 'starting';
    const pending = this.audio.state === 'finishing';
    const wake = this.hooks.settings().wake;
    document.body.dataset.mic = !on ? 'off' : muted ? 'muted' : clipMode ? 'clip' : 'call';
    $('voiceBox').hidden = !on;
    $('callButtons').hidden = clipMode || !on;
    $('clipButtons').hidden = !clipMode;
    $('composerArea').hidden = waiting || (on && !this.typing);
    $('quick').hidden = on;
    $('clip').hidden = on;
    $('call').hidden = on || !!$<HTMLTextAreaElement>('prompt').value.trim();
    $('greet').textContent = on
      ? muted
        ? '聆听已暂停'
        : clipMode
          ? '说一条语音'
          : start
            ? '现在可以说话'
            : '我在听'
      : '想做点什么？';
    $('hint').textContent = on
      ? muted
        ? '点话筒继续'
        : clipMode
          ? '说完停顿，或轻点发送'
          : wake
            ? '先说“' + wake + '”，再说需要做什么'
            : start
              ? '正在准备听写，会保留你刚说的话'
              : '随时插话就能打断我'
      : '说一句，或者和我通话';
    $('voiceState').textContent = muted
      ? '已静音'
      : pending
        ? '处理语音'
        : start
          ? '启动中'
          : waiting
            ? '等待确认'
            : this.activeSpeech
              ? '正在听'
              : speaking
                ? '正在说'
                : busy
                  ? '正在处理'
                  : clipMode
                    ? '录制语音'
                    : wake
                      ? '等你说“' + wake + '”'
                      : '通话中';
    const display = [...this.clipParts, this.utterance].filter(Boolean).join('，');
    const label = $('dictation');
    label.textContent = display;
    label.scrollTop = label.scrollHeight;
    $('mute').replaceChildren(icon(muted ? 'MicOff' : 'Mic', 20));
    $('mute').classList.toggle('selected', muted);
    setLabel($('mute'), muted ? '恢复聆听' : '麦克风静音');
    $('type').classList.toggle('selected', this.typing);
    $('type').setAttribute('aria-pressed', String(this.typing));
    setLabel($('halo'), on ? '结束语音' : '开始语音通话');
    orbit.update(
      muted
        ? 'muted'
        : speaking
          ? 'speak'
          : busy
            ? 'work'
            : clipMode
              ? 'record'
              : on
                ? 'listen'
                : 'rest',
    );
  }

  private sendClip() {
    if (!this.clipMode) return;
    this.openedPress = false;
    this.waitingForClip = true;
    this.audio.finish();
  }
  mute() {
    if (this.clipMode) return;
    this.audio.mute(!this.muted);
    this.utterance = '';
    this.activeSpeech = false;
    this.draw();
  }
  decision(open: boolean) {
    if (open) {
      this.resumeAfterApproval = this.audio.state === 'listening' && !this.clipMode;
      if (this.resumeAfterApproval) this.mute();
    } else if (this.resumeAfterApproval) {
      this.resumeAfterApproval = false;
      if (this.muted) this.mute();
    }
    this.draw();
  }

  dropUtterance() {
    this.ignoreUntilEnd = true;
    this.utterance = '';
    this.preventUntil = performance.now() + 300;
    this.draw();
  }

  end(interrupt = true) {
    this.acquiring = false;
    this.openedPress = false;
    this.commitAfterRelease = false;
    this.waitingForClip = false;
    this.resumeAfterApproval = false;
    this.activeSpeech = false;
    this.audio.stop();
    if (interrupt) this.hooks.interrupt();
    this.draw();
  }
  destroy() {
    this.end();
    this.audio.destroy();
    clearTimeout(this.focusTimer);
  }
}
