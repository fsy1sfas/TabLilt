import { actionId, bad, ok } from './protocol.ts';
import type { ActionResult, PageJob } from './protocol.ts';
import type { Bound, Frame } from './scan.ts';
import {
  compact,
  contextLabel,
  linkAddress,
  risk,
  signature,
  isEditor,
  sensitiveField,
} from './boundary.ts';
import { findRanges, roots } from './scan.ts';
import { Visual, shown, inView, uncovered } from './visual.ts';

type Undo = { id: string; at: number; url: string; perform: () => boolean };
const age = 90000;

function activeSurface() {
  if (document.visibilityState !== 'visible') return false;
  return !!document.documentElement;
}

function sameTarget(bound: Bound) {
  const { element: el } = bound;
  const label = contextLabel(el);
  return el.isConnected && shown(el) && signature(el, label, linkAddress(el)) === bound.identity;
}

function upToView(el: Element) {
  const rect = el.getBoundingClientRect();
  if (!inView(rect) || !uncovered(el, rect)) {
    el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
  }
  return shown(el) && uncovered(el);
}

function scrollRoot(direction: number) {
  const page = document.scrollingElement ?? document.documentElement;
  const possible = new Set<Element>();
  for (const [x, y] of [
    [0.5, 0.52],
    [0.33, 0.55],
    [0.68, 0.6],
  ]) {
    let el: Element | null = document.elementFromPoint(innerWidth * x, innerHeight * y);
    while (el && el !== page) {
      if (
        el.clientHeight > Math.min(220, innerHeight * 0.3) &&
        el.clientWidth > innerWidth * 0.26 &&
        el.scrollHeight > el.clientHeight + 18 &&
        /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY)
      )
        possible.add(el);
      el = el.parentElement;
    }
  }
  const ordered = [...possible].sort(
    (a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight,
  );
  return (
    ordered.find((el) =>
      direction < 0 ? el.scrollTop > 1 : el.scrollHeight - el.clientHeight - el.scrollTop > 1,
    ) ?? (page.scrollHeight - page.clientHeight > 2 ? page : (ordered[0] ?? page))
  );
}

function nativeText(el: HTMLElement) {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  return el.innerText;
}

function setText(el: HTMLElement, text: string) {
  const before = new InputEvent('beforeinput', {
    inputType: 'insertReplacementText',
    data: text,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  if (!el.dispatchEvent(before)) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const proto =
      el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return false;
    setter.call(el, text);
  } else {
    if (
      el.childElementCount &&
      !el.matches(':empty') &&
      Array.from(el.children).some((c) => c.localName !== 'br')
    )
      return false;
    el.textContent = text;
  }
  el.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      composed: true,
      inputType: 'insertReplacementText',
      data: text,
    }),
  );
  return nativeText(el) === text;
}

function mediaInPage(preferred?: HTMLMediaElement) {
  const all: Array<{ media: HTMLMediaElement; score: number }> = [];
  const offscreen: HTMLMediaElement[] = [];
  for (const root of roots()) {
    for (const media of root.querySelectorAll<HTMLMediaElement>('video,audio')) {
      const rect = media.getBoundingClientRect();
      const area = inView(rect)
        ? Math.min(innerWidth, rect.width) * Math.min(innerHeight, rect.height)
        : 0;
      const score =
        (!media.paused && !media.ended ? 1e8 : 0) +
        (media.readyState > 0 ? 1e6 : 0) +
        area +
        (media.currentTime > 0 ? 1e4 : 0) +
        (media.muted ? -100 : 0);
      if (area > 0 || !media.paused || media instanceof HTMLAudioElement) {
        all.push({ media, score: Math.max(1, score) + (media === preferred ? 5e6 : 0) });
      } else if (
        media.readyState > 0 &&
        rect.width >= 145 &&
        rect.height >= 60 &&
        shown(media, rect)
      ) {
        offscreen.push(media);
      }
    }
  }
  const chosen = all.sort((a, b) => b.score - a.score)[0];
  if (chosen) return chosen;
  const fallback =
    preferred && offscreen.includes(preferred)
      ? preferred
      : offscreen.length === 1
        ? offscreen[0]
        : undefined;
  return fallback ? { media: fallback, score: 1 } : undefined;
}

export class Effects {
  readonly visual = new Visual();
  private undo?: Undo;
  private recentMedia?: WeakRef<HTMLMediaElement>;
  private cleanupTimer?: number;
  private lastFind = { term: '', index: -1, url: '' };

  private record(perform: Undo['perform']) {
    clearTimeout(this.cleanupTimer);
    this.undo = { id: actionId(), at: Date.now(), url: location.href, perform };
    this.cleanupTimer = window.setTimeout(() => {
      this.undo = undefined;
    }, age);
    return this.undo.id;
  }

