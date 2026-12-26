import { fail } from '../shared/errors.ts';
import { lookup, requirePermission } from './library.ts';
import type { Match } from './library.ts';
import { checkPage, domain, restricted } from './privacy.ts';
import { activeTab, checkTarget, tabRef } from './page.ts';
import { cancelled, reversible } from './result.ts';
import type { Outcome, Confirm, Choice } from './result.ts';
import { isWeb, siteById, siteForUrl, searchURL } from '../intent/sites.ts';
import type { Command, TabAction } from '../intent/types.ts';
import type { Settings } from '../shared/settings.ts';

type Manage = Extract<
  Command,
  { kind: 'open' | 'lookup' | 'search' | 'store' | 'navigate' | 'tab' | 'zoom' }
>;

function short(text: string, n = 54) {
  const clean = text.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
  return clean.length > n ? clean.slice(0, n) + '…' : clean;
}
const tabLabel = (tab: chrome.tabs.Tab) =>
  short(tab.title || (tab.url && domain(tab.url)) || '标签页 ' + (tab.index + 1));
const dayTime = (timestamp?: number) =>
  timestamp
    ? new Date(timestamp).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

async function current(windowId: number, id: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const tab = await activeTab(windowId);
  signal.throwIfAborted();
  if (tab.id !== id) fail('changed', '你已切换标签页，已停止这一步。');
  return tab;
}

export function findDuplicates(tabs: chrome.tabs.Tab[], selected: number) {
  const kept = new Set<string>();
  const remove: chrome.tabs.Tab[] = [];
  const safe = tabs.filter((t) => isWeb(t.url) && !restricted(t.url) && !t.incognito);
  safe.sort(
    (a, b) =>
      Number(b.id === selected) - Number(a.id === selected) ||
      Number(b.pinned || b.audible) - Number(a.pinned || a.audible),
  );
  for (const tab of safe) {
    const key = tab.url!;
    if (kept.has(key) && !tab.pinned && !tab.audible && !tab.pendingUrl && tab.id !== selected)
      remove.push(tab);
    kept.add(key);
  }
  return remove;
}

export class Tabs {
  private windowId: number;
  private confirm: Confirm;
  private preferences: () => Settings;
  previousSite?: string;
  lastSearch?: string;
  lastBeforeOpen?: number;
  private followThrough?: { tabId: number; site: string; at: number };

  searchHere(tab: chrome.tabs.Tab) {
    const tracked = this.followThrough;
    if (!tracked || tab.id !== tracked.tabId || Date.now() - tracked.at > 75000) return;
    const here = siteForUrl(tab.pendingUrl || tab.url || '');
    return tracked.site === here?.id ? tracked.site : undefined;
  }

  clearContext() {
    this.followThrough = undefined;
    this.lastBeforeOpen = undefined;
    this.previousSite = this.lastSearch = undefined;
  }

  constructor(windowId: number, prefs: () => Settings, confirm: Confirm) {
    this.windowId = windowId;
    this.confirm = confirm;
    this.preferences = prefs;
  }

  private async open(
    url: string,
    label: string,
    signal: AbortSignal,
    forceNew = false,
  ): Promise<Outcome> {
    if (!isWeb(url)) fail('unsafe_link', '只能打开正常的 HTTP 或 HTTPS 网页。');
    const tab = await activeTab(this.windowId);
    signal.throwIfAborted();
    this.lastBeforeOpen = tab.id;
    const site = siteForUrl(url);
    const track = (tabId: number) => {
      this.followThrough = site?.search ? { tabId, site: site.id, at: Date.now() } : undefined;
    };
    if (
      !forceNew &&
      !this.preferences().newTabs &&
      isWeb(tab.url) &&
      !tab.pinned &&
      !restricted(tab.url)
    ) {
      await chrome.tabs.update(tab.id, { url });
      track(tab.id);
      return { text: label, tabId: tab.id, didNavigate: true };
    }
    const next = await chrome.tabs.create({
      windowId: this.windowId,
      url,
      active: true,
      openerTabId: tab.id,
    });
    const id = next.id;
    if (id === undefined) fail('open', '无法确认新标签页。');
    track(id);
    return {
      ...reversible(
        label,
        async (signal) => {
          const now = await current(this.windowId, id, signal);
          const observed = now.pendingUrl || now.url;
          if (!observed || observed !== url || now.pinned || now.audible)
            fail('changed', '网页已跳转、正在播放或已固定，请手动关闭。');
          await chrome.tabs.remove(id);
          return { text: '已关闭刚打开的标签页。' };
        },
        30000,
      ),
      tabId: id,
      didNavigate: true,
    };
  }

