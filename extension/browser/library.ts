import { pinyin } from 'pinyin-pro';
import type { Library, WindowOfTime } from '../intent/types.ts';
import { isWeb } from '../intent/sites.ts';
import { fail } from '../shared/errors.ts';

export interface Match {
  title: string;
  url: string;
  folder?: string;
  at?: number;
  tabId?: number;
  rank?: number;
}
export interface Ranked {
  hits: Match[];
  direct: boolean;
}

export function timeRange(period: WindowOfTime = 'recent', now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const day = (start.getDay() + 6) % 7;
  const since = {
    today: 0,
    yesterday: 1,
    dayBefore: 2,
    thisWeek: day,
    lastWeek: 7 + day,
    month: 30,
    recent: 90,
  }[period];
  start.setDate(start.getDate() - since);
  const end = new Date(start);
  const length =
    period === 'lastWeek' ? 7 : period === 'yesterday' || period === 'dayBefore' ? 1 : 0;
  if (length) end.setDate(start.getDate() + length);
  return { startTime: start.getTime(), endTime: length ? end.getTime() - 1 : now.getTime() };
}

export function fold(v: string) {
  return v
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function pronounce(v: string) {
  return pinyin(v, { toneType: 'none', type: 'array', nonZh: 'consecutive' })
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9ü]/g, '');
}

function overlap(needle: string, haystack: string) {
  if (needle.length < 2 || haystack.length < 2) return 0;
  let hits = 0;
  for (let i = 1; i < needle.length; i++) if (haystack.includes(needle.slice(i - 1, i + 1))) hits++;
  return hits / (needle.length - 1);
}

function subsequence(needle: string, haystack: string) {
  let last = -1,
    start = -1;
  for (const char of needle) {
    last = haystack.indexOf(char, last + 1);
    if (last === -1) return 0;
    if (start < 0) start = last;
  }
  return needle.length / (last - start + 1);
}

/** Local ranking only. Titles, folder paths and history never enter a model prompt. */
export function rankMatches(list: Match[], query: string, limit = 6): Ranked {
  const q = fold(query).slice(0, 96);
  const phonetic = q.length > 1 ? pronounce(q) : '';
  const terms = query
    .split(/[\s，,、/]+/)
    .map(fold)
    .filter((s) => s.length > 1);
  const unique = new Map<string, Match>();
  let phoneticBudget = 2000;
  for (const entry of list) {
    if (!isWeb(entry.url)) continue;
    const parsed = new URL(entry.url);
    const key = entry.tabId !== undefined ? 'tab' + entry.tabId : parsed.href;
    if (unique.has(key)) continue;
    const cleanTitle =
      entry.title
        .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .trim()
        .slice(0, 220) || parsed.hostname;
    const title = fold(cleanTitle);
    const folder = fold(entry.folder || '');
    const host = fold(parsed.hostname.replace(/^www\./, ''));
    const combined = folder + title;
    let rank = 1;
    if (q) {
      rank =
        title === q
          ? 110
          : host === q
            ? 106
            : title.startsWith(q)
              ? 101
              : title.includes(q)
                ? 97
                : combined.includes(q)
                  ? 89
                  : host.includes(q)
                    ? 84
                    : 0;
      if (!rank && terms.length > 1 && terms.every((t) => combined.includes(t) || host.includes(t)))
        rank = 86;
      if (!rank && q.length >= 2 && title.length >= 2) {
        const ratio = overlap(q, combined);
        const coverage = subsequence(q, combined);
        if (coverage > 0) rank = 58 + Math.min(20, 20 * coverage);
        if (ratio >= 0.38) rank = Math.max(rank, Math.round(38 + 35 * ratio));
        if (q.includes(title) && title.length >= 3)
          rank = Math.max(rank, title.length / q.length >= 0.65 ? 82 : 60);
        if (phonetic && rank < 76 && phoneticBudget > 0) {
          phoneticBudget--;
          const sound = pronounce(title.slice(0, 96));
          if (sound === phonetic) rank = Math.max(rank, 95);
          else if (sound.includes(phonetic) && phonetic.length >= 4) rank = Math.max(rank, 85);
        }
      }
      if (!rank) continue;
    }
    unique.set(key, { ...entry, title: cleanTitle, rank });
  }
  const sorted = [...unique.values()].sort(
    (a, b) => (b.rank ?? 0) - (a.rank ?? 0) || (b.at ?? 0) - (a.at ?? 0),
  );
  const top = sorted[0]?.rank ?? 0,
    second = sorted[1]?.rank ?? 0;
  const direct = !!q && top >= 80 && (top - second >= 9 || (top >= 106 && second < top));
  return { hits: sorted.slice(0, limit), direct };
}

function fromBookmarks(tree: chrome.bookmarks.BookmarkTreeNode[]) {
  const matches: Match[] = [];
  function visit(nodes: chrome.bookmarks.BookmarkTreeNode[], folders: string[]) {
    for (const node of nodes) {
      if (node.url)
        matches.push({
          title: node.title,
          url: node.url,
          folder: folders.slice(-2).join(' / '),
          at: node.dateAdded,
        });
      if (node.children) visit(node.children, node.title ? [...folders, node.title] : folders);
    }
  }
  visit(tree, []);
  return matches.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

export async function requirePermission(key: Library | 'sessions' | 'tabGroups') {
  const available = await chrome.permissions.contains({ permissions: [key] });
  if (!available) {
    const label = {
      bookmarks: '书签',
      history: '历史记录',
      tabs: '标签页标题',
      sessions: '最近关闭的标签页',
      tabGroups: '标签组',
    }[key];
    fail('grant_' + key, '首次使用需要允许读取' + label + '，之后可以直接说。');
  }
}

export async function lookup(
  scope: Library,
  query: string,
  windowId: number,
  period?: WindowOfTime,
): Promise<Ranked> {
  await requirePermission(scope);
  if (scope === 'bookmarks') {
    // Avoid copying a complete, potentially large library into the UI when
    // the browser can answer the common literal/most-recent case directly.
    if (!query.trim()) {
      const recent = rankMatches(fromBookmarks(await chrome.bookmarks.getRecent(24)), '');
      if (recent.hits.length) return recent;
    } else {
      const exact = await chrome.bookmarks.search(query.trim().slice(0, 128));
      const hits = rankMatches(fromBookmarks(exact), query);
      if (hits.direct || (hits.hits.length > 1 && hits.hits[0].rank! >= 97)) return hits;
    }
    const tree = await chrome.bookmarks.getTree();
    return rankMatches(fromBookmarks(tree), query);
  }
  if (scope === 'tabs') {
    const tabs = await chrome.tabs.query({ windowId });
    return rankMatches(
      tabs
        .filter((t) => !t.incognito)
        .map((t) => ({
          title: t.title || '',
          url: t.url || '',
          tabId: t.id,
          at: t.lastAccessed,
        })),
      query,
    );
  }
  const time = timeRange(period);
  const history = await chrome.history.search({
    text: query,
    maxResults: query ? 180 : 24,
    ...time,
  });
  function parse(entries: chrome.history.HistoryItem[]): Match[] {
    return entries.map((item) => ({
      title: item.title || '',
      url: item.url || '',
      at: item.lastVisitTime,
    }));
  }
  const fast = rankMatches(parse(history), query);
  if (fast.direct || !query) return fast;
  const candidates = await chrome.history.search({ text: '', maxResults: 1400, ...time });
  return rankMatches(parse([...history, ...candidates]), query);
}
