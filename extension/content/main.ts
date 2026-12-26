import { Effects } from './effects.ts';
import { scan } from './scan.ts';
import type { Frame } from './scan.ts';
import type { PageJob, PageResult, WireMessage } from './protocol.ts';
import { bad, ok } from './protocol.ts';
import { restricted, guardedTitle } from '../browser/privacy.ts';

const runtime = globalThis as typeof globalThis & { __tabLiltReceiver?: string };
const point = chrome.runtime.getURL('panel.html');

if (runtime.__tabLiltReceiver !== chrome.runtime.id) {
  runtime.__tabLiltReceiver = chrome.runtime.id;
  const effects = new Effects();
  let frame: Frame | undefined;
  let timeout: number | undefined;
  const invalidate = () => {
    frame = undefined;
    clearTimeout(timeout);
    effects.visual.clear();
  };

  async function run(request: PageJob): Promise<PageResult> {
    switch (request.op) {
      case 'scan': {
        if (!document.body) return bad('页面还在加载。', 'missing');
        const found = scan(request.scope, request.limit, request.count);
        if (request.count > 0) {
          invalidate();
          frame = found.frame;
          timeout = window.setTimeout(invalidate, 90000);
          if (request.scope === 'marks')
            effects.visual.marks(
              [...frame.controls.values()].map((item) => ({
                element: item.element,
                id: item.item.id,
              })),
            );
        }
        return { ...ok(''), snapshot: found.snapshot };
      }
      case 'use': {
        const result = effects.use(frame, request);
        if (result.ok && request.action !== 'point') frame = undefined;
        return result;
      }
      case 'scroll':
        return effects.scroll(request.amount, request.unit);
      case 'media':
        return effects.media(request);
      case 'probeMedia':
        return effects.probe();
      case 'find':
        return effects.find(request.term, request.direction);
      case 'hide':
      case 'stop':
        invalidate();
        return ok('已收起标记。');
      case 'undo':
        return effects.revert(request.id);
      default:
        return bad('未知网页操作。', 'bad_request');
    }
  }

  chrome.runtime.onMessage.addListener((message: WireMessage, sender, respond) => {
    if (
      message?.target !== 'surface:v1' ||
      sender.id !== chrome.runtime.id ||
      sender.url?.split(/[?#]/, 1)[0] !== point
    )
      return false;
    if (guardedTitle(document.title)) {
      respond(bad('这个网站要求人工验证，请亲自完成。', 'blocked'));
      return false;
    }
    const child = window.top !== window;
    if (
      child &&
      (!message.embedded || !['media', 'probeMedia', 'undo'].includes(message.request.op))
    ) {
      respond(bad('嵌入页面仅开放媒体控制。', 'blocked'));
      return false;
    }
    if ((!child && message.url !== location.href) || restricted(location.href)) {
      respond(bad('网址发生了变化，已停止。', 'stale'));
      return false;
    }
    if (
      document.visibilityState !== 'visible' &&
      !['hide', 'stop', 'scan', 'probeMedia'].includes(message.request.op)
    ) {
      respond(bad('你已切换标签页。', 'paused'));
      return false;
    }
    run(message.request).then(respond, () => respond(bad('网站未接受本次操作。')));
    return true;
  });
  addEventListener('pagehide', invalidate);
  addEventListener('popstate', invalidate);
  addEventListener('hashchange', invalidate);
  function handBack(event: Event, force = false) {
    if (!event.isTrusted || document.visibilityState !== 'visible' || (!force && !frame)) return;
    const stamp = frame?.stamp;
    invalidate();
    // No key, input value, pointer coordinate or page content is transmitted.
    void chrome.runtime.sendMessage({ kind: 'page-takeover', stamp, force }).catch(() => {});
  }
  window.addEventListener(
    'keydown',
    (event) => {
      if (!event.repeat) handBack(event, event.key === 'Escape');
    },
    true,
  );
  window.addEventListener('pointerdown', (event) => handBack(event), {
    capture: true,
    passive: true,
  });
  window.addEventListener('wheel', (event) => handBack(event), { capture: true, passive: true });
}
