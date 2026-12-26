import '../voice/host.ts';
import { sessionPort } from '../shared/rpc.ts';
import type { Job, RpcResult } from '../shared/rpc.ts';

const session = new Worker('session.js', { type: 'module', name: 'TabLilt session' });
const connections = new Set<chrome.runtime.Port>();
const jobs = new Map<string, chrome.runtime.Port>();
const uiMethods = new Set([
  'state',
  'remember',
  'unlock',
  'select',
  'welcomed',
  'signOut',
  'models',
  'resume',
  'infer',
]);

function send(port: chrome.runtime.Port, data: RpcResult) {
  try {
    port.postMessage(data);
  } catch {
    /* a closing tab has no recipient */
  }
}

session.onmessage = ({ data }: MessageEvent<RpcResult>) => {
  if ('changed' in data) {
    for (const port of connections) send(port, data);
    return;
  }
  const port = jobs.get(data.id);
  if (!port) return;
  send(port, data);
  if (data.delta === undefined && !data.started) jobs.delete(data.id);
};
session.onerror = () => {
  for (const port of connections) port.disconnect();
  window.close();
};

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== sessionPort) return;
  const sender = port.sender;
  if (!sender?.url || sender.id !== chrome.runtime.id || (sender.frameId && sender.frameId !== 0)) {
    port.disconnect();
    return;
  }
  const path = sender.url.split(/[?#]/, 1)[0];
  const tabId = sender.tab?.id ?? -1;
  const allowed =
    path === chrome.runtime.getURL('sign-in.html') && tabId >= 0
      ? new Set(['begin', 'abandon'])
      : path === chrome.runtime.getURL('return.html') && tabId >= 0
        ? new Set(['accept', 'remember', 'welcomed', 'models'])
        : ['panel.html', 'welcome.html'].some((page) => path === chrome.runtime.getURL(page))
          ? uiMethods
          : null;
  if (!allowed) {
    port.disconnect();
    return;
  }
  connections.add(port);
  port.onMessage.addListener((job: Job) => {
    if (job.method === 'cancel') {
      if (jobs.get(job.id) === port) {
        jobs.delete(job.id);
        session.postMessage({ id: job.id, method: 'cancel', tabId });
      }
      return;
    }
    if (
      !allowed.has(job.method) ||
      typeof job.id !== 'string' ||
      jobs.has(job.id) ||
      jobs.size > 64
    ) {
      send(port, {
        id: job.id,
        issue: { code: 'unavailable', message: '当前窗口不能执行这一步。' },
      });
      return;
    }
    jobs.set(job.id, port);
    session.postMessage({ ...job, tabId });
  });
  port.onDisconnect.addListener(() => {
    connections.delete(port);
    for (const [id, owner] of jobs)
      if (owner === port) {
        session.postMessage({ id, method: 'cancel', tabId });
        jobs.delete(id);
      }
  });
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (
    sender.id === chrome.runtime.id &&
    !sender.tab &&
    msg?.kind === 'abandon' &&
    Number.isSafeInteger(msg.tabId)
  ) {
    session.postMessage({ id: crypto.randomUUID(), method: 'abandon', tabId: msg.tabId, data: {} });
  }
});
