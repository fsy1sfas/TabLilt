import { Fault, fail } from '../shared/errors.ts';
import { checkPage, privateHost, guardedTitle } from './privacy.ts';
import { isWeb } from '../intent/sites.ts';
import type {
  PageJob,
  WireMessage,
  PageResult,
  Snapshot,
  Scan,
  TargetSummary,
} from '../content/protocol.ts';

export interface TabRef {
  id: number;
  windowId: number;
  url: string;
  title: string;
}
export interface Binding extends TabRef {
  documentId: string;
  embedded?: boolean;
}
export interface View {
  binding: Binding;
  snapshot: Snapshot;
}

export async function activeTab(windowId: number) {
  const tabs = await chrome.tabs.query({ active: true, windowId });
  if (tabs.length !== 1 || tabs[0].id === undefined || tabs[0].incognito)
    fail('no_tab', '当前窗口没有可用标签页。');
  return tabs[0] as chrome.tabs.Tab & { id: number };
}

export function tabRef(tab: chrome.tabs.Tab): TabRef {
  if (tab.id === undefined || tab.incognito) fail('no_tab', '请切到普通浏览器窗口。');
  checkPage(tab.url);
  if (guardedTitle(tab.title ?? ''))
    fail('challenge', '这个网站要求人工验证。请在网页上亲自完成。');
  if (tab.pendingUrl && tab.pendingUrl !== tab.url)
    fail('loading', '正在打开另一个页面，请等页面出现后重试。');
  return { id: tab.id, windowId: tab.windowId, url: tab.url, title: tab.title || '' };
}

export async function checkTarget(ref: TabRef, signal: AbortSignal, allowBackground = false) {
  signal.throwIfAborted();
  const tab = await chrome.tabs.get(ref.id).catch(() => null);
  signal.throwIfAborted();
  if (
    !tab ||
    tab.windowId !== ref.windowId ||
    tab.incognito ||
    (!allowBackground && !tab.active) ||
    tab.url !== ref.url ||
    (tab.pendingUrl && tab.pendingUrl !== ref.url)
  )
    fail('changed', '你切换了页面，操作已停止。');
}

/** Abort work on a specific document even if the user switches away and
 * back before a request completes. Listeners live for exactly one operation. */
export async function whileCurrent<T>(
  ref: TabRef,
  signal: AbortSignal,
  run: (current: AbortSignal) => Promise<T>,
): Promise<T> {
  const page = new AbortController();
  const combined = AbortSignal.any([page.signal, signal]);
  const stop = () => page.abort();
  const activated = (info: { tabId: number; windowId: number }) => {
    if (info.windowId === ref.windowId && info.tabId !== ref.id) stop();
  };
  const updated = (id: number, change: { url?: string; status?: string }) => {
    if (id === ref.id && ((change.url && change.url !== ref.url) || change.status === 'loading'))
      stop();
  };
  const removed = (id: number) => {
    if (id === ref.id) stop();
  };
  chrome.tabs.onActivated.addListener(activated);
  chrome.tabs.onUpdated.addListener(updated);
  chrome.tabs.onRemoved.addListener(removed);
  try {
    await checkTarget(ref, combined);
    const answer = await run(combined);
    await checkTarget(ref, combined);
    return answer;
  } catch (e) {
    signal.throwIfAborted();
    if (page.signal.aborted) fail('changed', '页面已切换，本次请求已停止。');
    throw e;
  } finally {
    chrome.tabs.onActivated.removeListener(activated);
    chrome.tabs.onUpdated.removeListener(updated);
    chrome.tabs.onRemoved.removeListener(removed);
  }
}

export async function bind(
  ref: TabRef,
  signal: AbortSignal,
  allowBackground = false,
): Promise<Binding> {
  await checkTarget(ref, signal, allowBackground);
  checkPage(ref.url);
  let result: chrome.scripting.InjectionResult[];
  try {
    result = await chrome.scripting.executeScript({
      target: { tabId: ref.id, frameIds: [0] },
      files: ['surface.js'],
      world: 'ISOLATED' as chrome.scripting.ExecutionWorld,
    });
  } catch {
    signal.throwIfAborted();
    const site = new URL(ref.url).origin + '/*';
    const available = await chrome.permissions.contains({ origins: [site] }).catch(() => false);
    if (!available)
      fail('permission', '声页还没有这个网站的访问权限。你可以只授权本站，也可以启用跨站操作。');
    fail('cannot_read', '浏览器或网站限制了这一页的访问。可以试试普通网页。');
  }
  signal.throwIfAborted();
  const documentId = result[0]?.documentId;
  if (!documentId) fail('no_document', '页面暂不可用。');
  return { ...ref, documentId };
}

