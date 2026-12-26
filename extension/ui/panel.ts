import {
  $,
  button,
  fillIcons,
  icon,
  node,
  openPreferences,
  setLabel,
  applyTheme,
  onTheme,
  toast,
  errorToast,
} from './dom.ts';
import { CallUI } from './call.ts';
import { Orbit } from './orbit.ts';
import { Sheets, manageUsage, siteGrant } from './sheets.ts';
import type { Sharing, RunOptions } from '../browser/assistant.ts';
import { Assistant } from '../browser/assistant.ts';
import type { Consent, Outcome } from '../browser/result.ts';
import { activeTab } from '../browser/page.ts';
import { domain, restricted, seemsSecret, guardedTitle } from '../browser/privacy.ts';
import { Conversation } from './thread.ts';
import type { Turn } from './thread.ts';
import { AccountStatus } from '../cloud/account.ts';
import { levelNames } from '../cloud/catalog.ts';
import { Speaker } from '../voice/speaker.ts';
import { getSettings, initialSettings, permissionFor, setSettings } from '../shared/settings.ts';
import { addUsage, emptyMeter, increment } from '../shared/journal.ts';
import { publicIssue } from '../shared/errors.ts';
import type { Issue } from '../shared/errors.ts';
import { rpc } from '../shared/rpc.ts';
import { micGranted } from '../voice/input.ts';

let prefs = initialSettings();
const account = new AccountStatus();
let counters = emptyMeter();
let windowId: number;
let assistant: Assistant;
let sheets: Sheets;
let call: CallUI;
let speaker: Speaker;
let conversation: Conversation;
let shared: Sharing = 'auto';
let busy = false;
let waiting = false;
let progress = '';
let streaming = false;
let voiceReply = false;
let dispatchedAt = 0;
let action: AbortController | undefined;
let turn: Turn | undefined;
let lastIntent = '';
let lastPage = 0;
let audible = false;
let lastAccount = '';
let wasConnected = false;
let isPinned = false;
let pendingChoice: ((yes: boolean) => void) | undefined;
const prompt = $<HTMLTextAreaElement>('prompt');

function status() {
  const speaking = speaker.speaking;
  $('activity').hidden = waiting || (!busy && !speaking);
  $('activityText').textContent = speaking ? '正在播报' : progress;
  $('activityIcon').replaceChildren(icon(speaking ? 'AudioLines' : 'LoaderCircle', 15));
  $('activityIcon').classList.toggle('spin', !speaking);
  $('meter').textContent = '本地 ' + counters.local + ' · GPT ' + counters.requests;
  call?.draw();
}

function models() {
  const active = account.active;
  let label = '连接 ChatGPT';
  let state = '本地口令';
  const ready = account.ready && prefs.mode !== 'offline';
  if (ready) {
    const selection = account.selection(prefs);
    label = account.models.find((m) => m.id === selection.model)?.name ?? selection.model;
    state = '使用订阅';
    $('effortLabel').textContent = levelNames[selection.effort];
    setLabel($('thinking'), '思考等级 · ' + levelNames[selection.effort]);
  } else if (prefs.mode === 'offline') {
    label = '仅本地口令';
    state = '未启用 GPT';
  } else if (active?.connected) {
    label = active.subscribed ? '订阅模型' : '允许使用订阅';
    state = account.loading ? '正在连接' : account.issue ? '连接异常' : '仅登录';
  } else if (account.state.signingIn) {
    label = '授权中…';
  }
  $('modelLabel').textContent = label;
  $('thinking').hidden = !ready;
  $('statusText').textContent = state;
  $('status').querySelector('.dot')?.classList.toggle('off', !ready);
  setLabel($('status'), ready ? '正在使用 ChatGPT 订阅 · 管理用量' : '查看连接与本地功能');
  setLabel($('models'), ready ? '选择订阅模型 · ' + label : '订阅与模型');
  if (lastAccount && (lastAccount !== active?.client || (wasConnected && !active?.connected))) {
    interrupt();
    assistant.clear();
    conversation.clear();
  }
  lastAccount = active?.client ?? '';
  wasConnected = !!active?.connected;
}

async function showPage() {
  const seq = ++lastPage;
  const tab = await activeTab(windowId).catch(() => null);
  if (seq !== lastPage) return;
  audible = !!tab?.audible;
  const challenge = guardedTitle(tab?.title || '');
  const site = challenge ? '请在网页完成验证' : tab?.url ? domain(tab.url) : '当前标签页';
  $('site').textContent = site;
  $('pageIcon').replaceChildren(
    icon(challenge || (tab?.url && restricted(tab.url)) ? 'Lock' : 'Globe2', 14),
  );
  setLabel($('page'), site + ' · 网页访问权限');
}