  revert(id: string) {
    const action = this.undo;
    if (!action || action.id !== id || action.url !== location.href || Date.now() - action.at > age)
      return bad('网页已经变化，无法安全撤销。', 'stale');
    this.undo = undefined;
    return action.perform()
      ? ok('已撤销上一步。')
      : bad('页面内容已改变，已保留你的修改。', 'stale');
  }

  scroll(amount: number, unit: 'end' | 'pixel' | 'page') {
    if (!Number.isFinite(amount) || !amount) return bad('滚动距离不明确。');
    const root = scrollRoot(amount);
    const before = root.scrollTop;
    const height = root.clientHeight;
    const dest =
      unit === 'end'
        ? amount > 0
          ? root.scrollHeight
          : 0
        : before + amount * (unit === 'page' ? height * 0.88 : 1);
    root.scrollTo({ top: dest, behavior: 'instant' });
    const after = root.scrollTop;
    if (Math.abs(after - before) < 1) return ok(amount > 0 ? '已经到底了。' : '已经到顶了。');
    const undo = this.record(() => {
      if (!root.isConnected || Math.abs(after - root.scrollTop) > 8) return false;
      root.scrollTo({ top: before, behavior: 'instant' });
      return true;
    });
    return ok(
      unit === 'end'
        ? amount > 0
          ? '到页尾了。'
          : '到页首了。'
        : amount > 0
          ? '往下翻了。'
          : '往上翻了。',
      undo,
    );
  }

  find(term: string, direction = 1) {
    const hits = findRanges(term);
    if (!hits.length) return bad('页面上没找到“' + compact(term, 40) + '”。', 'missing');
    const past = this.lastFind;
    let index =
      past.term === term && past.url === location.href
        ? (past.index + direction + hits.length) % hits.length
        : 0;
    if (index < 0 || index >= hits.length) index = 0;
    this.lastFind = { term, index, url: location.href };
    const selected = hits[index];
    const el = selected.startContainer.parentElement;
    const y = scrollY;
    el?.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
    const rect = selected.getBoundingClientRect();
    if (!inView(rect)) window.scrollBy({ top: rect.top - innerHeight * 0.4, behavior: 'instant' });
    this.visual.point(selected, 4800);
    const after = scrollY;
    return ok(
      '找到“' + compact(term, 38) + '”，第 ' + (index + 1) + ' 处，共 ' + hits.length + ' 处。',
      this.record(() => {
        this.visual.clear();
        if (Math.abs(scrollY - after) > 8) return false;
        window.scrollTo({ top: y, behavior: 'instant' });
        return true;
      }),
    );
  }

  use(frame: Frame | undefined, req: Extract<PageJob, { op: 'use' }>): ActionResult {
    const stale = () => bad('页面内容变了，已停止。请重新指定目标。', 'stale');
    const bound = frame?.controls.get(req.id);
    if (
      !frame ||
      !bound ||
      frame.stamp !== req.stamp ||
      frame.url !== location.href ||
      Date.now() - frame.at > age ||
      !sameTarget(bound)
    )
      return stale();
    if (!activeSurface()) return bad('标签页已经切换，操作已暂停。', 'paused');
    const el = bound.element;
    const label = bound.item.label;
    const safety = risk(el, label, bound.href);
    if (safety.risk === 'blocked') return bad(safety.reason || '这个控件需要你操作。', 'blocked');
    if (!upToView(el) || !sameTarget(bound)) return stale();
    if (req.action === 'point') {
      this.visual.point(el, 4800);
      return ok('标出了“' + compact(label, 42) + '”。');
    }
    if (!(el instanceof HTMLElement)) return bad('这个控件请在网页上操作。');
    if (req.action === 'focus') {
      el.focus({ preventScroll: true });
      this.visual.point(el);
      return ok('已定位到“' + compact(label, 40) + '”。');
    }
    const isWrite = req.action === 'write';
    if (
      isWrite &&
      (!isEditor(el) || sensitiveField(el, label) || el.matches(':read-only,[aria-readonly=true]'))
    )
      return bad('这里只能由你亲自输入。', 'blocked');
    if (isWrite && (!req.text?.trim() || req.text.length > 1600))
      return bad('内容为空或超过 1600 字。', 'bad_request');
    const old = isWrite ? nativeText(el) : '';
    if (
      isWrite &&
      el instanceof HTMLInputElement &&
      el.maxLength >= 0 &&
      req.text!.length > el.maxLength
    )
      return bad('内容超过这个输入框的长度限制。', 'bad_request');
    if (isWrite && bound.value !== undefined && bound.value !== old) return stale();

    const remote = !!(
      req.fromModel &&
      bound.href &&
      new URL(bound.href).origin !== location.origin
    );
    const needsReview = safety.risk === 'review' || remote || (isWrite && (req.fromModel || !!old));
    if (needsReview && !req.approved) {
      if (isWrite) bound.value = old;
      this.visual.point(el, 5000);
      const reason = isWrite
        ? old
          ? '将替换输入框中的原有内容。'
          : '将把草稿填入网页。'
        : remote
          ? '将前往另一个网站。'
          : safety.reason || '请确认这一步。';
      return {
        ...bad(reason, 'confirm'),
        preview:
          (isWrite ? '填入“' + label + '”\n' + req.text : '点击“' + label + '”') +
          (bound.href ? '\n' + new URL(bound.href).hostname : ''),
      };
    }
    if (!sameTarget(bound) || !uncovered(el)) return stale();
    this.visual.point(el);
    if (isWrite) {
      const next = req.text!;
      el.focus({ preventScroll: true });
      if (!sameTarget(bound) || sensitiveField(el, label) || nativeText(el) !== old) return stale();
      if (!setText(el, next)) return bad('这个编辑器没有接受普通文字，请手动粘贴。', 'unavailable');
      const undo = this.record(
        () =>
          el.isConnected &&
          nativeText(el) === next &&
          !sensitiveField(el, label) &&
          setText(el, old),
      );
      return { ...ok('文字已填入，尚未提交。', undo), changed: true };
    }
    if (isEditor(el)) {
      el.focus({ preventScroll: true });
      return ok('已选中输入框。');
    }
    el.click();
    return { ...ok('已点击“' + compact(label, 45) + '”。'), changed: true };
  }

