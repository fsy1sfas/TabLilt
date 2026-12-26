export type Site = {
  id: string;
  name: string;
  home: string;
  aliases: string[];
  search?: string;
};

const definitions: [string, string, string, string?, string?][] = [
  [
    'bili',
    '哔哩哔哩',
    'https://www.bilibili.com/',
    'https://search.bilibili.com/all?keyword={q}',
    'B站|bilibili|哔站|哔哩|小破站|b site',
  ],
  [
    'bing',
    '必应',
    'https://www.bing.com/',
    'https://www.bing.com/search?q={q}',
    'bing|微软必应|必应搜索',
  ],
  ['baidu', '百度', 'https://www.baidu.com/', 'https://www.baidu.com/s?wd={q}', 'baidu'],
  [
    'google',
    '谷歌',
    'https://www.google.com/',
    'https://www.google.com/search?q={q}',
    'google|谷歌搜索',
  ],
  [
    'github',
    'GitHub',
    'https://github.com/',
    'https://github.com/search?q={q}',
    'git hub|github.com|吉特哈布|吉哈布',
  ],
  [
    'youtube',
    'YouTube',
    'https://www.youtube.com/',
    'https://www.youtube.com/results?search_query={q}',
    '油管|you tube|优兔',
  ],
  [
    'zhihu',
    '知乎',
    'https://www.zhihu.com/',
    'https://www.zhihu.com/search?type=content&q={q}',
    'zhihu',
  ],
  [
    'xiaohongshu',
    '小红书',
    'https://www.xiaohongshu.com/explore',
    'https://www.xiaohongshu.com/search_result?keyword={q}',
    '小红薯|rednote|xiaohongshu',
  ],
  ['douyin', '抖音', 'https://www.douyin.com/', 'https://www.douyin.com/search/{q}', 'douyin'],
  [
    'taobao',
    '淘宝',
    'https://www.taobao.com/',
    'https://s.taobao.com/search?q={q}',
    '淘宝网|taobao',
  ],
  [
    'jd',
    '京东',
    'https://www.jd.com/',
    'https://search.jd.com/Search?keyword={q}&enc=utf-8',
    '京东商城|jd|京东购物',
  ],
  ['weibo', '微博', 'https://weibo.com/', 'https://s.weibo.com/weibo?q={q}', '新浪微博|weibo'],
  [
    'wiki',
    '维基百科',
    'https://zh.wikipedia.org/',
    'https://zh.wikipedia.org/w/index.php?search={q}',
    '维基|wikipedia',
  ],
  [
    'maps',
    '高德地图',
    'https://www.amap.com/',
    'https://www.amap.com/search?query={q}',
    '高德|amap',
  ],
  ['baidumap', '百度地图', 'https://map.baidu.com/', 'https://map.baidu.com/search/{q}'],
  [
    'googlemap',
    '谷歌地图',
    'https://maps.google.com/',
    'https://www.google.com/maps/search/?api=1&query={q}',
    'google maps',
  ],
  ['ddg', 'DuckDuckGo', 'https://duckduckgo.com/', 'https://duckduckgo.com/?q={q}', 'duck duck go'],
  ['so', '360 搜索', 'https://www.so.com/', 'https://www.so.com/s?q={q}', '360|三六零|三六零搜索'],
  ['sogou', '搜狗', 'https://www.sogou.com/', 'https://www.sogou.com/web?query={q}', 'sogou'],
  ['reddit', 'Reddit', 'https://www.reddit.com/', 'https://www.reddit.com/search/?q={q}', '红迪'],
  [
    'dev',
    'MDN',
    'https://developer.mozilla.org/zh-CN/',
    'https://developer.mozilla.org/zh-CN/search?q={q}',
    'mdn文档',
  ],
  [
    'stackoverflow',
    'Stack Overflow',
    'https://stackoverflow.com/',
    'https://stackoverflow.com/search?q={q}',
    'stackoverflow',
  ],
  ['gitee', '码云', 'https://gitee.com/', 'https://search.gitee.com/?q={q}', 'gitee'],
  [
    'scholar',
    '谷歌学术',
    'https://scholar.google.com/',
    'https://scholar.google.com/scholar?q={q}',
    'google scholar',
  ],
  ['douban', '豆瓣', 'https://www.douban.com/', 'https://www.douban.com/search?q={q}', 'douban'],
  [
    'netease',
    '网易云音乐',
    'https://music.163.com/',
    'https://music.163.com/#/search/m/?s={q}',
    '网易云',
  ],
  ['youku', '优酷', 'https://www.youku.com/', 'https://so.youku.com/search_video/q_{q}'],
  ['iqiyi', '爱奇艺', 'https://www.iqiyi.com/', 'https://so.iqiyi.com/so/q_{q}'],
  ['tencent', '腾讯视频', 'https://v.qq.com/', 'https://v.qq.com/x/search/?q={q}'],
  [
    'steam',
    'Steam',
    'https://store.steampowered.com/',
    'https://store.steampowered.com/search/?term={q}',
    'steam商店|蒸汽平台',
  ],
  ['docs', '腾讯文档', 'https://docs.qq.com/'],
  ['mail', 'QQ 邮箱', 'https://mail.qq.com/', undefined, 'QQ邮箱'],
  ['gmail', 'Gmail', 'https://mail.google.com/', undefined, '谷歌邮箱'],
  ['outlook', 'Outlook', 'https://outlook.live.com/'],
  ['12306', '铁路 12306', 'https://www.12306.cn/', undefined, '12306|一二三零六|铁路一二三零六'],
  ['pan', '百度网盘', 'https://pan.baidu.com/', undefined, '网盘'],
  ['drive', 'Google Drive', 'https://drive.google.com/', undefined, '谷歌云端硬盘|谷歌网盘'],
  ['wenshu', '飞书', 'https://www.feishu.cn/'],
  ['gpt', 'ChatGPT', 'https://chatgpt.com/', undefined, 'chat gpt'],
  ['deepseek', 'DeepSeek', 'https://chat.deepseek.com/', undefined, '深度求索'],
  ['doubao', '豆包', 'https://www.doubao.com/'],
  [
    'bili-space',
    'B站创作中心',
    'https://member.bilibili.com/',
    undefined,
    '哔哩哔哩创作中心|B站后台',
  ],
  [
    'bili-history',
    'B站历史记录',
    'https://www.bilibili.com/account/history',
    undefined,
    'B站历史|哔哩哔哩历史记录',
  ],
];