function fill(text: string) {
  if (sheets.opened) sheets.close();
  if (call.on && !call.clipMode && $('composerArea').hidden) $('type').click();
  prompt.value = text.slice(0, 4200);
  sizeInput();
  prompt.focus();
}

function sizeInput() {
  prompt.style.height = 'auto';
  prompt.style.height = Math.min(prompt.scrollHeight + 1, 128) + 'px';
  const text = !!prompt.value.trim();
  $('call').hidden = text || !!call?.on;
  $('send').hidden = !text && shared === 'auto';
  if (shared !== 'auto') $('call').hidden = true;
}
function share(scope: Sharing) {
  shared = scope;
  const labels = {
    auto: '',
    none: '只发问题',
    text: '当前网页',
    picture: '当前画面',
    compare: '多页对比',
    selection: '选中文字',
  };
  $('sharing').hidden = shared === 'auto';
  $('shareLabel').textContent = labels[scope];
  if (scope !== 'auto') prompt.focus();
  sizeInput();
}

function confirm(step: Consent, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<boolean>((resolve) => {
    waiting = true;
    $('decision').hidden = false;
    $('decisionTitle').textContent = step.title;
    $('decisionSite').textContent = step.site ?? '仅限当前窗口';
    $('decisionDetail').textContent = step.detail;
    const photo = $<HTMLImageElement>('decisionImage');
    photo.hidden = !step.image;
    if (step.image) photo.src = step.image;
    else photo.removeAttribute('src');
    $('approve').textContent = step.accept;
    call.decision(true);
    status();
    $('reject').focus();
    function finish(yes: boolean) {
      pendingChoice = undefined;
      signal.removeEventListener('abort', abort);
      clearTimeout(timer);
      waiting = false;
      $('decision').hidden = true;
      $('decisionDetail').textContent = '';
      $<HTMLDialogElement>('photoDialog').close();
      $<HTMLImageElement>('photoView').removeAttribute('src');
      photo.removeAttribute('src');
      call.decision(false);
      status();
      resolve(yes);
    }
    const abort = () => finish(false);
    const timer = window.setTimeout(abort, 60000);
    pendingChoice = finish;
    signal.addEventListener('abort', abort, { once: true });
  });
}

function interrupt(onsetAt?: number) {
  // A cold recognizer can deliver several formerly well-spaced utterances in
  // the same instant. An onset captured before a local action began is not a
  // real-time interruption of that action. New final commands still supersede it.
  if (
    onsetAt !== undefined &&
    onsetAt < dispatchedAt &&
    busy &&
    !turn?.usedModel &&
    !waiting &&
    performance.now() - dispatchedAt < 480
  ) {
    speaker.stop();
    return;
  }
  const running = action;
  action = undefined;
  running?.abort();
  turn?.error({ code: 'stopped', message: '已停止。' });
  turn = undefined;
  speaker.stop();
  busy = false;
  streaming = false;
  status();
}

function stopButton() {
  if (call.clipMode) call.end(false);
  else if (call.on) call.dropUtterance();
  interrupt();
  void assistant.driver.clear();
}