export async function pageJob(
  binding: Binding,
  request: PageJob,
  signal: AbortSignal,
  allowBackground = false,
) {
  if (allowBackground && request.op !== 'scan' && request.op !== 'hide' && request.op !== 'stop')
    fail('paused', '只在当前标签页执行动作。');
  await checkTarget(binding, signal, allowBackground);
  const message: WireMessage = {
    target: 'surface:v1',
    url: binding.url,
    embedded: binding.embedded,
    request,
  };
  try {
    const data = await chrome.tabs.sendMessage<WireMessage, PageResult>(binding.id, message, {
      documentId: binding.documentId,
    });
    signal.throwIfAborted();
    if (!data || typeof data.ok !== 'boolean') fail('stale', '页面没有返回操作结果。');
    return data;
  } catch (err) {
    signal.throwIfAborted();
    if (err instanceof Fault) throw err;
    // Never retry a possibly applied click or edit. A navigation may have
    // unloaded the receiver immediately after accepting a click.
    fail('stale', '页面已经离开或切换，已停止后续动作。');
  }
}

/** A child-frame media probe never reads title, URL, text or form values.
 * Commands stay bound to the frame's document ID even if the player reloads.
 */
export async function player(ref: TabRef, signal: AbortSignal): Promise<Binding> {
  const top = await bind(ref, signal);
  const main = await pageJob(top, { op: 'probeMedia' }, signal);
  if (!main.embedded || (main.mediaScore ?? 0) >= 1e8) return top;
  await checkTarget(ref, signal);
  const frames = await chrome.scripting
    .executeScript({
      target: { tabId: ref.id, allFrames: true },
      world: 'ISOLATED' as chrome.scripting.ExecutionWorld,
      func: () => {
        if (
          window === window.top ||
          !/^https?:$/.test(location.protocol) ||
          document.visibilityState !== 'visible'
        )
          return false;
        return [...document.querySelectorAll<HTMLMediaElement>('video,audio')].some(
          (el) =>
            !el.paused ||
            (innerWidth >= 150 && innerHeight >= 80 && el.getBoundingClientRect().width > 0),
        );
      },
    })
    .catch(() => []);
  const ids = frames
    .filter((f) => f.result && f.documentId && f.frameId !== 0)
    .map((f) => f.documentId!)
    .slice(0, 10);
  if (!ids.length) return top;
  await checkTarget(ref, signal);
  const injected = await chrome.scripting
    .executeScript({
      target: { tabId: ref.id, documentIds: ids },
      files: ['surface.js'],
      world: 'ISOLATED' as chrome.scripting.ExecutionWorld,
    })
    .catch(() => []);
  const scores = await Promise.all(
    injected.map(async (frame) => {
      const binding: Binding = { ...ref, documentId: frame.documentId!, embedded: true };
      const probe = await pageJob(binding, { op: 'probeMedia' }, signal).catch(() => null);
      return { binding, score: probe?.mediaScore ?? 0 };
    }),
  );
  signal.throwIfAborted();
  const chosen = scores.sort((a, b) => b.score - a.score)[0];
  return chosen && chosen.score > (main.mediaScore ?? 0) ? chosen.binding : top;
}

export async function viewPage(
  ref: TabRef,
  scope: Scan,
  signal: AbortSignal,
  limit = 4000,
  count = 38,
  allowBackground = false,
): Promise<View> {
  const binding = await bind(ref, signal, allowBackground);
  const data = await pageJob(binding, { op: 'scan', scope, limit, count }, signal, allowBackground);
  if (!data.snapshot || !data.ok)
    fail(data.code || 'unavailable', data.message || '没有读到页面。');
  if (data.snapshot.sensitive)
    fail('sensitive', '当前画面有密码、支付或验证控件。请先处理这些内容。');
  return { binding, snapshot: data.snapshot };
}

export async function clearMarks(binding: Binding) {
  await pageJob(binding, { op: 'hide' }, new AbortController().signal, true).catch(() => {});
}

