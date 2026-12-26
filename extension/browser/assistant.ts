import { Fault, fail } from '../shared/errors.ts';
import type { Settings } from '../shared/settings.ts';
import type { Counters } from '../shared/journal.ts';
import { deleteNote, saveNote } from '../shared/journal.ts';
import type { PublicState } from '../auth/accounts.ts';
import type { AccountStatus } from '../cloud/account.ts';
import { rpc } from '../shared/rpc.ts';
import { route, visualTarget } from '../intent/route.ts';
import { siteForUrl } from '../intent/sites.ts';
import type { Command } from '../intent/types.ts';
import type { Inference } from '../cloud/request.ts';
import { checkedCommand, parseStep, routeOnly } from '../cloud/planner.ts';
import {
  activeTab,
  canShareUrl,
  checkTarget,
  delay,
  picture,
  tabRef,
  viewPage,
  waitForTab,
  whileCurrent,
} from './page.ts';
import type { View } from './page.ts';
import { packPage, passages, usefulBudget } from './context.ts';
import type { PageSummary } from './context.ts';
import { domain, redact, restricted, seemsSecret } from './privacy.ts';
import { Tabs } from './tabs.ts';
import { Driver } from './driver.ts';
import type { Confirm, Outcome, UndoAction, Choice } from './result.ts';
import { reversible } from './result.ts';

type Question = Extract<Command, { kind: 'ask' }>;
export type Sharing = Question['view'];
export type Source = 'call' | 'clip' | 'text';
export interface RunOptions {
  source: Source;
  share?: Sharing;
}
export interface Hooks {
  settings: () => Settings;
  progress: (text: string) => void;
  delta: (text: string, speak: boolean) => void;
  account: AccountStatus;
  confirm: Confirm;
  count: (change: Partial<Counters>) => void;
  panel: (name: 'notes' | 'help' | 'privacy' | 'usage') => void;
  control: (name: 'quiet' | 'hangup' | 'clear') => void;
  pinned: (value: string) => void;
}

type Recall = { request: string; answer: string };
type Reference = { data: PageSummary; label: string; url: string };
const contentRequired = (view: Sharing) =>
  ['text', 'picture', 'selection', 'compare'].includes(view);
const privacyCap = 2700;

function contextScope(ask: Question) {
  if (ask.view === 'selection') return 'selection';
  if (
    /正文|全篇|全文|文章|整页|通篇|从头|扼要|摘要|总结|概括|全文|要点|保修|售后|退货|退款|有什么规定|规则|截止|安装步骤|如何安装|隐私政策|全文|提到了|原文|article|summari[sz]e/i.test(
      ask.text,
    )
  )
    return 'article';
  return 'viewport';
}

function intentLabel(command: Command): string {
  switch (command.kind) {
    case 'lookup':
      return { bookmarks: '在书签中查找', history: '在历史记录中查找', tabs: '查找标签页' }[
        command.in
      ];
    case 'search':
      return '正在搜索';
    case 'open':
      return '正在打开网页';
    case 'ask':
      return '正在理解你的问题';
    case 'media':
      return '正在操作播放器';
    case 'read':
      return '正在提取文字';
    case 'page':
      return command.action === 'result' ? '查找搜索结果' : '正在查看当前页';
    case 'tab':
      return '正在处理标签页';
    case 'store':
      return '正在收藏';
    default:
      return '正在处理';
  }
}

