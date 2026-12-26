import { $, node, icon, iconButton, button, toast } from './dom.ts';
import type { Issue } from '../shared/errors.ts';
import type { Source } from '../browser/assistant.ts';
import type { Outcome } from '../browser/result.ts';
import { saveNote } from '../shared/journal.ts';

interface Actions {
  read: (text: string) => void;
  retry: (text: string) => void;
  undo: () => void;
  pick: (n: number) => void;
  recovery: (issue: Issue, repeat: () => void) => HTMLElement[];
}

export function safeText(text: string) {
  // Keep all model and page output as plain text. Only typographic emphasis
  // and inline code are recognized. No HTML or model-supplied links.
  const fragment = document.createDocumentFragment();
  const normalized = text.replace(/^#{1,4}\s+(.+)$/gm, '**$1**').replace(/^\s*[-*]\s+/gm, '• ');
  let cursor = 0;
  for (const m of normalized.matchAll(/\*\*([^*\n]{1,250})\*\*|\x60([^\x60\n]{1,170})\x60/g)) {
    fragment.append(normalized.slice(cursor, m.index));
    fragment.append(m[1] ? node('strong', '', m[1]) : node('code', '', m[2]));
    cursor = m.index + m[0].length;
  }
  fragment.append(normalized.slice(cursor));
  return fragment;
}

export class Conversation {
  private wrap = $('flow');
  private thread = $('thread');
  private actions: Actions;
  private following = true;

  constructor(actions: Actions) {
    this.actions = actions;
    this.wrap.addEventListener(
      'scroll',
      () => {
        this.following = this.wrap.scrollHeight - this.wrap.scrollTop - this.wrap.clientHeight < 48;
        $('latest').hidden = this.following || !this.thread.childElementCount;
      },
      { passive: true },
    );
    $('latest').onclick = () => this.bottom(true);
  }

  get empty() {
    return !this.thread.childElementCount;
  }
  private bottom(force = false) {
    if (!this.following && !force) return;
    requestAnimationFrame(() => {
      this.wrap.scrollTop = this.wrap.scrollHeight;
      this.following = true;
      $('latest').hidden = true;
    });
  }

  clear() {
    this.thread.replaceChildren();
    $('landing').hidden = false;
    $('latest').hidden = true;
    this.wrap.scrollTop = 0;
  }

  begin(text: string, source: Source, repeat: () => void) {
    this.thread.querySelectorAll<HTMLButtonElement>('.choice,.undoKey').forEach((b) => {
      b.disabled = true;
    });
    $('landing').hidden = true;
    const row = node('article', 'turn'),
      right = node('div', 'request'),
      bubble = node('div', 'bubble');
    if (source !== 'text') {
      const symbol = node('span', 'audioMark');
      symbol.append(icon(source === 'call' ? 'AudioLines' : 'Mic', 15));
      bubble.append(symbol);
    }
    bubble.append(document.createTextNode(text));
    right.append(bubble);
    const answer = node('div', 'answer'),
      badge = node('div', 'badge'),
      stack = node('div', 'grow');
    const response = node('div', 'answerText pending'),
      meta = node('div', 'meta');
    badge.append(icon('LoaderCircle', 14));
    stack.append(response);
    answer.append(badge, stack);
    row.append(right, answer);
    this.thread.append(row);
    while (this.thread.childElementCount > 80) this.thread.firstElementChild?.remove();
    this.bottom(true);

    let value = '';
    let closed = false;
    let model = false;
    const beginPlan = () => {
      if (closed) return;
      model = true;
      answer.classList.add('plan');
      badge.replaceChildren(icon('Sparkles', 14));
    };
    const final = () => {
      closed = true;
      response.classList.remove('pending');
    };
    const task = {
      beginPlan,
      get usedModel() {
        return model;
      },
      get streamed() {
        return !!value;
      },
      delta: (part: string) => {
        if (closed) return;
        value += part;
        response.textContent = value;
        this.bottom();
      },
      end: (outcome: Outcome, ms: number, voiceDelay?: number) => {
        if (closed) return;
        final();
        badge.replaceChildren(icon(model ? 'Sparkles' : 'Check', 14));
        response.replaceChildren(safeText(outcome.text));
        if (outcome.details) stack.append(node('div', 'detail', outcome.details));
        if (outcome.choices) {
          const list = node('div', 'choices');
          for (const [i, option] of outcome.choices.entries()) {
            const b = node('button', 'choice');
            const label = node('span', 'grow');
            label.append(node('span', 'choiceTitle', option.label));
            if (option.hint) label.append(node('small', '', option.hint));
            b.append(node('span', 'idx', String(i + 1)), label, icon('ChevronRight', 14));
            b.onclick = () => this.actions.pick(i + 1);
            list.append(b);
          }
          stack.append(list);
        }
        const format = (n: number) =>
          n >= 1000 ? (n / 1000).toFixed(1) + ' 秒' : Math.max(1, Math.round(n)) + ' ms';
        const met = node('small', '', (model ? 'GPT' : '本地') + ' · ' + format(voiceDelay ?? ms));
        met.title =
          voiceDelay === undefined
            ? '从收到文字到本次处理完成'
            : '从检测到说话结束到本次处理完成，含听写';
        meta.append(met);
        if (outcome.undo) {
          const undo = iconButton('Undo2', '撤销刚才的操作', this.actions.undo, 14);
          undo.classList.add('undoKey');
          meta.append(undo);
        }
        if (outcome.text.length > 24 || model) {
          meta.append(
            iconButton('Volume2', '朗读这条回复', () => this.actions.read(outcome.text), 14),
          );
          meta.append(
            iconButton(
              'Copy',
              '复制这条回复',
              () =>
                void navigator.clipboard.writeText(outcome.text).then(
                  () => toast('已复制'),
                  () => toast('请选中内容后复制。'),
                ),
              14,
            ),
          );
          meta.append(
            iconButton(
              'NotebookPen',
              '存为摘记',
              () =>
                void saveNote(model ? '声页回复' : '网页摘记', outcome.text).then(
                  () => toast('已存到本机摘记'),
                  (e) => toast(e.message || '保存失败'),
                ),
              14,
            ),
          );
        }
        if (source !== 'text')
          meta.append(iconButton('SquarePen', '修改识别文字', () => this.actions.retry(text), 14));
        stack.append(meta);
        this.bottom();
      },
      error: (issue: Issue) => {
        if (closed) return;
        final();
        answer.classList.remove('plan');
        if (issue.code === 'stopped') {
          answer.classList.add('stopped');
          badge.replaceChildren(icon('Square', 11));
          response.textContent = value ? value + '\n（已停止）' : '已停止。';
        } else {
          answer.classList.add('problem');
          badge.replaceChildren(icon('Info', 15));
          response.textContent = issue.message;
          for (const el of this.actions.recovery(issue, repeat)) stack.append(el);
          meta.append(button('修改指令', () => this.actions.retry(text), 'link', 'SquarePen'));
          stack.append(meta);
        }
        this.bottom();
      },
    };
    return task;
  }
}
export type Turn = ReturnType<Conversation['begin']>;
