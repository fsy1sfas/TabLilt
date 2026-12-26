import {
  $,
  node,
  button,
  fillIcons,
  icon,
  iconButton,
  applyTheme,
  onTheme,
  option,
  toast,
  errorToast,
  number,
} from './dom.ts';
import { Orbit } from './orbit.ts';
import { MicTrial } from './trial.ts';
import { examples } from './examples.ts';
import { primeSpeech } from '../voice/channel.ts';
import { Speaker } from '../voice/speaker.ts';
import { micGranted, microphone, micProblem } from '../voice/input.ts';
import {
  accessLabels,
  allPermissions,
  getSettings,
  initialSettings,
  setSettings,
  setSelection,
} from '../shared/settings.ts';
import type { Settings } from '../shared/settings.ts';
import { usage } from '../shared/journal.ts';
import { AccountStatus } from '../cloud/account.ts';
import { levelNames } from '../cloud/catalog.ts';
import type { Selection } from '../cloud/catalog.ts';
import { searchSites } from '../intent/sites.ts';
import { rpc } from '../shared/rpc.ts';
import { allowKeyfile, prepareKeyfile } from '../auth/keyfile.ts';
import { seemsSecret } from '../browser/privacy.ts';
import { route } from '../intent/route.ts';

const prefsPage = new URL(location.href);
const accounts = new AccountStatus();
const orbit = new Orbit($<HTMLCanvasElement>('orbit'));
const voice = new Speaker(
  (on) => {
    $('testVoice').replaceChildren(icon(on ? 'Square' : 'Play', 14), on ? '停止' : '试听');
  },
  () => toast('没有找到可用的中文离线声音。可在系统语言设置中安装。'),
);
const input = (key: string) => $<HTMLInputElement>(key);
const select = (key: string) => $<HTMLSelectElement>(key);
const btn = (key: string) => $<HTMLButtonElement>(key);
const settingsByKey = [
  'micId',
  'autoCall',
  'warmOnStartup',
  'holdReady',
  'mediaGuard',
  'oneShot',
  'pace',
  'strict',
  'wake',
  'speak',
  'announce',
  'voiceId',
  'rate',
  'volume',
  'mode',
  'style',
  'shareText',
  'sharePicture',
  'sharePrivate',
  'preview',
  'search',
  'newTabs',
  'steps',
  'perCall',
  'theme',
] as const;
let prefs: Settings = initialSettings();
let mic = false;
let full = false;
let devices: MediaDeviceInfo[] = [];
let settingTimer = 0;

function viewSection() {
  const id = location.hash.slice(1).split('?')[0] || 'start';
  const sections = [...document.querySelectorAll('main section')];
  const target = sections.find((s) => s.id === id) ?? sections[0];
  for (const section of sections) section.toggleAttribute('hidden', section !== target);
  for (const link of document.querySelectorAll<HTMLElement>('aside nav a')) {
    if (link.getAttribute('href') === '#' + target.id) {
      link.setAttribute('aria-current', 'page');
      if (window.innerWidth <= 820) link.scrollIntoView({ block: 'nearest', inline: 'center' });
    } else link.removeAttribute('aria-current');
  }
  document.title = (target.querySelector('h1')?.textContent ?? '设置') + ' · 声页';
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (target.id === 'usage') void paintUsage();
  if (target.id !== 'voice') voice.stop();
}

async function update(patch: Partial<Settings>, quiet = false) {
  try {
    prefs = await setSettings(patch);
    paintSettings();
    if (!quiet) {
      clearTimeout(settingTimer);
      settingTimer = window.setTimeout(() => toast('已保存'), 160);
    }
  } catch (e) {
    errorToast(e);
  }
}