export const sites: Site[] = definitions.map(([id, name, home, search, aliases]) => ({
  id,
  name,
  home,
  search,
  aliases: [name, ...(aliases?.split('|') ?? [])],
}));
export const searchSites = sites.filter((s) => s.search);
const key = (s: string) => s.toLowerCase().normalize('NFKC').replace(/\s+/g, '');
const aliasMap = new Map(sites.flatMap((s) => s.aliases.map((a) => [key(a), s] as const)));

export function siteNamed(name: string) {
  return aliasMap.get(key(name).replace(/(?:的)?(?:官网|首页|网站|主页)$/, ''));
}

export function explicitAddress(text: string) {
  const value = text.trim();
  if (!value || value.length > 2048 || /[\s\\\x00-\x1f\x7f]/.test(value)) return;
  if (
    !/^(?:https?:\/\/)?(?:(?:[a-z\d-]+\.)+[a-z]{2,63}|(?:\d{1,3}\.){3}\d{1,3}|localhost)(?::\d{1,5})?(?:[/?#]|$)/i.test(
      value,
    )
  )
    return;
  try {
    const url = new URL(/^https?:/i.test(value) ? value : 'https://' + value);
    if (isWeb(url.href)) return url.href;
  } catch {
    return;
  }
  return;
}

export function isWeb(raw?: string): raw is string {
  if (!raw || raw.length > 8192 || /[\u0000-\u001f\\]/.test(raw)) return false;
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

export function siteById(id: string) {
  return sites.find((s) => s.id === id);
}
export function siteForUrl(raw: string) {
  if (!isWeb(raw)) return;
  const host = new URL(raw).hostname;
  const normalized = host.replace(/^www\./, '');
  return (
    searchSites.find((s) => new URL(s.home).hostname.replace(/^www\./, '') === normalized) ??
    searchSites.find((s) => {
      const h = new URL(s.home).hostname.replace(/^www\./, '');
      return normalized.endsWith('.' + h) || new URL(s.search!).hostname === host;
    })
  );
}

export function searchURL(id: string, query: string) {
  const site = siteById(id);
  if (!site?.search || !query.trim()) return;
  return site.search.replace('{q}', encodeURIComponent(query.trim().slice(0, 600)));
}
