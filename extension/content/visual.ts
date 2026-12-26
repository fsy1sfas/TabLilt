import type { Box } from './protocol.ts';

export function inView(rect: DOMRect) {
  return (
    rect.width >= 2 &&
    rect.height >= 2 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.x < innerWidth &&
    rect.y < innerHeight
  );
}

export function shown(el: Element, rect = el.getBoundingClientRect()) {
  if (
    !rect.width ||
    !rect.height ||
    !el.isConnected ||
    el.closest('[hidden],[inert],[aria-hidden=true]')
  )
    return false;
  if (
    'checkVisibility' in el &&
    !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  )
    return false;
  const css = getComputedStyle(el);
  return css.display !== 'none' && css.visibility === 'visible' && Number(css.opacity) > 0.04;
}

export function uncovered(el: Element, rect = el.getBoundingClientRect()) {
  const x0 = Math.max(0, rect.left),
    x1 = Math.min(innerWidth, rect.right);
  const y0 = Math.max(0, rect.top),
    y1 = Math.min(innerHeight, rect.bottom);
  if (x0 >= x1 || y0 >= y1) return false;
  const host = el.getRootNode();
  const root = host instanceof ShadowRoot ? host : document;
  for (const [ax, ay] of [
    [0.5, 0.5],
    [0.15, 0.4],
    [0.85, 0.6],
  ]) {
    const x = x0 + (x1 - x0) * ax,
      y = y0 + (y1 - y0) * ay;
    const hit = root.elementFromPoint(x, y);
    if (!hit || !(el === hit || el.contains(hit))) continue;
    if (root instanceof ShadowRoot) {
      let top: Element = root.host;
      while (top.getRootNode() instanceof ShadowRoot) top = (top.getRootNode() as ShadowRoot).host;
      if (document.elementFromPoint(x, y) !== top) continue;
    }
    return true;
  }
  return false;
}

export function box(rect: DOMRect): Box {
  const x = Math.max(0, Math.floor(rect.left - 3));
  const y = Math.max(0, Math.floor(rect.top - 3));
  return {
    x,
    y,
    width: Math.min(innerWidth, Math.ceil(rect.right + 3)) - x,
    height: Math.min(innerHeight, Math.ceil(rect.bottom + 3)) - y,
  };
}

const cssText = `
:host{all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;display:block!important;contain:strict!important;overflow:hidden!important}
*{box-sizing:border-box;pointer-events:none;user-select:none}b{position:absolute;display:flex;align-items:center;justify-content:center;height:21px;min-width:22px;border-radius:7px;padding:0 5px;border:1.5px solid white;background:#11564b;color:#fff;font:700 12px/1 system-ui,sans-serif;box-shadow:0 1px 6px #0d322d4a}
.ring{position:absolute;border:2.5px solid #0ba082;border-radius:9px;background:#00ac821a;box-shadow:0 0 0 3px #ffffffbd,0 4px 20px #00372b40;animation:ping .25s ease-out}
.dot{position:absolute;bottom:-8px;right:-8px;border:2px solid #fff;background:#0d6f5e;border-radius:50%;width:15px;height:15px;box-shadow:0 2px 6px #10362f38}
@keyframes ping{from{opacity:.3;transform:scale(1.07)}to{opacity:1;transform:none}}@media(prefers-reduced-motion:reduce){.ring{animation:none}}
`;

export class Visual {
  private layer?: HTMLElement;
  private closeTimer?: number;
  private redraw?: () => void;
  private raf?: number;

  private setup(paint: (root: ShadowRoot) => void, time: number) {
    this.clear();
    const host = document.createElement('div');
    host.setAttribute('data-tablilt-ui', '');
    host.setAttribute('aria-hidden', 'true');
    host.inert = true;
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    root.adoptedStyleSheets = [sheet];
    document.documentElement.append(host);
    this.layer = host;
    const render = () => {
      root.replaceChildren();
      paint(root);
    };
    render();
    this.redraw = () => {
      if (this.raf !== undefined) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = undefined;
        render();
      });
    };
    addEventListener('resize', this.redraw, { passive: true });
    addEventListener('scroll', this.redraw, { passive: true, capture: true });
    this.closeTimer = window.setTimeout(() => this.clear(), time);
  }

  point(target: Element | Range, duration = 1550) {
    this.setup((root) => {
      const rect = target.getBoundingClientRect();
      if (!inView(rect)) return;
      const b = box(rect);
      const ring = document.createElement('div');
      ring.className = 'ring';
      Object.assign(ring.style, {
        left: b.x + 'px',
        top: b.y + 'px',
        width: b.width + 'px',
        height: b.height + 'px',
      });
      const dot = document.createElement('i');
      dot.className = 'dot';
      ring.append(dot);
      root.append(ring);
    }, duration);
  }

  marks(entries: { element: Element; id: number }[]) {
    this.setup((root) => {
      const used: Array<[number, number]> = [];
      for (const { element, id } of entries) {
        const r = element.getBoundingClientRect();
        if (!inView(r) || !shown(element, r)) continue;
        let x = Math.max(2, Math.min(innerWidth - 30, Math.round(r.left) - 7));
        let y = Math.max(2, Math.min(innerHeight - 24, Math.round(r.top) - 7));
        for (
          let tryIndex = 0;
          tryIndex < 6 && used.some(([a, b]) => Math.abs(a - x) < 28 && Math.abs(b - y) < 21);
          tryIndex++
        ) {
          if (x + 54 < innerWidth) x += 29;
          else y += 22;
        }
        used.push([x, y]);
        const badge = document.createElement('b');
        badge.textContent = String(id);
        badge.style.left = x + 'px';
        badge.style.top = y + 'px';
        root.append(badge);
      }
    }, 60000);
  }

  clear() {
    this.layer?.remove();
    this.layer = undefined;
    clearTimeout(this.closeTimer);
    if (this.raf !== undefined) cancelAnimationFrame(this.raf);
    this.raf = undefined;
    if (this.redraw) {
      removeEventListener('resize', this.redraw);
      removeEventListener('scroll', this.redraw, true);
      this.redraw = undefined;
    }
  }
}
