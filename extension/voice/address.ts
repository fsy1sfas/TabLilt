import { pinyin } from 'pinyin-pro';
import { route } from '../intent/route.ts';
import type { Settings } from '../shared/settings.ts';

// Rules only reduce inadvertent speech from speakers. They cannot identify a
// particular person. An explicit wake phrase is the stronger option.
const narration =
  /^(?:各位|这个视频|各位观众|大家好|观众朋友|欢迎(?:大家|来到|回到|收看)|今天(?:我们|给大家)|这期|本期|上期|下期|本次视频|接下来(?:我们|给大家)|以上就是|有兴趣的朋友|感谢(?:收看|观看)|如果你喜欢|感兴趣的|老铁们|兄弟们|家人们|同学们)|(?:点赞关注|一键三连|点个赞|别忘了订阅|下期再见|感谢大家观看|欢迎订阅|长按点赞|评论区告诉我|喜欢的话记得|一会儿见|我们下期见)/;
const addressed =
  /^(?:请(?:你)?|帮我|给我|替我|麻烦|你[看说觉能会帮来]|声页|小页|告诉我|我想|我需要|先别|停|等等|能不能|可以帮|评价一下|看看|解释|分析|比较|对比|总结|翻译|读一下|重说|再说|继续|把这个|怎么看|怎么做|这[里页段款个篇句张]|刚才那)|(?:是什么|多少|怎么样|怎么选|几点|在哪|什么意思|为什么|值不值|对不对|可不可以|有没有|要不要|能不能|好不好|行不行|吗|呢|么|[?？])$|^(?:please|why|when|what|how|can you|help me|compare|describe|read|find|look|show|pause|play|open|stop)\b/i;

export function afterWake(input: string, wake: string) {
  const trim = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase();
  const word = trim(wake);
  if (!word) return input;
  const spoken = input
    .normalize('NFKC')
    .trim()
    .replace(/^(?:嘿|嗨|你好|喂)[ ,，。!！]+/, '');
  const prefix = spoken.slice(0, word.length);
  let match = trim(prefix) === word;
  if (
    !match &&
    word.length >= 2 &&
    /^[\u3400-\u9fff]+$/.test(word) &&
    /^[\u3400-\u9fff]+$/.test(prefix)
  ) {
    const syllables = (s: string) => pinyin(s, { toneType: 'none', type: 'array' }).join('-');
    const hasSharedCharacter = [...word].some((ch, index) => ch === prefix[index]);
    match = (word.length > 2 || hasSharedCharacter) && syllables(prefix) === syllables(word);
  }
  return match ? spoken.slice(word.length).replace(/^[ ,，。!！、]+/, '') : undefined;
}

export function meaningfulSpeech(text: string) {
  const compact = text.replace(/[\s。！？!?,，]+/g, '');
  return (
    compact.length > 0 &&
    (compact.length > 1 || /^[停上下读]$/.test(compact)) &&
    !/^(?:[嗯哦啊哎呃额唉噢诶哈唔呐]+|那个|这个|然后|喂喂|喂|对对对|行行行|好的好的|谢谢大家|好嘞|嗯好|嗯嗯好的|嗯好的|OKOK)$/i.test(
      compact,
    )
  );
}

export function duringPlayback(text: string, prefs: Settings, choices = false) {
  const input = text.normalize('NFKC').trim();
  if (!meaningfulSpeech(input) || narration.test(input)) return false;
  if (addressed.test(input)) return true;
  const parsed = route(input, {
    search: prefs.search,
    shortcuts: prefs.shortcuts,
    voice: true,
    choices,
  });
  return parsed.length > 0 && parsed.every((cmd) => cmd.kind !== 'ask');
}
