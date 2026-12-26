import { Accounts } from './accounts.ts';
import { publicIssue } from '../shared/errors.ts';
import type { Job, RpcResult } from '../shared/rpc.ts';

const accounts = new Accounts();
const controllers = new Map<string, AbortController>();
const send = (result: RpcResult) => self.postMessage(result);

async function run(req: Job) {
  const { id, tabId } = req;
  switch (req.method) {
    case 'begin':
      return accounts.begin(tabId, req.data.client, req.data.renewal);
    case 'accept':
      return accounts.accept(tabId, req.data.query);
    case 'abandon':
      return accounts.abandon(tabId);
    case 'state':
      return accounts.state();
    case 'remember':
      return accounts.remember(req.data.client);
    case 'unlock':
      return accounts.unlock(req.data.client);
    case 'select':
      return accounts.select(req.data.client);
    case 'welcomed':
      return accounts.welcomed(req.data.client);
    case 'signOut':
      return accounts.signOut(req.data.client, req.data.forget);
    case 'models':
      return accounts.models(req.data.client, req.data.refresh);
    case 'resume':
      return accounts.resume(req.data.client);
    case 'infer': {
      const controller = new AbortController();
      controllers.set(id, controller);
      try {
        return await accounts.infer(
          req.data,
          controller,
          (delta) => send({ id, delta }),
          () => send({ id, started: true }),
        );
      } finally {
        controllers.delete(id);
      }
    }
    case 'cancel':
      controllers.get(id)?.abort();
      return;
  }
}

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const result = await run(data);
    if (data.method !== 'cancel') send({ id: data.id, result });
  } catch (e) {
    send({ id: data.id, issue: publicIssue(e) });
  } finally {
    if (!['state', 'cancel', 'infer', 'models'].includes(data.method)) send({ changed: true });
  }
};
