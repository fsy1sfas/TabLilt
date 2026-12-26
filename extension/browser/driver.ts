import type { Command } from '../intent/types.ts';
import type { PageJob, PageResult, TargetSummary, Scan } from '../content/protocol.ts';
import type { Binding, TabRef, View } from './page.ts';
import {
  activeTab,
  tabRef,
  bind,
  player,
  viewPage,
  checkTarget,
  clearMarks,
  pageJob,
  matches,
  delay,
} from './page.ts';
import { cancelled, reversible } from './result.ts';
import type { Confirm, Outcome } from './result.ts';
import { domain } from './privacy.ts';
import { fail } from '../shared/errors.ts';

type PageCommand = Extract<Command, { kind: 'page' }>;
type UseJob = Extract<PageJob, { op: 'use' }>;

export class Driver {
  private marks?: View;
  private markedAt = 0;
  private confirm: Confirm;
  private windowId: number;
  private last?: Binding;
  private reading?: { parts: string[]; offset: number; tab: TabRef };

  constructor(windowId: number, confirm: Confirm) {
    this.windowId = windowId;
    this.confirm = confirm;
  }

  get marked() {
    return !!this.marks && Date.now() - this.markedAt < 60000;
  }

  async active() {
    return tabRef(await activeTab(this.windowId));
  }

  async unmark() {
    if (this.marks) await this.clear();
  }

  async clear() {
    const old = this.marks?.binding ?? this.last;
    this.last = this.marks = undefined;
    if (old) await clearMarks(old);
  }

  forget() {
    this.reading = undefined;
    void this.clear();
  }

  async scan(scope: Scan, signal: AbortSignal, limit = 4000, count = 44) {
    const ref = await this.active();
    const view = await viewPage(ref, scope, signal, limit, count);
    this.last = view.binding;
    return view;
  }

  private result(binding: Binding, result: PageResult) {
    if (!result.ok) fail(result.code || 'site', result.message);
    const id = result.undo;
    return id
      ? reversible(result.message, async (s) => {
          const reply = await pageJob(binding, { op: 'undo', id }, s);
          if (!reply.ok) fail(reply.code ?? 'undo', reply.message);
          return { text: reply.message };
        })
      : { text: result.message };
  }

  async signalPage(ref: TabRef, job: PageJob, signal: AbortSignal): Promise<Outcome> {
    const binding = job.op === 'media' ? await player(ref, signal) : await bind(ref, signal);
    this.last = binding;
    const result = await pageJob(binding, job, signal);
    return this.result(binding, result);
  }

  async use(
    view: View,
    item: TargetSummary,
    action: UseJob['action'],
    signal: AbortSignal,
    text?: string,
    fromModel = false,
  ): Promise<Outcome> {
    const binding = view.binding;
    const job: UseJob = {
      op: 'use',
      stamp: view.snapshot.stamp,
      action,
      text,
      id: item.id,
      fromModel,
    };
    const start = Date.now();
    let res = await pageJob(binding, job, signal);
    if (res.code === 'confirm') {
      const approved = await this.confirm(
        {
          title: res.message,
          detail: res.preview || item.label,
          accept: action === 'write' ? '填入草稿' : '确认点击',
          site: domain(binding.url),
        },
        signal,
      );
      if (!approved) return cancelled();
      signal.throwIfAborted();
      res = await pageJob(binding, { ...job, approved: true }, signal);
    }
    const outcome: Outcome = this.result(binding, res);
    if (action !== 'point') this.marks = undefined;
    if (action === 'click' && res.changed) {
      // Some sites navigate their tab, some open a new one, others update
      // in place. Resolve the active document before planning the next step.
      if (Date.now() - start < 50) await delay(45, signal);
      const tab = await activeTab(this.windowId);
      outcome.tabId = tab.id;
      outcome.didNavigate =
        tab.id !== binding.id ||
        tab.url !== binding.url ||
        !!tab.pendingUrl ||
        tab.status === 'loading';
    }
    return outcome;
  }

