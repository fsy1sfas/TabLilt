import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { route, askIntent, cleanSpeech } from '../extension/intent/route.ts';
import {
  searchURL,
  explicitAddress,
  siteForUrl,
  isWeb,
  searchSites,
  sites,
} from '../extension/intent/sites.ts';
import { rankMatches, timeRange } from '../extension/browser/library.ts';
import { numberOf, parseTime } from '../extension/intent/numerals.ts';
import { redact, restricted, privateHost, seemsSecret } from '../extension/browser/privacy.ts';

const use = (text, options = {}) => route(text, { search: 'bing', ...options });
const one = (text, options = {}) => {
  const items = use(text, options);
  assert.equal(items.length, 1, text);
  return items[0];
};

test('a request for a particular site does not become a general web search', () => {
  for (const s of [
    '去B站搜机械键盘',
    '在哔哩哔哩搜索机械键盘',
    '上B站帮我搜一下机械键盘',
    '打开哔哩哔哩，搜索机械键盘',
    '帮我在B站上直接搜索机械键盘',
    '哔哩哔哩搜机械键盘',
    '我想让你在哔哩哔哩上直接帮我搜索机械键盘',
    '去B站然后搜索机械键盘',
    'search 机械键盘 on bilibili',
  ])
    assert.deepEqual(one(s), { kind: 'search', site: 'bili', query: '机械键盘' }, s);
  assert.deepEqual(one('请在京东帮我搜索 iPhone 17 Pro Max'), {
    kind: 'search',
    site: 'jd',
    query: 'iPhone 17 Pro Max',
  });
  assert.equal(one('搜下雨天去哪玩').query, '下雨天去哪玩');
  assert.equal(one('帮我搜上海天气').query, '上海天气');
  assert.equal(one('搜索如何在B站搜索东西').query, '如何在B站搜索东西');
  assert.equal(one('在这里搜电影', { here: 'bili' }).site, 'bili');
  assert.equal(one('改搜星空', { previousSite: 'bili' }).site, 'bili');
  assert.equal(one('换成百度搜索', { lastSearch: '摄影', previousSite: 'bili' }).site, 'baidu');
  assert.equal(one('在本页查找小猫').action, 'find');
  assert.equal(one('如何在B站搜索东西').kind, 'ask');
  assert.equal(one('点击搜索框').action, 'click');
});

