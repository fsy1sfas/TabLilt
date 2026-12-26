import { actionId } from './protocol.ts';
import type { Scan, Snapshot, TargetSummary, Box } from './protocol.ts';
import { contextLabel, isEditor, role, linkAddress, compact, risk, signature } from './boundary.ts';
import { box, inView, shown, uncovered } from './visual.ts';

const controlSelector = [
  'a[href]',
  'button',
  'summary',
  'select',
  'input:not([type="hidden"])',
  'textarea',
  '[role="link"]',
  '[role="button"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="menuitem"]',
  '[role="searchbox"]',
  '[role="textbox"]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[tabindex="0"]',
  '[onclick]',
].join(',');
const ignored =
  '[hidden],[inert],[aria-hidden="true"],script,style,template,noscript,svg,canvas,form,select,textarea,input,option,iframe,object,embed,[contenteditable]:not([contenteditable=false]),[data-tablilt-ui],[data-private],[data-sensitive],[autocomplete^="cc-"],[role=textbox]';
const privateSelector =
  'input:not([type="hidden"]),textarea,select,iframe,embed,object,[contenteditable]:not([contenteditable=false]),[data-private],[data-sensitive],[role=textbox]';

export type Bound = {
  element: Element;
  item: TargetSummary;
  identity: string;
  href: string;
  value?: string;
};
export interface Frame {
  stamp: string;
  url: string;
  at: number;
  controls: Map<number, Bound>;
}

export function roots(): Array<Document | ShadowRoot> {
  const result: Array<Document | ShadowRoot> = [document];
  let budget = 6000;
  for (let i = 0; i < result.length && result.length < 36 && budget > 0; i++) {
    const walker = document.createTreeWalker(result[i], NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode() && budget-- > 0) {
      const shadow = (walker.currentNode as Element).shadowRoot;
      if (shadow) result.push(shadow);
    }
  }
  return result;
}

export function focused(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function selectionText(max: number) {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return '';
  const range = sel.getRangeAt(0);
  const parentOf = (node: Node) => (node instanceof Element ? node : node.parentElement);
  const start = parentOf(range.startContainer);
  const end = parentOf(range.endContainer);
  if (!start || !end || start.closest(ignored) || end.closest(ignored)) return '';
  if (!inView(range.getBoundingClientRect())) return '';
  const common = parentOf(range.commonAncestorContainer);
  if (common)
    for (const guarded of common.querySelectorAll(privateSelector))
      if (range.intersectsNode(guarded)) return '';
  return sel.toString().trim().slice(0, max);
}

function textNodes(root: Node) {
  return document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (el.matches(ignored)) return NodeFilter.FILTER_REJECT;
        const style = getComputedStyle(el);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number(style.opacity) < 0.05 ||
          Number.parseFloat(style.fontSize) < 3
        )
          return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      }
      return node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
}

export function findRanges(phrase: string): Range[] {
  const needle = phrase.toLocaleLowerCase();
  const ranges: Range[] = [];
  if (!needle || needle.length > 200) return ranges;
  let budget = 14000;
  for (const root of roots()) {
    const walker = textNodes(root instanceof Document ? root.body : root);
    while (walker.nextNode() && ranges.length < 160 && --budget > 0) {
      const node = walker.currentNode as Text;
      const source = node.data.toLocaleLowerCase();
      let cursor = source.indexOf(needle);
      while (cursor >= 0 && cursor + needle.length <= node.length && ranges.length < 160) {
        const range = document.createRange();
        range.setStart(node, cursor);
        range.setEnd(node, cursor + needle.length);
        if (range.getBoundingClientRect().width > 0) ranges.push(range);
        cursor = source.indexOf(needle, cursor + needle.length);
      }
    }
  }
  return ranges;
}