function recovery(issue: Issue, repeat: () => void) {
  const buttons: HTMLElement[] = [];
  const add = (label: string, fn: () => void, primary = false) => {
    const el = button(label, fn, primary ? 'primary' : 'secondary');
    if (buttons.length) el.style.marginLeft = '6px';
    buttons.push(el);
  };
  const request = permissionFor(issue.code);
  if (request) {
    if (issue.code === 'permission') {
      add(
        '仅此网站',
        async () => {
          const grant = await siteGrant(windowId);
          if (!grant) {
            toast('请在目标页面点击工具栏中的声页图标。');
            return;
          }
          try {
            if (await chrome.permissions.request(grant)) repeat();
          } catch {
            toast('请在扩展详情里授权本站。');
          }
        },
        true,
      );
    }
    add(
      issue.code === 'permission' ? '允许跨站访问' : '允许并继续',
      async () => {
        try {
          if (await chrome.permissions.request(request)) repeat();
        } catch {
          toast('未获得权限，可从设置中开启。');
        }
      },
      issue.code !== 'permission',
    );
    return buttons;
  }
  switch (issue.code) {
    case 'share_picture':
    case 'share_text': {
      const picture = issue.code === 'share_picture';
      add(
        picture ? '允许按需看画面' : '允许按需读文字',
        async () => {
          prefs = await setSettings(picture ? { sharePicture: true } : { shareText: true });
          repeat();
        },
        true,
      );
      add('隐私设置', () => openPreferences('access'));
      break;
    }
    case 'sign_in':
    case 'consent':
      add(
        'Continue with ChatGPT',
        () =>
          void account.signIn(account.active?.client, issue.code === 'consent').catch(errorToast),
        true,
      );
      break;
    case 'offline':
    case 'capability':
    case 'file_locked':
    case 'file_changed':
    case 'identity':
    case 'no_file':
    case 'catalog':
    case 'model_changed':
    case 'no_image':
      add('订阅与模型', () => openPreferences('account'));
      break;
    case 'local_page':
      add('管理网页权限', () => openPreferences('access'));
      break;
    case 'limit':
    case 'limited':
      add('管理用量', manageUsage, true);
      if (issue.code === 'limit')
        add('我已检查，恢复请求', async () => {
          if (account.active) {
            await rpc('resume', { client: account.active.client });
            toast('已恢复。请重新发出指令。');
          }
        });
      break;
    case 'budget':
      add('调整上限', () => openPreferences('usage'));
      break;
    case 'network':
    case 'busy':
    case 'timeout':
    case 'interrupted':
      add('重试', repeat);
      break;
    case 'mic_permission':
    case 'mic_missing':
    case 'mic_busy':
    case 'mic':
      add('启用麦克风', () => openPreferences('voice'), true);
      break;
    case 'missing':
      add('使用指南', () => sheets.open('help'));
      break;
    case 'no_text':
      add('看当前画面', () => share('picture'));
      break;
  }
  return buttons;
}

function voiceError(e: Issue) {
  if (e.code === 'mic_permission') openPreferences('voice');
  conversation.begin('启用语音', 'text', () => void call.toggleCall()).error(e);
}

async function execute(
  text: string,
  options: RunOptions,
  work?: (signal: AbortSignal) => Promise<Outcome>,
  speechEnd?: number,
) {
  if (waiting) {
    toast('请先确认或取消当前操作。');
    return;
  }
  if (!text.trim()) return;
  if (seemsSecret(text)) {
    toast('检测到可能的敏感信息，未发送。');
    return;
  }
  interrupt();
  const controller = (action = new AbortController());
  const signal = controller.signal;
  const started = performance.now();
  dispatchedAt = started;
  const myTurn = (turn = conversation.begin(
    text,
    options.source,
    () => void execute(text, options, work),
  ));
  busy = true;
  voiceReply = options.source !== 'text' && prefs.speak;
  streaming = false;
  progress = '正在处理';
  status();
  try {
    const outcome = await (work ? work(signal) : assistant.run(text, options, signal));
    signal.throwIfAborted();
    const ms = performance.now() - started;
    myTurn.end(
      outcome,
      ms,
      speechEnd !== undefined ? Math.max(ms, performance.now() - speechEnd) : undefined,
    );
    if (streaming) speaker.append('', true);
    else if (outcome.spoken && outcome.localOnly && /朗读|第 \d+ 段/.test(outcome.details || ''))
      speaker.say(outcome.spoken);
    else if (voiceReply && (myTurn.usedModel || prefs.announce || outcome.choices)) {
      if (outcome.spoken !== '') speaker.say(outcome.spoken ?? outcome.text);
    }
  } catch (e) {
    if (!signal.aborted) {
      const issue = publicIssue(e);
      if (streaming) speaker.stop();
      myTurn.error(issue);
      if (
        voiceReply &&
        [
          'missing',
          'no_text',
          'sign_in',
          'not_eligible',
          'no_selection',
          'changed',
          'limit',
        ].includes(issue.code)
      )
        speaker.say(issue.message.split('。')[0] + '。');
    }
  } finally {
    if (action === controller) {
      turn = undefined;
      action = undefined;
      busy = false;
      streaming = false;
      status();
    }
  }
}

