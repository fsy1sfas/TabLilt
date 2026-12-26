import { numberOf, parseTime, numeric } from './numerals.ts';
import type { Command } from './types.ts';

export function mediaCommand(source: string): Command | undefined {
  const s = source
    .replace(/\s+/g, '')
    .replace(
      /^(?:请)?(?:给我|帮我|把|让|将)?(?:这个|当前|正在播放的|网页上|页面上|这段|这一段)?(?:视频|音频|播放器|音乐|播放进度|进度条|这首歌)(?:的)?/,
      '',
    )
    .replace(/(?:这个|当前|这段|本页|网页上)?(?:视频|音乐|音频|这首歌|播放器)(?:一下)?$/, '');
  if (
    /^(?:继续(?:播放|放)?|恢复播放|开始播放|播放|接着放|放吧|播吧|开播|play|resume)(?:一下|下)?$/i.test(
      s,
    )
  )
    return { kind: 'media', action: 'play' };
  if (
    /^(?:暂停|暂停播放|暂停下|先暂停|停播|停一下视频|停止播放|暂停一|别放了|pause)(?:一下|下)?$/i.test(
      s,
    )
  )
    return { kind: 'media', action: 'pause' };
  if (/^(?:播放暂停|切换播放)$/.test(s)) return { kind: 'media', action: 'toggle' };
  if (/^(?:静音|关掉声音|把声音关掉|关闭声音|关声音|关闭音量|把音量关了|mute)$/i.test(s))
    return { kind: 'media', action: 'mute' };
  if (/^(?:打开声音|恢复声音|取消静音|解除静音|开声音|开音量|unmute)$/i.test(s))
    return { kind: 'media', action: 'unmute' };
  const volume = s.replace(/^(?:把)?(?:声音|音量|声)(?:调|开|放)?/, '');
  if (
    /^(?:调)?(?:大|高|响)(?:点|一点|一些|一点点|声|声点|一档)?$/.test(volume) ||
    /^(?:提高|调大|增加|增大)(?:音量|声音)(?:一点)?$/.test(s)
  )
    return { kind: 'media', action: 'gain', value: 0.1 };
  if (
    /^(?:调)?(?:小|低|轻)(?:点|一点|一些|一点点|声|声点|一档)?$/.test(volume) ||
    /^(?:降低|调小|减小|减少)(?:音量|声音)(?:一点)?$/.test(s)
  )
    return { kind: 'media', action: 'gain', value: -0.1 };
  const level = new RegExp(
    '^(?:把)?(?:声音|音量)(?:设为|改成|设置成|调到|调至|调成|调为|到|开到)?(?:百分之)?(' +
      numeric +
      ')%?$',
  ).exec(s);
  if (level) {
    const value = numberOf(level[1]);
    if (value >= 0 && value <= 100) return { kind: 'media', action: 'volume', value: value / 100 };
  }
  if (
    /^(?:正常速度|原速|恢复原速|正常倍速|正常播放|原速播放|恢复正常播放|恢复正常速度|取消倍速)$/.test(
      s,
    )
  )
    return { kind: 'media', action: 'rate', value: 1 };
  const rate = new RegExp(
    '^(?:(?:把)?(?:播放)?(?:速度|倍速|播放速度)?)?(?:调成|设置为|切到|调到|设为|用|开|改成|换成|调为|改为|调整到)?(' +
      numeric +
      '(?:[.点]' +
      numeric +
      ')?)(?:倍速|倍)(?:播放|速度|看)?$',
  ).exec(s);
  if (rate) {
    const value = numberOf(rate[1]);
    if (value >= 0.25 && value <= 4) return { kind: 'media', action: 'rate', value };
  }
  if (/^(?:两倍速|变成两倍|双倍速|两倍速播放)$/.test(s))
    return { kind: 'media', action: 'rate', value: 2 };
  if (/^(?:从头播放|回到开头|重新播放|回到最开始|从头再来)$/.test(s))
    return { kind: 'media', action: 'position', value: 0 };
  const at =
    /^(?:进度|进度条)?(?:拖到|定位到|播放到|跳转到|跳到|回到|转到|跳至|调到|从)(.+?)(?:开始播放|开始放|开始)?$/.exec(
      s,
    );
  if (at) {
    const value = parseTime(at[1]);
    if (value >= 0 && value <= 86400) return { kind: 'media', action: 'position', value };
  }
  const skip =
    /^(快进|前进|往后跳|向后跳|后跳|往后拖|跳过|快退|后退|倒退|退回|倒回|往回退|挽回退|往前倒|往回倒|往回拉|回退|往前跳|rewind|skip)(?:一下)?(.*)$/i.exec(
      s,
    );
  if (skip) {
    if (!skip[2] && ['前进', '后退', '回退'].includes(skip[1])) return;
    const value = skip[2] ? parseTime(skip[2]) : 10;
    if (value > 0 && value <= 7200) {
      const sign = /^(快退|后退|倒退|倒回|退回|往回|挽回|往前|回退|rewind)/i.test(skip[1]) ? -1 : 1;
      return { kind: 'media', action: 'seek', value: value * sign };
    }
  }
  return;
}