  private async switchTo(id: number, signal: AbortSignal, expectedUrl?: string): Promise<Outcome> {
    const before = await activeTab(this.windowId);
    const target = await chrome.tabs.get(id).catch(() => null);
    signal.throwIfAborted();
    if (
      !target ||
      target.incognito ||
      target.windowId !== this.windowId ||
      (expectedUrl && target.url !== expectedUrl)
    )
      fail('changed', '这个标签页已经发生变化。');
    if (before.id === id) return { text: '已经在这个标签页。', tabId: id };
    this.lastBeforeOpen = before.id;
    const moved = await chrome.tabs.update(id, { active: true });
    return {
      ...reversible('已切换到“' + tabLabel(moved ?? target) + '”。', async (signal) => {
        await current(this.windowId, id, signal);
        const old = await chrome.tabs.get(before.id).catch(() => null);
        if (!old || old.windowId !== this.windowId) fail('changed', '原来的标签页已关闭或移走。');
        signal.throwIfAborted();
        await chrome.tabs.update(before.id, { active: true });
        return { text: '已切回原来的标签页。', tabId: before.id };
      }),
      tabId: id,
    };
  }

  private candidate(entry: Match, history: boolean): Choice {
    return {
      label: short(entry.title, 72),
      hint: [history ? dayTime(entry.at) : entry.folder, domain(entry.url)]
        .filter(Boolean)
        .join(' · '),
      choose: (signal) =>
        entry.tabId !== undefined
          ? this.switchTo(entry.tabId, signal, entry.url)
          : this.open(entry.url, '打开了“' + short(entry.title) + '”。', signal),
    };
  }

  private async library(
    req: Extract<Command, { kind: 'lookup' }>,
    signal: AbortSignal,
  ): Promise<Outcome> {
    const { hits, direct } = await lookup(req.in, req.query, this.windowId, req.period);
    signal.throwIfAborted();
    const label = { bookmarks: '书签', history: '浏览记录', tabs: '打开的标签页' }[req.in];
    if (!hits.length)
      return {
        text: req.query
          ? '在' + label + '里没找到“' + short(req.query) + '”。'
          : '这里暂时没有可打开的' + label + '。',
        localOnly: true,
      };
    const choices = hits.map((entry) => this.candidate(entry, req.in === 'history'));
    if (direct) return choices[0].choose(signal);
    return {
      text:
        (req.query ? '找到这些可能的结果。' : '最近的' + label + '在这里。') +
        '说“第几个”就能打开。',
      spoken: '找到 ' + choices.length + ' 个。你要第几个？',
      choices,
      localOnly: true,
    };
  }

  private async bookmark(signal: AbortSignal): Promise<Outcome> {
    await requirePermission('bookmarks');
    const tab = tabRef(await activeTab(this.windowId));
    const existing = await chrome.bookmarks.search({ url: tab.url });
    signal.throwIfAborted();
    if (existing.length) return { text: '这个页面已经在书签里了。' };
    await checkTarget(tab, signal);
    const entry = await chrome.bookmarks.create({
      title: tab.title || domain(tab.url),
      url: tab.url,
    });
    return reversible('已收藏“' + short(entry.title) + '”。', async (signal) => {
      const found = (await chrome.bookmarks.get(entry.id).catch(() => []))[0];
      signal.throwIfAborted();
      if (
        !found ||
        found.url !== entry.url ||
        found.title !== entry.title ||
        found.parentId !== entry.parentId
      )
        fail('changed', '书签已经改变，已保留你的修改。');
      await chrome.bookmarks.remove(entry.id);
      return { text: '已撤销刚才的收藏。' };
    });
  }

