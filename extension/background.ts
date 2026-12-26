import { voicePort } from './voice/channel.ts';
import { CALLBACK_RULE } from './auth/protocol.ts';

const bridge = chrome.runtime.getURL('bridge.html');
let waking: Promise<void> | undefined;
async function wake() {
  const open = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
    documentUrls: [bridge],
  });
  if (!open.length)
    await chrome.offscreen.createDocument({
      url: 'bridge.html',
      reasons: ['WORKERS' as chrome.offscreen.Reason],
      justification: '在浏览器独立工作线程中管理授权，跨标签保留连接并处理用户发起的流式回复。',
    });
}
void chrome.storage.local.setAccessLevel({
  accessLevel: 'TRUSTED_CONTEXTS' as chrome.storage.AccessLevel,
});

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('')))
    return false;
  if (msg?.kind === 'wake') {
    (waking ??= wake().finally(() => {
      waking = undefined;
    })).then(
      () => respond(true),
      () => respond(false),
    );
    return true;
  }
  return false;
});

chrome.runtime.onStartup.addListener(async () => {
  const { settings } = await chrome.storage.local.get('settings');
  if (
    !settings ||
    typeof settings !== 'object' ||
    !('warmOnStartup' in settings) ||
    settings.warmOnStartup !== true
  )
    return;
  try {
    await (waking ??= wake().finally(() => {
      waking = undefined;
    }));
    const port = chrome.runtime.connect({ name: voicePort });
    port.onMessage.addListener(() => port.disconnect());
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
    });
    port.postMessage({ kind: 'warm' });
  } catch {
    /* On-demand loading still works. */
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { authTab } = await chrome.storage.session.get('authTab');
  if (authTab !== tabId) return;
  await chrome.storage.session.remove('authTab');
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [CALLBACK_RULE] });
  await chrome.runtime.sendMessage({ kind: 'abandon', tabId }).catch(() => {});
});

type Action = 'call' | 'voice' | 'stop' | 'selection' | 'discuss' | 'panel';
async function openPanel(tab: chrome.tabs.Tab, action: Action, selection?: string) {
  if (tab.incognito || !Number.isInteger(tab.windowId)) return;
  const { windowId, id } = tab;
  const opening = chrome.sidePanel.open({ windowId });
  const key = 'intent:' + windowId;
  const intent = {
    type: action,
    source: id,
    selection: !!selection,
    at: Date.now(),
    key: crypto.randomUUID(),
  };
  await chrome.storage.session.set({ [key]: intent });
  try {
    await opening;
  } catch {
    await chrome.storage.session.remove(key);
  }
}

chrome.action.onClicked.addListener((tab) => {
  void openPanel(tab, 'call');
});
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === 'stop') {
    await chrome.runtime.sendMessage({ kind: 'stop' }).catch(() => {});
  } else if (command === 'single-voice') {
    const target = tab ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (target) await openPanel(target, 'voice');
  }
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  if (info.menuItemId === 'ask-selection') void openPanel(tab, 'selection', info.selectionText);
  if (info.menuItemId === 'ask-page') void openPanel(tab, 'discuss');
});
chrome.runtime.onInstalled.addListener(async (info) => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: 'ask-page', title: '让声页解读这一页', contexts: ['page'] });
  chrome.contextMenus.create({
    id: 'ask-selection',
    title: '让声页解释选中内容',
    contexts: ['selection'],
  });
  if (info.reason === 'install')
    await chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
});
