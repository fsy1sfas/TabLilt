import type { JSONWebKeySet } from 'jose';
import {
  canUsePlan,
  invalidRefresh,
  ISSUER,
  parseCredentials,
  readCallback,
  refreshForm,
  RESOURCE,
  SIGN_IN_TTL,
  startAuthorization,
  verifyIdentity,
} from './protocol.ts';
import type { Authorization, Credentials } from './protocol.ts';
import { loadRegistry, saveRegistry, readSession, writeSession, takeKeyfile } from './keyfile.ts';
import type { Profile, Registry } from './keyfile.ts';
import { parseCatalog, requireModel } from '../cloud/catalog.ts';
import type { ModelInfo } from '../cloud/catalog.ts';
import { responseBody } from '../cloud/request.ts';
import type { Inference } from '../cloud/request.ts';
import {
  contact,
  jsonRequest,
  parseBody,
  providerError,
  asFault,
  streamReply,
} from '../cloud/transport.ts';
import { fail, Fault, isRecord, publicIssue } from '../shared/errors.ts';
import type { Issue } from '../shared/errors.ts';

export type PublicProfile = {
  client: string;
  label: string;
  connected: boolean;
  subscribed: boolean;
  remembered: boolean;
  welcomed: boolean;
  issue?: Issue;
};
export type PublicState = {
  selected: string;
  accounts: PublicProfile[];
  models: ModelInfo[];
  signingIn: boolean;
};
type Live = {
  session?: Credentials;
  issue?: Issue;
  catalog?: ModelInfo[];
  limited?: boolean;
};
const tokenURL = ISSUER + '/api/accounts/oauth/token';

export class Accounts {
  private ready: Promise<Registry>;
  private live = new Map<string, Live>();
  private pending?: Authorization;
  private requests = new Map<AbortController, string>();
  private serialized: Promise<void> = Promise.resolve();
  private revocationURL?: string;

  constructor() {
    this.ready = this.restore();
  }

  private async restore() {
    const registry = await loadRegistry();
    for (const profile of registry.profiles) {
      const live: Live = {};
      this.live.set(profile.client, live);
      if (profile.file) {
        try {
          live.session = await readSession(profile);
        } catch (e) {
          live.issue = this.fileIssue(e);
        }
      }
    }
    return registry;
  }

  private fileIssue(e: unknown): Issue {
    return e instanceof Fault
      ? publicIssue(e)
      : { code: 'file_locked', message: '无法访问本机登录文件，请重新选择或连接账号。' };
  }

