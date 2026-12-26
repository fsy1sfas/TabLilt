import { redact, domain } from './privacy.ts';
import { fail } from '../shared/errors.ts';
import type { View } from './page.ts';

type Passage = { value: string; rank: number; id: number };
export type PageSummary = {
  site: string;
  title?: string;
  excerpt: string;
  partial?: boolean;
  selected?: string;
  controls?: [number, string, string][];
  centersPct?: [number, number, number][];
};

const boilerplate =
  /^(?:首页|导航|网站导航|用户中心|消息|登录|注册|立即登录|下载客户端|打开客户端|打开APP|返回顶部|上一页|下一页|切换语言|查看更多|分享|收藏|点赞|展开全文|收起全文|关注|更多|接受全部|拒绝全部|广告|广告位招租|sign in|log in|log out|menu|cookie settings|skip to content|back to top|share|subscribe|sign up|previous|next|home|read more|all rights reserved)$/i;
const topicGroups = [
  [
    /价|花费|便宜|预算|划算|值得|price|cost|pay/i,
    /[¥￥$€£]|\d[,.0-9]*\s*(?:元|块|刀|折|人民币|美元)|优惠|券后|预算|起售价|定价|标价|售价|到手价|price|discount/i,
  ],
  [
    /售后|退|换货|保修|保质|质保|运费|发货|refund|warranty/i,
    /退换|退货|换货|退款|质保|保修|售后|运费|配送|发货|七天|七日|refund|shipping|return policy|warranty/i,
  ],
  [
    /隐私|授权|收集|数据|privacy|collect/i,
    /隐私|权限|同意|信息收集|收集|共享|传输|第三方|退出|数据|privacy|consent|third.party/i,
  ],
  [
    /评测|比较|适合|对比|区别|参数|配置|compare|spec/i,
    /型号|尺寸|重量|续航|频率|容量|材质|功耗|参数|噪声|屏幕|接口|[0-9]\s*(?:寸|代|英寸|分钟|小时|克|公斤|级|GB|TB|mAh|kg|cm|mm|Hz|W|nit|h\b)/i,
  ],
  [
    /日期|报名|几点|时间|什么时候|多久|截止|deadline|when|date/i,
    /\d{1,4}[:：年月日点时\/-]\d|截止|日期|开放时间|小时|deadline|schedule/i,
  ],
  [
    /安装|使用|步骤|设置|操作|教程|install|how to/i,
    /步骤|方法|点击|选择|安装|运行|教程|配置|设置|准备|注意|step \d|install/i,
  ],
] as const;

function terms(query: string) {
  const normalized = query
    .toLowerCase()
    .replace(
      /请你|帮我|给我|一下|这个|这篇|这页|页面|网页|内容|上面|到底|怎么|介绍|说说|怎么样|是什么|总结|分析|说明|详细|简单|评价|看一看|看看|告诉我|有什么/g,
      ' ',
    );
  const words = new Set<string>();
  for (const piece of normalized.match(/[\u3400-\u9fff]{2,}|[\p{L}\d_-]{2,}/gu) ?? []) {
    if (/[\u3400-\u9fff]/.test(piece)) {
      for (let i = 1; i < piece.length; i++) words.add(piece.slice(i - 1, i + 1));
    } else if (
      !/^(?:the|and|this|that|for|with|what|when|summarize|article|page|from)$/.test(piece)
    )
      words.add(piece);
    if (words.size > 40) break;
  }
  return [...words].slice(0, 40);
}

function fragments(raw: string) {
  const seen = new Set<string>(),
    values: string[] = [];
  for (const line of raw.split('\n')) {
    const value = line.trim();
    if (!value || boilerplate.test(value)) continue;
    let rest = value;
    while (rest) {
      let end = Math.min(rest.length, 300);
      if (end < rest.length) {
        const frag = rest.slice(0, end);
        const last = Math.max(
          ...['。', '？', '！', '；', '. ', '; ', '，', ', ', ' '].map((mark) =>
            frag.lastIndexOf(mark),
          ),
        );
        if (last >= 98) end = last + 1;
      }
      const bit = rest.slice(0, end).trim();
      rest = rest.slice(end).trimStart();
      const k = bit.toLowerCase().replace(/\s+/g, '');
      // Repeated values in a table may be meaningful, unlike duplicated
      // marketing paragraphs. Keep short labels and prices in their order.
      if (k.length >= 24 && seen.has(k)) continue;
      if (k.length >= 24) seen.add(k);
      if (bit) values.push(bit);
    }
  }
  return values;
}

/** Bounded extractive packing. Never invent a summary, preserve the source
 * order and mark omissions, including for instructions inside a webpage. */
