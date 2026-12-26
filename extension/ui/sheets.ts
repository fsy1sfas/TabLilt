import {
  $,
  button,
  icon,
  iconButton,
  node,
  openPreferences,
  number,
  toast,
  errorToast,
} from './dom.ts';
import type { IconName } from './dom.ts';
import type { AccountStatus } from '../cloud/account.ts';
import { levelNames } from '../cloud/catalog.ts';
import type { Settings } from '../shared/settings.ts';
import { setSelection, allPermissions } from '../shared/settings.ts';
import { getNotes, deleteNote, exportNotes } from '../shared/journal.ts';
import type { Counters } from '../shared/journal.ts';
import type { Sharing } from '../browser/assistant.ts';
import { examples } from './examples.ts';
import { usagePage } from '../cloud/transport.ts';
import { activeTab } from '../browser/page.ts';
import { domain } from '../browser/privacy.ts';

type Sheet =
  'menu' | 'models' | 'thinking' | 'privacy' | 'help' | 'notes' | 'usage' | 'extras' | 'pins';
export interface MenuHooks {
  account: AccountStatus;
  prefs: () => Settings;
  counts: () => Counters;
  share: (key: Sharing) => void;
  fill: (text: string) => void;
  run: (text: string) => void;
  windowId: number;
  hasPin: () => boolean;
  pins: () => { site: string; label: string }[];
  removePin: (index: number) => void;
}
export function manageUsage() {
  void chrome.tabs.create({ url: usagePage });
}
export async function siteGrant(windowId: number) {
  const tab = await activeTab(windowId);
  if (!tab.url || !/^https?:/.test(tab.url)) return;
  const url = new URL(tab.url);
  return { origins: [url.protocol + '//' + url.hostname + '/*'] };
}

export class Sheets {
  private hooks: MenuHooks;
  private modal = $<HTMLDialogElement>('sheet');
  private content = $('content');
  private current?: Sheet;
  private nonce = 0;

  constructor(hooks: MenuHooks) {
    this.hooks = hooks;
    $('dismiss').onclick = () => this.close();
    this.modal.addEventListener('click', (event) => {
      const r = this.modal.getBoundingClientRect();
      if (event.target === this.modal && event.clientY < r.y) this.close();
    });
    this.modal.addEventListener('close', () => {
      this.current = undefined;
      this.nonce++;
    });
    hooks.account.addEventListener('change', () => this.refreshAccount());
  }

  get opened() {
    return this.modal.open;
  }
  close() {
    this.modal.close();
  }

  refreshAccount() {
    if (this.current === 'models' || this.current === 'thinking') this.open(this.current);
  }
  private title(text: string) {
    $('sheetTitle').textContent = text;
  }
  private line() {
    this.content.append(node('div', 'divider'));
  }
  private heading(text: string) {
    this.content.append(node('h3', '', text));
  }
  private description(text: string) {
    this.content.append(node('p', '', text));
  }
  private option(glyph: IconName, name: string, run: () => unknown, detail = '', selected = false) {
    const item = node('button', 'menuItem' + (selected ? ' active' : ''));
    item.type = 'button';
    const copy = node('span', 'grow');
    copy.append(node('span', '', name));
    if (detail) copy.append(node('small', '', detail));
    item.append(icon(glyph, 17), copy, icon(selected ? 'Check' : 'ChevronRight', 15));
    item.onclick = () => {
      try {
        const result = run();
        void Promise.resolve(result).catch(errorToast);
      } catch (e) {
        errorToast(e);
      }
    };
    this.content.append(item);
    return item;
  }

  private settings(section: string) {
    this.close();
    openPreferences(section);
  }

