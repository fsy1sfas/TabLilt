import { SpeechPipe } from './channel.ts';
import { Fault } from '../shared/errors.ts';
import { rms } from './endpoint.ts';
import type { VoiceOptions, SpeechEvent } from './endpoint.ts';
import type { VoiceIn } from './worker.ts';

export type MicState = 'off' | 'starting' | 'listening' | 'muted' | 'finishing';
export type InputMode = 'call' | 'clip';
export interface InputHooks {
  status: (state: MicState, mode: InputMode) => void;
  meter: (level: number) => void;
  event: (event: SpeechEvent, mode: InputMode) => void;
  error: (fault: Fault) => void;
}
interface ReadyMessage {
  session: number;
  type: 'ready' | 'failure' | 'done';
}
type Incoming = (SpeechEvent & { session: number }) | ReadyMessage;

export function micProblem(e: unknown) {
  if (e instanceof Fault) return e;
  const name = e instanceof Error ? e.name : '';
  if (['NotAllowedError', 'SecurityError'].includes(name))
    return new Fault('mic_permission', '尚未获得麦克风权限。请在启用语音页面允许使用麦克风。');
  if (['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].includes(name))
    return new Fault('mic_missing', '找不到可用麦克风，请检查输入设备。');
  if (name === 'NotReadableError')
    return new Fault('mic_busy', '麦克风可能被占用，请关闭独占麦克风的应用。');
  return new Fault('mic', '无法启动语音。请检查输入设备和浏览器权限。');
}

export async function microphone(device?: string) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      autoGainControl: true,
      noiseSuppression: true,
      echoCancellation: true,
      ...(device ? { deviceId: { exact: device } } : {}),
    },
    video: false,
  });
}

export async function micGranted() {
  try {
    const state = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    return state.state === 'granted';
  } catch {
    return false;
  }
}

export class VoiceInput {
  private hooks: InputHooks;
  private worker?: SpeechPipe;
  private ready = false;
  private standby = false;
  private engineTimer?: number;
  private idleTimer?: number;
  private finishTimer?: number;
  private stream?: MediaStream;
  private context?: AudioContext;
  private capture?: AudioWorkletNode;
  private serial = 0;
  private mode: InputMode = 'call';
  private phase: MicState = 'off';
  private options: VoiceOptions = { pace: 'quick', strict: false };
  private queued = 0;
  private lastMeter = 0;
  private ending = false;

  constructor(hooks: InputHooks) {
    this.hooks = hooks;
  }
  get state() {
    return this.phase;
  }
  get inputMode() {
    return this.mode;
  }
  get isReady() {
    return this.ready;
  }

  private set(phase: MicState) {
    this.phase = phase;
    this.hooks.status(phase, this.mode);
  }
  private send(message: VoiceIn) {
    this.worker?.postMessage(message);
  }

  warm() {
    clearTimeout(this.idleTimer);
    if (this.worker) {
      // Repeated hover can refresh an idle engine, never pin it indefinitely.
      if (this.phase === 'off') this.cooldown();
      return;
    }
    try {
      this.worker = new SpeechPipe();
      this.worker.addEventListener('message', this.receive as EventListener);
      this.worker.addEventListener('error', this.failure);
      this.engineTimer = window.setTimeout(this.failure, 30000);
      this.send({ kind: 'load' });
    } catch {
      this.failure();
    }
  }

  private receive = ({ data }: MessageEvent<Incoming>) => {
    if (data.type === 'failure') {
      this.failure();
      return;
    }
    if (data.type === 'ready') {
      clearTimeout(this.engineTimer);
      this.ready = true;
      this.queued = 0;
      if (this.phase === 'starting' && this.capture) this.set('listening');
      if (this.phase === 'off') this.cooldown();
      return;
    }
    if (data.session !== this.serial || this.phase === 'off' || this.phase === 'muted') return;
    if (data.type === 'done') {
      this.stop();
      return;
    }
    if ('at' in data) this.hooks.event(data, this.mode);
  };

  private failure = () => {
    const wasActive = this.phase !== 'off';
    this.destroy();
    if (wasActive)
      this.hooks.error(
        new Fault('voice_files', '听写组件未能启动。请完整解压扩展，保留 speech 目录和语音文件。'),
      );
  };

  keepReady(enabled: boolean) {
    if (this.standby === enabled) return;
    this.standby = enabled;
    if (this.phase !== 'off') return;
    if (enabled) {
      clearTimeout(this.idleTimer);
      if (!this.worker)
        void micGranted().then((granted) => {
          if (granted && this.standby && !this.worker && this.phase === 'off' && !document.hidden)
            this.warm();
        });
    } else if (this.worker) this.cooldown();
  }

