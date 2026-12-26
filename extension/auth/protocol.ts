import { createLocalJWKSet, jwtVerify } from 'jose';
import type { JSONWebKeySet } from 'jose';
import { fail, isRecord, readString } from '../shared/errors.ts';

export const ISSUER = 'https://auth.openai.com';
export const RESOURCE = 'https://api.openai.com/v1';
export const CLIENT_SENTINEL = 'dynamic_agent_client';
export const SCOPE =
  'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const APP_NAME = 'TabLilt';
export const CALLBACK_RULE = 142810;
export const SIGN_IN_TTL = 10 * 60 * 1000;

export interface Registration {
  client: string;
  subject: string;
  label: string;
}

export interface Credentials {
  access: string;
  refresh: string;
  identity: string;
  expires: number;
  refreshAfter: number;
  scopes: string[];
}

export interface Authorization {
  started: number;
  tabId: number;
  redirect: string;
  nonce: string;
  verifier: string;
  state: string;
  expected?: Registration;
}

function randomURLSafe(size = 32) {
  return base64url(crypto.getRandomValues(new Uint8Array(size)));
}

function base64url(input: Uint8Array): string {
  return btoa(String.fromCharCode(...input))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export async function startAuthorization(args: {
  tabId: number;
  host: string;
  account?: Registration;
  renewal?: boolean;
  identityHint?: string;
}) {
  const { tabId, host, account, renewal, identityHint } = args;
  const port = 49152 + (crypto.getRandomValues(new Uint16Array(1))[0] % 16384);
  const pending: Authorization = {
    tabId,
    started: Date.now(),
    redirect: 'http://127.0.0.1:' + port + '/auth/callback',
    nonce: randomURLSafe(),
    state: randomURLSafe(),
    verifier: randomURLSafe(48),
    expected: account,
  };
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pending.verifier));
  const query = new URLSearchParams({
    client_id: account?.client || CLIENT_SENTINEL,
    ext_agent_host_id: host,
    response_type: 'code',
    redirect_uri: pending.redirect,
    scope: SCOPE,
    resource: RESOURCE,
    state: pending.state,
    nonce: pending.nonce,
    code_challenge_method: 'S256',
    code_challenge: base64url(new Uint8Array(digest)),
  });
  if (!account) query.set('agent_name_hint', APP_NAME);
  if (account && renewal) query.set('prompt', 'consent');
  if (account && identityHint) query.set('id_token_hint', identityHint);
  return { pending, url: ISSUER + '/api/accounts/authorize?' + query.toString() };
}

// Only our own top-level sign-in tab and its single random callback can match.
// The browser rewrites this navigation before any connection to the loopback host.
export function returnRule(
  tabId: number,
  redirect: string,
  target: string,
): chrome.declarativeNetRequest.Rule {
  if (!/^http:\/\/127\.0\.0\.1:\d{5}\/auth\/callback$/.test(redirect))
    fail('auth_internal', '登录回调配置无效。');
  return {
    id: CALLBACK_RULE,
    priority: 1,
    action: {
      type: 'redirect' as chrome.declarativeNetRequest.RuleActionType,
      redirect: { regexSubstitution: target + '#\\1' },
    },
    condition: {
      tabIds: [tabId],
      resourceTypes: ['main_frame' as chrome.declarativeNetRequest.ResourceType],
      regexFilter: '^' + redirect.replace(/\./g, '\\.') + '\\?([^#]*)$',
      isUrlFilterCaseSensitive: true,
    },
  };
}