  private async navigate(
    action: 'forward' | 'back' | 'reload',
    signal: AbortSignal,
  ): Promise<Outcome> {
    const tab = await activeTab(this.windowId);
    checkPage(tab.url);
    signal.throwIfAborted();
    try {
      if (action === 'reload') await chrome.tabs.reload(tab.id);
      else if (action === 'back') await chrome.tabs.goBack(tab.id);
      else await chrome.tabs.goForward(tab.id);
    } catch {
      fail('no_history', action === 'back' ? '没有可以返回的页面。' : '无法再前进或刷新。');
    }
    return {
      text: { forward: '已前进。', back: '已返回。', reload: '正在刷新。' }[action],
      tabId: tab.id,
      didNavigate: true,
    };
  }

  private async zoom(step: number, absolute: number | undefined, signal: AbortSignal) {
    const tab = tabRef(await activeTab(this.windowId));
    const before = await chrome.tabs.getZoom(tab.id);
    const levels = [
      0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
    ];
    const next =
      absolute ??
      (step > 0
        ? (levels.find((n) => n > before + 0.01) ?? 5)
        : (levels.findLast((n) => n < before - 0.01) ?? 0.25));
    await checkTarget(tab, signal);
    await chrome.tabs.setZoom(tab.id, next);
    return reversible('页面缩放为 ' + Math.round(next * 100) + '%。', async (signal) => {
      await checkTarget(tab, signal);
      if (Math.abs((await chrome.tabs.getZoom(tab.id)) - next) > 0.02)
        fail('changed', '已保留新的缩放比例。');
      signal.throwIfAborted();
      await chrome.tabs.setZoom(tab.id, before);
      return { text: '已恢复缩放比例。' };
    });
  }

  private async closeMany(
    action: 'others' | 'duplicates',
    tabs: chrome.tabs.Tab[],
    id: number,
    signal: AbortSignal,
  ): Promise<Outcome> {
    await requirePermission('tabs');
    const remove =
      action === 'duplicates'
        ? findDuplicates(tabs, id)
        : tabs.filter(
            (t) =>
              t.id !== id &&
              !t.pinned &&
              !t.audible &&
              !t.incognito &&
              !t.pendingUrl &&
              isWeb(t.url) &&
              !restricted(t.url),
          );
    if (!remove.length)
      return {
        text:
          action === 'duplicates' ? '没有可以关闭的重复标签页。' : '没有其他可关闭的普通标签页。',
      };
    const list = remove.slice(0, 12).map(tabLabel).join('\n');
    const allow = await this.confirm(
      {
        title: '关闭 ' + remove.length + ' 个标签页？',
        detail:
          '将保留当前页、固定标签和有声音的页面。未保存的编辑可能丢失。\n' +
          list +
          (remove.length > 12 ? '\n…' : ''),
        accept: '关闭 ' + remove.length + ' 页',
      },
      signal,
    );
    if (!allow) return cancelled();
    await current(this.windowId, id, signal);
    const now = await chrome.tabs.query({ windowId: this.windowId });
    const ids: number[] = [];
    for (const before of remove) {
      const current = now.find((t) => t.id === before.id);
      if (
        current?.id === undefined ||
        current.active ||
        current.pinned ||
        current.audible ||
        current.pendingUrl ||
        before.url !== current.url
      )
        fail('changed', '标签页发生了变化，已取消批量关闭。');
      ids.push(current.id);
    }
    signal.throwIfAborted();
    await chrome.tabs.remove(ids);
    return { text: '已关闭 ' + ids.length + ' 个标签页。' };
  }

