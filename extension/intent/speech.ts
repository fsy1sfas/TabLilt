import { pinyin } from 'pinyin-pro';
import type { RouteContext } from './types.ts';

// Only full, non-destructive voice commands are eligible. Never rewrite a
// substring of a search, a dictated draft, a URL or a general GPT question.
const safe = [
  '显示编号',
  '显示标号',
  '显示序号',
  '显示按钮',
  '显示页面上的按钮',
  '标出按钮',
  '隐藏编号',
  '隐藏标号',
  '隐藏序号',
  '关闭编号',
  '去掉编号',
  '收起编号',
  '隐藏高亮',
  '关闭标记',
  '显示所有编号',
  '回到顶部',
  '跳到顶部',
  '返回顶部',
  '回到底部',
  '滚到底部',
  '翻到页尾',
  '滚动到顶部',
  '滚动到底部',
  '播放视频',
  '继续播放',
  '暂停视频',
  '暂停一下',
  '停止播放',
  '取消静音',
  '视频静音',
  '把当前标签静音',
  '取消当前标签静音',
  '声音大一点',
  '声音小一点',
  '小声点',
  '音量调低一点',
  '音量调高一点',
  '恢复正常速度',
  '恢复原速',
  '放大一点',
  '缩小一点',
  '页面放大',
  '页面缩小',
  '恢复默认大小',
  '重置缩放',
  '记住这页',
  '记住当前页',
  '记住这个网页',
  '忘记对比页',
  '忘掉对比页',
  '移除对比页',
  '清空对比栏',
  '朗读选中文字',
  '读一下选中的文字',
  '继续朗读',
  '继续读',
  '停止朗读',
  '暂停通话',
  '结束通话',
  '挂断电话',
  '先别动',
  '先停一下',
  '停一下',
  '停下来',
  '停止操作',
  '等一下',
  '等一等',
  '算了',
  '显示所有标签页',
  '查看用量',
];
const simpleNumbers = ['一', '两', '三', '四', '五'];
for (const dir of ['上', '下']) {
  for (const prefix of ['往', '向']) {
    for (const verb of ['翻', '滑', '滚动']) {
      for (const number of simpleNumbers) {
        for (const unit of ['页', '屏']) safe.push(prefix + dir + verb + number + unit);
      }
      for (const step of ['一点', '一下', '半页', '半屏']) safe.push(prefix + dir + verb + step);
    }
  }
}
for (const num of ['五', '十', '十五', '二十', '三十', '四十', '五十', '六十', '九十']) {
  for (const prefix of ['快进', '快退', '往回退', '倒退']) safe.push(prefix + num + '秒');
}
for (const num of ['一', '一点二五', '一点五', '一点七五', '两', '二', '三']) {
  for (const prefix of ['调成', '把视频调成', '调到']) safe.push(prefix + num + '倍速');
}
const phonemes = (value: string) => pinyin(value, { toneType: 'none', type: 'array' }).join('-');
let vocabulary: Map<string, string> | undefined;

export function recoverSpeech(command: string, ctx: RouteContext) {
  const plain = command.replace(/\s+/g, '');
  if (!/^[\u3400-\u9fff]{2,13}$/.test(plain)) return;
  if (/^(往|向)[上下]翻译$/.test(plain)) return plain.slice(0, 2) + '翻一页';
  if (/^反应[亮两量]调[到为成]百分之[零一二三四五六七八九十百]+$/.test(plain))
    return '把音量' + plain.slice(3);
  if (ctx.here === 'bili' && /^(?:去|在|上)(?:驿站|地展)(?:上|里)?搜/.test(plain))
    return plain.replace(/驿站|地展/, 'B站');
  if (ctx.marked && plain === '隐藏偏好') return '隐藏编号';
  if (/^忘[掉记]对比$/.test(plain)) return '忘记对比页';
  if (/^恢复正常速$/.test(plain)) return '恢复正常速度';
  if (/^取消(?:这|这个|当前)?标签(?:页)?(?:字|禁|净|静)音$/.test(plain)) return '取消当前标签静音';
  if (/^把当前标签(?:页)?(?:字|禁|净|静)音$/.test(plain)) return '把当前标签静音';
  if (
    ctx.marked &&
    /^(?:隐藏|去掉|收起|关掉|关闭|取消|移除)(?:编|电|天|标|便|边|遍|序|变)(?:号|好|耗|浩)$/.test(
      plain,
    )
  )
    return '隐藏编号';
  if (!vocabulary) vocabulary = new Map(safe.map((word) => [phonemes(word), word]));
  const recovered = vocabulary.get(phonemes(plain));
  if (recovered && recovered !== plain) return recovered;
  return;
}

export function spokenLead(raw: string) {
  const clean = raw.replace(
    /^(?:哎呀|诶|嗯|喂|哎|呃|那个|啊|好的|好吧|你好|嗨)[，,、 ]*(?=(?:小?声页|你|请|麻烦|可以|能|我想|去|给我|帮我|打开|往|在|到|先|等|把|就))/,
    '',
  );
  return clean.replace(
    /^(?:(?:请|麻烦|可以|可不可以|能不能|能否|你能|你可以|我需要|想让|我想让|我要|我想|你|请你|帮我|给我|替我|直接|现在)[，, ]*){1,7}(?=打开|帮我|给我|替我|去|在|用|把|向|往|搜|查|放大|暂停|缩小|停一下)/,
    '',
  );
}
