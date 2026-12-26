import { Fault, fail, isRecord, readString } from '../shared/errors.ts';

export const usagePage = 'https://chatgpt.com/settings/usage';

type ProviderError = {
  status: number;
  code: string;
  param: string;
  requestId: string;
  shape: string;
};
const safeField = (v: unknown) =>
  typeof v === 'string' && /^[a-zA-Z0-9_.:[\]-]{1,100}$/.test(v) ? v : '';

export function providerError(response: Response, body: unknown): ProviderError {
  const data = isRecord(body) ? body : {};
  const payload = isRecord(data.error) ? data.error : data;
  return {
    status: response.status,
    code: safeField(payload.code) || safeField(data.error),
    param: safeField(payload.param),
    requestId: safeField(response.headers.get('x-request-id')),
    shape: isRecord(data.error)
      ? 'error'
      : typeof data.detail === 'string'
        ? 'detail'
        : typeof data.error === 'string'
          ? 'oauth'
          : 'other',
  };
}

export function asFault(e: ProviderError): Fault {
  const suffix = e.requestId ? ' · ' + e.requestId : '';
  const make = (code: string, msg: string) => new Fault(code, msg + suffix);
  switch (e.code) {
    case 'subscription_sharing_usage_limit_exceeded':
      return make('limit', '声页或 ChatGPT 的用量已达上限。请在 ChatGPT 用量设置里查看。');
    case 'subscription_sharing_user_not_eligible':
      return make('not_eligible', '当前账号或工作区未开放订阅共享，仍可使用本地功能。');
    case 'subscription_sharing_invalid_user':
      return make('sign_in', '无法验证这个订阅账号，请重新连接。');
    case 'chatpass_v2_scope_not_authorized':
    case 'chatpass_v2_invalid_authorization_context':
      return make('consent', '尚未获得订阅使用权限，请在账号设置中重新授权。');
    case 'subscription_sharing_unsupported_capability':
    case 'unsupported_parameter':
    case 'unsupported_value':
      return make(
        'capability',
        '当前订阅模型不支持这项设置' +
          (e.param ? '（' + e.param + '）' : '') +
          '，请更换模型或思考等级。',
      );
    case 'subscription_sharing_route_not_supported':
      return make('route', '服务暂不支持这项订阅请求。');
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return make('busy', '暂时无法确认订阅用量。没有更改你的登录，请稍后再试。');
    case 'invalid_grant':
      return make('auth_expired', '这次授权已失效，请重新登录。');
    case 'invalid_client':
      return make('invalid_client', '账号注册信息不可用，请在设置里重新添加账号。');
  }
  if (e.status === 401)
    return make('sign_in', 'ChatGPT 未接受当前授权，请检查订阅权限并重新连接。');
  if (e.status === 403) return make('blocked', '当前工作区、地区或服务策略不允许这个请求。');
  if (e.status === 429) return make('limited', '请求受限，请稍后再试或查看 ChatGPT 用量。');
  if (e.status >= 500) return make('busy', '服务暂时不可用，已保留登录。请稍后再试。');
  return make(
    'server',
    '本次请求未完成' +
      (e.code ? '（' + e.code + '）' : e.status >= 400 ? '（HTTP ' + e.status + '）' : '') +
      '。',
  );
}

