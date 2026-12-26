import type { Command, RouteContext, TabAction, Control } from './types.ts';
import { lookupCommand, navCommand } from './search.ts';
import { mediaCommand } from './media.ts';
import { recoverSpeech, spokenLead } from './speech.ts';
import { siteForUrl } from './sites.ts';
import { numberOf, numeric } from './numerals.ts';

const controls: Array<[RegExp, Control]> = [
  [
    /^(?:停|停一?下|先停下|停下来|停住|等等|先等等|等一等|等一下|等会儿?|等下|打住|别动|先别动|先不要动|住手|停止|停止操作|全部停止|别说了|别再说了|先别说话|安静一下|闭嘴|不用说了|打断|停一停|停止朗读|别读了|别再读了|暂停回答|停止执行|暂停执行|停止回答|stop|wait|hold on)$/i,
    'stop',
  ],
  [/^(?:取消|取消操作|算了|不要了|取消这个操作|不用了|cancel)$/i, 'cancel'],
  [
    /^(?:挂[断掉](?:电话|通话)?|结束(?:通话|语音通话|对话|聊天)|退出(?:通话|语音)|关闭(?:通话|麦克风)|先这样|再见|end call|hang up)$/i,
    'hangup',
  ],
  [/^(?:暂停(?:听写|通话|聆听)|麦克风静音|关麦|把麦克风静音|静音麦克风|mute mic)$/i, 'quiet'],
  [/^(?:撤销|撤回|撤消|退回上一步|还原|撤销刚才的操作|撤销上一步|undo)$/i, 'undo'],
  [/^(?:继续读|接着读|继续朗读|往下读|再读一段|读下一段)$/, 'continue'],
  [/^(?:你能做什么|能做什么|都能做什么|能干什么|帮助|口令|查看口令|使用帮助|help)$/i, 'help'],
  [/^(?:隐私设置|网站权限|权限设置|管理权限|打开设置|设置)$/, 'privacy'],
  [/^(?:看一下用量|看看用量|查看用量|用量|消耗多少|用了多少额度|额度统计|usage)$/i, 'usage'],
  [/^(?:清空对话|清除对话|新对话|聊点别的|重新开始聊天)$/, 'clear'],
];
const tabCommands: Array<[RegExp, TabAction]> = [
  [
    /^(?:新建|创建|开|再开|新开|打开)(?:一个|个|一)?(?:新的?|空白的?)?(?:标签页?|页签|窗口标签|选项卡|空白页|网页标签)$|^newtab$/i,
    'new',
  ],
  [
    /^(?:关掉|关闭|关上|关|删掉)(?:这个|这|当前|本|此|当前的)?(?:页|标签页?|选项卡|网页|页面)$|^closetab$/i,
    'close',
  ],
  [
    /^(?:恢复|找回|重新打开|打开|撤销关闭)(?:我)?(?:上一个|上个|最近|刚刚|刚才|上次|之前)?(?:误|不小心)?(?:关闭|关掉|关|关闭过|关闭的最后一个)(?:的)?(?:标签页?|页面|选项卡|网页)$|^(?:恢复|找回|重新打开)(?:标签页?|选项卡)$|^reopentab$/i,
    'reopen',
  ],
  [
    /^(?:复制|克隆|再开一份|新开一个相同的)(?:这个|这|当前|本|此)?(?:标签页?|网页|页面|选项卡)$/,
    'duplicate',
  ],
  [
    /^(?:切换到|切到|跳到|回到|去|转到|换到|打开|选择|切换|换)?(?:下|后)一?个?(?:标签页?|页签|选项卡)$|^nexttab$/i,
    'next',
  ],
  [
    /^(?:切换到|切到|切回|跳到|回到|去|转到|换到|打开|选择|切换|换)?(?:上|前)一?个?(?:标签页?|页签|选项卡)$|^previoustab$/i,
    'prev',
  ],
  [/^(?:切换到|切到|跳到|回到|打开|去)?(?:最后一?个?|最右边的?)(?:标签页?|页签|选项卡)$/, 'last'],
  [
    /^(?:把)?(?:当前|这个|本|此)?(?:标签页?|页面)?(?:固定|钉住)(?:这个|当前|此)?(?:标签页?|页面)?$/,
    'pin',
  ],
  [
    /^(?:把)?(?:当前|这个|本|此)?(?:标签页?|页面)?(?:取消固定|解除固定|不再固定)(?:这个|当前|此)?(?:标签页?|页面)?$/,
    'unpin',
  ],
  [
    /^(?:把|让)?(?:这个|当前|本|此)?(?:标签页?|网页|页面)(?:的声音)?(?:静音|关掉声音)$|^静音(?:这个|当前)?(?:标签页?|网页|页面)$/,
    'mute',
  ],
  [
    /^(?:把|让)?(?:这个|当前|本|此)?(?:标签页?|网页|页面)(?:取消静音|恢复声音)$|^取消(?:这个|当前)?(?:标签页?|网页|页面)静音$/,
    'unmute',
  ],
  [
    /^(?:关闭|关掉)(?:其他|其它|其余|别的|剩下的)(?:的|所有)?(?:标签页?|网页|页面|选项卡)$/,
    'others',
  ],
  [/^(?:关闭|关掉|清理|合并|去除)(?:所有)?重复的?(?:标签页?|网页|页面|选项卡)$/, 'duplicates'],
  [
    /^(?:把)?(?:全部|所有)?(?:标签页?|网页|页面)?(?:按网站|按域名|自动|按站点)(?:分组|整理)(?:标签页?|网页|页面)?$|^(?:整理标签页?|标签页分组|给标签页分组)$/,
    'group',
  ],
  [/^(?:取消|解除)(?:所有|全部)?(?:网页|标签页?)?分组$/, 'ungroup'],
  [
    /^(?:列出|显示|查看|看看|打开了哪些|有哪些|现在有哪些|我有哪些)(?:我)?(?:所有|全部|已打开的?|当前的?)?(?:网页|标签页?|选项卡)$/,
    'list',
  ],
  [
    /^(?:切换到|找到|找出|打开|切到)?(?:哪个|正在|那个|在)?(?:有声音|播放声音|播放音乐|出声|在响|在放歌)的?(?:标签页?|网页|页面)?$/,
    'audible',
  ],
];