function normalize(input: string) {
  return input
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function matches(items: TargetSummary[], query: string, roleFilter?: 'editor') {
  const q = normalize(query).slice(0, 120);
  const search = /^(?:搜索框|搜索栏|查找框|搜索输入框|搜索条|searchbox)$/.test(q);
  const selected = items
    .map((t) => {
      const label = normalize(t.label);
      const editor = ['searchbox', 'textbox', 'text', 'url', 'email', 'tel'].includes(t.role);
      let rank = 0;
      if (roleFilter === 'editor' && !editor) return { t, rank };
      if (q && q === label) rank = 100;
      else if (
        search &&
        editor &&
        (/搜|查找|找一找|search/i.test(t.label) || t.role === 'searchbox')
      )
        rank = 94;
      else if (/^(?:输入框|文本框|当前输入框)$/.test(q) && editor)
        rank = label === '当前输入框' ? 95 : 65;
      else if (label.startsWith(q) && q.length >= 2) rank = 82;
      else if (label.includes(q) && q.length >= 2) rank = 72;
      else if (q.length > 2 && label.length >= 3 && q.includes(label)) rank = 60;
      if (rank && t.visible) rank += 5;
      return { t, rank };
    })
    .filter((x) => x.rank > 0)
    .sort((a, b) => b.rank - a.rank || a.t.id - b.t.id);
  const top = selected[0];
  const certain =
    !!top && top.rank >= 65 && (selected.length === 1 || top.rank - selected[1].rank >= 8);
  return { items: selected.slice(0, 6).map((e) => e.t), certain };
}

export function canShareUrl(raw: string, allowLocal: boolean) {
  checkPage(raw);
  if (privateHost(raw) && !allowLocal)
    fail('local_page', '当前是本机或内网页面。请在隐私设置中单独允许分享内网页面。');
}

// A screenshot must belong to one focused browser tab throughout the capture.
// Apply field masks in the extension process; only the resized JPEG is sent.
export async function picture(ref: TabRef, signal: AbortSignal) {
  const first = await viewPage(ref, 'mask', signal, 0, 0);
  const { viewport, masks } = first.snapshot;
  await checkTarget(ref, signal);
  if (!(await chrome.windows.get(ref.windowId)).focused)
    fail('paused', '请回到目标浏览器窗口再截取画面。');
  signal.throwIfAborted();
  let png: string;
  try {
    png = await chrome.tabs.captureVisibleTab(ref.windowId, { format: 'png' });
  } catch {
    fail('capture', '请在当前页点击扩展图标后重试，或允许跨站访问。');
  }
  await checkTarget(ref, signal);
  const after = await pageJob(
    first.binding,
    { op: 'scan', scope: 'mask', limit: 0, count: 0 },
    signal,
  );
  if (
    !after.snapshot ||
    after.snapshot.sensitive ||
    JSON.stringify(after.snapshot.viewport) !== JSON.stringify(viewport) ||
    JSON.stringify(after.snapshot.masks) !== JSON.stringify(masks)
  )
    fail('changed', '截取时页面发生变化，已丢弃画面。');
  if (!png.startsWith('data:image/png;base64,')) fail('capture', '截图格式不受支持。');
  const bytes = Uint8Array.from(atob(png.slice(png.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  try {
    const factor = Math.min(1, 1280 / bitmap.width, 1000 / bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * factor));
    canvas.height = Math.max(1, Math.round(bitmap.height * factor));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) fail('capture', '无法处理当前画面。');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dpr = viewport.scale;
    if (
      !Number.isFinite(dpr) ||
      dpr <= 0 ||
      viewport.visualWidth <= 0 ||
      viewport.visualHeight <= 0
    )
      fail('capture', '无法确认网页显示比例，已放弃发送截图。');
    // captureVisibleTab can crop the right edge under a sidebar or device
    // emulation. The physical origin remains the upper left, not a stretched
    // copy of the entire layout viewport. Also cover the fit-to-viewport
    // projection when the two disagree, preferring over-redaction.
    const physicalX = (dpr * canvas.width) / bitmap.width,
      physicalY = (dpr * canvas.height) / bitmap.height;
    const fitX = canvas.width / viewport.visualWidth,
      fitY = canvas.height / viewport.visualHeight;
    ctx.fillStyle = '#243236';
    for (const r of masks) {
      const left = r.x - viewport.offsetX,
        top = r.y - viewport.offsetY;
      const x0 = Math.min(left * physicalX, left * fitX),
        y0 = Math.min(top * physicalY, top * fitY);
      const x1 = Math.max((left + r.width) * physicalX, (left + r.width) * fitX);
      const y1 = Math.max((top + r.height) * physicalY, (top + r.height) * fitY);
      ctx.fillRect(
        Math.floor(x0) - 4,
        Math.floor(y0) - 4,
        Math.ceil(x1 - x0) + 9,
        Math.ceil(y1 - y0) + 9,
      );
    }
    signal.throwIfAborted();
    let image = canvas.toDataURL('image/jpeg', 0.76);
    if (image.length > 820000) image = canvas.toDataURL('image/jpeg', 0.52);
    await checkTarget(ref, signal);
    return image;
  } finally {
    bitmap.close();
  }
}

export async function waitForTab(id: number, signal: AbortSignal, max = 11000) {
  const start = performance.now();
  let last = '',
    stable = 0;
  while (performance.now() - start < max) {
    signal.throwIfAborted();
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!tab?.active) fail('changed', '你切换了页面，操作已停止。');
    if (!tab.url && tab.status === 'complete' && performance.now() - start > 720)
      fail('permission', '已打开新标签页。若要继续操作，请允许访问目标网站。');
    if (tab.url && isWeb(tab.url) && !tab.pendingUrl) {
      if (last === tab.url) stable++;
      else {
        stable = 0;
        last = tab.url;
      }
      if (stable >= 1 && (tab.status === 'complete' || stable >= 8)) return tabRef(tab);
    }
    await delay(110, signal);
  }
  fail('loading', '这页加载较慢或还没有访问权限，已停在这里。');
}

export function delay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}
