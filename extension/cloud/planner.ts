import { isRecord, fail } from '../shared/errors.ts';
import type { Call } from './transport.ts';
import type { View } from '../browser/page.ts';
import type { Command } from '../intent/types.ts';
import { route } from '../intent/route.ts';
import { siteNamed } from '../intent/sites.ts';
import { seemsSecret } from '../browser/privacy.ts';
import { fold } from '../browser/library.ts';

export type Step = {
  kind: 'click' | 'focus' | 'highlight' | 'fill' | 'scroll' | 'find' | 'matched' | 'command';
  text: string;
  target: number;
  inspect: boolean;
};
export function parseStep(
  call: Call,
  view: View | undefined,
  matched = false,
  canRoute = false,
): Step {
  const reject = () => fail('invalid_steps', '操作和当前页面对不上，已停下。');
  if (call.name !== 'step' || call.args.length > 4000) return reject();
  let v: unknown;
  try {
    v = JSON.parse(call.args);
  } catch {
    return reject();
  }
  if (
    !isRecord(v) ||
    Object.keys(v).sort().join(',') !== 'inspect,kind,target,text' ||
    typeof v.kind !== 'string' ||
    typeof v.text !== 'string' ||
    v.text.length > 1600 ||
    typeof v.target !== 'number' ||
    !Number.isSafeInteger(v.target) ||
    typeof v.inspect !== 'boolean' ||
    /[\x00-\x08\x0B\x0C\x0E-\x1F\x7f\u202a-\u202e\u2066-\u2069]/.test(v.text) ||
    seemsSecret(v.text)
  )
    return reject();
  const step = v as Step;
  switch (step.kind) {
    case 'click':
    case 'focus':
    case 'highlight':
    case 'fill':
      if (!view?.snapshot.items.some((e) => e.id === step.target && e.risk !== 'blocked'))
        return reject();
      if (step.kind === 'fill' ? !step.text.trim() : step.text !== '') return reject();
      break;
    case 'scroll':
      if (!view || step.target !== 0 || !['up', 'down', 'top', 'bottom'].includes(step.text))
        return reject();
      break;
    case 'find':
      if (!view || step.target !== 0 || !step.text.trim() || step.text.length > 160)
        return reject();
      break;
    case 'matched':
      if (!matched || step.target !== 0 || step.text !== '') return reject();
      break;
    case 'command':
      if (!canRoute || step.target !== 0 || !step.text || step.text.length > 600) return reject();
      break;
    default:
      return reject();
  }
  return step;
}

export function checkedCommand(command: string, prompt: string, search: string): Command {
  const list = route(command, { search });
  const c = list[0];
  const reject = () => fail('invalid_command', '没有确认这是你要求的浏览器操作。请说得更具体些。');
  if (!c || list.length !== 1 || seemsSecret(command)) return reject();
  const q = fold(prompt);
  switch (c.kind) {
    case 'open': {
      const site = siteNamed(c.name);
      if (site && site.home === c.url && site.aliases.some((alias) => q.includes(fold(alias))))
        return c;
      if (prompt.includes(c.url) && /^https:\/\//.test(c.url)) return c;
      return reject();
    }
    case 'search':
      if (
        !/(搜|找|查|检索|search|look up)/i.test(prompt) ||
        !q.includes(fold(c.query)) ||
        !fold(c.query) ||
        (/[&=#/\\:]/.test(c.query) && !prompt.includes(c.query))
      )
        return reject();
      return c;
    case 'lookup':
      if (c.in === 'bookmarks' && !/收藏|书签|bookmark/i.test(prompt)) return reject();
      if (c.in === 'history' && !/历史|记录|看过|访问过|浏览过|昨天|上周|history/i.test(prompt))
        return reject();
      if (c.in === 'tabs' && !/标签|选项卡|切换|切到|tab/i.test(prompt)) return reject();
      if (c.query && !q.includes(fold(c.query))) return reject();
      return c;
    case 'tab':
      if (
        !/标签页?|选项卡|tabs?/i.test(prompt) ||
        !['next', 'prev', 'last', 'index', 'list', 'new', 'audible'].includes(c.action)
      )
        return reject();
      return c;
    case 'media':
      if (
        !/视频|声音|倍速|快进|倒退|音量|播放|音乐|暂停|静音|media|volume|video|play|pause/i.test(
          prompt,
        )
      )
        return reject();
      return c;
    case 'zoom':
      if (!/缩放|放大|缩小|zoom/i.test(prompt)) return reject();
      return c;
    case 'navigate':
      if (!/前进|后退|上一页|返回|刷新|back|reload|forward/i.test(prompt)) return reject();
      return c;
    default:
      return reject();
  }
}

export function routeOnly(text: string) {
  return (
    /(?:标签页?|选项卡|收藏|书签|浏览记录|历史记录|搜索|帮我搜|上搜|播放速度|倍速|静音|下一个标签|打开.{1,15}(?:官网|首页|网站)|\b(?:bookmark|tabs?|search|history|open)\b)/i.test(
      text,
    ) &&
    !/本页|页面|当前网页|搜索结果|搜索框|这页|这里|选中|比较|对比|评价|总结|解释|为什么|什么意思/.test(
      text,
    )
  );
}