export function cleanSpeech(text: string) {
  // Correct the command vocabulary only. Keep arbitrary search terms/dictation
  // intact, including proper names that sound like a built-in website.
  const source = text.normalize('NFKC').trim();
  const verb = /(?:搜索|搜(?!狗)|查找|输入|填入|键入|打字|写入|写下|填写|查一下|查一查|检索)/.exec(
    source,
  );
  const split = verb ? verb.index + verb[0].length : source.length;
  const command = source.slice(0, split);
  const suffix = source.slice(split);
  return (
    command
      .replace(/^大开(?=\S)/, '打开')
      .replace(/^(切换|切|回|跳|调|转)道/, '$1到')
      .replace(/^挽回退/, '往回退')
      .replace(/^快件(?=.{1,5}秒$)/, '快进')
      .replace(
        /^((?:请|麻烦|帮我|给我|打开|去|在|上|到|用|进入|直接|现在|让你|搜索)*)(?:避战|币站|逼站|避站|必站|哔站|壁站|闭站|比站|B战|秘站|地站|地战|碧站|比战|币战|比占|毕站|B 站)(?=上|里|搜|查|找|$)/i,
        '$1B站',
      )
      .replace(
        /^(.{0,8}?)(?:(?:[比哔逼毕壁必碧][例哩离利里丽力理]){2}|哔哔[里哩利])(?=上|里|搜|查|找|$)/,
        '$1哔哩哔哩',
      )
      .replace(
        /^(.{0,8}?)(?:比应|必硬|币硬|毕应|必映|碧应|必印|必英|必应的)(?=搜索|查|搜|找|上|$)/,
        '$1必应',
      )
      .replace(
        /^(打开|去|在|用|上)?\s*(?:G(?:I|E)?T\s*(?:UP|HUB|HAP)|给特哈布|吉特哈布|吉他布)(?=上|搜|查|找|$)/i,
        '$1GitHub',
      )
      .replace(/^(.*?)(?:收藏家|收场夹|收糖夹)(?=里|中|的|$)/, '$1收藏夹')
      .replace(/^(.{0,8}?)(?:王爷|网业|王页|网叶)(?=对比|比较|讲|的|内容|$)/, '$1网页')
      .replace(/^(.*?)(?:标签业|标签叶|标间页)(?=$|静音)/, '$1标签页')
      .replace(
        /^((?:请|帮我|给我|把页面|把网页|再|往|向|上|下)*)(?:翻一夜|翻一叶|翻译页|翻译夜)$/,
        '$1翻一页',
      )
      .replace(/^((?:往|向)[上下]翻)(一|两|三|四|五|几)瓶$/, '$1$2屏') + suffix
  );
}