function bootControls() {
  for (const el of document.querySelectorAll('input[type="range"]'))
    el.addEventListener('input', paintSliders);
  for (const item of searchSites) select('search').append(option(item.name, item.id));
  for (const key of settingsByKey) {
    const el = input(key);
    el.addEventListener('change', () => {
      const old = prefs[key];
      const value =
        typeof old === 'boolean'
          ? el.checked
          : typeof old === 'number'
            ? Number(el.value)
            : el.value;
      if (key === 'warmOnStartup' && value === true) void primeSpeech().catch(() => {});
      void update({ [key]: value });
    });
  }
  input('setupText').onchange = () => void update({ shareText: input('setupText').checked }, true);
  btn('testVoice').onclick = () => {
    if (voice.speaking) {
      voice.stop();
      return;
    }
    voice.configure(prefs);
    voice.say('下一页就是你刚才提到的那篇文章。要我接着读吗？');
  };
  select('period').onchange = () => void paintUsage();
  btn('resetCounters').onclick = async () => {
    if (
      !(await confirmDecision(
        '清空本机统计？',
        '只移除设备上的使用数字，不会重置 ChatGPT 套餐。',
        '清空统计',
      ))
    )
      return;
    await navigator.locks.request('tablilt-usage', () => chrome.storage.local.remove('counters'));
    await paintUsage();
    toast('统计已清空');
  };
  btn('showNotes').onclick = () => void launch('notes');
}

function paintSliders() {
  $('rateOut').textContent = Number(input('rate').value).toFixed(2) + '×';
  $('volumeOut').textContent = Math.round(Number(input('volume').value) * 100) + '%';
}

function paintSettings() {
  for (const key of settingsByKey) {
    const el = input(key),
      v = prefs[key];
    if (el === document.activeElement && ['text', 'textarea'].includes(el.type)) continue;
    if (typeof v === 'boolean') el.checked = v;
    else el.value = String(v);
  }
  input('setupText').checked = prefs.shareText;
  $('modeHint').textContent = {
    smart: '打开、搜索、翻页优先在本机执行。复杂问题用 GPT。',
    chat: '操作指令也先交给订阅模型判断。挂断、停止等通话控制仍在本机生效。',
    offline: '不发起 GPT 推理。仍能搜索、翻页、使用书签和朗读。',
  }[prefs.mode];
  applyTheme(prefs.theme);
  paintSliders();
  paintPairs('shortcuts');
  paintPairs('corrections');
  paintModels();
}

function paintVoices() {
  const list = voice.choices();
  const match = list.some((v) => /^zh/i.test(v.lang));
  select('voiceId').replaceChildren(
    option('自动选择', ''),
    ...list.map((v) => option(v.name + ' · ' + v.lang, v.id)),
  );
  select('voiceId').value = prefs.voiceId;
  $('voiceHint').textContent = match
    ? '只使用本机声音。'
    : '未找到中文离线声音，部分回答只能看文字。';
}