  private cooldown() {
    clearTimeout(this.idleTimer);
    if (this.standby) return;
    this.idleTimer = window.setTimeout(() => {
      if (this.phase === 'off') this.destroy();
    }, 10000);
  }

  async start(mode: InputMode, options: VoiceOptions, device?: string) {
    if (this.phase !== 'off') this.stop();
    const id = ++this.serial;
    this.mode = mode;
    this.options = options;
    this.queued = 0;
    this.ending = false;
    this.set('starting');
    this.warm();
    if (!this.worker) return;
    try {
      const context = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
      this.context = context;
      const setup = Promise.all([
        context.audioWorklet.addModule(chrome.runtime.getURL('capture.js')),
        context.resume(),
      ]);
      // Start mic permission and Web Audio inside the original activation. If
      // the user hangs up during permission or loading, stop every late track.
      const stream = await microphone(device).catch(async (e) => {
        await setup.catch(() => {});
        throw e;
      });
      if (this.serial !== id) {
        stream.getTracks().forEach((t) => t.stop());
        await setup.catch(() => {});
        return;
      }
      this.stream = stream;
      await setup;
      if (this.serial !== id) return;
      const capture = new AudioWorkletNode(context, 'tablilt-input', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      this.capture = capture;
      this.send({ kind: 'start', session: id, options });
      capture.port.onmessage = ({ data }: MessageEvent<Float32Array | 'ended'>) => {
        if (capture !== this.capture || this.phase === 'muted' || this.phase === 'off') return;
        if (data === 'ended') {
          this.finishCapture();
          return;
        }
        const at = performance.now();
        if (at - this.lastMeter >= 45) {
          this.lastMeter = at;
          this.hooks.meter(rms(data));
        }
        if (!this.ready && ++this.queued > 750) {
          this.stop();
          this.hooks.error(new Fault('mic_timeout', '听写启动太慢，已丢弃此次录音。请再试一次。'));
          return;
        }
        this.send({ kind: 'packet', session: this.serial, pcm: data, at });
      };
      capture.onprocessorerror = this.failure;
      const source = context.createMediaStreamSource(stream);
      source.connect(capture).connect(context.destination);
      stream.getTracks().forEach(
        (t) =>
          (t.onended = () => {
            if (stream === this.stream) {
              this.stop();
              this.hooks.error(new Fault('mic_ended', '麦克风已断开。'));
            }
          }),
      );
      if (this.ready) this.set('listening');
      else this.set('starting');
    } catch (e) {
      if (id === this.serial) {
        this.stop();
        this.hooks.error(micProblem(e));
      }
    }
  }

  mute(muted: boolean) {
    if (
      !this.stream ||
      this.mode !== 'call' ||
      (this.phase !== 'listening' && this.phase !== 'muted')
    )
      return;
    if (muted === (this.phase === 'muted')) return;
    for (const track of this.stream.getAudioTracks()) track.enabled = !muted;
    if (muted) {
      this.send({ kind: 'discard', session: this.serial++ });
      this.set('muted');
      this.hooks.meter(0);
    } else {
      this.send({ kind: 'start', session: ++this.serial, options: this.options });
      this.set('listening');
    }
  }

  finish() {
    if (this.phase === 'off' || this.phase === 'finishing') return;
    if (!this.capture) {
      this.stop();
      return;
    }
    this.set('finishing');
    this.capture.port.postMessage('stop');
    this.finishTimer = window.setTimeout(() => this.finishCapture(), 180);
  }

  private finishCapture() {
    if (this.ending || this.phase !== 'finishing') return;
    this.ending = true;
    clearTimeout(this.finishTimer);
    this.releaseMic();
    this.send({ kind: 'finish', session: this.serial, at: performance.now() });
    this.finishTimer = window.setTimeout(() => {
      if (this.phase === 'finishing') this.failure();
    }, 15000);
  }

  private releaseMic() {
    const stream = this.stream;
    this.stream = undefined;
    stream?.getTracks().forEach((track) => track.stop());
    this.capture?.disconnect();
    this.capture?.port.close();
    this.capture = undefined;
    void this.context?.close().catch(() => {});
    this.context = undefined;
    this.hooks.meter(0);
  }

  stop() {
    clearTimeout(this.finishTimer);
    this.send({ kind: 'discard', session: this.serial++ });
    this.ending = false;
    this.releaseMic();
    if (this.phase !== 'off') this.set('off');
    if (this.worker) this.cooldown();
  }

  destroy() {
    this.stop();
    clearTimeout(this.engineTimer);
    clearTimeout(this.idleTimer);
    this.worker?.removeEventListener('message', this.receive as EventListener);
    this.worker?.removeEventListener('error', this.failure);
    this.worker?.terminate();
    this.worker = undefined;
    this.ready = false;
  }
}
