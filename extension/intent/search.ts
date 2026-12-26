import { explicitAddress, siteById, siteNamed } from './sites.ts';
import type { Command, RouteContext, WindowOfTime } from './types.ts';

const when: Array<[WindowOfTime, RegExp]> = [
  ['dayBefore', /前天/],
  ['yesterday', /昨天|昨晚|昨天下午|昨日/],
  ['today', /今天|刚刚|刚才|今早/],
  ['lastWeek', /上个?星期|上周|上礼拜/],
  ['thisWeek', /这周|本周|这个?星期|近一?周/],
  ['month', /这一个月|最近一?个?月|本月/],
];
const request =
  /^(?:(?:请)?(?:帮我|给我|替我|为我|让我|麻烦你)?(?:重新)?(?:打开|开一个|开个|找一找|查找|搜索|搜一搜|搜|找|查|看看|列出|显示|调出|切换到|切到|转到|切回|回到|查看|翻出|找回|去|进入)(?:一下|下)?(?:我|我的)?(?:那个|一个|一条|之前|以前)?)+/;
const libraryWords =
  /(?:浏览器的?)?(?:书签(?:栏|夹)?|收藏夹|收藏家(?=[里中内的]|$)|收藏(?:过|起来)?的|收藏过|收藏了的|收藏列表|收藏的网页|已经收藏|加入收藏的|存过的|保存的书签)/;
function titleOnly(s: string) {
  return s
    .trim()
    .replace(
      /^(?:请|帮我|给我|替我|从|在|到|去|把|搜索|查找|查一下|搜一下|找一下|搜|找|打开|一下|看看|进入|我的|我|浏览器|的|当中|里面|里边|里头|上次|以前|之前|最近|那个|一个|一条|相关的|关于|叫做|名为|叫|有个|看过的|访问过的|看了的|浏览过的|过的|里|内的|中的|上的|，|,|：|:|\s)+/,
      '',
    )
    .replace(
      /(?:相关的|的)?(?:那个|一个)?(?:书签|网页|网站|页面|链接|标签页|标签|视频|的那个|这条|那条|这页|的)?(?:给我打开|打开一下|打开|找出来|调出来|切出来|吧)?[。？！]*$/,
      '',
    )
    .replace(/^(?:和|与)(.+?)(?:有关|相关)$/, '$1')
    .replace(/^(?:有什么|有哪些|都有哪些|有什么东西|全部|所有|看看|列表)$/, '')
    .replace(/(?:相关)?的$/, '')
    .trim()
    .replace(/^[“「《]|[”」》]$/g, '');
}

export function lookupCommand(clean: string): Command | undefined {
  const compact = clean.replace(/\s+/g, '');
  if (/^(?:我的|浏览器的?)?(?:收藏夹|收藏列表|书签|书签栏|书签列表|我的收藏)$/.test(compact))
    return { kind: 'lookup', in: 'bookmarks', query: '' };
  if (
    /^(?:什么是|怎么|如何|能不能|为什么|总结|评价|解释|翻译|导出|删除|清理|清空|不要|别打开)|(?:如何使用|是什么|怎么用|有什么用|值不值|安全吗|安全吗呢)$/.test(
      compact,
    )
  )
    return;
  if (
    /^(?:将|把|帮我把)?(?:当前|这个|这|该|本)?(?:页面|页|网页|网站|链接|标签页)?(?:给我)?(?:加入|添加|加到|加进|添加到|保存到|存到|放进|设为)?(?:我的)?(?:收藏夹|收藏家|书签|收藏)(?:起来|一下)?$/.test(
      compact,
    ) ||
    /^(?:收藏|保存为书签)(?:这个|这|该|当前|本)(?:页面|网页|页|网站|链接|标签页|篇文章|篇|文章|个页面)$/.test(
      compact,
    )
  )
    return { kind: 'store' };
  const rest = clean.replace(request, '');
  const mark = libraryWords.exec(rest);
  if (mark) {
    const before = rest.slice(0, mark.index);
    const after = rest.slice(mark.index + mark[0].length);
    const query = titleOnly(after) || titleOnly(before);
    return { kind: 'lookup', in: 'bookmarks', query };
  }
  if (/书签$|收藏夹$|我的收藏$|收藏列表$|收藏家$/.test(compact))
    return { kind: 'lookup', in: 'bookmarks', query: titleOnly(rest) };
  if (/^(?:打开|查看|去)?(?:哔哩哔哩|B站)(?:历史|历史记录)$/i.test(compact)) return;
  if (
    /(?:历史(?:记录)?|浏览记录|看过的|浏览过|访问过|看了的|点开过|打开过|上次看|上次打开|最近看过|刚才看|最近访问|以前看的|昨天看的|前天看的|昨天看了|昨晚看的|上周看的|昨天访问|之前访问|最近打开|上周打开|当天访问|刚才访问|之前打开的|昨天打开|昨天浏览的|历史里)/.test(
      compact,
    ) &&
    !/^(?:查|搜|搜索)(?:一下)?(?:世界|中国|全球)?历史(?!记录)/.test(compact)
  ) {
    const period = when.find(([, word]) => word.test(compact));
    const query = titleOnly(
      (period ? rest.replace(period[1], '') : rest)
        .replace(/(?:浏览器的?)?(?:历史记录|浏览历史|浏览记录|历史|访问记录)/, '')
        .replace(
          /^(?:我)?(?:看过|访问过|浏览过|看了|打开过|打开|看|访问|浏览|点开过|最近访问)(?:的)?/,
          '',
        ),
    );
    return { kind: 'lookup', in: 'history', query, period: period?.[0] ?? 'recent' };
  }
  const tabs =
    /^(?:切换?到|转到|回到|切换?回|找一下|打开|找到|显示|查找|定位)(?:已经?打开的|那个)?(.+?)(?:的)?(?:网页)?(?:标签页|选项卡|标签|窗口)$/i.exec(
      clean,
    );
  if (tabs && !/^(?:新|下|上|前|后|刚关|第|已经关|最后|其他|其它)/.test(tabs[1]))
    return { kind: 'lookup', in: 'tabs', query: titleOnly(tabs[1]) };
  const switchTo = /^(?:切换到|切到|切回|转到|切换回|找到打开的)(.+)/.exec(clean);
  if (switchTo && !/^(?:下一|上一|第|最后|前一|后一)/.test(switchTo[1]))
    return { kind: 'lookup', in: 'tabs', query: titleOnly(switchTo[1]) };
  return;
}