function sendText(text: string, scope: Sharing = 'auto') {
  void execute(text, { source: 'text', share: scope });
}
function submitField() {
  const defaults: Record<Sharing, string> = {
    auto: '',
    none: '',
    text: '概括这一页的要点',
    picture: '看一下当前画面，简短说说你看到什么',
    selection: '解释我选中的内容',
    compare: '比较这些页面，列出最重要的区别，最后给一个明确建议',
  };
  const value = prompt.value.trim() || defaults[shared];
  if (!value || waiting) return;
  const attached = shared;
  prompt.value = '';
  share('auto');
  sendText(value, attached);
}
function toggleSound() {
  if (prefs.speak) speaker.stop();
  void setSettings({ speak: !prefs.speak }).then((updated) => {
    prefs = updated;
    paintPreferences();
    toast(prefs.speak ? '语音回答已开启' : '语音回答已关闭');
  });
}
function paintPreferences() {
  speaker.configure(prefs);
  call.keepReady(prefs.holdReady);
  applyTheme(prefs.theme);
  if (!prefs.speak && streaming) speaker.stop();
  $('sound').replaceChildren(icon(prefs.speak ? 'Volume2' : 'VolumeX', 18));
  setLabel($('sound'), prefs.speak ? '关闭语音回答' : '开启语音回答');
  $('sound').setAttribute('aria-pressed', String(prefs.speak));
  models();
  call.draw();
}

async function intent() {
  const key = 'intent:' + windowId;
  const value = (await chrome.storage.session.get(key))[key] as
    { key: string; type: string; at: number; selection?: boolean } | undefined;
  if (!value || value.key === lastIntent || Date.now() - value.at > 10000) return;
  lastIntent = value.key;
  await chrome.storage.session.remove(key);
  switch (value.type) {
    case 'call':
      if (call.on) {
        call.end();
        return;
      }
      if (!prefs.autoCall) return;
      if (!(await micGranted())) {
        toast('点击通话后允许使用麦克风。');
        return;
      }
      void call.toggleCall();
      return;
    case 'voice':
      void call.toggleClip();
      return;
    case 'selection':
      if (value.selection) sendText('请解释我选中的这段文字', 'selection');
      return;
    case 'discuss':
      sendText('概括这一页的要点，给出简短评价', 'text');
      return;
    case 'notes':
      sheets.open('notes');
      return;
    default:
      return;
  }
}

function buttons() {
  const photoDialog = $<HTMLDialogElement>('photoDialog');
  const large = $<HTMLImageElement>('photoView');
  const photo = $<HTMLImageElement>('decisionImage');
  photo.onclick = () => {
    if (!waiting || !photo.src.startsWith('data:image/jpeg;base64,')) return;
    large.classList.remove('actual');
    large.src = photo.src;
    photoDialog.showModal();
  };
  photo.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      photo.click();
    }
  };
  large.onclick = $('scalePhoto').onclick = () => large.classList.toggle('actual');
  $('closePhoto').onclick = () => photoDialog.close();
  photoDialog.onclose = () => large.removeAttribute('src');
  $('menu').onclick = () => sheets.open('menu');
  $('models').onclick = () => sheets.open('models');
  $('thinking').onclick = () => sheets.open('thinking');
  $('usage').onclick = () => sheets.open('usage');
  $('page').onclick = () => sheets.open('privacy');
  $('extras').onclick = () => sheets.open('extras');
  $('guide').onclick = () => sheets.open('help');
  $('status').onclick = () => sheets.open(account.ready ? 'usage' : 'models');
  $('sound').onclick = toggleSound;
  $('newChat').onclick = () => {
    interrupt();
    assistant.clear();
    conversation.clear();
    prompt.value = '';
    share('auto');
    toast('已清空当前对话');
  };
  $('stop').onclick = stopButton;
  $('reject').onclick = () => pendingChoice?.(false);
  $('approve').onclick = () => pendingChoice?.(true);
  for (const el of document.querySelectorAll<HTMLElement>('[data-phrase]'))
    el.onclick = () => sendText(el.dataset.phrase!);
  $('noShare').onclick = () => share('auto');
  $('readPage').onclick = () => {
    if (prompt.value.trim()) share('text');
    else sendText('概括这页最重要的内容', 'text');
  };
  $('look').onclick = () => {
    if (prompt.value.trim()) share('picture');
    else sendText('看一下当前画面，给我简短的评价', 'picture');
  };
  $('compare').onclick = () => (isPinned ? share('compare') : sendText('记住这页'));
  $('pinnedLabel').onclick = () => sheets.open('pins');
  $('dropPin').onclick = () => sendText('忘记对比页');
  $('composer').onsubmit = (e) => {
    e.preventDefault();
    submitField();
  };
  prompt.oninput = sizeInput;
  prompt.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      submitField();
    }
  };
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || sheets.opened || photoDialog.open) return;
    if (waiting) {
      pendingChoice?.(false);
      return;
    }
    if (busy || speaker.speaking || call.clipMode) {
      stopButton();
      return;
    }
    if (call.on) call.end();
    else share('auto');
  });
}