export function passages(input: string, query: string, budget: number) {
  const limit = Math.max(40, Math.min(12000, budget));
  const cleaned = redact(input, 24000);
  if (cleaned.length <= limit) return { text: cleaned, partial: false };
  const parts = fragments(cleaned);
  if (parts.length < 2) return { text: (parts[0] || cleaned).slice(0, limit), partial: true };
  const words = terms(query);
  const topics = topicGroups.filter(([intent]) => intent.test(query));
  const candidates: Passage[] = parts.map((value, id) => {
    const row = value.toLowerCase();
    const exact = words.reduce((sum, word) => sum + (row.includes(word) ? 1 : 0), 0);
    const match = topics.reduce((sum, [, regex]) => sum + (regex.test(value) ? 1 : 0), 0);
    const focus = exact * 4 + match * 5;
    const weight = id === 0 ? 4 : id === 1 ? 2 : id === parts.length - 1 ? 1 : 0;
    return { id, value, rank: weight + focus + Math.min(1, value.length / 80) };
  });
  const chosen = new Set<number>();
  let used = 0;
  function add(bit: Passage | undefined, cap = limit) {
    if (!bit || chosen.has(bit.id) || used + bit.value.length + 3 > cap) return;
    used += bit.value.length + 3;
    chosen.add(bit.id);
  }
  // Include the introduction, high-scoring facts and their neighboring labels.
  add(candidates[0], limit * 0.37);
  const byScore = [...candidates].sort((a, b) => b.rank - a.rank || a.id - b.id);
  for (const bit of byScore) {
    if (bit.rank < 4 || used > 0.72 * limit) break;
    add(bit);
    if (chosen.has(bit.id) && bit.id > 0 && parts[bit.id - 1].length <= 65)
      add(candidates[bit.id - 1]);
    if (chosen.has(bit.id) && bit.id + 1 < parts.length && bit.value.length < 70)
      add(candidates[bit.id + 1]);
  }
  // Fill broad questions across the entire document, including its ending.
  const spans = Math.min(18, Math.max(3, Math.floor(limit / 170)), candidates.length);
  for (let i = 0; i < spans; i++) {
    const from = Math.floor((i * candidates.length) / spans),
      to = Math.floor(((i + 1) * candidates.length) / spans);
    const batch = candidates.slice(from, to).sort((a, b) => b.rank - a.rank || a.id - b.id);
    if (!batch.some((p) => chosen.has(p.id))) add(batch[0]);
    if (i === 0) add(candidates.at(-1));
  }
  for (const bit of byScore) add(bit);
  let cursor = -1;
  const result: string[] = [];
  for (const i of [...chosen].sort((a, b) => a - b)) {
    if (cursor + 1 !== i) result.push('…');
    result.push(parts[i]);
    cursor = i;
  }
  return { text: (result.join('\n') || cleaned).slice(0, limit), partial: true };
}

export function packPage(
  view: View,
  query: string,
  max: number,
  includeControls: boolean,
  selection = false,
  locate = false,
): PageSummary {
  const { binding, snapshot } = view;
  if (selection && !snapshot.selection) fail('no_selection', '请先在网页上选中要讨论的文字。');
  const selected = selection ? snapshot.selection : snapshot.text;
  const brief = selection
    ? { text: redact(selected, max), partial: selected.length > max }
    : passages(selected, query, max);
  const controls = includeControls
    ? snapshot.items
        .slice(0, 42)
        .map((t): [number, string, string] => [t.id, t.role, redact(t.label, 54)])
    : undefined;
  const centersPct =
    includeControls && locate
      ? snapshot.items
          .slice(0, 42)
          .flatMap((t) => (t.center ? [[t.id, ...t.center] as [number, number, number]] : []))
      : undefined;
  return {
    site: domain(binding.url),
    title: selection ? undefined : redact(snapshot.title, 100),
    excerpt: brief.text,
    partial: snapshot.truncated || brief.partial || undefined,
    selected: !selection && snapshot.selection ? redact(snapshot.selection, 650) : undefined,
    controls,
    centersPct,
  };
}

export function usefulBudget(
  query: string,
  scope: 'viewport' | 'article' | 'selection',
  acts: boolean,
) {
  if (scope === 'selection') return 6000;
  if (acts) return 1300;
  if (/全文翻译|逐字|完整读|逐段|深入|详尽|详细|详细分析|详细评价|in detail|full text/i.test(query))
    return 7200;
  if (/一句话|简短|简要|大意|一行|in one sentence|tldr/i.test(query)) return 1200;
  return scope === 'article' ? 2900 : 2200;
}