async function checkMic() {
  mic = await micGranted();
  devices = mic
    ? (await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter(
        (d) => d.kind === 'audioinput',
      )
    : [];
  const state = mic
    ? '已允许。可以先试一句，不会执行任何操作。'
    : '允许麦克风后，通话和单条语音都能用。音频不上传。';
  $('micStatus').textContent = state;
  $('micHint').textContent = mic ? '选择输入设备，下一次通话生效。' : state;
  doneState('allowMic', mic, '允许麦克风', '试说一句', true);
  btn('micTrial').hidden = !mic;
  btn('grantDevice').hidden = mic;
  select('micId').hidden = !mic;
  select('micId').replaceChildren(
    option('系统默认', ''),
    ...devices
      .filter((d) => d.deviceId && d.deviceId !== 'default')
      .map((d, i) => option(d.label || '麦克风 ' + (i + 1), d.deviceId)),
  );
  select('micId').value = devices.some((d) => d.deviceId === prefs.micId) ? prefs.micId : '';
  paintReadiness();
}

async function requestMic() {
  try {
    const stream = await microphone();
    stream.getTracks().forEach((t) => t.stop());
    void primeSpeech().catch(() => {});
    $('inlineIssue').hidden = true;
    await checkMic();
    if (!mic) {
      btn('allowMic').textContent = '再次允许';
      toast('浏览器只授予了临时访问权限');
    }
  } catch (e) {
    const problem = micProblem(e);
    const text =
      problem.code === 'mic_permission'
        ? '请在浏览器的麦克风设置中允许声页，再点一次。'
        : problem.message;
    $('inlineIssue').hidden = false;
    $('inlineIssue').textContent = text;
    toast(text);
  }
}

function doneState(id: string, ready: boolean, label: string, complete: string, canEdit = false) {
  const action = btn(id);
  action.closest('.setup')?.classList.toggle('done', ready);
  action.disabled = ready && !canEdit;
  action.replaceChildren(...(ready ? [icon('Check', 16), complete] : [label]));
}
function paintReadiness() {
  const ready = [mic, full, !!accounts.active?.subscribed].filter(Boolean).length;
  $('setupStatus').textContent = ready === 3 ? '已就绪' : ready + ' / 3 已启用 · 可按需选择';
}

const accessDetails = {
  tabs: '按标题找回打开的页面，在当前窗口切换和整理。',
  bookmarks: '在浏览器里搜索、打开书签，或收藏当前网页。',
  history: '在本机查找曾经访问的网页。不会整批上传。',
  sessions: '按你的指令恢复最近关闭的标签页。',
  tabGroups: '按站点归类普通标签页，保留已有分组。',
  pages: '在普通网页中读取文字、点击和填写。关闭后可在单个网页上点扩展图标临时授权。',
};
const toggles = new Map<keyof typeof accessDetails, HTMLInputElement>();
function buildPermissions() {
  for (const key of ['pages', 'bookmarks', 'history', 'tabs', 'sessions', 'tabGroups'] as const) {
    const label = node('label', 'setting');
    const explanation = node('div', 'grow');
    explanation.append(node('h3', '', accessLabels[key]), node('p', '', accessDetails[key]));
    const toggle = node('input', 'switch');
    toggle.type = 'checkbox';
    toggle.id = 'access-' + key;
    toggles.set(key, toggle);
    toggle.onchange = async () => {
      const permission = key === 'pages' ? { origins: ['<all_urls>'] } : { permissions: [key] };
      const desired = toggle.checked;
      try {
        const allowed = desired
          ? await chrome.permissions.request(permission)
          : await chrome.permissions.remove(permission);
        if (!allowed) toast('没有更改权限');
      } catch {
        toast('浏览器没有接受这个权限，请在扩展详情中检查。');
      }
      await permissionsState();
    };
    label.append(explanation, toggle);
    $('accessList').append(label);
  }
  btn('allowCommon').onclick = async () => {
    if (full) {
      location.hash = 'access';
      return;
    }
    try {
      await chrome.permissions.request(allPermissions);
    } catch {
      toast('可以在网页与隐私中逐项授权。');
    }
    await permissionsState();
  };
}

async function permissionsState() {
  const list = await chrome.permissions.getAll();
  const permissions: string[] = list.permissions ?? [];
  for (const [key, toggle] of toggles) {
    toggle.checked =
      key === 'pages' ? !!list.origins?.includes('<all_urls>') : permissions.includes(key);
  }
  full = await chrome.permissions.contains(allPermissions);
  doneState('allowCommon', full, '授权常用功能', '管理权限', true);
  const text = node(
    'span',
    '',
    full ? '常用权限就绪。再次使用无需逐项确认。' : '允许读取书签、历史、标签页和网站。也可以',
  );
  $('accessStatus').replaceChildren(text);
  if (!full) {
    const link = node('a', '', '逐项选择');
    link.href = '#access';
    $('accessStatus').append(link, '。');
  }
  paintReadiness();
}

function confirmDecision(title: string, text: string, yes: string): Promise<boolean> {
  const dialog = $<HTMLDialogElement>('decision');
  $('decisionTitle').textContent = title;
  $('decisionText').textContent = text;
  $('decisionYes').textContent = yes;
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise((resolve) =>
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true }),
  );
}