export function readCallback(
  pending: Authorization,
  tabId: number,
  query: string,
  now = Date.now(),
) {
  if (
    tabId !== pending.tabId ||
    !Number.isSafeInteger(tabId) ||
    query.length > 16384 ||
    now < pending.started ||
    now - pending.started > SIGN_IN_TTL
  ) {
    fail('auth_expired', '这次登录已过期或窗口不匹配，请重新连接。');
  }
  const params = new URLSearchParams(query);
  for (const name of ['code', 'state', 'client_id', 'error']) {
    if (params.getAll(name).length > 1) fail('auth_return', '收到重复的授权字段，已停止登录。');
  }
  if (params.get('state') !== pending.state) fail('auth_state', '登录校验不匹配，请重新连接。');
  if (params.has('error')) {
    if (params.get('error') === 'access_denied')
      fail('auth_denied', '你已取消授权，仍可使用本地口令。');
    fail('auth_return', '授权未完成，请检查账号或稍后重试。');
  }
  const issued = params.get('client_id');
  if (pending.expected && issued !== null && issued !== pending.expected.client)
    fail('auth_registration', '返回的账号注册信息与所选账号不匹配。');
  const client = issued ?? pending.expected?.client;
  const code = params.get('code');
  if (
    !client ||
    !/^[\w.-]{3,256}$/.test(client) ||
    client === CLIENT_SENTINEL ||
    !code ||
    code.length > 8192 ||
    /[\x00-\x20\x7f]/.test(code)
  )
    fail('auth_return', '没有收到完整的账号授权，请重新连接。');
  return {
    client,
    form: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client,
      code,
      code_verifier: pending.verifier,
      redirect_uri: pending.redirect,
      resource: RESOURCE,
    }),
  };
}

export function refreshForm(client: string, refresh: string) {
  return new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: client,
    refresh_token: refresh,
    resource: RESOURCE,
  });
}

export async function verifyIdentity(
  token: string,
  audience: string,
  keys: JSONWebKeySet,
  nonce?: string,
  subject?: string,
): Promise<Registration> {
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(keys), {
      issuer: ISSUER,
      audience,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'sub'],
      clockTolerance: 30,
    });
    if (
      !payload.sub ||
      (nonce !== undefined && payload.nonce !== nonce) ||
      (subject && payload.sub !== subject) ||
      (payload.azp && payload.azp !== audience) ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== audience) ||
      !payload.iat ||
      payload.iat > Date.now() / 1000 + 30
    )
      throw new Error();
    const email = readString(payload.email, 160);
    const label = email.includes('@') ? email : readString(payload.name, 48) || 'ChatGPT';
    return { client: audience, subject: payload.sub, label };
  } catch {
    fail('identity', '无法核实本次登录的身份，请检查系统时间并重新连接。');
  }
}

export function parseCredentials(
  body: unknown,
  before?: Credentials,
  now = Date.now(),
): Credentials {
  if (!isRecord(body)) fail('token_missing', '授权信息不完整，请重新连接。');
  const {
    access_token: access,
    refresh_token: refresh,
    id_token: identity,
    token_type,
    scope,
    expires_in,
  } = body;
  if (
    typeof access !== 'string' ||
    !access ||
    typeof token_type !== 'string' ||
    token_type.toLowerCase() !== 'bearer' ||
    typeof expires_in !== 'number' ||
    !Number.isFinite(expires_in) ||
    expires_in <= 0 ||
    (!before && (typeof identity !== 'string' || !identity || typeof scope !== 'string'))
  )
    fail('token_missing', 'OpenAI 没有返回完整的授权信息，请重新连接。');
  const scopes = typeof scope === 'string' ? scope.trim().split(/\s+/) : (before?.scopes ?? []);
  const rawAfter = body.earliest_refresh_at;
  const after =
    typeof rawAfter === 'number'
      ? rawAfter * (rawAfter < 1e11 ? 1000 : 1)
      : typeof rawAfter === 'string'
        ? Date.parse(rawAfter)
        : 0;
  return {
    access,
    refresh: typeof refresh === 'string' ? refresh : '',
    identity: typeof identity === 'string' ? identity : (before?.identity ?? ''),
    scopes,
    expires: now + 1000 * expires_in,
    refreshAfter: Number.isFinite(after) ? after : 0,
  };
}

export function canUsePlan(creds?: Credentials) {
  return (
    !!creds?.scopes.includes('chatgpt.tokens.use.direct') &&
    creds.scopes.includes('resource.invoke')
  );
}

export const invalidRefresh = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);
