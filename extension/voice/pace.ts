/** Pick a silence boundary in 32 ms packets, after local streaming dictation.
 * Only complete, short commands receive the shortest boundary. False starts,
 * unfinished search phrases and conjunctions get room for the next clause.
 */
export function pauseFrames(partial: string, voicedMs: number) {
  const text = partial
    .toLowerCase()
    .replace(/[\s，。,.!?？！、]+/g, '')
    .replace(
      /^(?:请你|请|麻烦你|你能不能|我想让你|你|先(?!是)|帮我|给我|替我|直接|现在|麻烦)+/,
      '',
    );
  if (!text) return 20;
  if (
    /^(?:停|停下|停一下|停止|等一下|等会儿?|别动|等一等|先别动|暂停|取消|挂断|结束通话|关闭麦克风|别说了|打住|stop|pause|cancel)$/.test(
      text,
    )
  )
    return 6;
  if (
    /(?:因为|所以|然后|但是|还有|以及|或者|比如|比如说|就是|如果|那个|这个|我要|帮我|我想|能不能|能否|还有一个|我需要|我要你|给我|带我|打开|搜索|搜一下|搜一搜|查找|查一下|找一下|找到|你觉得|你帮我|帮我看一下|我想知道|换成|改成|去|对比一下和|关于|比较一下这|第|输入|填写|接着|并且|再把|再帮我|还有就是|我在|的|把|和|跟|在|到|搜|用|and|then|because|i want|look up|find|search for|open)$/.test(
      text,
    )
  )
    return 38;
  if (
    /(?:什么意思|有啥区别|有何区别|有什么区别|讲了什么|多少钱|怎么办|是否合适|好不好看|是不是|对不对|值不值得买|几秒|多少|怎么样|哪里|什么|多久|哪个|行不行|好不好|怎么看|怎么选|值不值|吗|呢|多少钱|怎么样了|可以不|是什么)$/.test(
      text,
    )
  )
    return 10;
  if (
    text.length <= 16 &&
    /^(?:向[上下]|往[上下]|往回|回到|回顶|回底|跳到|返回|翻到|滚到|上一|下一|恢复|暂停|继续|开始播放|快进|快退|倒退|声音|音量|静音|取消(?:当前|这个)?标签|取消静音|把音量|把当前标签|把视频调|放大|缩小|重置|显示|先是|隐藏|收起|标出|点|播放|打开第|第|选择第|撤销|新建|关闭当前|切换到|展开|读一下选中|朗读|记住|忘掉|忘记|找到|关掉这个|play|next|previous|go back|scroll)/.test(
      text,
    )
  )
    return 8;
  if (
    text.length <= 21 &&
    /^(?:在|去|上|用|打开|查找|搜|查|找|看一下|帮忙|进入|把|对比|比较|解释|总结|看看|念出|读出|访问|我想知道|给个评价|评价|分析|点评|讲一下|告诉我|说一下|说说|读一下|概括|翻译|图中|页面上|当前网页|这页|这个网页|这个视频|这个价格)/.test(
      text,
    )
  )
    return 11;
  if (text.length <= 8 && voicedMs < 2300) return 18;
  return voicedMs >= 4700 || text.length >= 20 ? 29 : 25;
}