  private async groups(action: 'group' | 'ungroup', tabs: chrome.tabs.Tab[], signal: AbortSignal) {
    await requirePermission('tabGroups');
    await requirePermission('tabs');
    if (action === 'ungroup') {
      const ids = tabs.filter((t) => t.groupId !== -1 && t.id !== undefined).map((t) => t.id!);
      if (!ids.length) return { text: '当前窗口没有标签组。' };
      if (
        !(await this.confirm(
          {
            title: '取消这个窗口的分组？',
            detail: '将移除当前窗口的标签组，所有网页都会保留。',
            accept: '取消分组',
          },
          signal,
        ))
      )
        return cancelled();
      const latest = await chrome.tabs.query({ windowId: this.windowId });
      if (
        ids.some(
          (id) =>
            !latest.some(
              (t) => t.id === id && t.groupId === tabs.find((old) => old.id === id)?.groupId,
            ),
        )
      )
        fail('changed', '标签组已变化。');
      signal.throwIfAborted();
      await chrome.tabs.ungroup(ids as [number, ...number[]]);
      return { text: '已取消分组，页面都保留了。' };
    }
    const grouped = new Map<string, number[]>();
    for (const tab of tabs) {
      if (
        tab.pinned ||
        tab.id === undefined ||
        tab.groupId !== -1 ||
        !isWeb(tab.url) ||
        restricted(tab.url)
      )
        continue;
      const key = domain(tab.url);
      const bucket = grouped.get(key) ?? [];
      bucket.push(tab.id);
      grouped.set(key, bucket);
    }
    const groups = [...grouped].filter(([, ids]) => ids.length >= 2);
    if (!groups.length) return { text: '没有同站点的未分组标签页。' };
    const made: number[] = [];
    for (const [site, ids] of groups) {
      signal.throwIfAborted();
      const id = await chrome.tabs.group({
        tabIds: ids as [number, ...number[]],
        createProperties: { windowId: this.windowId },
      });
      await chrome.tabGroups.update(id, {
        title: site,
        color: ['cyan', 'blue', 'purple', 'green', 'orange'][
          made.length % 5
        ] as chrome.tabGroups.Color,
      });
      made.push(id);
    }
    return reversible('按网站整理成 ' + made.length + ' 组。', async (signal) => {
      const now = await chrome.tabs.query({ windowId: this.windowId });
      const ids = now
        .filter(
          (t) =>
            t.id !== undefined &&
            made.includes(t.groupId) &&
            groups.some(([, v]) => v.includes(t.id!)),
        )
        .map((t) => t.id!);
      signal.throwIfAborted();
      if (ids.length) await chrome.tabs.ungroup(ids as [number, ...number[]]);
      return { text: '已撤销这次分组。' };
    });
  }