function shortRequest(s: string) {
  return s
    .trim()
    .replace(/^(?:[嘿嗨啊嗯哎哦][，,\s]+|你好[，,\s]+)?(?:小?声页[，, ]*)?/, '')
    .replace(
      /^(?:(?:麻烦|请|能不能|可以|能否|可不可以|劳驾|帮忙|我想让|我希望|我要|我想|现在|你|先|直接|试着|再帮我|帮我|帮忙|给我|替我|为我)[，, ]*){1,5}/,
      '',
    )
    .replace(/(?:一下吧|好不好|行不行|可以吗|好吗|行吗|吧)?[。！!，,？?\s]*$/, '')
    .trim();
}

function tabs(s: string): Command | undefined {
  const numbered = new RegExp(
    '^(?:打开|切换到|切到|选中|跳到|转到|去|回到|切换)?第?(' +
      numeric +
      ')个?(?:标签页?|页签|选项卡|号标签页?)$',
  ).exec(s);
  if (numbered) {
    const n = numberOf(numbered[1]);
    if (n >= 1 && n <= 999) return { kind: 'tab', action: 'index', n };
  }
  for (const [pattern, action] of tabCommands) if (pattern.test(s)) return { kind: 'tab', action };
  return;
}

function scroll(s: string): Command | undefined {
  if (
    /^(?:回到|回|返回|跳到|滚动到|滚到|上滑到|去|翻到|滑到|移到|拉到|直接到)?(?:页面|网页|最|页面最|网页最)?(?:顶部|顶端|上面|上方|开头|最上面|最上边|页首|顶|顶上|页头)$|^scrolltotop$/i.test(
      s,
    )
  )
    return { kind: 'page', action: 'scroll', amount: -1, unit: 'end' };
  if (
    /^(?:回到|回|到底|跳到|滚动到|滚到|去|翻到|滑到|移到|拉到|直接到|下滑到)?(?:页面|网页|最|页面最|网页最)?(?:底部|底端|下面|下方|末尾|最下面|最下边|页尾|底|底下|页脚|页底)$|^scrolltobottom$/i.test(
      s,
    )
  )
    return { kind: 'page', action: 'scroll', amount: 1, unit: 'end' };
  const m = new RegExp(
    '^(?:把)?(?:网页|页面|屏幕)?(?:再)?(?:往|向|朝)?(上|下)(?:面)?(?:滚动|滚|翻|移|拉|滑动|滑|划|看|拖|挪|翻动)?(?:了)?(一点点|点|一点|一下|一些|半|' +
      numeric +
      ')?(页|屏|像素|行)?$',
  ).exec(s);
  if (m && s.length > 1) {
    const direction = m[1] === '上' ? -1 : 1;
    if (m[3] === '像素' || m[3] === '行') {
      const amount = numberOf(m[2] || '一') * (m[3] === '行' ? 38 : 1);
      if (amount > 0)
        return {
          kind: 'page',
          action: 'scroll',
          amount: direction * Math.min(amount, 6000),
          unit: 'pixel',
        };
    }
    const step =
      m[2] === '半'
        ? 0.5
        : m[2] === '一点点'
          ? 0.12
          : /^(一点|点|一些)$/.test(m[2])
            ? 0.33
            : !m[2] || m[2] === '一下'
              ? 0.9
              : numberOf(m[2]);
    if (step > 0)
      return {
        kind: 'page',
        action: 'scroll',
        amount: direction * Math.min(step, 8),
        unit: 'page',
      };
  }
  if (/^(?:再|接着|继续)?(?:翻页|翻一页|下滑一页|pagedown|scrolldown|往下|接着往下看)$/i.test(s))
    return { kind: 'page', action: 'scroll', amount: 1, unit: 'page' };
  if (/^(?:pageup|scrollup|上滑一页|往上)$/i.test(s))
    return { kind: 'page', action: 'scroll', amount: -1, unit: 'page' };
  return;
}