function paintModels() {
  const model = select('model'),
    effort = select('effort');
  const { models } = accounts;
  if (!models.length) {
    model.disabled = effort.disabled = true;
    model.replaceChildren(option(accounts.loading ? '正在连接…' : '未连接', ''));
    effort.replaceChildren(option('跟随模型', ''));
    $('modelHint').textContent =
      accounts.issue?.message || '使用 ChatGPT 登录后读取账号的模型列表。';
    return;
  }
  model.disabled = effort.disabled = false;
  model.replaceChildren(...models.map((m) => option(m.name, m.id)));
  const selected = accounts.selection(prefs);
  model.value = selected.model;
  const current = models.find((m) => m.id === selected.model)!;
  effort.replaceChildren(
    option('模型默认', 'auto'),
    ...current.efforts.map((e) => option(levelNames[e], e)),
  );
  effort.value = selected.effort;
  $('modelHint').textContent = current.images ? '支持网页文字与画面。' : '支持网页文字。';
}

async function changeModel() {
  const current = accounts.models.find((m) => m.id === select('model').value);
  if (!current) return;
  const effort = select('effort');
  const chosen: Selection = {
    model: current.id,
    effort:
      current.id === accounts.selection(prefs).model
        ? (effort.value as Selection['effort'])
        : (current.efforts[0] ?? 'auto'),
  };
  prefs = await setSelection(accounts.state.selected, chosen);
  paintModels();
}

function paintAccounts() {
  const active = accounts.active;
  const ready = !!active?.subscribed;
  doneState('connect', ready, 'Continue with ChatGPT', '订阅已连接', true);
  $('accountStatus').textContent = ready
    ? '你可以选择模型和思考等级。'
    : active?.connected
      ? '已登录，仍需允许声页使用订阅。'
      : '可以选择模型和思考等级。普通口令无需登录。';
  $('authLabel').textContent = accounts.state.accounts.length
    ? '添加其他账号或工作区'
    : '连接 ChatGPT';
  $('authHelp').textContent = accounts.issue?.message || '在 OpenAI 官方页面确认账号和订阅权限。';
  $('accounts').replaceChildren();
  for (const profile of accounts.state.accounts) {
    const id = profile.client;
    const current = id === active?.client;
    const card = node('div', 'profile'),
      row = node('div', 'row'),
      info = node('div', 'details');
    const mask = profile.label.replace(/^(.{1,3}).*(@.+)$/, '$1…$2');
    const status = profile.subscribed ? '订阅已启用' : profile.connected ? '仅授权身份' : '已退出';
    info.append(
      node('h3', '', mask),
      node(
        'p',
        '',
        status +
          ' · ' +
          (profile.remembered ? '已设置本机登录文件' : '临时会话') +
          ' · ' +
          id.slice(-5),
      ),
    );
    row.append(node('div', 'avatar', mask.slice(0, 1).toUpperCase()), info);
    if (current) row.append(node('span', 'activeTag', '当前账号'));
    const actions = node('div', 'actions');
    const action = (label: string, cb: () => Promise<unknown>, cls = 'secondary') => {
      const btn = button(
        label,
        async () => {
          btn.disabled = true;
          try {
            await cb();
          } catch (e) {
            errorToast(e);
          } finally {
            btn.disabled = false;
          }
        },
        cls,
      );
      actions.append(btn);
    };
    if (profile.connected && !current)
      action('切换账号', () => rpc('select', { client: id }), 'primary');
    if (!profile.connected || !profile.subscribed)
      action(
        profile.connected ? '授权使用订阅' : '重新登录',
        () => accounts.signIn(id, profile.connected),
        'primary',
      );
    if (profile.issue?.code === 'file_locked' && profile.remembered)
      action('允许访问登录文件', async () => {
        await allowKeyfile(id);
        await rpc('unlock', { client: id });
      });
    if (profile.connected) {
      action(profile.remembered ? '更换登录文件' : '记住登录', async () => {
        await prepareKeyfile(id);
        await rpc('remember', { client: id });
        toast('已加密保存，请不要分享这个文件。');
      });
      action('重新授权', () => accounts.signIn(id));
    }
    action(
      profile.connected ? '退出登录' : '移除记录',
      async () => {
        if (
          !(await confirmDecision(
            profile.connected ? '退出这个账号？' : '移除本机记录？',
            '这将结束本机连接。若要在 ChatGPT 中完全断开声页，可前往安全与登录设置。',
            profile.connected ? '退出登录' : '移除记录',
          ))
        )
          return;
        const result = await rpc('signOut', { client: id, forget: !profile.connected });
        if (!result.revoked) toast('已在本机退出，远端撤销未确认，可在 ChatGPT 设置中断开。');
      },
      'ghost',
    );
    card.append(row, actions);
    if (profile.issue) card.append(node('p', 'notice warn', profile.issue.message));
    $('accounts').append(card);
  }
  paintReadiness();
  paintModels();
}

