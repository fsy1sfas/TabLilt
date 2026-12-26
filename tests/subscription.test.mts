import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT, exportJWK } from 'jose';
import {
  ISSUER,
  canUsePlan,
  parseCredentials,
  readCallback,
  returnRule,
  startAuthorization,
  verifyIdentity,
  refreshForm,
} from '../extension/auth/protocol.ts';
import { seal, unseal } from '../extension/auth/keyfile.ts';
import { parseCatalog, selectModel, requireModel } from '../extension/cloud/catalog.ts';
import { streamReply, asFault, providerError } from '../extension/cloud/transport.ts';
import { responseBody } from '../extension/cloud/request.ts';
const registration = { client: 'oaiapp_example', subject: 'sample', label: '测试账号' };
const fixture = {
  access: 'access-fixture',
  refresh: 'refresh-fixture',
  identity: 'id-fixture',
  expires: 12345,
  refreshAfter: 0,
  scopes: [],
};
const start = () => startAuthorization({ tabId: 83, host: 'urn:uuid:' + crypto.randomUUID() });
test('public client uses a fresh PKCE + state + nonce, and only our own callback tab', async () => {
  const { pending, url } = await start();
  const q = new URL(url).searchParams;
  assert.equal(q.get('client_id'), 'dynamic_agent_client');
  assert.equal(q.get('agent_name_hint'), 'TabLilt');
  assert.equal(q.get('resource'), 'https://api.openai.com/v1');
  assert.match(q.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(
    q.get('code_challenge'),
    Buffer.from(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pending.verifier)),
    ).toString('base64url'),
  );
  assert.notEqual(pending.nonce, pending.state);
  assert.notEqual(pending.verifier, (await start()).pending.verifier);
  const rule = returnRule(83, pending.redirect, 'chrome-extension://sample/return.html');
  assert.deepEqual(rule.condition.tabIds, [83]);
  assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
  const match = new RegExp(rule.condition.regexFilter);
  assert(match.test(pending.redirect + '?state=one'));
  assert(!match.test(pending.redirect + '/fake?state=one'));
  assert(!match.test(pending.redirect.replace('127.0.0.1', '127x0y0z1') + '?state=one'));
  const cb = 'client_id=oaiapp_sample&code=abc&state=' + pending.state;
  const grant = readCallback(pending, 83, cb);
  assert.equal(grant.client, 'oaiapp_sample');
  assert.equal(grant.form.get('redirect_uri'), pending.redirect);
  assert.equal(grant.form.get('code_verifier'), pending.verifier);
  assert(!grant.form.has('client_secret'));
  assert(!refreshForm(grant.client, 'example').has('scope'));
  for (const bad of [
    cb + '&code=another',
    cb + '&state=',
    cb.replace(pending.state, 'wrong'),
    cb.replace('oaiapp_sample', 'dynamic_agent_client'),
    cb.replace('client_id=', 'missing='),
  ])
    assert.throws(() => readCallback(pending, 83, bad));
  assert.throws(() => readCallback(pending, 84, cb), { code: 'auth_expired' });
  assert.throws(() => readCallback(pending, 83, cb, pending.started + 700000), {
    code: 'auth_expired',
  });
  assert.throws(
    () => readCallback(pending, 83, 'state=' + pending.state + '&error=access_denied'),
    { code: 'auth_denied' },
  );
});
test('returning registration stays bound to the selected account', async () => {
  const { url, pending } = await startAuthorization({
    tabId: 84,
    host: 'demo',
    account: registration,
  });
  const q = new URL(url).searchParams;
  assert.equal(q.get('client_id'), registration.client);
  assert(!q.has('agent_name_hint'));
  assert(!q.has('prompt'));
  const callback = 'code=abc&state=' + pending.state;
  assert.equal(readCallback(pending, 84, callback).client, registration.client);
  assert.throws(() => readCallback(pending, 84, callback + '&client_id=other'), {
    code: 'auth_registration',
  });
});
test('verify a signed fixture with the expected issuer, audience, nonce and subject', async () => {
  const keys = await generateKeyPair('RS256');
  const jwks = { keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'test', alg: 'RS256' }] };
  const make = (iss = ISSUER, exp = '10m') =>
    new SignJWT({ nonce: 'abc', email: 'test@example.org' })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setAudience('client')
      .setIssuer(iss)
      .setSubject('sub')
      .setIssuedAt()
      .setExpirationTime(exp)
      .sign(keys.privateKey);
  const good = await make();
  assert.equal(
    (await verifyIdentity(good, 'client', jwks, 'abc', 'sub')).label,
    'test@example.org',
  );
  for (const [jwt, aud, nonce, sub] of [
    [good, 'other', 'abc', 'sub'],
    [good, 'client', 'n', 'sub'],
    [good, 'client', 'abc', 'other'],
    [await make('https://example.org'), 'client', 'abc', 'sub'],
    [await make(ISSUER, '-3m'), 'client', 'abc', 'sub'],
  ])
    await assert.rejects(verifyIdentity(jwt, aud, jwks, nonce, sub), { code: 'identity' });
});
test('identity-only consent cannot make AI requests; refresh preserves granted scopes', () => {
  const token = {
    token_type: 'Bearer',
    id_token: 'demo',
    access_token: 'a',
    refresh_token: 'r',
    expires_in: 3600,
    scope: 'openid email profile',
  };
  const login = parseCredentials(token, undefined, 100);
  assert.equal(login.expires, 3600100);
  assert(!canUsePlan(login));
  const grant = parseCredentials({
    ...token,
    scope: 'openid resource.invoke chatgpt.tokens.use.direct',
  });
  assert(canUsePlan(grant));
  const refreshed = parseCredentials(
    { ...token, id_token: undefined, refresh_token: 'r2', scope: undefined },
    grant,
  );
  assert.equal(refreshed.refresh, 'r2');
  assert.equal(refreshed.identity, 'demo');
  assert(canUsePlan(refreshed));
});
test('sealed session belongs to one registration and is never stored as plain text', async () => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  const file = await seal(registration, key, fixture);
  assert(!new TextDecoder().decode(file).includes(fixture.refresh));
  assert.deepEqual(await unseal(registration, key, file), fixture);
  await assert.rejects(unseal({ ...registration, client: 'other' }, key, file), {
    code: 'file_changed',
  });
  file[file.length - 1] ^= 1;
  await assert.rejects(unseal(registration, key, file), { code: 'file_changed' });
});
test('catalog uses the provider order, hidden entries are excluded, preferences are bounded', () => {
  const catalog = parseCatalog({
    models: [
      { slug: 'hidden', visibility: 'hide' },
      {
        slug: 'gpt-6.2-sol',
        visibility: 'list',
        display_name: 'Sol',
        supported_reasoning_levels: [{ effort: 'high' }, { effort: 'low' }],
      },
      { slug: 'gpt-6-luna', visibility: 'list', display_name: 'Luna', input_modalities: ['text'] },
      { slug: 'unknown', visibility: 'list' },
    ],
  });
  assert.deepEqual(
    catalog.map((m) => m.id),
    ['gpt-6.2-sol', 'gpt-6-luna', 'unknown'],
  );
  assert.deepEqual(catalog[0].efforts, ['low', 'high']);
  assert.deepEqual(selectModel(catalog), { model: 'gpt-6-luna', effort: 'none' });
  assert.equal(selectModel(catalog, { model: 'gpt-6.2-sol', effort: 'max' }).effort, 'low');
  assert.equal(selectModel(catalog, { model: 'unknown' }).effort, 'auto');
  assert.throws(() => requireModel(catalog, { model: 'previous', effort: 'auto' }, false), {
    code: 'model_changed',
  });
  assert.throws(() => requireModel(catalog, selectModel(catalog), true), { code: 'no_image' });
});
test('direct subscription request has the documented streaming and retention contract', () => {
  const req = {
    selection: { model: 'gpt-6-luna', effort: 'low' },
    prompt: '比较一下',
    context: '网页片段',
    voice: true,
    canAct: false,
    profile: 'example',
  };
  const body = responseBody(req);
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  assert.deepEqual(body.reasoning, { effort: 'low' });
  assert.equal(body.input[0].role, 'user');
  assert(!('tools' in body));
  for (const key of [
    'temperature',
    'max_output_tokens',
    'previous_response_id',
    'background',
    'metadata',
    'conversation',
    'user',
  ])
    assert(!(key in body));
  const act = responseBody({ ...req, canAct: true });
  assert.equal(act.tools[0].type, 'namespace');
  assert.equal(act.tools[0].tools.length, 1);
  assert.throws(() => responseBody({ ...req, image: 'https://example.org/tracking' }));
});
function replay(events, ended = true) {
  const bytes = new TextEncoder().encode(
    ': heartbeat\r\n\r\n' +
      events.map((e) => 'data: ' + JSON.stringify(e)).join('\r\n\r\n') +
      (ended ? '\r\n\r\n' : ''),
  );
  return new Response(
    new ReadableStream({
      start(c) {
        for (const b of bytes) c.enqueue(Uint8Array.of(b));
        c.close();
      },
    }),
  );
}
test('Chinese SSE split byte-by-byte, CRLF split and terminal event at EOF', async () => {
  const deltas = [];
  const res = replay(
    [
      { type: 'response.output_text.delta', delta: '你' },
      { type: 'response.output_text.delta', delta: '好🌊' },
      {
        type: 'response.completed',
        response: {
          usage: {
            input_tokens: 47,
            output_tokens: 9,
            output_tokens_details: { reasoning_tokens: 3 },
          },
        },
      },
    ],
    false,
  );
  const result = await streamReply(res, (d) => deltas.push(d));
  assert.equal(result.text, '你好🌊');
  assert.deepEqual(deltas, ['你', '好🌊']);
  assert.deepEqual(result.usage, { input: 47, output: 9, reasoning: 3, cached: 0 });
});
test('an unfinished tool, early EOF or limit after deltas never emits an action', async () => {
  const item = { type: 'function_call', namespace: 'browser', name: 'step', arguments: '{}' };
  const events = [{ type: 'response.output_item.done', item }];
  await assert.rejects(
    streamReply(replay(events), () => {}),
    { code: 'interrupted' },
  );
  await assert.rejects(
    streamReply(
      replay([
        ...events,
        {
          type: 'response.failed',
          response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } },
        },
      ]),
      () => {},
    ),
    { code: 'limit' },
  );
  await assert.rejects(
    streamReply(replay([...events, { type: 'response.incomplete' }]), () => {}),
    { code: 'incomplete' },
  );
  const result = await streamReply(
    replay([...events, { type: 'response.completed', response: { output: [item] } }]),
    () => {},
  );
  assert.equal(result.call.name, 'step');
  await assert.rejects(
    streamReply(
      replay([{ type: 'response.completed', response: { output: [item, item] } }]),
      () => {},
    ),
    { code: 'invalid_steps' },
  );
});
test('provider errors are classified without reflecting arbitrary content', () => {
  const res = new Response(null, { status: 403, headers: { 'x-request-id': 'req_example' } });
  const e = providerError(res, { detail: 'do not echo this' });
  assert.equal(e.shape, 'detail');
  assert.equal(e.requestId, 'req_example');
  assert.equal(asFault(e).code, 'blocked');
  assert(!asFault(e).message.includes('do not echo'));
});