function previewContext(value: string) {
  const data = JSON.parse(value) as PageSummary & { pages?: PageSummary[] };
  return (data.pages ?? [data])
    .map((p) =>
      [
        p.site,
        p.title,
        p.excerpt,
        p.selected,
        p.partial ? '（仅含片段）' : '',
        ...(p.controls ?? []).map(([id, role, label]) => id + ' · ' + role + ' · ' + label),
        ...(p.centersPct ?? []).map(
          ([id, x, y]) => '位置 ' + id + ' · 横 ' + x + '% 纵 ' + y + '%',
        ),
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n——\n\n');
}

export class Assistant {
  private hooks: Hooks;
  private windowId: number;
  readonly tabs: Tabs;
  readonly driver: Driver;
  private log: Recall[] = [];
  private lastAnswer = '';
  private choiceSet?: { items: Choice[]; expires: number; after: Command[]; options: RunOptions };
  private undo?: UndoAction;
  private references: Reference[] = [];
  private activeProfile = '';
  private inCall = false;
  private calls = 0;
  private profileListener: () => void;

  constructor(windowId: number, hooks: Hooks) {
    this.windowId = windowId;
    this.hooks = hooks;
    this.tabs = new Tabs(windowId, hooks.settings, hooks.confirm);
    this.driver = new Driver(windowId, hooks.confirm);
    this.activeProfile = hooks.account.state.selected;
    this.profileListener = () => this.onAccount(hooks.account.state);
    hooks.account.addEventListener('change', this.profileListener);
  }

  private onAccount(state: PublicState) {
    if (
      this.activeProfile !== state.selected ||
      !state.accounts.find((p) => p.client === state.selected)?.connected
    ) {
      this.activeProfile = state.selected;
      this.log = [];
      this.lastAnswer = '';
    }
  }

  call(enabled: boolean) {
    if (this.inCall !== enabled) this.calls = 0;
    this.inCall = enabled;
  }
  get usedInCall() {
    return this.calls;
  }
  get canUndo() {
    return !!this.undo && this.undo.until > Date.now();
  }

  private pin(value?: Reference) {
    if (!value) this.references = [];
    else {
      const others = this.references.filter((p) => p.url !== value.url);
      if (others.length >= 3)
        fail('pin_full', '已记住三页，可同时比较这三页和当前页。请先移除一页再添加。');
      this.references = [...others, value];
    }
    this.reportPins();
  }

  private reportPins() {
    this.hooks.pinned(
      this.references.length > 1
        ? this.references.length + ' 个页面'
        : (this.references[0]?.label ?? ''),
    );
  }
  pins() {
    return this.references.map((item) => ({ label: item.label, site: item.data.site }));
  }
  removePin(index: number) {
    if (Number.isSafeInteger(index) && index >= 0) this.references.splice(index, 1);
    this.reportPins();
  }

  clear() {
    this.log = [];
    this.lastAnswer = '';
    this.choiceSet = undefined;
    this.undo = undefined;
    this.tabs.clearContext();
    this.driver.forget();
    this.pin();
  }

  destroy() {
    this.clear();
    this.hooks.account.removeEventListener('change', this.profileListener);
  }

  async run(raw: string, options: RunOptions, signal: AbortSignal): Promise<Outcome> {
    const text = raw.trim();
    if (!text || text.length > 4200) fail('input', '请把指令控制在 4200 字以内。');
    if (seemsSecret(text)) fail('secret', '检测到可能的密钥、密码或验证码，没有发送或填入。');
    const tab = await activeTab(this.windowId);
    const prefs = this.hooks.settings();
    const canChoose = this.choiceSet && this.choiceSet.expires > Date.now();
    const search = this.tabs.searchHere(tab) ?? prefs.search;
    const tasks = route(text, {
      search,
      voice: options.source !== 'text',
      choices: !!canChoose,
      marked: this.driver.marked,
      previousSite: this.tabs.previousSite,
      lastSearch: this.tabs.lastSearch,
      shortcuts: prefs.shortcuts,
      here: tab.url ? siteForUrl(tab.url)?.id : undefined,
    });
    if (!tasks.length) fail('empty', '请再说一遍。');
    if (tasks[0].kind === 'choice') return this.pick(tasks[0].n, signal);
    this.choiceSet = undefined;
    signal.throwIfAborted();
    const first = tasks[0];
    if (
      first.kind === 'ask' &&
      !first.act &&
      ['auto', 'text'].includes(first.view) &&
      this.references.some((p) => p.url !== tab.url) &&
      /哪[一个款家].{0,10}(?:更|好|值|适合|便宜|划算)|(?:对比|比较)一下|差多少钱|有何区别|有什么区别/.test(
        text,
      ) &&
      !/仅(?:看|用)|只看|不用对比|不用比较|不比较/.test(text)
    )
      first.view = 'compare';
    if (options.share !== undefined && options.share !== 'auto' && first.kind !== 'control') {
      return this.model({ kind: 'ask', text, view: options.share, act: false }, options, signal);
    }
    if (
      prefs.mode === 'chat' &&
      first.kind !== 'ask' &&
      first.kind !== 'control' &&
      first.kind !== 'notes' &&
      first.kind !== 'saveNote' &&
      first.kind !== 'pinPage' &&
      first.kind !== 'forgetPage' &&
      !tasks.some((t) => t.kind === 'ask')
    ) {
      return this.model({ kind: 'ask', text, view: 'none', act: true }, options, signal, tasks);
    }
    return this.sequence(tasks, options, signal);
  }

  private setChoices(outcome: Outcome, after: Command[], options: RunOptions) {
    this.choiceSet = outcome.choices?.length
      ? { items: outcome.choices, expires: Date.now() + 85000, after, options }
      : undefined;
  }

  async pick(n: number, signal: AbortSignal): Promise<Outcome> {
    const stored = this.choiceSet;
    if (!stored || stored.expires < Date.now()) fail('expired', '这组候选已过期，请重新查找。');
    const item = stored.items[n - 1];
    if (!item) fail('missing', '请从 1 到 ' + stored.items.length + ' 中选一个。');
    this.choiceSet = undefined;
    signal.throwIfAborted();
    const outcome = await item.choose(signal);
    this.undo = outcome.undo;
    this.hooks.count({ local: 1 });
    if (!stored.after.length || outcome.choices) {
      this.setChoices(outcome, stored.after, stored.options);
      return outcome;
    }
    await this.settle(outcome, signal);
    return this.sequence(stored.after, stored.options, signal);
  }

  async back(signal: AbortSignal): Promise<Outcome> {
    if (!this.undo || this.undo.until < Date.now()) fail('undo', '没有可安全撤销的上一步。');
    const operation = this.undo;
    this.undo = undefined;
    return operation.run(signal);
  }

  private async settle(outcome: Outcome, signal: AbortSignal) {
    signal.throwIfAborted();
    if (outcome.didNavigate && outcome.tabId !== undefined) {
      this.hooks.progress('等待新页面');
      await waitForTab(outcome.tabId, signal);
    } else await delay(90, signal);
  }

  private async sequence(
    tasks: Command[],
    options: RunOptions,
    signal: AbortSignal,
    modelApproved = false,
  ) {
    let last: Outcome = { text: '' };
    const notes: string[] = [];
    for (const [index, command] of tasks.entries()) {
      signal.throwIfAborted();
      const step = tasks.length > 1 ? index + 1 + ' / ' + tasks.length + ' · ' : '';
      this.hooks.progress(step + intentLabel(command));
      try {
        if (command.kind === 'ask') last = await this.model(command, options, signal);
        else {
          last = await this.local(command, signal);
          if (!modelApproved) this.hooks.count({ local: 1 });
        }
      } catch (e) {
        if (
          e instanceof Fault &&
          e.code === 'missing' &&
          command.kind === 'page' &&
          command.action === 'click' &&
          !!command.text &&
          this.hooks.account.ready &&
          this.hooks.settings().mode === 'smart'
        ) {
          const target = command.text + '按钮';
          const visual = visualTarget(target) && this.hooks.settings().sharePicture;
          last = await this.model(
            {
              kind: 'ask',
              text: '在这一页点击' + command.text,
              view: visual ? 'picture' : 'text',
              act: true,
            },
            options,
            signal,
          );
        } else throw e;
      }
      signal.throwIfAborted();
      if (command.kind !== 'control' && command.kind !== 'ask') this.undo = last.undo;
      if (last.choices?.length) {
        this.setChoices(last, tasks.slice(index + 1), options);
        break;
      }
      if (last.text === '已取消。') break;
      if (index < tasks.length - 1) {
        notes.push(last.text.slice(0, 140));
        await this.settle(last, signal);
      }
    }
    if (notes.length) last.details = [...notes, last.details].filter(Boolean).join('\n');
    return last;
  }

  private async local(command: Exclude<Command, Question>, signal: AbortSignal): Promise<Outcome> {
    switch (command.kind) {
      case 'choice':
        return this.pick(command.n, signal);
      case 'control': {
        const action = command.action;
        if (action === 'continue') return this.driver.read('continue', signal);
        if (action === 'undo') return this.back(signal);
        if (action === 'stop' || action === 'cancel') {
          await this.driver.clear();
          return { text: '已停下。', spoken: '' };
        }
        if (action === 'clear') {
          this.clear();
          this.hooks.control('clear');
          return { text: '已清空对话。', spoken: '' };
        }
        if (action === 'quiet' || action === 'hangup') {
          this.hooks.control(action);
          return { text: action === 'quiet' ? '已暂停聆听。' : '通话结束。', spoken: '' };
        }
        this.hooks.panel(action);
        return { text: '已打开面板。', spoken: '' };
      }
      case 'notes':
        this.hooks.panel('notes');
        return { text: '已打开摘记。', spoken: '' };
      case 'saveNote': {
        let text = this.lastAnswer,
          source = '声页回复';
        if (command.source !== 'reply') {
          const selection = command.source === 'selection';
          const view = await this.driver.scan(selection ? 'selection' : 'article', signal, 7500, 0);
          text = selection ? view.snapshot.selection : view.snapshot.text;
          source = view.snapshot.title || domain(view.binding.url);
        }
        signal.throwIfAborted();
        const note = await saveNote(source, text);
        return reversible('已存到本机摘记。', async (s) => {
          s.throwIfAborted();
          await deleteNote(note.id);
          return { text: '已撤销摘记。' };
        });
      }
      case 'pinPage': {
        const view = await this.driver.scan('article', signal, 18000, 0);
        if (!view.snapshot.text && !view.snapshot.selection)
          fail('no_text', '这里没有可记住的网页文字。');
        const label = view.snapshot.title || domain(view.binding.url);
        this.pin({
          label,
          url: view.binding.url,
          data: packPage(view, '价格 对比 参数 规格', 4200, false, !!view.snapshot.selection),
        });
        return {
          text: '已临时记住“' + label.slice(0, 52) + '”。换一页后说“和刚才的对比”。',
          spoken: '记住了。换一页就能比较。',
          localOnly: true,
        };
      }
      case 'forgetPage':
        this.pin();
        return { text: '已移除对比页。' };
      case 'page':
        return this.driver.page(command, signal);
      case 'results':
        return this.driver.results(command.count, command.read, signal);
      case 'read':
        return this.driver.read(command.target, signal);
      case 'media':
        return this.driver.signalPage(
          await this.driver.active(),
          { op: 'media', action: command.action, value: command.value },
          signal,
        );
      case 'tab':
      case 'store':
      case 'lookup':
      case 'open':
      case 'search':
      case 'navigate':
      case 'zoom':
        if (command.kind !== 'zoom' && command.kind !== 'store') await this.driver.unmark();
        return this.tabs.run(command, signal);
    }
  }

  private async compare(view: View, signal: AbortSignal, settings: Settings) {
    if (this.references.length) {
      const others = this.references.filter((p) => p.url !== view.binding.url);
      if (!others.length)
        fail('choose_reference', '你还在刚才记住的页面。换一页再说“和刚才的对比”。');
      for (const p of others) canShareUrl(p.url, settings.sharePrivate);
      return others;
    }
    const list = (await chrome.tabs.query({ windowId: this.windowId })).filter(
      (t) => t.id !== view.binding.id && !t.incognito && t.url && !restricted(t.url),
    );
    const other =
      list.find((t) => t.id === this.tabs.lastBeforeOpen) ??
      (list.length === 1 ? list[0] : undefined);
    if (!other)
      fail('choose_reference', '请先在要对比的另一页说“记住这页”。我不会猜要读哪个标签页。');
    const ref = tabRef(other);
    canShareUrl(ref.url, settings.sharePrivate);
    const previous = await viewPage(ref, 'article', signal, 17000, 0, true);
    if (!previous.snapshot.text)
      fail('no_text', '没有读到另一页的正文，请先在那一页选中要比较的内容并记住它。');
    return [
      {
        data: packPage(previous, '价格 对比 参数', privacyCap, false),
        label: previous.snapshot.title || domain(ref.url),
        url: ref.url,
      },
    ];
  }

  private async context(ask: Question, signal: AbortSignal, settings: Settings, step: number) {
    const kind = step > 0 ? 'text' : ask.view;
    const routing = ask.act && step === 0 && routeOnly(ask.text);
    if (!contentRequired(kind) || routing) return {};
    if (kind === 'picture' && !settings.sharePicture)
      fail(
        'share_picture',
        '需要查看当前标签页画面。允许后，只在你提出看图或看界面的请求时发送一张缩略图。',
      );
    if (kind !== 'picture' && !settings.shareText)
      fail('share_text', '要回答这个问题，需要把这页的相关文字交给你选择的 GPT。');
    const tab = await this.driver.active();
    canShareUrl(tab.url, settings.sharePrivate);
    this.hooks.progress(kind === 'picture' ? '截取当前标签页' : '读取网页片段');
    if (kind === 'picture') {
      const image = await whileCurrent(tab, signal, (s) => picture(tab, s));
      const view = await viewPage(
        tab,
        settings.shareText ? 'viewport' : 'controls',
        signal,
        settings.shareText ? 4400 : 0,
        ask.act && settings.shareText ? 36 : 0,
      );
      const context = settings.shareText
        ? JSON.stringify(packPage(view, ask.text, 920, ask.act, false, ask.act))
        : undefined;
      return { image, context, view, source: domain(tab.url) + ' · 一张缩略图' };
    }
    const scope = kind === 'compare' ? 'article' : step === 0 ? contextScope(ask) : 'viewport';
    const cap = kind === 'compare' ? privacyCap : usefulBudget(ask.text, scope, ask.act);
    const view = await viewPage(
      tab,
      scope,
      signal,
      scope === 'article' ? 20000 : Math.max(cap, 6200),
      ask.act ? 42 : 0,
    );
    const snap = view.snapshot;
    if (!snap.text && !snap.items.length && !snap.selection)
      fail('no_text', '当前页没读到文字。可以用“看当前画面”分析图片或图表。');
    const selection =
      kind === 'selection' ||
      (!ask.act && !!snap.selection && /这段|这句|这几个字|划出|选出/.test(ask.text));
    const packed = packPage(view, ask.text, cap, ask.act, selection);
    let context = JSON.stringify(packed);
    let source =
      domain(tab.url) +
      ' · ' +
      (selection ? '选中文字' : scope === 'article' ? '正文片段' : '可见内容') +
      ' ' +
      packed.excerpt.length +
      ' 字';
    if (kind === 'compare') {
      const others = await this.compare(view, signal, settings);
      const amount = others.length + 1;
      const cap = Math.floor(6800 / amount);
      const pages = [...others.map((previous) => previous.data), packed].map((item) => {
        const excerpt = passages(item.excerpt, ask.text, cap);
        return {
          ...item,
          excerpt: excerpt.text,
          partial: excerpt.partial || item.partial,
          selected: undefined,
        };
      });
      context = JSON.stringify({ pages, currentPage: amount });
      source =
        (amount === 2 ? '两页' : amount + ' 页') + '对比 · ' + pages.map((p) => p.site).join(' / ');
    }
    return { view, context, source };
  }

  private async model(
    ask: Question,
    options: RunOptions,
    signal: AbortSignal,
    matched?: Command[],
  ): Promise<Outcome> {
    const settings = this.hooks.settings();
    const { account } = this.hooks;
    this.hooks.progress('准备订阅模型');
    const identity = await account.ensure(settings, signal);
    const voice = options.source !== 'text';
    const steps = ask.act ? settings.steps : 1;
    let previous: Outcome | undefined;
    const seen = new Set<string>();
    const sources = new Set<string>();
    for (let i = 0; i < steps; i++) {
      signal.throwIfAborted();
      if (this.inCall && this.calls >= settings.perCall)
        fail(
          'budget',
          '已达到这次通话设置的 ' + settings.perCall + ' 次模型请求上限。本地口令仍然可用。',
        );
      const { view, context, image, source } = await this.context(ask, signal, settings, i);
      if (source) sources.add(source);
      const canRoute = !view && !matched && ask.act;
      const recent = this.log.slice(-3);
      while (recent.length > 1 && JSON.stringify(recent).length > 2100) recent.shift();
      const history = matched || ask.view === 'none' ? undefined : JSON.stringify(recent);
      const prompt =
        ask.text +
        (previous ? '\n已完成的操作：' + previous.text.slice(0, 160) + '。请依据新内容继续。' : '');
      const request: Inference = {
        ...identity,
        prompt,
        history: history === '[]' ? undefined : history,
        context,
        image,
        canAct: ask.act,
        matched: !!matched && i === 0,
        canRoute,
        voice,
        style: settings.style,
      };
      if (view && settings.preview) {
        const accepted = await this.hooks.confirm(
          {
            title: '将这些内容发给 GPT？',
            detail: context ? previewContext(context) : '只发送截图和你的提问。',
            image,
            site: source,
            accept: '确认发送',
          },
          signal,
        );
        if (!accepted) return { text: '已取消。', spoken: '' };
      }
      const latest = this.hooks.settings();
      if (
        latest.mode === 'offline' ||
        (image && !latest.sharePicture) ||
        (context && !latest.shareText) ||
        (settings.sharePrivate && !latest.sharePrivate)
      )
        fail('changed', '分享权限已改变，本次请求已取消。');
      if (view) await checkTarget(view.binding, signal);
      this.hooks.progress(
        '等待 ' +
          (account.models.find((m) => m.id === identity.selection.model)?.name ??
            identity.selection.model),
      );
      const requestOnce = (current: AbortSignal) =>
        rpc('infer', request, {
          signal: current,
          onStart: () => {
            if (this.inCall) this.calls++;
            this.hooks.count({ requests: 1, pictures: image ? 1 : 0 });
          },
          onText: (delta) => this.hooks.delta(delta, !ask.act),
        });
      const reply = view
        ? await whileCurrent(view.binding, signal, requestOnce)
        : await requestOnce(signal);
      if (reply.usage) this.hooks.count({ ...reply.usage, metered: 1 });
      if (view) await checkTarget(view.binding, signal);
      signal.throwIfAborted();
      if (!reply.call) {
        this.lastAnswer = reply.text;
        this.log.push({ request: redact(ask.text, 300), answer: redact(reply.text, 550) });
        if (this.log.length > 4) this.log.shift();
        return { text: reply.text, details: [...sources].join(' · '), undo: previous?.undo };
      }
      if (!ask.act) fail('action_denied', '这次只允许回答问题。');
      const step = parseStep(reply.call, view, !!matched && i === 0, canRoute);
      const onlyPoint =
        /(?:标出|圈出|指一下|高亮|指出|指给我|只看位置|highlight|point out)/i.test(ask.text) &&
        !/(?:然后|再|并)(?:点击|点开|打开|填写|输入)/.test(ask.text);
      if (onlyPoint && !['highlight', 'find', 'scroll'].includes(step.kind))
        fail('action_denied', '本次只允许标出位置，已忽略其他动作。');
      if (
        step.kind === 'fill' &&
        !/(?:填|写|输入|草拟|打字|键入|录入|回复|draft|fill|type|write)/i.test(ask.text)
      )
        fail('action_denied', '这次没有要求填写网页，已忽略输入动作。');
      const key = JSON.stringify([
        step.kind,
        step.target,
        step.text,
        view?.snapshot.items.find((t) => t.id === step.target)?.label,
        view?.binding.url,
      ]);
      if (seen.has(key)) fail('loop', '这一步正在重复，已停下。');
      seen.add(key);
      this.hooks.progress('核对操作目标');
      switch (step.kind) {
        case 'matched':
          return this.sequence(matched!, options, signal, true);
        case 'command': {
          const cmd = checkedCommand(step.text, ask.text, settings.search);
          if (cmd.kind === 'ask') fail('invalid_command', '这一步无法安全执行。');
          previous = await this.local(cmd, signal);
          break;
        }
        case 'scroll': {
          const amount = ['up', 'top'].includes(step.text) ? -1 : 1;
          previous = await this.driver.signalPage(
            view!.binding,
            { op: 'scroll', amount, unit: ['up', 'down'].includes(step.text) ? 'page' : 'end' },
            signal,
          );
          break;
        }
        case 'find':
          previous = await this.driver.signalPage(
            view!.binding,
            { op: 'find', term: step.text },
            signal,
          );
          break;
        default: {
          const item = view!.snapshot.items.find((t) => t.id === step.target)!;
          previous = await this.driver.use(
            view!,
            item,
            step.kind === 'highlight' ? 'point' : step.kind === 'fill' ? 'write' : step.kind,
            signal,
            step.kind === 'fill' ? step.text : undefined,
            true,
          );
        }
      }
      this.undo = previous.undo;
      if (previous.choices) this.setChoices(previous, [], options);
      if (
        !step.inspect ||
        i + 1 === steps ||
        previous.choices ||
        previous.text === '已取消。' ||
        step.kind === 'fill' ||
        (step.kind === 'command' && previous.localOnly)
      )
        return {
          ...previous,
          details: [...sources, step.inspect && i + 1 === steps ? '已到单条指令的请求上限' : '']
            .filter(Boolean)
            .join(' · '),
        };
      await this.settle(previous, signal);
    }
    return previous ?? fail('empty', '没有可执行的步骤。');
  }
}