function extract(scope: Scan, max: number, sections: Array<Document | ShadowRoot>) {
  const parts: string[] = [];
  const visible = scope === 'viewport';
  let total = 0,
    visits = 0,
    truncated = false;
  let block: Element | undefined;
  const base = Array.from(
    document.querySelectorAll(
      'article,main,[role=main],.article-content,#article_content,.post-content',
    ),
  ).find((el) => el instanceof HTMLElement && shown(el) && el.innerText.length > 320);
  const targets: Node[] = !visible && base ? [base] : [document.body, ...sections.slice(1)];
  for (const root of targets) {
    const walker = textNodes(root);
    while (walker.nextNode()) {
      if (++visits > 9000 || total >= max) {
        truncated = true;
        break;
      }
      const node = walker.currentNode as Text;
      const parent = node.parentElement;
      if (
        !parent ||
        (!visible && parent.closest('nav,footer,aside,[role=navigation],[role=banner]'))
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width < 1 || r.height < 3 || (visible && !inView(r))) continue;
      if (visible && (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth)) {
        // A single text node can span several screens. Collect just its
        // intersecting line runs to avoid sharing an entire hidden article.
        const rects = range.getClientRects();
        if (!Array.from(rects).slice(0, 2000).some(inView)) continue;
        if (rects.length > 1 && node.length > 80) {
          const from = Array.from(rects).findIndex(inView);
          const to = Array.from(rects).findLastIndex(inView);
          if (from > 0 || to < rects.length - 1) {
            const offsets = (line: number, upper: boolean) => {
              let lo = 0,
                hi = node.length;
              const limit = upper ? rects[line].bottom : rects[line].top;
              while (lo < hi) {
                const mid = (lo + hi) >> 1;
                range.setStart(node, mid);
                range.setEnd(node, Math.min(mid + 1, node.length));
                const probe = range.getBoundingClientRect();
                if (upper ? probe.top < limit - 1 : probe.bottom <= limit + 1) lo = mid + 1;
                else hi = mid;
              }
              return lo;
            };
            const fragment = node.data
              .slice(offsets(from, false), offsets(to, true))
              .replace(/\s+/g, ' ')
              .trim();
            if (fragment) {
              parts.push(fragment.slice(0, max - total));
              total += fragment.length + 1;
            }
            truncated = true;
            continue;
          }
        }
      }
      const text = node.data.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const nextBlock =
        parent.closest(
          'p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,tr,div,section,article,button,dd,dt',
        ) || parent;
      const remaining = max - total;
      const fragment = text.slice(0, remaining);
      if (parts.length && block === nextBlock) parts[parts.length - 1] += ' ' + fragment;
      else parts.push(fragment);
      total += fragment.length + 1;
      block = nextBlock;
      if (text.length > remaining) truncated = true;
    }
    if (total >= max || visits > 9000) break;
  }
  return { text: parts.join('\n').slice(0, max), truncated };
}

function resultWeight(el: Element, href: string, label: string) {
  if (!href || !/^https?:/.test(href) || href === location.href || label.length < 2) return 0;
  if (
    el.closest('header,nav,footer,aside,[role=banner],[role=navigation],[role=tablist],[role=menu]')
  )
    return 0;
  if (el.closest('[data-text-ad],[data-ad],[aria-label*="广告"],.b_ad,.ad,.ads-ad,.sponsored_ad'))
    return 0;
  const u = new URL(href);
  if (/(^|\.)bilibili\.com$/.test(location.hostname)) {
    if (
      /(^|\.)bilibili\.com$/.test(u.hostname) &&
      /^\/(?:(?:zh[-_](?:Hans|Hant|CN|TW|HK)|en|en-US|ja|ko)\/)?(?:video\/(?:BV|av)|bangumi\/play\/|read\/cv)/i.test(
        u.pathname,
      )
    )
      return 100;
    if (location.hostname === 'search.bilibili.com') return 0;
  }
  if (/(^|\.)youtube\.com$/.test(location.hostname))
    return u.pathname === '/watch' && u.searchParams.has('v') ? 100 : 0;
  if (
    el.matches(
      'h1 a,h2 a,h3 a,h4 a,.result__a,[data-testid="result-title-a"],a[data-testid=title-link]',
    ) ||
    el.querySelector('h2,h3,h4')
  )
    return 90;
  if (
    el.closest(
      '.b_algo,.result.c-container,.result,.search-result,.search-item,.video-list-item,[data-testid="results-list"],article',
    )
  )
    return 80;
  if (el.closest('main,[role=main],ol,ul') && label.length >= 4) return 50;
  return label.length >= 6 ? 30 : 10;
}

