import { isWeb } from '../intent/sites.ts';
import { fail } from '../shared/errors.ts';

const restrictedDomains = [
  'auth.openai.com',
  'api.openai.com',
  'login.live.com',
  'login.microsoftonline.com',
  'account.live.com',
  'accounts.google.com',
  'appleid.apple.com',
  'idmsa.apple.com',
  'passport.bilibili.com',
  'passport.baidu.com',
  'login.taobao.com',
  'passport.jd.com',
  'chromewebstore.google.com',
  'addons.mozilla.org',
  'pay.weixin.qq.com',
  'alipay.com',
  'paypal.com',
  'checkout.stripe.com',
];
const authPath =
  /(?:^|\/)(?:login|sign-?in|signup|oauth2?|authorize|passwd|password|reset-password|two-factor|checkout|payment|pay|banking|sso)(?:[/?#.]|$)/i;
const authQuery =
  /(?:^|[?&#])(?:access_token|refresh_token|code_verifier|id_token|oauth_token|password|passwd|sessionid|samlresponse|secret|api[_-]?key)=/i;

export function guardedTitle(title: string) {
  return /^(?:验证码(?:[_\s-]|$)|安全验证(?:[_\s-]|$)|人机验证(?:[_\s-]|$)|访问验证|请完成验证|请稍候[.。…]*$|正在进行安全验证|just a moment(?:\.{1,3}|…)?$|verify (?:you are|that you are) human|captcha(?:\s|$)|security check(?:\s|$))/i.test(
    title.trim(),
  );
}

export function restricted(url: string): boolean {
  if (!isWeb(url)) return true;
  const u = new URL(url);
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  return (
    restrictedDomains.some((name) => host === name || host.endsWith('.' + name)) ||
    (host === 'microsoftedge.microsoft.com' && u.pathname.startsWith('/addons')) ||
    /(^|\.)(?:auth|login|sso|passport|pay|ebank|banking|checkout|securebank)\./i.test(host) ||
    authPath.test(u.pathname) ||
    authQuery.test(u.search + u.hash) ||
    (host === '127.0.0.1' && u.pathname === '/auth/callback') ||
    (u.searchParams.has('state') && u.searchParams.has('code'))
  );
}

export function checkPage(url: string | undefined): asserts url is string {
  if (!url) fail('permission', '请先允许声页访问这个网站，或在网页上点击扩展图标。');
  if (!isWeb(url)) fail('internal', '浏览器内部页面不允许操作。可以直接说要打开的网站。');
  if (restricted(url)) fail('restricted', '登录、支付或受保护的页面由你操作。');
}

export function privateHost(url: string) {
  if (!isWeb(url)) return true;
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  return (
    /^(?:localhost|127\.|0\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\[)/.test(
      host,
    ) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.')
  );
}

export function redact(input: string, max = 6000) {
  return input
    .slice(0, Math.max(4096, max * 2))
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/\b(?:https?|ftp):\/\/[^\s<>"'，。！？、]+/gi, (raw) => {
      try {
        const u = new URL(raw);
        return '[' + u.hostname + ']';
      } catch {
        return '[链接]';
      }
    })
    .replace(
      /\b(?:sk-[\w.-]{10,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{8,}\.[\w-]{5,}\.[\w-]{5,})\b/g,
      '[凭据]',
    )
    .replace(
      /(?:bearer|authorization|set-cookie|cookie|password|passwd|access[_ -]?token|refresh[_ -]?token|api[_ -]?key|secret|密码|口令|密钥|验证码|校验码|动态码|一次性密码)\s*(?:[:：=为是]\s*)?[^\s，。！？]{3,}/gi,
      '[敏感内容]',
    )
    .replace(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[邮箱]')
    .replace(/(?<![A-Za-z0-9])(?:\+?\d[ -]?){10,19}[Xx]?(?![A-Za-z0-9])/g, '[号码]')
    .replace(/[A-Za-z0-9_+=\/-]{40,}/g, '[长标识]')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

export function seemsSecret(text: string) {
  return /(?:\b(?:sk-[\w.-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,}|eyJ[\w-]{12,}\.[\w-]{4,}\.)|(?:验证码|密码|口令|动态码|密钥|password|api[_ ]?key|bearer)\s*[:：=为是]?\s*[\w./-]{4,})/i.test(
    text,
  );
}

export function domain(url?: string) {
  if (!isWeb(url)) return '受保护页面';
  return new URL(url).hostname.replace(/^www\./, '');
}
