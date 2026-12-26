export type OrbitMode = 'rest' | 'listen' | 'speak' | 'work' | 'muted' | 'record';

/** A small, locally rendered voice meter. No audio is read from this canvas. */
export class Orbit {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private mode: OrbitMode = 'rest';
  private input = 0;
  private meter = 0;
  private last = 0;
  private id?: number;
  private visible = false;
  private observer: IntersectionObserver;
  private motion = matchMedia('(prefers-reduced-motion: reduce)');

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    const size = Math.round(176 * Math.min(devicePixelRatio || 1, 2));
    canvas.width = canvas.height = size;
    this.observer = new IntersectionObserver((entries) => {
      this.visible = entries.some((e) => e.isIntersecting);
      this.refresh();
    });
    this.observer.observe(canvas);
    this.motion.addEventListener('change', () => this.refresh());
    new MutationObserver(() => this.refresh()).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    document.addEventListener('visibilitychange', () => this.refresh());
    this.render(0);
  }

  update(mode: OrbitMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.refresh();
  }
  volume(value: number) {
    this.input = Math.min(1, Math.max(0, Math.sqrt(value) * 3.2));
    if (this.motion.matches && this.visible && performance.now() - this.last > 120)
      this.render(performance.now());
  }
  private refresh() {
    if (this.id !== undefined) cancelAnimationFrame(this.id);
    if (!this.visible || document.visibilityState === 'hidden') return;
    this.render(performance.now());
    if (!this.motion.matches) this.id = requestAnimationFrame(this.frame);
  }
  private frame = (now: number) => {
    const quiet =
      ['rest', 'muted'].includes(this.mode) ||
      (this.mode === 'listen' && this.input < 0.08 && this.meter < 0.1);
    const duration = quiet ? 83 : 33;
    if (now - this.last >= duration) this.render(now);
    this.id = requestAnimationFrame(this.frame);
  };
  private render(now: number) {
    this.last = now;
    const ctx = this.ctx;
    const s = this.canvas.width;
    const mode = this.mode;
    const dark = document.documentElement.dataset.theme === 'dark';
    const t = this.motion.matches ? 0 : now * 0.001;
    const sound =
      mode === 'speak'
        ? 0.55 + 0.27 * Math.sin(t * 12) * Math.cos(t * 5)
        : mode === 'work'
          ? 0.22
          : mode === 'listen' || mode === 'record'
            ? this.input
            : 0;
    this.meter += (sound - this.meter) * (sound > this.meter ? 0.62 : 0.23);
    const level = this.meter;
    const paused = mode === 'muted';
    const size = 52 + 2.6 * Math.sin(t * 1.85) + 7.8 * level;
    const speed = mode === 'work' ? 1.65 : 0.54;
    const phase = t * speed;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, s, s);
    ctx.setTransform(s / 176, 0, 0, s / 176, s / 2, s / 2);
    const glow = ctx.createRadialGradient(0, 4, 14, 0, 0, 85);
    glow.addColorStop(0, dark ? 'rgba(42,197,143,.30)' : 'rgba(71,199,141,.27)');
    glow.addColorStop(1, 'rgba(57,190,141,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(-88, -88, 176, 176);

    // A folded, slightly off-axis ring formed by two interleaved ribbons.
    // Draw translucent contours back to front to keep the surface legible at
    // toolbar size. Vary their depth and tension with live microphone RMS.
    ctx.lineWidth = 1.05;
    for (let layer = 0; layer < 42; layer++) {
      const u = layer / 41;
      const rad = size * (1 - 0.37 * u);
      const line = ctx.createLinearGradient(-54, -43, 46, 50);
      const alpha = 0.26 + 0.45 * Math.sin(Math.PI * (0.1 + 0.79 * u));
      if (paused) {
        line.addColorStop(0, '#8aa59980');
        line.addColorStop(1, '#66837796');
      } else {
        line.addColorStop(0, 'rgba(65,205,164,' + alpha + ')');
        line.addColorStop(0.32, 'rgba(8,138,115,' + alpha + ')');
        line.addColorStop(
          0.57,
          dark ? 'rgba(72,213,181,' + alpha + ')' : 'rgba(2,97,89,' + alpha + ')',
        );
        line.addColorStop(0.82, 'rgba(27,174,132,' + alpha + ')');
        line.addColorStop(1, 'rgba(163,218,64,' + alpha + ')');
      }
      ctx.strokeStyle = line;
      ctx.beginPath();
      for (let j = 0; j <= 108; j++) {
        const a = (j / 108) * 2 * Math.PI;
        const twist = Math.sin(2 * a + phase + u * 4.5);
        const fold = Math.cos(3 * a - 1.4 * phase - u * 3.8);
        const pulse = Math.sin(5 * a + u * 2.7 - 2.5 * phase);
        const r = rad + 5.4 * twist + 3.35 * fold + (1.5 + level * 4.6) * pulse;
        const x = r * Math.cos(a) + 3.4 * Math.cos(phase * 1.2 + 2 * u);
        const y = r * Math.sin(a) + 3.8 * Math.sin(2 * a - 2 * phase + 3 * u);
        if (j === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }

    ctx.lineCap = 'round';
    ctx.strokeStyle = paused ? '#80938d' : dark ? '#b1f5d6' : '#0f6551';
    ctx.lineWidth = 3.4;
    for (let j = -2; j <= 2; j++) {
      const k = 2 - Math.abs(j);
      const h = paused
        ? 1
        : 2.4 + k * 4 + 2 * Math.sin(phase * 4 + j * 1.2) + level * (4 + 5 * Math.sin(j + t * 12));
      ctx.beginPath();
      ctx.moveTo(j * 6.4, -h);
      ctx.lineTo(j * 6.4, h);
      ctx.stroke();
    }
  }
}
