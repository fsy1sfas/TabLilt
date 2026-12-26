import { isWeb } from '../intent/sites.ts';
import type { TargetSummary } from './protocol.ts';

export const riskyFields =
  /(?:pass(?:word|code|wd)?|pin(?:code)?|otp|2fa|mfa|auth(?:entication|orization)?|verification|one[-_ ]?time|captcha|secret|token|credit|debit|cvv|cvc|security.?code|card.?number|iban|routing.?number|bank.?account|cc[-_](?:name|number|exp|csc)|pwd|密码|密令|验证码|口令|校验码|动态码|密钥|卡号|支付|银行卡|信用卡|安全码|身份证|证件号|手机号|手机号码)/i;
const never =
  /(?:验证码|校验码|短信码|人机验证|授权登录|登录|登入|注册账号|登出|退出账号|退出登录|注销|密码|口令|密钥|支付|付款|立即购买|现在购买|确认购买|结算|下单|确认订单|转账|提现|充值|签约|退款申请|永久删除|清空回收站|解绑|授权访问|授权给|授予权限|安装扩展|买入|卖出|确认交易|打赏|钱包|绑定银行卡|\b(?:login|log in|log out|sign in|sign out|sign up|verify identity|authorize|checkout|check out|pay now|buy now|place order|purchase|transfer funds|confirm order|delete permanently|empty trash|captcha|grant access)\b)/i;
const changes =
  /(?:确认|同意|允许|删除|移除|撤回|清空|发布|投稿|提交|发送|发出|评论|回复|转发|分享|点赞|点踩|喜欢|投币|一键三连|收藏|关注|订阅|加入|加购|购物车|保存|报名|下载|上传|安装|导入|导出|邀请|申请|预约|公开|添加好友|复制链接|退出|退订|报名|领取|开通|绑定|预约|取消订单|\b(?:approve|accept|allow|remove|delete|unsubscribe|subscribe|like|commit|confirm|share|grant|install|download|upload|join|submit|send|post|publish|save|follow|unfollow|apply|order|add to cart|invite|star|fork|merge|logout|signout|reset)\b)/i;