  private choices(
    view: View,
    list: TargetSummary[],
    action: UseJob['action'],
    text?: string,
  ): Outcome {
    return {
      text: '有几个匹配项。说“第几个”选择，也可以直接点。',
      spoken: '要第几个？',
      choices: list
        .slice(0, 6)
        .map((item) => ({
          label: item.label,
          hint: item.destination ?? item.role,
          choose: (signal) => this.use(view, item, action, signal, text),
        })),
      localOnly: true,
    };
  }

  async results(count: number, read: boolean, signal: AbortSignal): Promise<Outcome> {
    await this.unmark();
    const view = await this.scan('results', signal, 0, Math.max(10, count));
    const entries = view.snapshot.items.slice(0, count);
    if (!entries.length) fail('missing', '暂时没找到可打开的搜索结果。可以说“显示编号”。');
    const out = this.choices(view, entries, 'click');
    const spoken = entries
      .map((entry, index) => index + 1 + '，' + entry.label.slice(0, 60))
      .join('。');
    return {
      ...out,
      text: '前 ' + entries.length + ' 个结果。接着说“打开第二个”就能选。',
      spoken: read ? spoken : '想打开第几个？',
      details: read ? '朗读搜索结果' : undefined,
    };
  }

  private async resultLink(n: number, signal: AbortSignal) {
    const start = performance.now();
    const ref = await this.active();
    while (true) {
      const view = await viewPage(ref, 'results', signal, 0, Math.max(30, n + 8));
      this.last = view.binding;
      const target = view.snapshot.items[n - 1];
      if (target) return this.use(view, target, 'click', signal);
      if (performance.now() - start > 3600) {
        if (!view.snapshot.items.length)
          fail('missing', '暂时没找到搜索结果。可以说“显示编号”再选。');
        fail(
          'missing',
          '目前找到了 ' + view.snapshot.items.length + ' 个结果，没有第 ' + n + ' 个。',
        );
      }
      await delay(300, signal);
    }
  }

