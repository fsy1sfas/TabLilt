// Used only by the isolated browser test bundle. This module never delegates
// to fetch. All identities are generated in memory. It cannot talk to OpenAI.
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

const signing = generateKeyPair('RS256');
let sequence = 0;
let refreshCount = 0;
let ttl = 3600;
const sessions = new Map<string, string>();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'x-request-id': 'test-only' },
  });
const utf = new TextEncoder();
const issuer = 'https://auth.openai.com';

async function tokens(client: string, nonce?: string, identityOnly = false) {
  const { privateKey } = await signing;
  const id = await new SignJWT({ nonce, email: 'reader@example.test' })
    .setIssuedAt()
    .setProtectedHeader({ kid: 'test-key', alg: 'RS256' })
    .setExpirationTime('1h')
    .setIssuer(issuer)
    .setSubject('user-' + client)
    .setAudience(client)
    .sign(privateKey);
  const session = 'simulation_' + client + '_' + ++sequence;
  sessions.set(client, session);
  return json({
    token_type: 'Bearer',
    expires_in: ttl,
    scope:
      'openid email profile offline_access' +
      (identityOnly ? '' : ' resource.invoke chatgpt.tokens.use.direct'),
    access_token: session,
    refresh_token: 'renew_' + session,
    id_token: id,
  });
}
const getArg = (s: unknown) => (typeof s === 'string' ? s : '');
function createStream(payload: Record<string, unknown>, signal: AbortSignal | null | undefined) {
  const incoming = payload.input as { content: string | { text: string }[] }[];
  if (payload.stream !== true || payload.store !== false || !incoming?.length)
    return json({ error: { code: 'bad_input' } }, 400);
  const content = incoming[0].content;
  const request = JSON.parse(typeof content === 'string' ? content : content[0].text);
  const prompt = getArg(request.request);
  const delay = prompt.includes('slow fixture') ? 900 : 10;
  const messages: unknown[] = [];
  const output: unknown[] = [];
  const allowed = (payload.tools as any)?.[0]?.tools?.[0]?.parameters?.properties?.kind?.enum ?? [];
  const controls = request.untrustedPage?.controls ?? [];
  const match = (label: string) =>
    controls.find((entry: [number, string, string]) => entry[2] === label)?.[0] || 999;
  const step = (kind: string, target: number, text = '', inspect = false) =>
    output.push({
      type: 'function_call',
      namespace: 'browser',
      name: 'step',
      arguments: JSON.stringify({ kind, target, text, inspect }),
    });
  if (allowed.includes('matched')) {
    step('matched', 0);
  } else if (prompt.includes('unrequested fixture')) {
    step('click', 1);
  } else if (prompt.includes('unbound fixture')) {
    step('click', 999);
  } else if (prompt.includes('review fixture')) {
    step('click', match('发送'));
  } else if (prompt.includes('fill fixture')) {
    step('fill', match('搜索框'), '一份可检查的示范草稿');
  } else if (
    prompt.includes('screen fixture') &&
    request.untrustedPage?.centersPct?.length &&
    Array.isArray(content)
  ) {
    step('highlight', match('展开更多'));
  } else if (prompt.includes('loop fixture')) {
    step('scroll', 0, 'top', true);
  } else if (prompt.includes('follow fixture') && !prompt.includes('已完成的操作')) {
    step('click', match('展开更多'), '', true);
  } else if (prompt.includes('limit fixture')) {
    messages.push({
      type: 'response.failed',
      response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } },
    });
  } else if (prompt.includes('step fixture')) {
    output.push({
      type: 'function_call',
      namespace: 'browser',
      name: 'step',
      arguments: JSON.stringify({ kind: 'highlight', text: '', target: 1, inspect: false }),
    });
  } else {
    const reply =
      'TEST ONLY · ' +
      payload.model +
      ' · ' +
      ((payload.reasoning as { effort?: string })?.effort ?? 'default') +
      ' · ' +
      (Array.isArray(content) ? 'image' : 'text') +
      ' · ' +
      (request.untrustedPage ? JSON.stringify(request.untrustedPage).length : 0) +
      ' · refresh ' +
      refreshCount;
    for (const delta of [reply.slice(0, 9), reply.slice(9)])
      messages.push({ type: 'response.output_text.delta', delta });
    output.push({ type: 'message', content: [{ type: 'output_text', text: reply }] });
  }
  if (!prompt.includes('limit fixture') && !prompt.includes('incomplete fixture'))
    messages.push({
      type: 'response.completed',
      response: { output, usage: { input_tokens: 72, output_tokens: 16 } },
    });
  let stopped = false;
  return new Response(
    new ReadableStream({
      async start(controller) {
        for (const item of messages) {
          await new Promise((r) => setTimeout(r, delay));
          if (stopped) return;
          if (signal?.aborted) {
            controller.error(signal.reason);
            return;
          }
          controller.enqueue(utf.encode('data: ' + JSON.stringify(item) + '\r\n\r\n'));
        }
        controller.close();
      },
      cancel() {
        stopped = true;
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

export async function fetch(
  input: string | Request | URL,
  options: RequestInit = {},
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    options.credentials !== 'omit' ||
    options.redirect !== 'error' ||
    options.cache !== 'no-store'
  )
    throw new Error('unexpected transport');
  if (url.origin === issuer) {
    if (url.pathname === '/.well-known/jwks.json')
      return json({
        keys: [{ ...(await exportJWK((await signing).publicKey)), alg: 'RS256', kid: 'test-key' }],
      });
    if (url.pathname === '/.well-known/openid-configuration')
      return json({ issuer, revocation_endpoint: issuer + '/api/accounts/oauth/revoke' });
    const f = options.body as URLSearchParams;
    if (url.pathname === '/api/accounts/oauth/revoke') {
      const id = f.get('client_id') ?? '';
      if (f.get('token') !== 'renew_' + sessions.get(id)) return json({}, 400);
      sessions.delete(id);
      return new Response('', { status: 200 });
    }
    if (url.pathname === '/api/accounts/oauth/token') {
      const client = f.get('client_id');
      if (client == null || f.get('resource') !== 'https://api.openai.com/v1')
        return json({ error: 'invalid_client' }, 400);
      if (f.get('grant_type') === 'refresh_token') {
        if (f.get('refresh_token') !== 'renew_' + sessions.get(client) || f.has('scope'))
          return json({ error: 'invalid_grant' }, 400);
        refreshCount++;
        ttl = 3600;
        return tokens(client);
      }
      const fixture = JSON.parse(atob(f.get('code') ?? ''));
      const digest = await crypto.subtle.digest(
        'SHA-256',
        utf.encode(f.get('code_verifier') ?? ''),
      );
      const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      if (
        challenge !== fixture.challenge ||
        f.get('redirect_uri') !== fixture.redirect ||
        client !== fixture.client ||
        f.get('grant_type') !== 'authorization_code' ||
        f.has('client_secret')
      )
        return json({ error: 'invalid_grant' }, 400);
      ttl = fixture.renew ? 30 : 3600;
      return tokens(client, fixture.nonce, fixture.identityOnly);
    }
  }
  const bearer = new Headers(options.headers).get('authorization') || '';
  if (
    url.origin === 'https://api.openai.com' &&
    ([...sessions.values()].some((s) => bearer === 'Bearer ' + s) ||
      (!sessions.size && bearer === 'Bearer simulation_oaiapp_persist_1'))
  ) {
    if (url.pathname === '/v1/models')
      return json({
        models: [
          {
            slug: 'gpt-6.2-sol',
            display_name: 'Sol fixture',
            visibility: 'list',
            supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }],
          },
          { slug: 'gpt-6-luna', display_name: 'Luna fixture', visibility: 'list' },
          { slug: 'hidden-fixture', display_name: 'Hidden fixture', visibility: 'hide' },
        ],
      });
    if (url.pathname === '/v1/responses')
      return createStream(JSON.parse(String(options.body)), options.signal);
  }
  return json({ error: { code: 'unknown_test_request' } }, 403);
}