  // The provider rotates refresh tokens. Serialize credential-changing operations
  // across all extension windows, without blocking cancellation of an inference.
  private locked<T>(fn: (registry: Registry) => Promise<T>): Promise<T> {
    const run = this.serialized.then(async () => fn(await this.ready));
    this.serialized = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private lookup(registry: Registry, id: string) {
    const profile = registry.profiles.find((p) => p.client === id);
    if (!profile) fail('sign_in', '请先连接 ChatGPT 账号。');
    const live = this.live.get(id);
    if (!live) fail('sign_in', '请重新连接 ChatGPT 账号。');
    return { profile, live };
  }

  private cancel(id?: string) {
    for (const [controller, profile] of this.requests) {
      if (!id || id === profile) controller.abort();
    }
  }

  private expired() {
    if (this.pending && Date.now() - this.pending.started > SIGN_IN_TTL) this.pending = undefined;
  }

  async state(): Promise<PublicState> {
    const db = await this.ready;
    this.expired();
    return {
      selected: db.selected,
      signingIn: !!this.pending,
      models: this.live.get(db.selected)?.catalog ?? [],
      accounts: db.profiles.map((p) => {
        const live = this.live.get(p.client);
        const active =
          !!live?.session && (live.session.expires > Date.now() || !!live.session.refresh);
        return {
          client: p.client,
          label: p.label,
          remembered: !!p.file,
          connected: active,
          subscribed: active && canUsePlan(live?.session),
          welcomed: !!p.welcomed,
          issue: live?.issue,
        };
      }),
    };
  }

  async begin(tabId: number, id?: string, renewal = false) {
    return this.locked(async (db) => {
      this.expired();
      if (this.pending) fail('signing_in', '已有一个授权窗口，请先完成或关闭它。');
      const profile = id ? this.lookup(db, id).profile : undefined;
      // Never put an ID token in a navigable or history-bearing URL.
      const account = profile
        ? { client: profile.client, subject: profile.subject, label: profile.label }
        : undefined;
      const { pending, url } = await startAuthorization({ tabId, host: db.host, account, renewal });
      this.pending = pending;
      return { url, redirect: pending.redirect };
    });
  }

  abandon(tabId: number) {
    if (this.pending?.tabId === tabId) this.pending = undefined;
  }

  private async identity(token: string, client: string, nonce?: string, subject?: string) {
    const keys = await jsonRequest(ISSUER + '/.well-known/jwks.json');
    if (!isRecord(keys) || !Array.isArray(keys.keys))
      fail('identity', '未能获取 OpenAI 登录校验信息。');
    return verifyIdentity(token, client, keys as unknown as JSONWebKeySet, nonce, subject);
  }

  async accept(tabId: number, query: string) {
    return this.locked(async (db) => {
      const pending = this.pending;
      if (!pending || pending.tabId !== tabId) fail('auth_expired', '没有与本窗口匹配的登录请求。');
      this.pending = undefined;
      const { client, form } = readCallback(pending, tabId, query);
      const existing = db.profiles.find((p) => p.client === client);
      const tokenResponse = await jsonRequest(tokenURL, { method: 'POST', body: form });
      const creds = parseCredentials(tokenResponse);
      const verified = await this.identity(
        creds.identity,
        client,
        pending.nonce,
        pending.expected?.subject || existing?.subject,
      );
      const profile: Profile = existing ?? verified;
      Object.assign(profile, verified);
      const live: Live = { session: creds };
      await this.persist(profile, live);
      if (!existing) db.profiles.push(profile);
      this.cancel();
      this.live.set(client, live);
      db.selected = client;
      await saveRegistry(db);
      return {
        subscribed: canUsePlan(creds),
        client,
        remembered: !!profile.file,
        welcome: canUsePlan(creds) && !profile.welcomed,
      };
    });
  }

  private async persist(profile: Profile, live: Live) {
    if (!profile.file) return;
    try {
      await writeSession(profile, live.session);
      live.issue = undefined;
    } catch (e) {
      live.issue = this.fileIssue(e);
    }
  }

  async remember(id: string) {
    return this.locked(async (db) => {
      const { profile, live } = this.lookup(db, id);
      if (!live.session) fail('sign_in', '登录后才能记住账号。');
      const file = await takeKeyfile(id);
      await writeSession({ ...profile, file }, live.session, true);
      if (profile.file) await writeSession(profile).catch(() => {});
      profile.file = file;
      live.issue = undefined;
      await saveRegistry(db);
    });
  }

  async unlock(id: string) {
    return this.locked(async (db) => {
      const { profile, live } = this.lookup(db, id);
      if (live.session) await writeSession(profile, live.session);
      else live.session = await readSession(profile);
      live.issue = undefined;
      if (!live.session) fail('sign_in', '请重新登录。');
      this.cancel();
      db.selected = id;
      await saveRegistry(db);
    });
  }

  async select(id: string) {
    return this.locked(async (db) => {
      this.lookup(db, id);
      if (db.selected !== id) this.cancel();
      db.selected = id;
      await saveRegistry(db);
    });
  }

  async welcomed(id: string) {
    return this.locked(async (db) => {
      const { profile } = this.lookup(db, id);
      profile.welcomed = true;
      await saveRegistry(db);
    });
  }

  private async revoke(client: string, token: string) {
    for (let n = 0; n < 2; n++) {
      try {
        if (!this.revocationURL) {
          const oidc = await jsonRequest(ISSUER + '/.well-known/openid-configuration', {
            signal: AbortSignal.timeout(4500),
          });
          if (
            !isRecord(oidc) ||
            oidc.issuer !== ISSUER ||
            typeof oidc.revocation_endpoint !== 'string' ||
            new URL(oidc.revocation_endpoint).origin !== ISSUER
          )
            return false;
          this.revocationURL = oidc.revocation_endpoint;
        }
        const body = new URLSearchParams({
          client_id: client,
          token_type_hint: 'refresh_token',
          token,
        });
        const res = await contact(this.revocationURL, { method: 'POST', body }, 5500);
        if (res.status < 500) return res.status === 200;
      } catch {
        /* a single bounded retry on sign out */
      }
      if (!n) await new Promise((r) => setTimeout(r, 600));
    }
    return false;
  }

  private async clear(profile: Profile, live: Live) {
    live.session = undefined;
    live.catalog = undefined;
    live.issue = undefined;
    live.limited = false;
    this.cancel(profile.client);
    if (profile.file) {
      // Even if the file isn't mounted, dropping the non-extractable key makes
      // the old ciphertext unusable from this installation.
      await writeSession(profile).catch(() => {});
      delete profile.file;
    }
  }

  async signOut(id: string, forget: boolean) {
    this.cancel(id);
    return this.locked(async (db) => {
      const { profile, live } = this.lookup(db, id);
      if (this.pending?.expected?.client === id) this.pending = undefined;
      const revoked = live.session?.refresh
        ? await this.revoke(id, live.session.refresh)
        : !profile.file && !live.session;
      await this.clear(profile, live);
      if (forget) {
        db.profiles = db.profiles.filter((p) => p.client !== id);
        this.live.delete(id);
        if (db.selected === id) db.selected = db.profiles[0]?.client || '';
      }
      await saveRegistry(db);
      return { revoked };
    });
  }

  private async authorize(db: Registry, id: string) {
    if (db.selected !== id) fail('account_changed', '账号已切换，请重新发出指令。');
    const { profile, live } = this.lookup(db, id);
    const old = live.session;
    if (!old) fail('sign_in', '请先用 ChatGPT 登录并允许使用订阅。');
    if (!canUsePlan(old)) fail('consent', '这个账号只授权了登录。请在设置里允许使用订阅。');
    const now = Date.now();
    if (
      old.expires > now + 60000 ||
      (old.expires > now && (old.refreshAfter > now || !old.refresh))
    )
      return { live, access: old.access };
    if (!old.refresh) fail('sign_in', '本次登录已到期，请重新连接。');
    if (old.refreshAfter > now) fail('refresh_later', '暂时无法续期，请检查系统时间或稍后重试。');
    const res = await contact(tokenURL, { method: 'POST', body: refreshForm(id, old.refresh) });
    const body = await parseBody(res);
    if (!res.ok) {
      const issue = providerError(res, body);
      if (invalidRefresh.has(issue.code)) {
        await this.clear(profile, live);
        await saveRegistry(db);
        fail('sign_in', '登录已过期或已撤销，请重新连接。');
      }
      throw asFault(issue);
    }
    const next = parseCredentials(body, old);
    if (next.identity !== old.identity)
      await this.identity(next.identity, id, undefined, profile.subject);
    live.session = next;
    await this.persist(profile, live);
    if (!canUsePlan(next)) {
      live.catalog = undefined;
      fail('consent', '这个账号已不再授权使用订阅。');
    }
    return { live, access: next.access };
  }

  async models(id: string, refresh = false) {
    return this.locked(async (db) => {
      if (db.selected !== id) fail('account_changed', '账号已切换，请重新选择。');
      const cached = this.lookup(db, id).live;
      if (cached.catalog?.length && canUsePlan(cached.session) && !refresh) return cached.catalog;
      const { live, access } = await this.authorize(db, id);
      const body = await jsonRequest(RESOURCE + '/models', {
        headers: { Authorization: 'Bearer ' + access },
      });
      live.catalog = parseCatalog(body);
      return live.catalog;
    });
  }

  async resume(id: string) {
    return this.locked(async (db) => {
      this.lookup(db, id).live.limited = false;
    });
  }

  async infer(
    req: Inference,
    abort: AbortController,
    emit: (delta: string) => void,
    started: () => void,
  ) {
    const signal = abort.signal;
    this.requests.set(abort, req.profile);
    try {
      const { access, live } = await this.locked(async (db) => {
        signal.throwIfAborted();
        const auth = await this.authorize(db, req.profile);
        if (auth.live.limited) fail('limit', '已暂停订阅请求，请先查看用量，确认后再恢复。');
        requireModel(auth.live.catalog ?? [], req.selection, !!req.image);
        return auth;
      });
      signal.throwIfAborted();
      const body = JSON.stringify(responseBody(req));
      started();
      const response = await contact(
        RESOURCE + '/responses',
        {
          method: 'POST',
          body,
          signal,
          headers: {
            Authorization: 'Bearer ' + access,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
        },
        90000,
      );
      try {
        const reply = await streamReply(response, emit, signal);
        signal.throwIfAborted();
        if (!req.canAct && reply.call)
          fail('action_denied', '这次只允许回答问题，已忽略操作建议。');
        return reply;
      } catch (e) {
        if (e instanceof Fault && e.code === 'limit') live.limited = true;
        throw e;
      }
    } finally {
      this.requests.delete(abort);
    }
  }
}