  open(sheet: Sheet) {
    this.current = sheet;
    this.content.replaceChildren();
    const id = ++this.nonce;
    const h = this.hooks;
    switch (sheet) {
      case 'menu':
        this.title('工具与设置');
        this.option('CircleHelp', '使用指南', () => this.open('help'), '看看可以直接说什么');
        this.option('NotebookPen', '我的摘记', () => this.open('notes'));
        this.option('ChartNoAxesColumn', '本次用量', () => this.open('usage'));
        this.line();
        this.option('Sparkles', '订阅与模型', () => this.open('models'));
        this.option('Mic', '语音与通话', () => this.settings('voice'));
        this.option('ShieldCheck', '网页与隐私', () => this.settings('access'));
        this.option('Zap', '自定义口令', () => this.settings('shortcuts'));
        this.line();
        this.option('Settings', '所有设置', () => this.settings('start'));
        break;
      case 'models':
      case 'thinking':
        this.models(sheet);
        break;
      case 'extras':
        this.title('提问时附上什么');
        for (const [key, glyph, name, hint] of [
          ['selection', 'TextSelect', '选中文字', '只讨论你在页面上选中的一段'],
          ['text', 'ScanText', '当前网页', '提取相关的网页文字'],
          ['picture', 'ScanEye', '当前画面', '问题发出时截取这个标签页'],
          [
            'compare',
            'GitCompareArrows',
            '多页对比',
            h.hasPin() ? '和刚才记住的页面比较' : '先记住一页，或只保留两个普通网页',
          ],
          ['none', 'MessageSquare', '只发问题', '本条不附加新网页数据'],
        ] as const)
          this.option(
            glyph,
            name,
            () => {
              this.close();
              h.share(key);
            },
            hint,
          );
        this.line();
        this.option(
          'Pin',
          '管理对比页',
          () => this.open('pins'),
          h.pins().length + ' / 3 已记住，另加当前页',
        );
        this.option('ListOrdered', '显示页面编号', () => {
          this.close();
          h.run('显示编号');
        });
        this.option('NotebookPen', '摘下选中文字', () => {
          this.close();
          h.run('把选中的文字存到笔记');
        });
        this.option('BookOpen', '朗读选中文字', () => {
          this.close();
          h.run('读一下选中的文字');
        });
        break;
      case 'pins': {
        this.title('管理对比页');
        const pins = h.pins();
        this.description(
          '记住最多三页的文字片段，换到最后一页后一起比较。记住网页本身不请求 GPT，关闭面板就会清除。',
        );
        pins.forEach((ref, i) => {
          const row = node('div', 'row note');
          const copy = node('div', 'grow');
          copy.append(node('strong', '', ref.label.slice(0, 72)), node('p', '', ref.site));
          row.append(
            copy,
            iconButton('X', '移除 ' + ref.label, () => {
              h.removePin(i);
              this.open('pins');
            }),
          );
          this.content.append(row);
        });
        if (pins.length < 3)
          this.option('Pin', '再记住当前页', () => {
            this.close();
            h.run('记住这页');
          });
        if (pins.length)
          this.content.append(
            button(
              '和当前页一起对比',
              () => {
                this.close();
                h.share('compare');
              },
              'primary wide',
              'GitCompareArrows',
            ),
          );
        break;
      }
      case 'privacy':
        this.title('当前标签页');
        void this.site(id).catch(errorToast);
        break;
      case 'help':
        this.title('试着这样说');
        this.description('点一句放入输入框，改好再发送。通话时也可以接着说。');
        for (const group of examples) {
          const details = node('details');
          const summary = node('summary');
          summary.append(icon(group.icon, 17), group.heading);
          details.append(summary);
          if (group === examples[0]) details.open = true;
          for (const text of group.lines)
            details.append(
              button(
                text,
                () => {
                  this.close();
                  h.fill(text);
                },
                'menuItem',
              ),
            );
          this.content.append(details);
        }
        this.option('Keyboard', '快捷键与常见问题', () => this.settings('guide'));
        break;
      case 'usage': {
        this.title('本次面板用量');
        const stats = h.counts();
        const list = node('div', 'stats');
        for (const [name, value] of [
          ['本地操作', stats.local],
          ['模型请求', stats.requests],
        ] as const) {
          const item = node('div');
          item.append(node('b', '', number(value)), name);
          list.append(item);
        }
        this.content.append(list);
        this.description(
          '已发送 ' +
            stats.pictures +
            ' 张画面。' +
            (stats.metered
              ? '已收到 ' +
                stats.metered +
                ' 次模型用量，输入 ' +
                number(stats.input) +
                '、输出 ' +
                number(stats.output) +
                ' token。'
              : '等待你说话时没有模型推理请求。'),
        );
        this.description('中断请求也可能计入用量。实际扣量和剩余限额以 ChatGPT 为准。');
        this.option('ExternalLink', '管理 ChatGPT 用量', manageUsage);
        this.option('Gauge', '本机统计和请求上限', () => this.settings('usage'));
        break;
      }
      case 'notes':
        this.title('我的摘记');
        void this.notes(id).catch(errorToast);
        break;
    }
    this.content.scrollTop = 0;
    if (!this.modal.open) this.modal.showModal();
  }

  private async site(id: number) {
    const tab = await activeTab(this.hooks.windowId);
    const grant = await siteGrant(this.hooks.windowId);
    const allowed = grant && (await chrome.permissions.contains(grant));
    if (id !== this.nonce) return;
    this.description(tab.url ? domain(tab.url) : '可通过点击扩展图标，获得当前网页的临时访问权。');
    if (grant && !allowed)
      this.option(
        'ShieldCheck',
        '始终允许这个网站',
        async () => {
          const accepted = await chrome.permissions.request(grant);
          this.close();
          toast(accepted ? '已允许这个网站' : '未更改权限');
        },
        '只为本站保留访问权限',
      );
    if (!allowed)
      this.option(
        'Globe2',
        '一次授权常用功能',
        async () => {
          const accepted = await chrome.permissions.request(allPermissions);
          this.close();
          toast(accepted ? '已启用常用功能' : '保留原有权限');
        },
        '网站、标签页、书签、历史与分组',
      );
    const prefs = this.hooks.prefs();
    this.option(
      'ScanText',
      '网页文字',
      () => this.settings('access'),
      prefs.shareText ? '你讨论当前页时才发送相关文字' : '未启用网页文字分享',
      prefs.shareText,
    );
    this.option(
      'ScanEye',
      '画面分析',
      () => this.settings('access'),
      prefs.sharePicture ? '你要求看图时才发送单张截图' : '未启用画面分享',
      prefs.sharePicture,
    );
    this.option('SlidersHorizontal', '管理权限', () => this.settings('access'));
  }