function commands(original: string, ctx: RouteContext): Command | undefined {
  const c = shortRequest(ctx.voice ? spokenLead(original) : original);
  const s = c.replace(/\s+/g, '');
  if (!s) return;
  for (const [pattern, action] of controls) if (pattern.test(c)) return { kind: 'control', action };
  if (
    /^(?:返回|回去|后退|返回上一页|回到上一页|回到刚才的页面|返回上一层|上一页|后退一步|退回上一页|回到上个页面|上个页面|goback|back)$/i.test(
      s,
    )
  )
    return { kind: 'navigate', action: 'back' };
  if (/^(?:前进|前进一步|前进一页|forward|goforward)$/i.test(s))
    return { kind: 'navigate', action: 'forward' };
  if (
    /^(?:刷新|重新加载|重新载入|重新刷新)(?:一下|当前|这个|本|当前的)?(?:页面|网页|标签页|页)?$|^(?:reload|refresh)$/i.test(
      s,
    )
  )
    return { kind: 'navigate', action: 'reload' };
  if (/^(?:翻到|打开|进入|点|点击|跳到)?(?:下页|下一页|下一页的结果|下一页结果)$/.test(s))
    return { kind: 'page', action: 'nextPage' };
  if (/^(?:翻到|打开|进入|点|点击|跳到)(?:上一页|上页)$/.test(s))
    return { kind: 'page', action: 'prevPage' };

  if (
    /^(?:显示|标[注记上]|打开|加上|给我|把|列出|看看)?(?:这页|当前页面|网页|页面|所有|可点击|能点|可以点|所有能点|所有可点击)?(?:上的?|里的?|里的所有|的)?(?:链接和按钮|按钮|编号|序号|数字|标号|操作编号|可点击元素)(?:都标出来|标出来|显示出来|标上编号|编号)?$/.test(
      s,
    )
  )
    return { kind: 'page', action: 'mark' };
  if (
    /^(?:关闭|取消|清除|隐藏|去掉|收起)(?:所有|这些|页面)?(?:数字|序号|标记|标注|编号|高亮)$/.test(
      s,
    )
  )
    return { kind: 'page', action: 'hide' };
  if (
    /^(?:记住|记下|保留|固定|加入对比|加入比较|拿来对比)(?:这一|这张|这|当前|本|这个)(?:页|页面|网页|标签页)$|^(?:把)?(?:当前|这|本|这个)(?:页面|页|网页)(?:加进|加入|放进)(?:对比|比较|对比栏)$/.test(
      s,
    )
  )
    return { kind: 'pinPage' };
  if (
    /^(?:清除|移除|忘掉|忘记|清空)(?:记住的网页|刚才记住的|对比页|对比栏|比较页|记住的页面)$/.test(
      s,
    )
  )
    return { kind: 'forgetPage' };
  if (/^(?:查看|打开|显示|看看)(?:我的)?(?:笔记|摘录|摘记)$/.test(s)) return { kind: 'notes' };
  const note =
    /^(?:将|把)?(这(?:一)?页|当前页|选中(?:的文字|内容|这段)?|这段话?|上条回复|刚才的回答|这条回答)(?:加入|存到|记到|保存到|存进|加到|保存为|记为)(?:我的)?(?:笔记|摘录|摘记)$/.exec(
      s,
    );
  if (note)
    return {
      kind: 'saveNote',
      source: /页/.test(note[1]) ? 'page' : /回答|回复/.test(note[1]) ? 'reply' : 'selection',
    };

  if (/^(?:跳过片头|跳过片尾|跳过广告)$/.test(s)) return { kind: 'page', action: 'click', text: s };
  const command = tabs(s) ?? mediaCommand(c) ?? scroll(s);
  if (command) return command;
  if (
    /^(?:将|把)?(?:网页|页面|这个网页|屏幕)?(?:放大|放大页面|放大网页|放大字体|大一点)(?:一下|一点|些|一点点|一档|点)?$|^zoomin$/i.test(
      s,
    )
  )
    return { kind: 'zoom', step: 1 };
  if (
    /^(?:将|把)?(?:网页|页面|这个网页|屏幕)?(?:缩小|缩小页面|缩小网页|缩小字体|小一点)(?:一下|一点|些|一点点|一档|点)?$|^zoomout$/i.test(
      s,
    )
  )
    return { kind: 'zoom', step: -1 };
  if (
    /^(?:重置缩放|恢复原始大小|恢复默认大小|还原缩放|还原大小|恢复缩放|重置页面大小|正常大小|resetzoom)$/i.test(
      s,
    )
  )
    return { kind: 'zoom', step: 0, absolute: 1 };
  const zoom = new RegExp(
    '^(?:把)?(?:网页|页面)?(?:缩放|放大|缩小|缩放比例)(?:到|至|成|调到|调为)?(?:百分之)?(' +
      numeric +
      ')%?$',
  ).exec(s);
  if (zoom && numberOf(zoom[1]) >= 25 && numberOf(zoom[1]) <= 500)
    return { kind: 'zoom', step: 0, absolute: numberOf(zoom[1]) / 100 };
  const results = new RegExp(
    '^(显示|看看|列出|读一下|读出|念一下|念出|朗读|说说|说一下)(?:一下)?(?:这页|搜索到的|当前页|当前|搜索结果的?)?(?:前(' +
      numeric +
      ')个?)?(?:搜索结果|搜索结果的标题|视频标题|视频|结果的标题|结果|条结果|标题)(?:给我听)?$',
  ).exec(s);
  if (results)
    return {
      kind: 'results',
      count: Math.min(10, Math.max(1, results[2] ? numberOf(results[2]) : 5)),
      read: /^(读|念|朗读|说)/.test(results[1]),
    };
  const readAfter =
    /^(?:把|将)?(?:我)?(选中(?:的文字|的内容|内容|的这段话?|这段话?)?|这段话|这篇文章|当前(?:网页|页面|屏幕)(?:的内容)?|这个网页(?:的内容)?)(?:给我)?(?:朗读|念|读)(?:出来|一下|给我听)?$/.exec(
      s,
    );
  if (readAfter)
    return {
      kind: 'read',
      target: /选|这段/.test(readAfter[1])
        ? 'selection'
        : /屏/.test(readAfter[1])
          ? 'screen'
          : 'article',
    };
  const read =
    /^(?:读|读出|读一下|念|念出|念一下|朗读|读一读|念一念|读给我听)(?:一下|出)?(?:我)?(.+?)(?:给我听|听听)?$/.exec(
      s,
    );
  if (
    read &&
    /^(?:当前|这|这个|选中|选区|选的|划选|选择|高亮|本|网页|页面|屏幕|正文|文章|标题|整篇|这一|可见|内容)/.test(
      read[1],
    )
  )
    return {
      kind: 'read',
      target: /选|高亮|段/.test(read[1])
        ? 'selection'
        : /标题/.test(read[1])
          ? 'title'
          : /屏|可见/.test(read[1])
            ? 'screen'
            : 'article',
    };
  const relative =
    /最(?:便宜|贵|划算|高|低|长|短|大|小|合适|适合|推荐|新|旧|近|热|受欢迎|靠|左|右|上|下)|(?:评分|得分|价格|销量|人气|播放量|收藏量|评价|时长|金额|浏览量)(?:第|排|大于|小于|超过|低于|最高|最多|最少|最低)|符合.{1,30}条件|能帮我|适合我|预算以内|不超过/.test(
      s,
    );
  if (
    /^(?:点击|点开|点一下|点|选择|选中|选出|挑出|找到|找出|标出|圈出|指出|高亮)/.test(s) &&
    (relative || visualTarget(s) || /(?:画面|截图|图片|图像)(?:上|里|中)/.test(s))
  )
    return askIntent(original);
  if (
    /^(?:填写|填好|帮忙填|填一下)(?:这个|这一|这些|这里|表单|当前|所有|下方|下面|剩下|未填)/.test(s)
  )
    return { ...askIntent(original), view: 'text', act: true };
  const targeted =
    /^(?:在|往|向|给)(?:这个|当前的?)?(.{0,20}?(?:输入框|搜索框|搜索栏|文本框|地址栏|编辑框|一栏|栏位|字段|标题|备注|正文|昵称|姓名|称呼|留言|简介))(?:里面|里|中|上)?[，, ]*(?:输入|写入|填入|写下|填上|填写|键入|写上)(?:内容|文字)?[：:，, ]*(.+)$/.exec(
      c,
    );
  const suffixWrite =
    /^(?:将|把)(.{1,1500}?)(?:输入|填写|填入|写到|写入|填到)(?:到|在)?(.{1,20}?(?:框|栏|字段|标题|备注|简介|编辑器))(?:中|里|里面)?$/.exec(
      c,
    );
  if (targeted || suffixWrite) {
    const field = (targeted ? targeted[1] : suffixWrite![2]).replace(
      /(.+?)(?:的)?(?:输入框|文本框|一栏|字段)$/,
      '$1',
    );
    const text = (targeted ? targeted[2] : suffixWrite![1]).replace(/^[“「]|[”」]$/g, '');
    return { kind: 'page', action: 'write', text, field };
  }
  const write =
    /^(?:输入文字|输入|填入|键入|写入|打字|填写|写下)(?:内容|文字)?[：:，, ]*(.+)$/.exec(c);
  if (write) return { kind: 'page', action: 'write', text: write[1].replace(/^[“「]|[”」]$/g, '') };
  const result = new RegExp(
    '^(?:打开|播放|看|选|点开|点击|点|进入)(?:搜索结果|视频列表|列表|结果)(?:的|里)?第?(' +
      numeric +
      ')(?:项|个|条|个视频|个链接)?$',
  ).exec(s);
  if (result && numberOf(result[1]) > 0)
    return { kind: 'page', action: 'result', n: numberOf(result[1]) };
  const ordinal = new RegExp(
    '^(?:选择|选|点进去|点开|点一下|点击|点|按下|按|打开|看看|去|进入|播放|看|要|就要|选中|换成|读)?(?:标号|编号|序号|第|数字)?(' +
      numeric +
      ')(?:号|个|条|项|张|篇|行)?(?:的)?(搜索结果|结果|视频|文章|链接|网页|按钮|选项|标签|号)?$',
  ).exec(s);
  if (
    ordinal &&
    /^(?:选择|选|点|按|打开|看看|进入|播放|看|要|就要|换成|读|第|编号|标号|序号|数字)|(?:号|个|条|项|张|篇|行)$/.test(
      s,
    )
  ) {
    const n = numberOf(ordinal[1]);
    if (n > 0 && n <= 999) {
      if (ctx.choices && !ordinal[2] && !/编号|数字|序号|号$/.test(s)) return { kind: 'choice', n };
      if (
        /链接|结果|视频|文章|网页/.test(ordinal[2] || '') ||
        (!ordinal[2] && /^(打开|播放|看|进入|点开|点进去)/.test(s))
      )
        return { kind: 'page', action: 'result', n };
      return { kind: 'page', action: 'click', n };
    }
  }
  const find =
    /^(?:在(?:页面|网页|本页|文中|文章|当前页|这页|这一页)(?:上|内|里|中)?)?(?:找到|查找|搜索本页|定位到|定位|跳到文字|滚动到|翻到|滚到|高亮|标出|圈出|指出|标记出)[ ，,:：]*(.+?)$/.exec(
      c,
    );
  if (find && !/^(?:我|我的|收藏|书签|之前|上次|昨天|前天|今天|历史|上周|最近)/.test(find[1]))
    return { kind: 'page', action: 'find', text: find[1].replace(/^[“「《]|[”」》]$/g, '') };
  const put = /^(?:请)?(?:帮我)?把(.{1,80}?)(?:给我|帮我|直接)?(?:点开|打开|调出来|切出来)$/.exec(
    c,
  );
  if (put) {
    const inline = lookupCommand('打开' + put[1]) ?? navCommand('打开' + put[1], ctx);
    if (inline) return inline;
  }
  if (/^(?:打开|去|到|在|上|用|通过|进入).{1,20}?(?:搜索|搜|查一下|检索)/.test(c)) {
    const namedSearch = navCommand(c, ctx);
    if (namedSearch?.kind === 'search') return namedSearch;
  }
  const lookup = lookupCommand(c);
  if (lookup) return lookup;
  const nav = navCommand(c, ctx);
  if (nav) return nav;

  const click =
    /^(点开|点击|点一下|点|按下|选中|选择|聚焦|选定|指一下|指给我看|高亮显示)(?:一下|这个|那个|页面上的)?[ ，:：]*(.+?)(?:这个按钮|那个按钮|按钮|这个链接|链接)?$/.exec(
      c,
    );
  if (
    click &&
    !/^(?:最|比较|更|适合|一下最|第|一个最|一款|便宜|价格|评分|看起来|播放量|能够|能让我|不超过)/.test(
      click[2],
    )
  )
    return {
      kind: 'page',
      action:
        click[1].startsWith('指') || click[1].startsWith('高亮')
          ? 'point'
          : click[1] === '聚焦'
            ? 'focus'
            : 'click',
      text: click[2].replace(/^[“《「]|[”》」]$/g, ''),
    };
  return;
}