  probe() {
    return {
      ...ok(''),
      mediaScore: mediaInPage(this.recentMedia?.deref())?.score ?? 0,
      embedded: window === window.top && !!document.querySelector('iframe'),
    };
  }

  async media(req: Extract<PageJob, { op: 'media' }>): Promise<ActionResult> {
    const selected = mediaInPage(this.recentMedia?.deref());
    if (!selected) return bad('没找到可控制的视频或音频。', 'missing');
    if (!activeSurface()) return bad('页面已切换。', 'paused');
    const { media } = selected;
    this.recentMedia = new WeakRef(media);
    const value = req.value ?? 0;
    if (!Number.isFinite(value)) return bad('请说一个有效的数字。', 'bad_request');
    const action = req.action === 'toggle' ? (media.paused ? 'play' : 'pause') : req.action;
    const originalSrc = media.currentSrc;
    const save = (perform: () => boolean) =>
      this.record(() => media.isConnected && media.currentSrc === originalSrc && perform());
    switch (action) {
      case 'play': {
        if (!media.paused) return ok('已经在播放。');
        try {
          await Promise.race([
            media.play(),
            new Promise((_, reject) => setTimeout(() => reject(new Error()), 2500)),
          ]);
          return ok(
            '继续播放。',
            save(() => {
              media.pause();
              return true;
            }),
          );
        } catch {
          return bad('这个网站要求先点一下播放器，之后可以语音控制。', 'gesture');
        }
      }
      case 'pause':
        if (media.paused) return ok('已经暂停。');
        media.pause();
        return ok('已暂停。');
      case 'seek':
      case 'position': {
        if (!Number.isFinite(media.duration) || !media.duration)
          return bad('当前直播或媒体无法跳转。');
        const old = media.currentTime;
        const time = Math.max(0, Math.min(media.duration, action === 'seek' ? old + value : value));
        media.currentTime = time;
        const minutes = Math.floor(time / 60),
          seconds = Math.floor(time % 60);
        return ok(
          '跳到 ' + (minutes ? minutes + ' 分 ' : '') + seconds + ' 秒。',
          save(() => {
            media.currentTime = old;
            return true;
          }),
        );
      }
      case 'rate': {
        if (value < 0.25 || value > 4) return bad('倍速范围是 0.25 到 4。', 'bad_request');
        const previous = media.playbackRate;
        media.playbackRate = value;
        return ok(
          '已调到 ' + media.playbackRate + ' 倍速。',
          save(() => {
            if (media.playbackRate !== value) return false;
            media.playbackRate = previous;
            return true;
          }),
        );
      }
      case 'volume':
      case 'gain':
      case 'mute':
      case 'unmute': {
        const { volume, muted } = media;
        if (action === 'mute' || action === 'unmute') media.muted = action === 'mute';
        else {
          media.volume = Math.min(1, Math.max(0, action === 'gain' ? volume + value : value));
          if (media.volume > 0) media.muted = false;
        }
        const after = { level: media.volume, silent: media.muted };
        return ok(
          media.muted ? '已静音。' : '音量 ' + Math.round(100 * media.volume) + '%。',
          save(() => {
            if (media.volume !== after.level || media.muted !== after.silent) return false;
            media.muted = muted;
            media.volume = volume;
            return true;
          }),
        );
      }
    }
  }
}