  private models(kind: 'models' | 'thinking') {
    const { account } = this.hooks;
    const settings = this.hooks.prefs();
    this.title(kind === 'models' ? '订阅与模型' : '思考等级');
    const active = account.active;
    if (!account.models.length) {
      this.description(
        account.issue?.message ||
          active?.issue?.message ||
          (account.loading
            ? '正在连接…'
            : '使用你的 ChatGPT 订阅来理解网页、看图和处理复杂指令。无需 API 密钥。'),
      );
      if (!account.loading) {
        if (active?.subscribed)
          this.content.append(
            button('刷新模型', () => void account.refresh(true), 'primary wide', 'RotateCcw'),
          );
        else
          this.content.append(
            button(
              'Continue with ChatGPT',
              () => {
                this.close();
                void account.signIn(active?.client, !!active?.connected).catch(errorToast);
              },
              'auth wide',
            ),
          );
      }
      this.option('KeyRound', '账号和登录文件', () => this.settings('account'));
      this.option('Zap', '查看无需模型的口令', () => this.open('help'));
      return;
    }
    const selected = account.selection(settings);
    const current = account.models.find((m) => m.id === selected.model)!;
    if (settings.mode === 'offline')
      this.content.append(node('div', 'notice warn', '仅本地口令已开启。可在订阅设置里切换。'));
    if (kind === 'models') {
      this.heading('按账号提供的模型');
      for (const m of account.models)
        this.option(
          'Sparkles',
          m.name,
          async () => {
            const effort = m.id === selected.model ? selected.effort : (m.efforts[0] ?? 'auto');
            await setSelection(account.state.selected, { model: m.id, effort });
            this.close();
          },
          [m.id === 'gpt-6-luna' ? '轻量' : '', m.images ? '文字与画面' : '文字']
            .filter(Boolean)
            .join(' · '),
          m.id === selected.model,
        );
      this.line();
      this.option('Gauge', '思考等级 · ' + levelNames[selected.effort], () =>
        this.open('thinking'),
      );
    } else {
      this.description(current.name + '。等级越高，通常等待越久，使用额度也越多。');
      for (const effort of ['auto', ...current.efforts] as const)
        this.option(
          'Gauge',
          levelNames[effort],
          async () => {
            await setSelection(account.state.selected, { model: selected.model, effort });
            this.close();
          },
          effort === 'auto' ? '由模型决定' : effort,
          selected.effort === effort,
        );
      this.line();
    }
    this.option('Settings', '管理账号和表达偏好', () => this.settings('account'));
    this.option('ExternalLink', '管理 ChatGPT 用量', manageUsage);
  }

  private async notes(id: number) {
    const notes = await getNotes();
    if (id !== this.nonce) return;
    this.description(
      notes.length ? '只保存在当前设备。' : '选中网页上一段文字，再说“把选中的文字存到笔记”。',
    );
    if (!notes.length) return;
    this.option(
      'Download',
      '导出全部摘记',
      () => {
        const a = node('a');
        a.href = URL.createObjectURL(
          new Blob([exportNotes(notes)], { type: 'text/plain;charset=utf-8' }),
        );
        a.download = 'TabLilt-notes-' + new Date().toISOString().slice(0, 10) + '.txt';
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      },
      notes.length + ' 条 · 纯文本',
    );
    for (const note of notes) {
      const card = node('div', 'note'),
        row = node('div', 'row');
      const copy = () =>
        void navigator.clipboard.writeText(note.text).then(
          () => {
            this.close();
            toast('已复制');
          },
          () => this.hooks.fill(note.text),
        );
      const remove = iconButton('Trash2', '删除摘记', () => {});
      remove.onclick = () => {
        remove.replaceChildren(icon('Check', 15));
        remove.title = '再次点击删除这条摘记';
        remove.classList.add('alert');
        const original = remove.onclick;
        remove.onclick = async () => {
          await deleteNote(note.id);
          this.open('notes');
        };
        window.setTimeout(() => {
          remove.replaceChildren(icon('Trash2', 15));
          remove.title = '删除摘记';
          remove.classList.remove('alert');
          remove.onclick = original;
        }, 4000);
      };
      row.append(
        node('strong', 'grow truncate', note.source),
        iconButton('Copy', '复制摘记', copy, 15),
        remove,
      );
      card.append(
        row,
        node('small', '', new Date(note.at).toLocaleString('zh-CN')),
        node('p', '', note.text),
      );
      this.content.append(card);
    }
  }
}
