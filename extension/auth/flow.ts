import { CALLBACK_RULE, returnRule } from './protocol.ts';
import { prepareKeyfile } from './keyfile.ts';
import { publicIssue, fail } from '../shared/errors.ts';
import { rpc } from '../shared/rpc.ts';

const title = document.querySelector('h1')!;
const caption = document.querySelector('#caption')!;
const primary = document.querySelector<HTMLButtonElement>('#primary')!;
const done = document.querySelector<HTMLButtonElement>('#done')!;
const closeTab = async () => {
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id) await chrome.tabs.remove(tab.id);
};
done.onclick = closeTab;

function show(heading: string, message: string) {
  document.querySelector('.loader')?.remove();
  title.textContent = heading;
  caption.textContent = message;
  done.hidden = false;
}

async function begin(query: string) {
  const params = new URLSearchParams(query);
  const current = await chrome.tabs.getCurrent();
  if (!current?.id || current.incognito) fail('auth_tab', '请从正常窗口的声页面板登录。');
  const allowed = await chrome.permissions.contains({
    origins: ['https://api.openai.com/*', 'https://auth.openai.com/*', 'http://127.0.0.1/*'],
  });
  if (!allowed) fail('access', '请在扩展详情中恢复访问 OpenAI 及登录回调地址的权限。');
  const { url, redirect } = await rpc('begin', {
    client: params.get('client') || undefined,
    renewal: params.has('consent'),
  });
  try {
    await chrome.storage.session.set({ authTab: current.id });
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [CALLBACK_RULE],
      addRules: [returnRule(current.id, redirect, chrome.runtime.getURL('return.html'))],
    });
    location.replace(url);
  } catch (e) {
    await rpc('abandon', {}).catch(() => {});
    throw e;
  }
}

async function complete(query: string) {
  const current = await chrome.tabs.getCurrent();
  const { authTab } = await chrome.storage.session.get('authTab');
  if (!current?.id || authTab !== current.id)
    fail('expired', '此授权窗口已失效。请从声页重新连接。');
  try {
    const { client, subscribed, welcome, remembered } = await rpc('accept', { query });
    if (subscribed) {
      show(
        welcome ? '已启用 ChatGPT 订阅' : '已连接 ChatGPT',
        welcome
          ? '声页的 AI 请求会使用你的 ChatGPT 套餐额度或可用点数。你可以随时在 ChatGPT 设置里查看用量、调整限制或断开连接。'
          : '回到浏览器就可以继续使用。',
      );
      document.querySelector<HTMLElement>('#usage')!.hidden = false;
      if (welcome) await rpc('welcomed', { client });
    } else
      show(
        '登录成功，订阅未授权',
        '你仍可用本地语音和浏览器口令。需要模型时，在声页设置中允许使用订阅。',
      );
    if (!remembered) {
      const note = document.querySelector<HTMLElement>('#remember-note')!;
      note.hidden = false;
      primary.textContent = '在这台设备记住登录';
      primary.hidden = false;
      done.textContent = '仅本次会话';
      primary.onclick = async () => {
        primary.disabled = true;
        try {
          await prepareKeyfile(client);
          await rpc('remember', { client });
          primary.hidden = true;
          done.textContent = '返回浏览器';
          note.textContent = '登录文件已加密保存。请保留该文件，不要分享。';
        } catch (e) {
          if (!(e instanceof Error && e.name === 'AbortError'))
            note.textContent = publicIssue(e).message;
        } finally {
          primary.disabled = false;
        }
      };
    }
  } finally {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [CALLBACK_RULE] });
    await chrome.storage.session.remove('authTab');
  }
}

const query = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
if (window.top === window) {
  (location.pathname === '/sign-in.html' ? begin(query) : complete(query)).catch((e) => {
    show('没有完成连接', publicIssue(e).message);
  });
}