export function visualTarget(text: string) {
  return /(?:左上|右上|左下|右下|左边|右边|最左|最右|左侧|右侧|中间|[红黄蓝绿黑白紫橙灰粉青]色|圆形|长方形|三角形|圆圈|齿轮图标|购物车图标).{0,14}(?:控件|按[键钮]|图标|链接|那[个张]|那个|的那个)|(?:那[个张]|图标|按钮|控件).{0,7}(?:红色|绿色|蓝色|紫色|黑色|白色)/.test(
    text,
  );
}

export function askIntent(text: string): Extract<Command, { kind: 'ask' }> {
  const compare =
    /(?:比较|对比|哪个|哪款|哪一个|区别|差别|更值得|更划算|差多少)/.test(text) &&
    /(?:刚才|之前|上一|另一个|两个网页|这两页|那一页|上一页|前一个|两个标签|这两个页面|两张页面|对比栏|记住的|两页|三页|四页|这几页|这些页面|这几个网页|三张网页|几个标签|刚刚记住|对比页)/.test(
      text,
    );
  const picture =
    visualTarget(text) ||
    /截图|屏幕(?:上|里|的)?(?:画面|长什么)|画面|配色|布局|排版|页面设计|视觉效果|这个界面|图表|看图|看一下图|看看图|这张图|这个图|这一帧|封面(?:怎么样|好看)|设计风格|用眼睛看|看一眼屏幕|看看屏幕|屏幕上是什么|这张照片|图片里的|图里的/.test(
      text,
    );
  const selection = /选中|选区|划选|我划的|我选的|划的这段/.test(text);
  const refer =
    /本页|这页|网页|页面|这篇|文中|这段|这些|这里|这个|上面|下面|里面|眼前|当前|上边|下边|画面|商品|值得买|链接|结果|这一|文章|界面|按钮|这款|哪一个|哪个|这条|这个网站|这份|总结|摘要|翻译一下|看一下|看看|读一读|解释一下|怎么操作|在哪里|这个价格|帮我选|你觉得|浏览器里|浏览器上|我在看的|我在看什么|我正在看|评价一下|点评一下|你怎么看|这一段|找一下页面|这个页面|this page|the page|this site|this article|current tab/i.test(
      text,
    );
  const direct =
    /(?:帮我|给我|请你|你能|我想|^)(?:把|将|让)(?:.{1,90}?)(?:选中|勾选|筛选|指出|标出|填好|填进|填上|打开|点开|展开|关掉|收起|切换)|(?:帮我|帮忙|请|你去|给我|然后|再|^)(?:找到|点|按|填|改成|展开|打开|跳到|选中|选|翻到|滚到|搜索|筛选|找出|切换到|挑出|定位|指出|标出|圈出|选出|设置|关闭弹窗)|\b(?:click|select|highlight|choose|fill|find|scroll)\b/i.test(
      text,
    );
  const passive =
    /选中(?:的|这段|这句)|解释一下|翻译|概括|总结|分析一下|给.{0,25}(?:评价|点评)|不要(?:操作|点击|动|打开)|别(?:动|点|操作|打开)|只(?:看|说|告诉|分析|评价)|怎么(?:做|点|操作|选|打开)|如何|能否介绍|什么是|为什么|会怎么样/.test(
      text,
    );
  return {
    kind: 'ask',
    text,
    view: compare
      ? 'compare'
      : selection
        ? 'selection'
        : picture
          ? 'picture'
          : direct || refer
            ? 'text'
            : 'auto',
    act: !passive && direct,
  };
}