function gather(sections: Array<Document | ShadowRoot>, scope: Scan, count: number) {
  const entries: Array<{ entry: Bound; importance: number; order: number }> = [];
  const onScreen = scope === 'marks' || scope === 'viewport';
  const results = scope === 'results';
  let visited = 0;
  const current = focused();
  for (const root of sections) {
    const nodes = root.querySelectorAll(results ? 'a[href]' : controlSelector);
    for (const el of nodes) {
      if (++visited > 2400) break;
      const rect = el.getBoundingClientRect();
      const isVisible = inView(rect);
      if ((!isVisible && onScreen) || !shown(el, rect)) continue;
      if (isVisible && !uncovered(el, rect)) continue;
      if (el.closest('[data-tablilt-ui],[data-private],[data-sensitive]')) continue;
      if (
        !results &&
        el.matches('[tabindex="0"]') &&
        !el.matches('button,a,input,textarea,[role],[onclick],summary,select,[contenteditable]') &&
        el.querySelector('a,button,input,[role="button"]')
      )
        continue;
      const href = linkAddress(el);
      let label = compact(contextLabel(el));
      if (results && /(^|\.)bilibili\.com$/.test(location.hostname)) {
        const headline = el.closest('.bili-video-card,.video-item')?.querySelector('h3,.title');
        if (headline)
          label = compact(headline.getAttribute('title') || headline.textContent || label);
      }
      if (!label && isEditor(el)) label = el === current ? '当前输入框' : '输入框';
      if (!label) continue;
      const safety = risk(el, label, href);
      if (safety.risk === 'blocked') continue;
      const weight = resultWeight(el, href, label);
      if (results && !weight) continue;
      const item: TargetSummary = {
        id: 0,
        label,
        role: role(el),
        visible: isVisible,
        focused: current === el || undefined,
        ...safety,
        result: weight >= 80,
      };
      if (isVisible) {
        const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
        const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
        item.center = [Math.round((100 * x) / innerWidth), Math.round((100 * y) / innerHeight)];
      }
      if (href) item.destination = new URL(href).hostname;
      const entry: Bound = {
        element: el,
        item,
        href,
        identity: signature(el, contextLabel(el), href),
      };
      let importance = results
        ? weight
        : (isVisible ? 100 : 0) + (current === el ? 190 : 0) + (isEditor(el) ? 5 : 0);
      if (onScreen) importance = 0;
      entries.push({ entry, importance, order: visited });
      if (onScreen && entries.length >= count) break;
      if (results && entries.length > count * 5 && weight >= 80) break;
    }
    if (visited > 2400 || (onScreen && entries.length >= count)) break;
  }
  if (results && entries.some((e) => e.importance >= 80)) {
    for (let i = entries.length - 1; i >= 0; i--)
      if (entries[i].importance < 80) entries.splice(i, 1);
  }
  entries.sort((a, b) => b.importance - a.importance || a.order - b.order);
  const controls = new Map<number, Bound>();
  const seen = new Set<string>();
  for (const { entry } of entries) {
    if (results) {
      const u = new URL(entry.href);
      const key = /\.bilibili\.com$/.test(u.hostname) ? u.hostname + u.pathname : u.href;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const id = controls.size + 1;
    entry.item.id = id;
    controls.set(id, entry);
    if (controls.size >= count) break;
  }
  return controls;
}

function visibleSecrets(root: Node, masks: Box[]) {
  // Only rectangles cross the content boundary. Never return matched text.
  const pattern =
    /[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b|(?:\+?\d[ -]?){10,19}[Xx]?|\b(?:sk-[\w.-]{10,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,}|eyJ[\w-]{8,}\.[\w-]{5,}\.[\w-]{5,})|(?:验证码|校验码|口令|密码|动态码|密钥|bearer|api[_ -]?key|password|access[_ -]?token)\s*[:：=为是]?\s*[a-z0-9._-]{3,}/gi;
  const walker = textNodes(root);
  let scanned = 0;
  while (walker.nextNode() && scanned++ < 9000) {
    const node = walker.currentNode as Text;
    if (node.length < 5) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (!inView(range.getBoundingClientRect())) continue;
    if (node.length > 30000) {
      masks.push(box(range.getBoundingClientRect()));
      continue;
    }
    for (const m of node.data.matchAll(pattern)) {
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      for (const r of range.getClientRects()) if (inView(r)) masks.push(box(r));
      if (masks.length >= 150) return;
    }
  }
}

function privacy(sections: Array<Document | ShadowRoot>, scope: Scan) {
  const masks: Box[] = [];
  let sensitive = false;
  for (const root of sections) {
    const fields = root.querySelectorAll(privateSelector);
    for (const field of fields) {
      const r = field.getBoundingClientRect();
      if (!inView(r) || !shown(field, r)) continue;
      if (
        field.matches(
          'input[type=password],input[autocomplete^="cc-"],input[autocomplete=one-time-code],[data-sensitive]',
        ) ||
        (field.matches(
          'iframe[src*="captcha" i],iframe[src*="geetest" i],iframe[title*="verification" i]',
        ) &&
          r.width > 140 &&
          r.height > 65)
      )
        sensitive = true;
      if (scope === 'mask') masks.push(box(r));
      if (masks.length >= 150) {
        sensitive = true;
        break;
      }
    }
    if (scope === 'mask' && !sensitive)
      visibleSecrets(root instanceof Document ? root.body : root, masks);
    if (masks.length >= 150) sensitive = true;
  }
  return { masks, sensitive };
}

export function scan(scope: Scan, limit: number, count: number) {
  const sections = roots();
  const { masks, sensitive } = privacy(sections, scope);
  const max = Math.min(Math.max(0, limit), 20000);
  const selection =
    ['selection', 'viewport', 'article'].includes(scope) && !sensitive
      ? selectionText(Math.min(8000, max))
      : '';
  const { text, truncated } =
    (scope === 'article' || scope === 'viewport') && !sensitive && max
      ? extract(scope, max, sections)
      : { text: '', truncated: false };
  const controls =
    count > 0 && !sensitive && scope !== 'mask' && scope !== 'selection'
      ? gather(sections, scope, Math.min(count, 160))
      : new Map<number, Bound>();
  const frame: Frame = { stamp: actionId(), url: location.href, at: Date.now(), controls };
  const page = document.scrollingElement;
  const viewport = {
    width: innerWidth,
    height: innerHeight,
    scroll: Math.round(scrollY),
    scrollX: Math.round(scrollX),
    scale: devicePixelRatio * (visualViewport?.scale || 1),
    offsetX: visualViewport?.offsetLeft || 0,
    offsetY: visualViewport?.offsetTop || 0,
    visualWidth: visualViewport?.width || innerWidth,
    visualHeight: visualViewport?.height || innerHeight,
    bottom: !!page && page.scrollTop + page.clientHeight >= page.scrollHeight - 3,
  };
  const snapshot: Snapshot = {
    stamp: frame.stamp,
    title: compact(document.title, 180),
    text,
    selection,
    truncated,
    items: [...controls.values()].map((x) => x.item),
    masks,
    sensitive,
    viewport,
  };
  return { frame, snapshot };
}
