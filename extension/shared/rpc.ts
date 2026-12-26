import type { PublicState } from '../auth/accounts.ts';
import type { Inference } from '../cloud/request.ts';
import type { Reply } from '../cloud/transport.ts';
import type { ModelInfo } from '../cloud/catalog.ts';
import type { Issue } from './errors.ts';
import { Fault } from './errors.ts';

export type Methods = {
  begin: [{ client?: string; renewal?: boolean }, { url: string; redirect: string }];
  accept: [
    { query: string },
    { client: string; subscribed: boolean; remembered: boolean; welcome: boolean },
  ];
  abandon: [{}, void];
  state: [{}, PublicState];
  remember: [{ client: string }, void];
  unlock: [{ client: string }, void];
  select: [{ client: string }, void];
  welcomed: [{ client: string }, void];
  signOut: [{ client: string; forget: boolean }, { revoked: boolean }];
  resume: [{ client: string }, void];
  models: [{ client: string; refresh?: boolean }, ModelInfo[]];
  infer: [Inference, Reply];
};
export type Method = keyof Methods;
export type RpcRequest = { [K in Method]: { id: string; method: K; data: Methods[K][0] } }[Method];
export type Job = (RpcRequest | { id: string; method: 'cancel' }) & { tabId: number };
export type RpcResult =
  | { id: string; result?: unknown; issue?: Issue; delta?: string; started?: boolean }
  | { changed: true };

interface Options {
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  onStart?: () => void;
}
interface Waiter extends Options {
  done: (value: unknown) => void;
  fail: (error: Error) => void;
}
export const sessionPort = 'tablilt.private.session.1';
let active: chrome.runtime.Port | undefined;
let opening: Promise<chrome.runtime.Port> | undefined;
const pending = new Map<string, Waiter>();
export const accountEvents = new EventTarget();

async function open() {
  const ok = await chrome.runtime.sendMessage({ kind: 'wake' });
  if (ok !== true) throw new Fault('startup', '无法启动页面内的连接，请重新打开扩展。');
  const port = chrome.runtime.connect({ name: sessionPort });
  port.onMessage.addListener((msg: RpcResult) => {
    if ('changed' in msg) {
      accountEvents.dispatchEvent(new Event('change'));
      return;
    }
    const entry = pending.get(msg.id);
    if (!entry) return;
    if (msg.started) {
      entry.onStart?.();
      return;
    }
    if (msg.delta !== undefined) {
      entry.onText?.(msg.delta);
      return;
    }
    if (msg.issue) entry.fail(new Fault(msg.issue.code, msg.issue.message));
    else entry.done(msg.result);
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== active) return;
    active = undefined;
    for (const entry of pending.values())
      entry.fail(new Fault('disconnected', '连接已关闭，未完成的操作已停止。请重试。'));
  });
  active = port;
  return port;
}

export async function rpc<K extends Method>(
  method: K,
  data: Methods[K][0],
  options: Options = {},
): Promise<Methods[K][1]> {
  options.signal?.throwIfAborted();
  const port =
    active ??
    (await (opening ??= open().finally(() => {
      opening = undefined;
    })));
  options.signal?.throwIfAborted();
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    function abort() {
      try {
        port.postMessage({ id, method: 'cancel' });
      } catch {
        /* disconnected */
      }
      cleanup();
      reject(new DOMException('Stopped', 'AbortError'));
    }
    function cleanup() {
      pending.delete(id);
      options.signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
    }
    const timer = setTimeout(() => {
      try {
        port.postMessage({ id, method: 'cancel' });
      } catch {
        /* disconnected */
      }
      cleanup();
      reject(new Fault('timeout', '等待超时，已停止这次请求。'));
    }, 125000);
    pending.set(id, {
      ...options,
      done: (v) => {
        cleanup();
        resolve(v as Methods[K][1]);
      },
      fail: (e) => {
        cleanup();
        reject(e);
      },
    });
    options.signal?.addEventListener('abort', abort, { once: true });
    try {
      port.postMessage({ id, method, data });
    } catch {
      cleanup();
      reject(new Fault('disconnected', '连接意外关闭，请重新打开面板。'));
    }
  });
}