export function route(raw: string, ctx: RouteContext): Command[] {
  const text = (ctx.voice ? cleanSpeech(raw) : raw).trim();
  if (!text) return [];
  let intent = commands(text, ctx);
  if (!intent && ctx.voice) {
    const spoken =
      recoverSpeech(spokenLead(text), ctx) ?? recoverSpeech(shortRequest(spokenLead(text)), ctx);
    if (spoken) intent = commands(spoken, { ...ctx, voice: false });
  }
  if (intent?.kind === 'control') return [intent];
  const shortcut = ctx.shortcuts?.find((s) => s.phrase.trim() === text);
  if (shortcut?.command)
    return route(shortcut.command, { ...ctx, shortcuts: undefined, voice: false });
  if (intent?.kind !== 'page' || intent.action !== 'write') {
    const pieces = text
      .replace(/^(?:先|请先)/, '')
      .replace(
        /[，,。；;]\s*(?=打开第|点开第|点击第|播放第|放大一|缩小一|往下翻|往上翻|回到顶|滚到底|滚到顶|回到页|显示编号|隐藏编号|快进|快退|调成|调到|暂停视频|继续播放|读一下前|读出前|列出前|帮我总结|分析这|总结这)/g,
        '然后',
      )
      .split(
        /[，,。；; ]*(?:然后(?:再)?|接着|随后|再帮我|再(?=把|点击|打开|搜索|去|翻|滚|看|比较|读|切换|放大|缩小|调成|调到|总结)|并且|并(?=打开|总结|比较|告诉|翻译)|顺便)[，, ]*/,
      )
      .map((x) => x.trim())
      .filter(Boolean);
    if (pieces.length > 1 && pieces.length <= 5) {
      const result: Command[] = [];
      let valid = true;
      for (const [partIndex, segment] of pieces.entries()) {
        const part = commands(segment, ctx);
        const previous = result.at(-1);
        const site = previous?.kind === 'open' ? siteForUrl(previous.url) : undefined;
        if (
          part?.kind === 'search' &&
          previous?.kind === 'open' &&
          site?.search &&
          /^(?:再|请|帮我|给我|在这里|在里面)*(?:搜|查|找)/.test(segment)
        )
          result[result.length - 1] = { ...part, site: site.id };
        else if (part && part.kind !== 'control') result.push(part);
        else if (
          partIndex === pieces.length - 1 &&
          /(?:总结|比较|对比|评价|告诉我|翻译|解释|看看|分析|给出)/.test(segment)
        )
          result.push({ ...askIntent(segment), view: 'text', act: false });
        else {
          valid = false;
          break;
        }
      }
      if (valid && result.length) return result;
    }
  }
  if (intent) return [intent];
  return [askIntent(text)];
}