test('built-in destinations only encode a single user query, with no remote script URLs', () => {
  const term = 'A/B ?#token=hi&query=测试';
  for (const site of sites) assert(new URL(site.home).protocol === 'https:', site.id);
  for (const site of searchSites) {
    const url = searchURL(site.id, term);
    assert(url.includes(encodeURIComponent(term)), site.id);
    assert.equal(new URL(url).host, new URL(site.search).host);
  }
  assert.equal(new URL(searchURL('bili', term)).searchParams.get('keyword'), term);
  assert.equal(siteForUrl('https://search.bilibili.com/all?keyword=abc').id, 'bili');
  assert.equal(siteForUrl('https://bilibili.com.example.net'), undefined);
  assert.equal(searchURL('unknown', 'foo'), undefined);
  for (const url of [
    'javascript:alert(1)',
    'file:///C:/private',
    'https://me:secret@example.com/',
    'data:text/html,hello',
    'chrome://settings',
    '//example.com',
    'https://example.com\\@example.org',
    'ftp://example.org',
  ]) {
    assert.equal(explicitAddress(url), undefined);
    assert.equal(isWeb(url), false);
  }
  assert.equal(explicitAddress('example.org/demo'), 'https://example.org/demo');
  assert.equal(one('打开GitHub').url, 'https://github.com/');
});
test('bookmarks and history remain distinct from page search and cloud tasks', () => {
  const pairs = [
    ['打开我收藏的剪辑教程', '剪辑教程'],
    ['帮我打开收藏夹里的设计素材', '设计素材'],
    ['打开我收藏的中文教程', '中文教程'],
    ['打开我收藏的上海美食', '上海美食'],
    ['打开我的书签', ''],
    ['我想开一个我收藏的网页', ''],
    ['收藏夹里有哪些', ''],
    ['打开我收藏的那个关于摄影的网页', '摄影'],
    ['打开我收藏的那个和摄影有关的视频', '摄影'],
    ['打开我收藏的如何学习英语的网页', '如何学习英语'],
    ['从我的书签里找到代码笔记', '代码笔记'],
  ];
  for (const [s, query] of pairs)
    assert.deepEqual(one(s), { kind: 'lookup', in: 'bookmarks', query }, s);
  assert.deepEqual(one('把这页加入收藏夹'), { kind: 'store' });
  assert.deepEqual(one('帮我找一下上周看过的显卡评测'), {
    kind: 'lookup',
    in: 'history',
    period: 'lastWeek',
    query: '显卡评测',
  });
  assert.deepEqual(one('打开我昨天看过的那个视频'), {
    kind: 'lookup',
    in: 'history',
    period: 'yesterday',
    query: '',
  });
  assert.deepEqual(one('我昨天访问的网站'), {
    kind: 'lookup',
    in: 'history',
    period: 'yesterday',
    query: '',
  });
  assert.equal(one('搜索中国历史').kind, 'search');
  assert.equal(one('切换到知乎的标签页').in, 'tabs');
  assert.equal(one('打开我刚刚关闭的网页').action, 'reopen');
  assert.equal(one('打开B站历史记录').kind, 'open');
  assert.equal(one('把当前标签静音').action, 'mute');
});
test('local ranking tolerates homophones and refuses to guess in ambiguous lists', () => {
  const entries = [
    { title: '剪辑教程 · 调色基础', url: 'https://example.org/editing', at: 3 },
    { title: '旅行计划', folder: '假日', url: 'https://example.org/travel', at: 4 },
    { title: '机械键盘', url: 'https://example.org/keyboard' },
    { title: '剪辑教程', url: 'javascript:void(0)' },
  ];
  assert.equal(rankMatches(entries, '剪辑叫程').hits[0].title, '剪辑教程 · 调色基础');
  assert.equal(rankMatches(entries, '剪辑教程').direct, true);
  assert.equal(rankMatches(entries, '假日').hits[0].title, '旅行计划');
  assert.equal(rankMatches(entries, '').direct, false);
  assert.equal(rankMatches(entries, '').hits[0].title, '旅行计划');
  assert.equal(rankMatches(entries, '不存在').hits.length, 0);
  assert.equal(
    rankMatches(
      [...entries, { title: '剪辑教程：转场', url: 'https://example.org/transitions' }],
      '剪辑教程',
    ).direct,
    false,
  );
  assert.equal(rankMatches([...entries, entries[0]], '剪辑教程').hits.length, 1);
  assert.deepEqual(one('第二个', { choices: true }), { kind: 'choice', n: 2 });
  assert.deepEqual(one('点第二个', { choices: true }), { kind: 'choice', n: 2 });
  assert.deepEqual(one('点二号', { choices: true }), { kind: 'page', action: 'click', n: 2 });
  assert.deepEqual(one('点二号'), { kind: 'page', action: 'click', n: 2 });
});
test('calendar windows use local midnight and Monday boundaries', () => {
  const now = new Date(2026, 11, 27, 10, 30);
  for (const [label, start, end] of [
    ['today', 27, 27],
    ['yesterday', 26, 26],
    ['dayBefore', 25, 25],
    ['thisWeek', 21, 27],
    ['lastWeek', 14, 20],
  ]) {
    const period = timeRange(label, now);
    assert.equal(new Date(period.startTime).getDate(), start, label);
    assert.equal(new Date(period.startTime).getHours(), 0);
    assert.equal(new Date(period.endTime).getDate(), end);
  }
});
test('local playback, navigation, page operations, commands and composition', () => {
  const fixture = JSON.parse(readFileSync('tests/utterances.json', 'utf8'));
  for (const [i, kind] of [
    [0, 'lookup'],
    [1, 'search'],
    [2, 'search'],
    [3, 'open'],
    [4, 'page'],
    [5, 'page'],
    [6, 'page'],
    [7, 'media'],
    [8, 'media'],
    [9, 'ask'],
    [10, 'lookup'],
    [11, 'tab'],
    [12, 'tab'],
    [13, 'ask'],
    [14, 'search'],
    [15, 'lookup'],
    [16, 'ask'],
    [17, 'control'],
    [18, 'control'],
    [19, 'zoom'],
    [20, 'media'],
    [21, 'page'],
    [22, 'page'],
    [23, 'search'],
    [24, 'page'],
    [25, 'page'],
    [26, 'page'],
    [27, 'page'],
    [28, 'store'],
    [29, 'media'],
    [30, 'lookup'],
    [31, 'ask'],
    [32, 'search'],
    [33, 'search'],
    [34, 'open'],
    [35, 'read'],
    [36, 'tab'],
    [37, 'search'],
    [38, 'ask'],
    [39, 'media'],
    [40, 'search'],
    [41, 'navigate'],
    [42, 'page'],
    [43, 'tab'],
    [44, 'control'],
    [45, 'lookup'],
    [46, 'ask'],
    [47, 'ask'],
    [48, 'media'],
    [49, 'media'],
    [50, 'control'],
    [51, 'control'],
    [52, 'page'],
    [53, 'tab'],
    [54, 'lookup'],
    [55, 'search'],
    [56, 'search'],
    [57, 'open'],
    [58, 'search'],
    [59, 'search'],
  ])
    assert.equal(one(fixture[i]).kind, kind, fixture[i]);
  assert.deepEqual(one('跳到一分二十秒'), { kind: 'media', action: 'position', value: 80 });
  assert.deepEqual(one('把音量调到百分之四十'), { kind: 'media', action: 'volume', value: 0.4 });
  assert.deepEqual(one('把视频调成一点五倍速'), { kind: 'media', action: 'rate', value: 1.5 });
  assert.equal(one('往下翻两屏').amount, 2);
  assert.equal(one('滚动到安装方法').text, '安装方法');
  assert.equal(one('打开搜索结果的第2个').n, 2);
  assert.equal(one('打开第3个标签页').n, 3);
  assert.equal(one('打开第三个视频').action, 'result');
  assert.equal(one('对比这两个网页').view, 'compare');
  assert.equal(one('看看这张图的配色').view, 'picture');
  assert.equal(one('我圈选中的这段话是什么意思').view, 'selection');
  assert.equal(one('请读一下我选中的内容').target, 'selection');
  assert.equal(one('输入你好然后打开百度').text, '你好然后打开百度');
  const sequence = use('打开B站，然后搜索摄影教程，再打开第一个视频');
  assert.deepEqual(sequence, [
    { kind: 'search', site: 'bili', query: '摄影教程' },
    { kind: 'page', action: 'result', n: 1 },
  ]);
  assert.equal(use('在B站搜星空，点开第二个').length, 2);
  assert.equal(use('往下翻一页，回到顶部', { voice: true }).length, 2);
  assert.equal(use('打开我收藏的教程然后总结这页').at(-1).view, 'text');
  assert.equal(
    one('开始上课', { shortcuts: [{ phrase: '开始上课', command: '去B站搜公开课' }] }).site,
    'bili',
  );
  assert.equal(
    one('停止', { shortcuts: [{ phrase: '停止', command: '去B站搜公开课' }] }).action,
    'stop',
  );
});
test('the concise command parser does not silently turn questions into actions', () => {
  for (const s of [
    '为什么要打开网页',
    '不要打开新标签页',
    '别点击任何按钮，只告诉我这是什么',
    '怎么打开开发者工具',
    '如果删除会怎么样',
    '我在B站搜索东西要点哪个按钮',
  ]) {
    assert.equal(one(s).kind, 'ask', s);
    assert.equal(one(s).act, false, s);
  }
  assert(askIntent('帮我点开价格最低的商品').act);
  assert.deepEqual(one('请你先别动'), { kind: 'control', action: 'stop' });
  assert.equal(one('现在请帮我在避战搜机械键盘', { voice: true }).site, 'bili');
  assert.equal(cleanSpeech('打开我收藏家里的星空摄影'), '打开我收藏夹里的星空摄影');
  assert.equal(cleanSpeech('搜索古代收藏家传记'), '搜索古代收藏家传记');
  assert.equal(cleanSpeech('往下翻译页'), '往下翻一页');
  assert.equal(cleanSpeech('输入王爷的收藏家'), '输入王爷的收藏家');
  assert.equal(cleanSpeech('在B站搜往下翻一夜'), '在B站搜往下翻一夜');
  assert.equal(one('在B站搜索收藏家的故事', { voice: true }).query, '收藏家的故事');
});
test('numeric parser rejects malformed or out-of-range commands', () => {
  assert.equal(numberOf('两千零三十六'), 2036);
  assert.equal(numberOf('十二'), 12);
  assert.equal(numberOf('一点二五'), 1.25);
  assert(Number.isNaN(numberOf('十百')));
  assert.equal(parseTime('1:02:03'), 3723);
  assert.equal(parseTime('半分钟'), 30);
  assert.equal(parseTime('半小时'), 1800);
  assert(Number.isNaN(parseTime('0:83')));
  assert.notEqual(one('音量百分之三百').kind, 'media');
  assert.notEqual(one('999倍速').kind, 'media');
});
test('speech homophones are scoped to complete commands and visible labels', () => {
  for (const text of ['先是编号', '显示编好'])
    assert.equal(one(text, { voice: true }).action, 'mark');
  assert.equal(one('隐藏电耗', { voice: true, marked: true }).action, 'hide');
  assert.equal(one('隐藏电耗', { voice: true }).kind, 'ask');
  assert.equal(one('往下翻两瓶', { voice: true }).amount, 2);
  assert.equal(one('搜索隐藏电耗', { voice: true }).query, '隐藏电耗');
  assert.equal(one('忘掉对比业', { voice: true }).kind, 'forgetPage');
  assert.equal(one('反应亮调到百分之四十', { voice: true }).value, 0.4);
  assert.equal(one('去驿站搜摄影', { voice: true, here: 'bili' }).site, 'bili');
  assert.notEqual(one('去驿站搜摄影', { voice: true }).site, 'bili');
  assert.equal(one('帮我把哔哩哔哩打开').url, 'https://www.bilibili.com/');
  assert.equal(one('把我选中的这段读给我听').target, 'selection');
  assert.deepEqual(use('快进三十秒，调成一点五倍速'), [
    { kind: 'media', action: 'seek', value: 30 },
    { kind: 'media', action: 'rate', value: 1.5 },
  ]);
  assert.equal(one('往下翻译', { voice: true }).action, 'scroll');
  assert.notEqual(one('往下翻译').action, 'scroll');
  assert.deepEqual(one('在备注一栏输入门口自取'), {
    kind: 'page',
    action: 'write',
    text: '门口自取',
    field: '备注',
  });
  assert.deepEqual(one('读出前三个搜索结果'), { kind: 'results', count: 3, read: true });
  assert.equal(use('在B站搜微积分然后读一下前三个标题').at(-1).count, 3);
});
test('protected pages and basic redaction', () => {
  for (const url of [
    'https://accounts.google.com/x',
    'https://sample.example/login',
    'http://127.0.0.1:52345/auth/callback?code=1',
    'https://example.org/?access_token=123',
    'https://www.paypal.com/',
    'edge://newtab',
    'chrome-extension://xyz/a',
  ])
    assert(restricted(url), url);
  assert(!restricted('https://example.org/login-tips'));
  assert(privateHost('http://192.168.0.1/'));
  assert(privateHost('http://test.local/'));
  assert(!privateHost('https://www.example.com'));
  const clean = redact(
    '邮箱 abc@example.org 手机 13512345678 验证码: 123456 https://example.org/private?secret=thing',
  );
  for (const s of ['abc@', '135123', '123456', 'secret', 'private']) assert(!clean.includes(s));
  assert(seemsSecret('验证码是543210'));
  assert(!seemsSecret('帮我查验证码的原理'));
});