function cleanQuery(raw: string) {
  return raw
    .replace(
      /^(?:一下有关|一下子|一下|一搜|一查|下(?!雨|雪|午|海|载|班|一|周|月|水|单|沉|跌|半|一个|面|边|课|次|调))?[ ，,:：、]*/,
      '',
    )
    .replace(/^[“「《](.*)[”」》]$/, '$1')
    .trim();
}

export function navCommand(clean: string, ctx: RouteContext): Command | undefined {
  const address = explicitAddress(clean);
  if (address) return { kind: 'open', url: address, name: new URL(address).hostname };
  const again =
    /^(?:不对|不是这个|改成|改搜|换成|换个词搜|再搜|再搜索|换成搜)[，, ]*(?:是|搜索|搜)?(.+)/.exec(
      clean,
    );
  if (
    again &&
    ctx.previousSite &&
    !/^(?:换成|改成)(?:用)?(?:百度|必应|谷歌|哔哩哔哩|B站|Github)(?:搜一下|搜索|搜|查)?$/i.test(
      clean,
    )
  )
    return { kind: 'search', site: ctx.previousSite, query: cleanQuery(again[1]) };
  const en = /^(?:search|look up|find)\s+(?:(.+?)\s+for\s+)?(.+?)(?:\s+on\s+(.+))?$/i.exec(clean);
  if (en) {
    const site = siteNamed(en[1] || en[3] || '');
    if ((!en[1] && !en[3]) || site?.search)
      return { kind: 'search', site: site?.id ?? ctx.search, query: cleanQuery(en[2]) };
  }
  const open = /^(?:打开|进(?:入)?|去|访问|前往|到|转到|跳到|上|open\s+)(?:一下|一个)?(.+)$/i.exec(
    clean,
  );
  if (open) {
    const site = siteNamed(open[1]);
    if (site) return { kind: 'open', url: site.home, name: site.name };
    const exact = explicitAddress(open[1]);
    if (exact) return { kind: 'open', url: exact, name: new URL(exact).hostname };
  }
  // Split only at the command verb. Search arguments are deliberately left intact.
  const match =
    /^(?:(?:在|用|到|去|从|打开|进入|上|通过|帮我上|给我上))?(.{0,28}?)(?:上面|里面|网站|站内|里边|里面的|里|中|上|，|,|\s)*(?:(?:直接)?(?:帮|给|替)我)?(?:再|直接)?(?:搜索|搜一搜|搜搜|搜|查找|查一查|查下|查一下|检索|找一下|找找|找一找|查)(.+)$/i.exec(
      clean,
    );
  if (match) {
    const target = match[1].trim();
    const query = cleanQuery(match[2]);
    const site = target ? siteNamed(target) : undefined;
    if (!query || query.length > 600) return;
    if (site?.search) return { kind: 'search', site: site.id, query };
    if (/^(?:本页|这个网页|这页|页面|网页|页面内|文中|这篇文章)$/.test(target))
      return { kind: 'page', action: 'find', text: query };
    if (
      /^(?:这里|这个网站|这个站|本站|当前网站|站内|这)$/.test(target) &&
      ctx.here &&
      siteById(ctx.here)?.search
    )
      return { kind: 'search', site: ctx.here, query };
    if (!target || /^(?:网上|全网|网络|互联网|全网搜索|浏览器)$/.test(target)) {
      const suffix = /^(.+?)(?:，|,|\s)+(?:用|在)(.{1,16}?)(?:搜|搜索|查)?$/.exec(query);
      const endSite = suffix && siteNamed(suffix[2]);
      return endSite?.search
        ? { kind: 'search', site: endSite.id, query: suffix![1] }
        : { kind: 'search', site: ctx.search, query };
    }
  }
  const simple = /^(?:百度一下|谷歌一下|百度搜|谷歌搜|必应查|google\s+)(.+)$/i.exec(clean);
  if (simple)
    return {
      kind: 'search',
      site: clean.startsWith('百度') ? 'baidu' : clean.startsWith('必应') ? 'bing' : 'google',
      query: cleanQuery(simple[1]),
    };
  const switchSite = /^(?:换|改)(?:到|成|用)(.+?)(?:搜一下|搜索|搜|查|找找)?$/.exec(clean);
  if (switchSite && ctx.lastSearch) {
    const site = siteNamed(switchSite[1]);
    if (site?.search) return { kind: 'search', site: site.id, query: ctx.lastSearch };
  }
  return;
}