async function main() {
  fillIcons();
  const current = await chrome.windows.getCurrent();
  if (current.id === undefined) return;
  windowId = current.id;
  prefs = await getSettings();
  onTheme(() => prefs.theme);
  const orbit = new Orbit($<HTMLCanvasElement>('orb'));
  speaker = new Speaker(status, () => toast('未找到匹配的本机声音。请在语音设置里选择。'));
  assistant = new Assistant(windowId, {
    settings: () => prefs,
    account,
    confirm,
    count: (change) => {
      if (change.requests) turn?.beginPlan();
      counters = increment(counters, change);
      void addUsage(change).catch(() => toast('本机用量统计暂不可写。'));
      status();
    },
    progress: (text) => {
      progress = text;
      status();
    },
    delta: (text, read) => {
      turn?.delta(text);
      if (voiceReply && read && prefs.speak) {
        streaming = true;
        speaker.append(text);
      }
    },
    control: (name) => {
      if (name === 'hangup') call.end(false);
      if (name === 'quiet' && call.on && !call.muted) call.mute();
      if (name === 'clear') conversation.clear();
    },
    panel: (kind) => sheets.open(kind),
    pinned: (text) => {
      isPinned = !!text;
      $('pinned').hidden = !text;
      $('pinnedLabel').textContent = '对比页 · ' + text;
      $('compareText').textContent = text ? '一起对比' : '记住这页';
      $('compare').title = text ? '把这些页面放在一起比较' : '记住当前页，换一页再对比';
    },
  });
  sheets = new Sheets({
    account,
    prefs: () => prefs,
    counts: () => counters,
    windowId,
    share,
    fill,
    run: sendText,
    hasPin: () => isPinned,
    pins: () => assistant.pins(),
    removePin: (index) => assistant.removePin(index),
  });
  conversation = new Conversation({
    read: (text) => {
      interrupt();
      speaker.say(text);
    },
    retry: fill,
    recovery,
    pick: (n) => void execute('第 ' + n + ' 个', { source: 'text' }, (s) => assistant.pick(n, s)),
    undo: () => void execute('撤销上一步', { source: 'text' }, (s) => assistant.back(s)),
  });
  call = new CallUI(
    {
      settings: () => prefs,
      speaker,
      orbit,
      error: voiceError,
      interrupt,
      submit: (value, source, speechEnd) => void execute(value, { source }, undefined, speechEnd),
      inject: fill,
      call: (enabled) => assistant.call(enabled),
      busy: () => busy,
      waiting: () => waiting,
      audible: () => audible,
      visible: () => document.visibilityState === 'visible',
    },
    windowId,
  );
  paintPreferences();
  buttons();
  status();
  sizeInput();
  account.addEventListener('change', models);
  chrome.storage.onChanged.addListener((change, area) => {
    if (area === 'local' && change.settings)
      void getSettings().then((value) => {
        prefs = value;
        paintPreferences();
      });
    if (area === 'session' && change['intent:' + windowId]?.newValue) void intent();
  });
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (sender.id !== chrome.runtime.id) return;
    if (!sender.tab && msg?.kind === 'stop') {
      stopButton();
      return;
    }
    if (
      msg?.kind === 'page-takeover' &&
      sender.tab?.active &&
      sender.tab.windowId === windowId &&
      sender.frameId === 0
    ) {
      if (msg.force) stopButton();
      else if (busy || waiting) {
        interrupt();
        toast('已暂停，由你接手。');
      }
    }
  });
  chrome.windows.onFocusChanged.addListener((id) => {
    if (id !== windowId && id !== chrome.windows.WINDOW_ID_NONE && (waiting || busy)) {
      interrupt();
      toast('窗口已切换，已停止当前操作。');
    }
  });
  chrome.tabs.onActivated.addListener((active) => {
    if (active.windowId === windowId) void showPage();
  });
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (
      tab.windowId === windowId &&
      tab.active &&
      (change.url || change.title || change.audible !== undefined || change.status === 'complete')
    )
      void showPage();
  });
  window.addEventListener('pagehide', () => {
    assistant.destroy();
    speaker.stop();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && call.on) call.end();
  });
  void showPage();
  void account.refresh();
  void intent();
}
void main().catch((e) => {
  const message = node('p', 'notice warn', publicIssue(e).message);
  $('thread').append(message);
});
