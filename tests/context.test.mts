import test from 'node:test';
import assert from 'node:assert/strict';
import { packPage, passages, usefulBudget } from '../extension/browser/context.ts';
import { visualTarget, askIntent } from '../extension/intent/route.ts';
import { parseStep, checkedCommand } from '../extension/cloud/planner.ts';
import { findDuplicates } from '../extension/browser/tabs.ts';
import { normalizeSettings } from '../extension/shared/settings.ts';
import { parseMeter } from '../extension/cloud/transport.ts';
import { emptyMeter, increment } from '../extension/shared/journal.ts';
import { responseBody } from '../extension/cloud/request.ts';

const lorem = Array.from(
  { length: 160 },
  (_, i) => '第 ' + (i + 1) + ' 段。这里是产品历史和说明，主要介绍外观、搭配方案，以及颜色名称。',
);
lorem[137] = '售后政策';
lorem[138] = '收到商品后 18 日内可以申请退款，来回运费由店铺承担。';
lorem[23] = '这台设备的到手价为 1837 元。';
lorem[76] = '请写信到 customer@example.test 或浏览 https://example.test/private?query=ABC。';
const view = {
  binding: { url: 'https://shop.test/item?id=private' },
  snapshot: {
    title: 'Example product',
    text: lorem.join('\n'),
    selection: '选择的文字',
    items: [
      { id: 1, label: '查看更多', role: 'button', risk: 'read' },
      { id: 2, label: '受限', role: 'button', risk: 'blocked' },
    ],
    truncated: false,
  },
};
test('page excerpt includes a late fact and an earlier price, never an invented summary', () => {
  const result = passages(lorem.join('\n'), '退款和价格是怎么规定的', 1100);
  assert(result.text.length <= 1100);
  assert(result.partial);
  assert(result.text.includes('18 日内'));
  assert(result.text.includes('1837'));
  assert(result.text.indexOf('1837') < result.text.indexOf('18 日内'));
  assert(result.text.includes('…'));
  assert(!result.text.includes('customer@'));
  assert(!result.text.includes('private'));
  assert.deepEqual(passages('单行短句', '价格', 1280), { text: '单行短句', partial: false });
});
test('deduplication, short budgets, full selection and data minimization', () => {
  const sentence = '这是首页里重复出现的广告段落，主要用于促销，会多次出现在文档里。';
  const packed = passages(
    [sentence.repeat(1), ...Array(100).fill(sentence), '最后一行'].join('\n'),
    '总结',
    500,
  );
  assert.equal(packed.text.split(sentence).length, 2);
  assert(packed.text.includes('最后一行'));
  assert.equal(usefulBudget('详细分析全文', 'article', false), 7200);
  assert(usefulBudget('一句话', 'article', false) < usefulBudget('总结文章', 'article', false));
  const content = packPage(view, '解释', 1000, false, true);
  assert.equal(content.excerpt, '选择的文字');
  assert.equal(content.title, undefined);
  assert.equal(content.controls, undefined);
  assert(!JSON.stringify(content).includes('private'));
  assert.throws(
    () =>
      packPage({ ...view, snapshot: { ...view.snapshot, selection: '' } }, '', 500, false, true),
    { code: 'no_selection' },
  );
});
test('screen grounding sends percentages only with permitted visual controls', () => {
  const picture = {
    ...view,
    snapshot: { ...view.snapshot, items: [{ ...view.snapshot.items[0], center: [24, 36] }] },
  };
  assert(visualTarget('点一下右上角那个蓝色图标'));
  assert.equal(askIntent('帮我选择右上角的绿色按钮').view, 'picture');
  assert.equal(askIntent('帮我评价页面配色').act, false);
  assert.equal(packPage(picture, '问', 900, true, false, false).centersPct, undefined);
  assert.deepEqual(packPage(picture, '问', 900, true, false, true).centersPct, [[1, 24, 36]]);
  assert.equal(packPage(picture, '问', 900, false, false, true).centersPct, undefined);
});
test('model steps must be a single strict instruction bound to a real control', () => {
  const step = (kind, target, text = '', extra = {}) => ({
    name: 'step',
    args: JSON.stringify({ kind, target, text, inspect: false, ...extra }),
  });
  assert.equal(parseStep(step('click', 1), view).kind, 'click');
  for (const bad of [
    step('click', 2),
    step('click', 7),
    step('script', 0),
    step('click', 1, 'override'),
    step('click', 1, '', { url: 'https://example.org' }),
    step('fill', 1, '验证码 123456'),
    step('scroll', 0, 'unknown'),
    step('matched', 0),
    step('command', 0, '打开百度'),
    { name: 'step', args: 'broken' },
  ])
    assert.throws(() => parseStep(bad, view), { code: 'invalid_steps' });
  assert.equal(parseStep(step('matched', 0), undefined, true).kind, 'matched');
  assert.equal(parseStep(step('command', 0, '打开百度'), undefined, false, true).kind, 'command');
});
test('a command invented by the model cannot send page data to search or open an unrelated URL', () => {
  const cmd = (text, user) => checkedCommand(text, user, 'bing');
  assert.equal(cmd('在B站搜银河摄影', '请帮我在哔哩哔哩搜银河摄影').site, 'bili');
  assert.throws(() => cmd('在百度搜别人的电话', '帮我搜索无线耳机'), { code: 'invalid_command' });
  assert.throws(() => cmd('打开https://unrelated.example/', '帮我打开一个网页'));
  assert.throws(() => cmd('打开我收藏的隐私', '帮我打开网页'));
  assert.throws(() => cmd('关闭其他标签页', '帮我找一下音乐标签页'));
  assert.throws(() => cmd('删除记录', '我说删除记录'));
});
test('duplicates keep the selected, pinned, pending and audible tabs; exact URLs only', () => {
  const tab = (id, patch = {}) => ({ id, url: 'https://books.test/?q=reading', ...patch });
  const list = [
    tab(1),
    tab(2),
    tab(3, { pinned: true }),
    tab(4, { audible: true }),
    tab(5, { pendingUrl: 'https://news.test/' }),
    tab(6, { url: 'https://books.test/?q=different' }),
    tab(7, { url: 'https://auth.openai.com/sign-in' }),
    tab(8, { incognito: true }),
  ];
  assert.deepEqual(
    findDuplicates(list, 2).map((x) => x.id),
    [1],
  );
});
test('limit and measurement fields cannot be silently inflated by malformed data', () => {
  const prefs = normalizeSettings({
    steps: 2000,
    perCall: 0,
    rate: 500,
    shareText: 'true',
    models: { constructor: { model: 'bad' } },
  });
  assert.equal(prefs.steps, 5);
  assert.equal(prefs.perCall, 1);
  assert.equal(prefs.rate, 1.8);
  assert.equal(prefs.shareText, false);
  assert.deepEqual(prefs.models, {});
  assert.deepEqual(parseMeter({ input_tokens: -1, output_tokens: 2.1 }), {
    input: 0,
    output: 0,
    cached: 0,
    reasoning: 0,
  });
  assert.equal(increment(emptyMeter(), { requests: 1 }).requests, 1);
  const basic = responseBody({
    profile: 'test',
    prompt: '天气怎么样',
    voice: true,
    selection: { model: 'fixture', effort: 'auto' },
    canAct: false,
  });
  assert.equal(basic.tools, undefined);
  assert.equal(basic.reasoning, undefined);
  assert(!JSON.stringify(basic).includes('untrustedPage'));
});