  private async tab(action: TabAction, signal: AbortSignal, n?: number): Promise<Outcome> {
    const tab = await activeTab(this.windowId);
    signal.throwIfAborted();
    if (action === 'new') {
      const made = await chrome.tabs.create({ windowId: this.windowId, active: true });
      return { text: '已打开新标签页。', tabId: made.id };
    }
    if (action === 'reopen') {
      await requirePermission('sessions');
      const entries = await chrome.sessions.getRecentlyClosed({ maxResults: 12 });
      const previous = entries.find(
        (entry) =>
          entry.tab?.sessionId &&
          !entry.tab.incognito &&
          (!entry.tab.url || (isWeb(entry.tab.url) && !restricted(entry.tab.url))),
      );
      if (!previous?.tab?.sessionId) return { text: '没有可以恢复的普通标签页。' };
      signal.throwIfAborted();
      const restored = await chrome.sessions.restore(previous.tab.sessionId);
      return { text: '已恢复最近关闭的标签页。', tabId: restored?.tab?.id, didNavigate: true };
    }
    if (action === 'close') {
      checkPage(tab.url);
      const total = await chrome.tabs.query({ windowId: this.windowId });
      if (total.length === 1) fail('last_tab', '已保留窗口中的最后一个标签页。');
      if (
        (tab.pinned || tab.audible || (tab.active && tab.status === 'loading')) &&
        !(await this.confirm(
          { title: '关闭当前页？', detail: tabLabel(tab), accept: '关闭标签页' },
          signal,
        ))
      )
        return cancelled();
      const target = await current(this.windowId, tab.id, signal);
      if (target.url !== tab.url) fail('changed', '当前页面已经变化。');
      await chrome.tabs.remove(tab.id);
      return { text: '已关闭这个标签页。' };
    }
    if (['pin', 'unpin', 'mute', 'unmute'].includes(action)) {
      const key = action === 'pin' || action === 'unpin' ? 'pinned' : 'muted';
      const was = key === 'pinned' ? tab.pinned : !!tab.mutedInfo?.muted;
      const value = action === 'pin' || action === 'mute';
      await chrome.tabs.update(tab.id, { [key]: value });
      return reversible(
        (
          {
            pin: '标签页已固定。',
            unpin: '已取消固定。',
            mute: '这个标签页已静音。',
            unmute: '已恢复标签声音。',
          } as Record<string, string>
        )[action],
        async (signal) => {
          const active = await current(this.windowId, tab.id, signal);
          if ((key === 'pinned' ? active.pinned : !!active.mutedInfo?.muted) !== value)
            fail('changed', '已保留你刚做的修改。');
          await chrome.tabs.update(tab.id, { [key]: was });
          return { text: '已恢复标签页状态。' };
        },
      );
    }
    if (action === 'duplicate') {
      checkPage(tab.url);
      const copy = await chrome.tabs.duplicate(tab.id);
      return { text: '已复制当前标签页。', tabId: copy?.id, didNavigate: true };
    }
    const tabs = (await chrome.tabs.query({ windowId: this.windowId })).sort(
      (a, b) => a.index - b.index,
    );
    signal.throwIfAborted();
    if (action === 'others' || action === 'duplicates')
      return this.closeMany(action, tabs, tab.id, signal);
    if (action === 'group' || action === 'ungroup') return this.groups(action, tabs, signal);
    if (action === 'list' || action === 'audible') {
      await requirePermission('tabs');
      const candidates = tabs.filter(
        (t) => t.id !== undefined && !t.incognito && (action !== 'audible' || t.audible),
      );
      if (!candidates.length) return { text: '没找到正在发声的标签页。' };
      if (action === 'audible' && candidates.length === 1)
        return this.switchTo(candidates[0].id!, signal);
      const choices = candidates
        .slice(0, 12)
        .map((t) => ({
          label: tabLabel(t),
          hint: '标签 ' + (t.index + 1) + ' · ' + domain(t.url),
          choose: (s: AbortSignal) => this.switchTo(t.id!, s, t.url),
        }));
      return {
        text:
          (action === 'list' ? '当前窗口有 ' : '正在发声的有 ') +
          candidates.length +
          ' 个标签页。' +
          (candidates.length > 12 ? '这里先列前 12 个。' : ''),
        choices,
        localOnly: true,
      };
    }
    const index =
      action === 'last'
        ? tabs.length - 1
        : action === 'index'
          ? (n ?? 0) - 1
          : (tab.index + (action === 'next' ? 1 : -1) + tabs.length) % tabs.length;
    const target = tabs[index];
    if (target?.id === undefined) fail('missing', '这个窗口只有 ' + tabs.length + ' 个标签页。');
    return this.switchTo(target.id, signal);
  }

  async run(cmd: Manage, signal: AbortSignal): Promise<Outcome> {
    signal.throwIfAborted();
    switch (cmd.kind) {
      case 'open':
        return this.open(cmd.url, '已打开' + cmd.name + '。', signal);
      case 'search': {
        const address = searchURL(cmd.site, cmd.query);
        if (!address) fail('search', '请说出要搜索的关键词。');
        this.previousSite = cmd.site;
        this.lastSearch = cmd.query;
        return this.open(
          address,
          '在' + siteById(cmd.site)!.name + '搜索“' + short(cmd.query) + '”。',
          signal,
        );
      }
      case 'lookup':
        return this.library(cmd, signal);
      case 'store':
        return this.bookmark(signal);
      case 'navigate':
        return this.navigate(cmd.action, signal);
      case 'tab':
        return this.tab(cmd.action, signal, cmd.n);
      case 'zoom':
        return this.zoom(cmd.step, cmd.absolute, signal);
    }
  }
}