export async function contact(url: string, options: RequestInit = {}, timeout = 22000) {
  const deadline = AbortSignal.timeout(timeout);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  try {
    return await fetch(url, {
      ...options,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    signal.throwIfAborted();
    if (err instanceof Fault) throw err;
    fail('network', '连不上 OpenAI。请检查网络，或继续使用本地口令。');
  }
}

export async function parseBody(res: Response): Promise<unknown> {
  const body = await res.json().catch(() => null);
  if (body === null && res.ok) fail('bad_response', '服务返回的内容不完整，请稍后再试。');
  return body;
}

export async function jsonRequest(url: string, options: RequestInit = {}) {
  const res = await contact(url, options);
  const body = await parseBody(res);
  if (!res.ok) throw asFault(providerError(res, body));
  return body;
}

export type Meter = { input: number; output: number; cached: number; reasoning: number };
export type Call = { name: string; args: string };
export type Reply = { text: string; call?: Call; usage?: Meter };

export function parseMeter(raw: unknown): Meter | undefined {
  if (!isRecord(raw)) return;
  const number = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? Number(v) : 0);
  const input = number(raw.input_tokens),
    output = number(raw.output_tokens);
  const cached = number(
    isRecord(raw.input_tokens_details) ? raw.input_tokens_details.cached_tokens : 0,
  );
  const reasoning = number(
    isRecord(raw.output_tokens_details) ? raw.output_tokens_details.reasoning_tokens : 0,
  );
  return { input, output, cached, reasoning };
}

function parseOutput(raw: unknown): Pick<Reply, 'text' | 'call'> {
  if (!Array.isArray(raw)) return { text: '' };
  let text = '',
    call: Call | undefined;
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (item.type === 'function_call') {
      if (
        (item.namespace != null && item.namespace !== 'browser') ||
        call ||
        item.name !== 'step' ||
        typeof item.arguments !== 'string' ||
        item.arguments.length > 4000
      )
        fail('invalid_steps', '模型给出的步骤无法核实，未执行。');
      call = { name: item.name, args: item.arguments };
    } else if (item.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (isRecord(part) && part.type === 'output_text') text += readString(part.text, 12000);
        if (isRecord(part) && part.type === 'refusal') text += readString(part.refusal, 12000);
      }
    }
  }
  return { text, call };
}

// Decode UTF-8 incrementally. An SSE frame, its CRLF terminator and even a
// single multibyte character may all be split over different network chunks.
export async function* sseData(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = '',
    data: string[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      if (done) pending += '\n\n';
      let start = 0;
      for (let i = 0; i < pending.length; i++) {
        const ch = pending[i];
        if (ch !== '\n' && ch !== '\r') continue;
        if (ch === '\r' && i === pending.length - 1 && !done) break;
        const line = pending.slice(start, i);
        if (ch === '\r' && pending[i + 1] === '\n') i++;
        start = i + 1;
        if (!line) {
          if (data.length) yield data.join('\n');
          data = [];
          size = 0;
        } else if (line.startsWith('data:')) {
          size += line.length;
          if (size > 2_000_000) fail('too_large', '响应过长，已停止。');
          data.push(line.slice(line[5] === ' ' ? 6 : 5));
        }
      }
      pending = pending.slice(start);
      if (pending.length > 2_000_000) fail('too_large', '响应过长，已停止。');
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function streamReply(
  response: Response,
  onText: (delta: string) => void,
  signal?: AbortSignal,
): Promise<Reply> {
  if (!response.ok) throw asFault(providerError(response, await parseBody(response)));
  if (!response.body) fail('empty', '没有收到回复。');
  let text = '';
  const finished: unknown[] = [];
  try {
    for await (const frame of sseData(response.body)) {
      signal?.throwIfAborted();
      if (!frame || frame === '[DONE]') continue;
      let event: unknown;
      try {
        event = JSON.parse(frame);
      } catch {
        fail('invalid_stream', '收到无法读取的流式回复，未执行任何新步骤。');
      }
      if (!isRecord(event)) continue;
      const final = isRecord(event.response) ? event.response : {};
      switch (event.type) {
        case 'response.output_text.delta':
        case 'response.refusal.delta':
          if (typeof event.delta === 'string') {
            text += event.delta;
            if (text.length > 12000) fail('too_large', '回复超过长度上限，已停止。');
            onText(event.delta);
          }
          break;
        case 'response.output_item.done':
          finished.push(event.item);
          break;
        case 'response.failed':
        case 'error':
          throw asFault(providerError(response, event.type === 'error' ? event : final));
        case 'response.incomplete':
          fail('incomplete', '回复未完成，已放弃这一步操作。');
        case 'response.completed': {
          if (final.status && final.status !== 'completed')
            fail('incomplete', '模型没有完成这次回复。');
          const result = parseOutput(Array.isArray(final.output) ? final.output : finished);
          const answer = (result.text || text).trim();
          if (!answer && !result.call) fail('empty', '模型没有给出可用结果。');
          if (answer.length > 12000) fail('too_large', '回复过长，已停止。');
          return { text: answer, call: result.call, usage: parseMeter(final.usage) };
        }
      }
    }
  } catch (e) {
    signal?.throwIfAborted();
    if (e instanceof Fault) throw e;
    fail('interrupted', '连接中断，已停止本次操作。');
  }
  fail('interrupted', '回复提前断开，已放弃这一步操作。');
}