  async page(cmd: PageCommand, signal: AbortSignal): Promise<Outcome> {
    if (cmd.action === 'hide') {
      await this.clear();
      return { text: '已收起标记。' };
    }
    if (cmd.action === 'mark') {
      await this.clear();
      const view = await this.scan('marks', signal, 0, 64);
      this.marks = view;
      this.markedAt = Date.now();
      const count = view.snapshot.items.length;
      if (!count) fail('missing', '当前视野没有可以标出的按钮或链接。');
      const example = count === 1 ? '一' : '二';
      return { text: '标出 ' + count + ' 个位置。可以说“点' + example + '号”。', spoken: '可以说编号了。' };
    }
    if (cmd.action === 'scroll')
      return this.signalPage(
        await this.active(),
        { op: 'scroll', amount: cmd.amount || 1, unit: cmd.unit ?? 'page' },
        signal,
      );
    if (cmd.action === 'find') {
      await this.unmark();
      return this.signalPage(await this.active(), { op: 'find', term: cmd.text || '' }, signal);
    }
    if (cmd.action === 'result') {
      await this.unmark();
      return this.resultLink(cmd.n ?? 1, signal);
    }
    if (cmd.n) {
      if (this.marks) {
        if (Date.now() - this.markedAt > 60000) {
          await this.clear();
          fail('stale', '编号已经收起，请重新说“显示编号”。');
        }
        const item = this.marks.snapshot.items[cmd.n - 1];
        if (!item) fail('missing', '没有这个编号，请看页面上的绿色数字。');
        return this.use(this.marks, item, 'click', signal);
      }
      return this.resultLink(cmd.n, signal);
    }

    await this.unmark();
    const view = await this.scan('controls', signal, 0, 150);
    const items = view.snapshot.items;
    if (cmd.action === 'nextPage' || cmd.action === 'prevPage') {
      const pattern =
        cmd.action === 'nextPage'
          ? /^(?:下一页|下页|下一页\s*[>›»]|next(?: page)?|[›»>])$/i
          : /^(?:上一页|上页|previous(?: page)?|prev|[‹«<])$/i;
      const target = items.find((x) => pattern.test(x.label));
      if (!target) fail('missing', '没找到翻页按钮。可以说“往下翻一屏”。');
      return this.use(view, target, 'click', signal);
    }
    if (cmd.action === 'write') {
      const editors = items.filter((t) =>
        ['text', 'searchbox', 'textbox', 'email', 'url', 'tel'].includes(t.role),
      );
      const current = editors.find((t) => t.focused);
      const visible = editors.filter((t) => t.visible);
      const targets = visible.length ? visible : editors;
      if (cmd.field && !/^(?:输入框|文本框|当前输入框|编辑框)$/.test(cmd.field)) {
        if (/浏览器|地址栏|密码|验证码|令牌|密钥|口令|银行卡|安全码|支付|登录/.test(cmd.field))
          fail('restricted', '浏览器地址栏和敏感字段需要你亲自操作。');
        const requested = matches(editors, cmd.field, 'editor');
        if (!requested.items.length)
          fail('missing', '没有找到“' + cmd.field + '”这个可填写的普通输入框。');
        return requested.certain
          ? this.use(view, requested.items[0], 'write', signal, cmd.text)
          : this.choices(view, requested.items, 'write', cmd.text);
      }
      if (!targets.length) fail('missing', '没找到可用的普通输入框。密码和验证码需要你自己填。');
      if (!current && targets.length > 1) return this.choices(view, targets, 'write', cmd.text);
      return this.use(view, current ?? targets[0], 'write', signal, cmd.text);
    }
    const action = cmd.action === 'point' ? 'point' : cmd.action === 'focus' ? 'focus' : 'click';
    const found = matches(items, cmd.text ?? '');
    if (!found.items.length)
      fail(
        'missing',
        '没有匹配“' + (cmd.text || '').slice(0, 40) + '”的可操作控件。可以说“显示编号”。',
      );
    if (!found.certain) return this.choices(view, found.items, action);
    return this.use(view, found.items[0], action, signal);
  }

  async read(
    target: Extract<Command, { kind: 'read' }>['target'] | 'continue',
    signal: AbortSignal,
  ): Promise<Outcome> {
    if (target !== 'continue') {
      const scope =
        target === 'selection' ? 'selection' : target === 'screen' ? 'viewport' : 'article';
      const view = await this.scan(scope, signal, target === 'title' ? 0 : 18000, 0);
      const snap = view.snapshot;
      const text =
        target === 'selection' ? snap.selection : target === 'title' ? snap.title : snap.text;
      if (!text)
        fail(
          'no_text',
          target === 'selection' ? '请先在网页中选中一段普通文字。' : '这页没有读到可朗读的文字。',
        );
      this.reading = { tab: view.binding, parts: paragraphs(text), offset: 0 };
    }
    const current = this.reading;
    if (!current) fail('no_reading', '先说“读一下这篇文章”。');
    await checkTarget(current.tab, signal);
    if (current.offset >= current.parts.length) return { text: '这一段已经读完了。' };
    const chunk = current.parts[current.offset++];
    return {
      text: chunk,
      spoken: chunk,
      localOnly: true,
      details:
        current.offset < current.parts.length
          ? '第 ' + current.offset + ' 段，共 ' + current.parts.length + ' 段 · 说“继续读”'
          : '朗读结束',
    };
  }
}

export function paragraphs(input: string, max = 310) {
  const parts: string[] = [];
  let rest = input.trim();
  while (rest.length > max) {
    const piece = rest.slice(0, max);
    const index = Math.max(
      ...['。', '！', '？', '\n', '；', '. ', '! ', '? '].map((symbol) =>
        piece.lastIndexOf(symbol),
      ),
    );
    const cut = index >= max * 0.42 ? index + 1 : max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
