import type { PublicState, PublicProfile } from '../auth/accounts.ts';
import type { Settings } from '../shared/settings.ts';
import { selectModel } from './catalog.ts';
import { rpc, accountEvents } from '../shared/rpc.ts';
import { fail, publicIssue } from '../shared/errors.ts';
import type { Issue } from '../shared/errors.ts';

export function chosen(state: PublicState): PublicProfile | undefined {
  return state.accounts.find((account) => account.client === state.selected);
}

export class AccountStatus extends EventTarget {
  state: PublicState = { selected: '', accounts: [], models: [], signingIn: false };
  loading = false;
  issue?: Issue;
  private seq = 0;

  get active() {
    return chosen(this.state);
  }
  get models() {
    return this.state.models;
  }
  get ready() {
    return this.active?.subscribed && this.models.length > 0;
  }

  constructor() {
    super();
    accountEvents.addEventListener('change', () => void this.refresh());
    window.addEventListener('focus', () => {
      if (this.state.signingIn || !this.active?.connected) void this.refresh();
    });
  }

  private changed() {
    this.dispatchEvent(new Event('change'));
  }

  selection(settings: Settings) {
    return selectModel(this.models, settings.models[this.state.selected]);
  }

  async refresh(force = false) {
    const id = ++this.seq;
    this.loading = true;
    this.issue = undefined;
    try {
      const state = await rpc('state', {});
      if (id !== this.seq) return;
      this.state = state;
      this.changed();
      if (chosen(state)?.subscribed && (force || !state.models.length)) {
        const catalog = await rpc('models', { client: state.selected, refresh: force });
        if (id !== this.seq) return;
        state.models = catalog;
      }
    } catch (e) {
      if (id === this.seq) this.issue = publicIssue(e);
    } finally {
      if (id === this.seq) {
        this.loading = false;
        this.changed();
      }
    }
  }

  async ensure(settings: Settings, signal: AbortSignal) {
    signal.throwIfAborted();
    if (settings.mode === 'offline')
      fail('offline', '仅本地模式已开启。切到智能模式后可使用 ChatGPT。');
    if (!this.ready && !this.issue) await this.refresh();
    signal.throwIfAborted();
    if (this.issue && !this.models.length) fail(this.issue.code, this.issue.message);
    const active = this.active;
    if (!active?.connected) {
      if (active?.issue) fail(active.issue.code, active.issue.message);
      fail('sign_in', '这一步需要理解内容。请连接 ChatGPT 订阅，普通浏览器口令仍可直接使用。');
    }
    if (!active.subscribed) fail('consent', '已登录，尚未授权使用 ChatGPT 订阅。');
    return { profile: this.state.selected, selection: this.selection(settings) };
  }

  async signIn(client?: string, consent = false) {
    const params = new URLSearchParams();
    if (client) params.set('client', client);
    if (consent) params.set('consent', '1');
    if (this.state.signingIn) {
      const { authTab } = await chrome.storage.session.get('authTab');
      if (typeof authTab === 'number') {
        const tab = await chrome.tabs.update(authTab, { active: true }).catch(() => null);
        if (tab) {
          await chrome.windows.update(tab.windowId, { focused: true });
          return;
        }
      }
    }
    await chrome.tabs.create({
      url: chrome.runtime.getURL('sign-in.html') + '#' + params.toString(),
    });
  }
}