function paintPairs(key: 'shortcuts' | 'corrections') {
  const root = $(key + 'Rows');
  root.replaceChildren();
  for (const [i, pair] of prefs[key].entries()) {
    const row = node('div', 'pair');
    row.append(
      node('span', '', pair.phrase),
      node('span', 'muted', pair.command),
      iconButton(
        'Trash2',
        '删除 ' + pair.phrase,
        () => void update({ [key]: prefs[key].filter((_, j) => i !== j) }),
        16,
      ),
    );
    root.append(row);
  }
}

function attachPairs(key: 'shortcuts' | 'corrections', form: string, left: string, right: string) {
  $<HTMLFormElement>(form).onsubmit = (event) => {
    event.preventDefault();
    const phrase = input(left).value.trim();
    const command = input(right).value.trim();
    if (!phrase || !command || phrase === command) {
      toast('请填写两个不同的内容。');
      return;
    }
    if (seemsSecret(phrase) || seemsSecret(command)) {
      toast('请勿在这里保存登录信息或验证码。');
      return;
    }
    const routeOptions = { search: prefs.search };
    if (
      key === 'shortcuts' &&
      route(phrase, routeOptions).some((item) => item.kind === 'control')
    ) {
      toast('停止、挂断等通话口令不能覆盖。');
      return;
    }
    if (key === 'shortcuts' && route(command, routeOptions).some((item) => item.kind === 'ask')) {
      toast('请填写可以直接执行的口令或普通网页网址。');
      return;
    }
    if (prefs[key].some((pair) => pair.phrase === phrase)) {
      toast('已经有这个词了，请先删除原来的条目。');
      return;
    }
    if (prefs[key].length >= 50) {
      toast('最多可添加 50 条。');
      return;
    }
    void update({ [key]: [...prefs[key], { phrase, command }] });
    input(left).value = input(right).value = '';
    input(left).focus();
  };
}

async function paintUsage() {
  const { daily, monthly } = await usage();
  const data = select('period').value === 'month' ? monthly : daily;
  $('totals').replaceChildren();
  for (const [name, value] of [
    ['本地操作', data.local],
    ['模型请求', data.requests],
    ['发送画面', data.pictures],
  ] as const) {
    const card = node('div', 'total');
    card.append(node('small', '', name), node('b', '', number(value)));
    $('totals').append(card);
  }
  const detail = $('usageDetail');
  detail.replaceChildren();
  for (const [name, total] of [
    ['已回报用量的请求', data.metered],
    ['输入 token', data.input],
    ['其中缓存命中', data.cached],
    ['输出 token', data.output],
    ['其中思考 token', data.reasoning],
  ] as const) {
    const row = node('div', 'lineStat');
    row.append(node('span', '', name), node('strong', '', number(total)));
    detail.append(row);
  }
  detail.append(
    node(
      'p',
      '',
      '只统计接口成功返回的用量数字。请求被打断时仍可能消耗额度。不同模型和思考等级的消耗不同，不能直接换算为套餐百分比。',
    ),
  );
}

