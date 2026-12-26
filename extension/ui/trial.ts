import { VoiceInput } from '../voice/input.ts';
import { corrected } from '../shared/settings.ts';
import type { Settings } from '../shared/settings.ts';
import { seemsSecret } from '../browser/privacy.ts';
import { $, node } from './dom.ts';

export class MicTrial {
  private view = $<HTMLDialogElement>('tester');
  private engine: VoiceInput;
  private settings: () => Settings;
  private release?: () => void;
  private deadline?: number;
  private run = 0;
  private opening = false;
  private levels: number[] = [];
  private ticks: HTMLElement[] = [];
  private lastSpeech = 0;

  constructor(settings: () => Settings) {
    this.settings = settings;
    for (let i = 0; i < 44; i++) {
      const line = node('b');
      this.ticks.push(line);
      $('trialMeter').append(line);
    }
    this.engine = new VoiceInput({
      status: (stage) => {
        if (stage === 'off') {
          this.release?.();
          this.release = undefined;
          clearTimeout(this.deadline);
        }
        if (stage === 'listening') $('trialInfo').textContent = '正在聆听 · 说完一句就会关闭麦克风';
      },
      meter: (v) => {
        this.levels.push(Math.min(1, 0.07 + Math.sqrt(v) * 3.5));
        if (this.levels.length > this.ticks.length) this.levels.shift();
        this.ticks.forEach((t, i) => {
          const scale = this.levels[i + this.levels.length - this.ticks.length] ?? 0.07;
          t.style.transform = 'scaleY(' + scale + ')';
        });
      },
      event: (e) => {
        if (e.type === 'onset') this.lastSpeech = performance.now();
        if (e.type === 'partial' && !seemsSecret(e.text))
          $('trialText').textContent = corrected(e.text, this.settings());
        if (e.type === 'final') {
          const value = corrected(e.text, this.settings());
          const delay = Math.max(0, Math.round(performance.now() - e.speechEnd));
          this.finish(
            seemsSecret(value) ? '含敏感内容，已省略。' : value,
            '麦克风已关闭 · 检测到停顿后约 ' + delay + ' 毫秒完成转写',
          );
        }
        if (e.type === 'overflow') this.finish('请换个短句再试。', '麦克风已关闭');
      },
      error: (issue) => this.finish(issue.message, '请检查设备和麦克风权限。'),
    });
    $('trialClose').onclick = $('trialDone').onclick = () => this.close();
    $('trialRetry').onclick = () => this.start();
    this.view.oncancel = () => this.close();
    window.addEventListener('pagehide', () => this.close());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.view.open) this.close();
    });
  }

  start() {
    if (this.opening || this.engine.state !== 'off') return;
    const attempt = ++this.run;
    this.lastSpeech = 0;
    this.opening = true;
    if (!this.view.open) this.view.showModal();
    this.levels = [];
    this.ticks.forEach((t) => (t.style.transform = 'scaleY(.07)'));
    $('trialText').textContent = '现在就可以说话';
    $('trialInfo').textContent = '正在准备听写…';
    $('trialRetry').hidden = true;
    $('trialDone').textContent = '结束试音';
    void navigator.locks
      .request('tablilt-audio-input', { ifAvailable: true }, async (lock) => {
        if (attempt !== this.run) return;
        this.opening = false;
        if (!lock) {
          this.finish('侧栏正在通话。', '请先挂断，再来试音。');
          return;
        }
        const closed = new Promise<void>((done) => (this.release = done));
        const prefs = this.settings();
        this.deadline = window.setTimeout(() => {
          this.finish(
            this.lastSpeech ? '这一次没听清。' : '没有检测到说话。',
            '麦克风已关闭，请确认输入设备或靠近麦克风再试。',
          );
        }, 18000);
        await this.engine.start('clip', { pace: prefs.pace, strict: prefs.strict }, prefs.micId);
        await closed;
      })
      .catch(() => this.finish('试音组件无法启动。', '可以关闭这个窗口再试。'));
  }

  private finish(message: string, hint: string) {
    this.engine.stop();
    clearTimeout(this.deadline);
    this.opening = false;
    $('trialText').textContent = message;
    $('trialInfo').textContent = hint;
    $('trialRetry').hidden = false;
    $('trialDone').textContent = '完成';
  }

  private close() {
    this.run++;
    this.opening = false;
    this.engine.stop();
    clearTimeout(this.deadline);
    this.view.close();
    $('trialText').textContent = '';
    $('trialInfo').textContent = '';
    this.levels = [];
  }
}