const negativePath =
  /(?:^|\/)(?:delete|del|remove|logout|unsubscribe|reset|purchase|pay|checkout|oauth|login|authorize|logout|signout|download|add-to-cart|submit|accept|approve)(?:[/?#.]|$)/i;
const simpleControl =
  /^(?:关闭|关闭弹窗|关闭提示|我知道了|展开|展开更多|收起|显示更多|更多|更多选项|菜单|下一页|上页|上一页|下页|首页|搜索|查询|筛选|排序|最新|热门|综合|全部|评论区|弹幕|暂停|播放|继续播放|下一集|上一集|下一条|上一个|下一个|跳过片头|跳过片尾|跳过广告|目录|返回|返回顶部|上一张|下一张|放大|缩小|取消|确定搜索|清除搜索|x|×|next|previous|back|search|play|pause|next page|show more|read more|more|close|dismiss|cancel|sort|filter|expand|collapse|menu|home|details)$/i;

export function isEditor(element: Element): boolean {
  return (
    (element instanceof HTMLInputElement &&
      !['radio', 'checkbox', 'submit', 'reset', 'button', 'image'].includes(element.type)) ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  );
}
export function contextLabel(el: Element) {
  const labelIds = el.getAttribute('aria-labelledby')?.split(/\s+/).slice(0, 3) ?? [];
  const root = el.getRootNode();
  const referenced =
    root instanceof Document || root instanceof ShadowRoot
      ? labelIds
          .map((id) => root.getElementById(id)?.textContent?.trim() ?? '')
          .join(' ')
          .trim()
      : '';
  const associated =
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
      ? el.labels?.[0]?.innerText?.trim()
      : '';
  const visible = !isEditor(el) && el instanceof HTMLElement ? el.innerText?.trim() : '';
  const image = el.querySelector('img[alt]')?.getAttribute('alt');
  const label =
    el.getAttribute('aria-label')?.trim() ||
    referenced ||
    associated ||
    el.getAttribute('placeholder') ||
    el.getAttribute('title') ||
    visible ||
    image ||
    el.getAttribute('alt') ||
    (el instanceof HTMLInputElement && el.type === 'search' ? '搜索框' : '');
  return (label ?? '').replace(/\s+/g, ' ').trim().slice(0, 150);
}

export function sensitiveField(el: Element, label = contextLabel(el)) {
  const input = el instanceof HTMLInputElement;
  if (input && !['text', 'url', 'search', 'email', 'tel'].includes(el.type)) return true;
  const names = [
    'name',
    'id',
    'autocomplete',
    'inputmode',
    'data-testid',
    'aria-label',
    'placeholder',
    'title',
  ]
    .map((k) => el.getAttribute(k) ?? '')
    .join(' ');
  if (riskyFields.test(names + ' ' + label)) return true;
  const form = el.closest('form,[role="form"]');
  return !!form?.querySelector(
    'input[type=password],input[autocomplete="one-time-code"],input[autocomplete^="cc-"]',
  );
}

export function linkAddress(el: Element): string {
  const link = el.closest('a[href],area[href]');
  if (!link) return '';
  try {
    return new URL(link.getAttribute('href') || '', link.baseURI).href;
  } catch {
    return 'invalid:';
  }
}

export function role(el: Element) {
  if (el instanceof HTMLAnchorElement) return 'link';
  if (el instanceof HTMLInputElement) return el.type === 'search' ? 'searchbox' : el.type;
  if (el instanceof HTMLTextAreaElement || isEditor(el)) return 'textbox';
  return (el.getAttribute('role') || el.localName).slice(0, 32);
}

export function risk(
  el: Element,
  label: string,
  href: string,
): Pick<TargetSummary, 'risk' | 'reason'> {
  const block = (reason: string) => ({ risk: 'blocked', reason }) as const;
  const review = (reason: string) => ({ risk: 'review', reason }) as const;
  if (
    !el.isConnected ||
    el.matches(':disabled,[aria-disabled=true]') ||
    el.closest('[inert],[aria-hidden=true]')
  )
    return block('这个控件目前不可用。');
  if (el instanceof HTMLInputElement && ['file', 'password', 'hidden'].includes(el.type))
    return block('文件和敏感输入由你操作。');
  if (isEditor(el)) {
    if (sensitiveField(el, label)) return block('敏感输入框由你操作。');
    return { risk: 'read' };
  }
  if (href && !isWeb(href)) return block('只允许普通网页链接。');
  const url = href ? new URL(href) : undefined;
  const name = [
    label,
    el.getAttribute('title') || '',
    el instanceof HTMLElement ? el.innerText.slice(0, 150) : '',
    el instanceof HTMLInputElement && ['submit', 'button'].includes(el.type) ? el.value : '',
  ].join(' ');
  if (never.test(name) || (url && negativePath.test(url.pathname + url.search)))
    return block('登录、支付、权限与高风险操作请亲自完成。');
  if (
    el.closest('a[download]') ||
    (url && /\.(?:exe|msi|dmg|apk|crx|bat|cmd|js|sh|zip|rar|7z|docm|xlsm)$/i.test(url.pathname))
  )
    return review('这可能会下载文件。');
  if (changes.test(name)) return review('这一步可能改变网站上的数据。');
  if (
    el.closest('form') &&
    ((el instanceof HTMLButtonElement && el.type === 'submit') ||
      (el instanceof HTMLInputElement && ['submit', 'image'].includes(el.type)))
  )
    return review('这一步会提交表单。');
  if (
    (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) ||
    el.matches('select,[role=checkbox],[role=radio],[role=switch]')
  )
    return review('这一步可能修改选项。');
  if (url && url.href !== location.href && !el.hasAttribute('onclick')) return { risk: 'read' };
  if (simpleControl.test(label)) return { risk: 'read' };
  return review('这个网页控件的作用不够明确。');
}

export function compact(raw: string, max = 100) {
  return raw
    .replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function signature(el: Element, label: string, href: string) {
  const form = el.closest('form');
  return JSON.stringify([
    el.localName,
    role(el),
    label,
    href,
    el.getAttribute('name'),
    el.getAttribute('type'),
    el.getAttribute('data-id'),
    el.getAttribute('aria-checked'),
    el.getAttribute('aria-pressed'),
    el.getAttribute('formaction'),
    el.getAttribute('download'),
    form?.action || '',
    form?.method || '',
  ]);
}