async function paintGuide() {
  for (const section of examples) {
    const group = node('div', 'exampleGroup'),
      list = node('ul'),
      title = node('h3');
    title.append(icon(section.icon, 17), section.heading);
    for (const text of section.lines) list.append(node('li', '', text));
    group.append(title, list);
    $('examples').append(group);
  }
  const hotkeys = await chrome.commands.getAll();
  for (const c of hotkeys) {
    const row = node('div', 'setting');
    row.append(
      node(
        'span',
        'grow',
        c.name === '_execute_action' ? '打开面板或切换通话' : c.description || c.name,
      ),
      node('kbd', '', c.shortcut || '未分配'),
    );
    $('hotkeys').append(row);
  }
}

async function launch(mode: 'panel' | 'notes' = 'panel') {
  const open = chrome.sidePanel.open({ windowId: chrome.windows.WINDOW_ID_CURRENT });
  const current = await chrome.tabs.getCurrent();
  if (mic && mode === 'panel') void primeSpeech().catch(() => {});
  await update({ onboarded: true }, true);
  if (!current) return;
  const key = 'intent:' + current.windowId;
  await chrome.storage.session.set({
    [key]: { type: mode, at: Date.now(), key: crypto.randomUUID() },
  });
  try {
    await open;
  } catch {
    toast('请点浏览器工具栏中的声页图标。');
    return;
  }
  const previous = (await chrome.tabs.query({ currentWindow: true }))
    .filter((t) => t.id !== current.id && !t.incognito && t.url?.startsWith('http'))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  if (previous?.id) await chrome.tabs.update(previous.id, { active: true });
}

async function main() {
  fillIcons();
  viewSection();
  $('version').textContent = 'TabLilt  ' + chrome.runtime.getManifest().version;
  prefs = await getSettings();
  onTheme(() => prefs.theme);
  bootControls();
  buildPermissions();
  paintVoices();
  speechSynthesis?.addEventListener('voiceschanged', paintVoices);
  attachPairs('shortcuts', 'shortcutForm', 'phrase', 'command');
  attachPairs('corrections', 'correctionForm', 'heard', 'replace');
  accounts.addEventListener('change', paintAccounts);
  const trial = new MicTrial(() => prefs);
  btn('allowMic').onclick = () => {
    if (mic) {
      voice.stop();
      trial.start();
    } else void requestMic();
  };
  btn('grantDevice').onclick = () => void requestMic();
  btn('micTrial').onclick = () => {
    voice.stop();
    trial.start();
  };
  btn('finish').onclick = () => void launch().catch(errorToast);
  btn('connect').onclick = () => {
    if (accounts.active?.subscribed) location.hash = 'account';
    else
      void accounts.signIn(accounts.active?.client, !!accounts.active?.connected).catch(errorToast);
  };
  btn('addAccount').onclick = () => void accounts.signIn().catch(errorToast);
  btn('reloadModels').onclick = () => void accounts.refresh(true);
  select('model').onchange = select('effort').onchange = () => void changeModel();
  window.addEventListener('hashchange', viewSection);
  window.addEventListener('focus', () => {
    void checkMic();
    void permissionsState();
  });
  window.addEventListener('pagehide', () => voice.stop());
  chrome.permissions.onAdded.addListener(() => void permissionsState());
  chrome.permissions.onRemoved.addListener(() => void permissionsState());
  chrome.storage.onChanged.addListener((updates, area) => {
    if (area !== 'local') return;
    if (updates.settings)
      void getSettings().then((latest) => {
        prefs = latest;
        paintSettings();
      });
    if (updates.counters && !$('usage').hidden) void paintUsage();
  });
  paintSettings();
  await Promise.all([checkMic(), permissionsState(), accounts.refresh(), paintGuide()]);
  if (mic && prefs.autoCall && location.hash.replace('#', '') === '' && !prefs.onboarded)
    void primeSpeech().catch(() => {});
  orbit.update('rest');
  if (prefsPage.searchParams.has('mic')) btn('allowMic').focus();
}
void main().catch(errorToast);
