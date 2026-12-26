import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pauseFrames } from '../extension/voice/pace.ts';
import { Features } from '../extension/voice/filterbank.ts';
import { Utterances } from '../extension/voice/endpoint.ts';
import { meaningfulSpeech, duringPlayback, afterWake } from '../extension/voice/address.ts';
import { probableEcho, spokenText } from '../extension/voice/speaker.ts';
import { initialSettings, corrected } from '../extension/shared/settings.ts';

test('adaptive silence preserves pauses in incomplete sentences while prioritizing stop commands', () => {
  assert(pauseFrames('等一下', 380) < pauseFrames('往下翻一页', 1200));
  assert(pauseFrames('帮我在哔哩哔哩搜一下', 1400) > pauseFrames('在哔哩哔哩搜星空摄影', 2500));
  assert(pauseFrames('帮我看一下这个', 1250) >= 25);
  for (const fast of [
    '取消当前标签静音',
    '往回退十秒',
    '告诉我这段话是什么意思',
    '帮我评价一下这里的排版',
    '我想知道这页的退款规则',
  ])
    assert(pauseFrames(fast, 2400) <= 11, fast);
  assert(pauseFrames('我看到了一段介绍卫星轨道的文章', 6200) > pauseFrames('这是真的吗', 1000));
});
test('log mel features do not depend on packet boundaries or previous calls', () => {
  const n = 16630,
    pcm = Float32Array.from(
      { length: n },
      (_, i) => 0.13 * Math.sin(i * 0.613) + 0.1 * Math.cos(i * 0.303),
    );
  const a = [],
    b = [];
  const extractor = new Features();
  extractor.push(pcm, (frame) => a.push(frame));
  extractor.reset();
  for (let i = 0; i < n; i += 347)
    extractor.push(pcm.subarray(i, i + 347), (frame) => b.push(frame));
  assert.equal(a.length, 103);
  // Reference computed independently with kaldi-native-fbank 1.24, no dither,
  // snip_edges=false, 20–7600 Hz and 80 frequency bins at 16 kHz.
  const bins = [0, 4, 10, 26, 31, 37, 42, 51, 61, 72, 79];
  const kaldi = [
    -9.788, -8.029, -6.215, -4.219, -1.858, 4.188, -0.888, -2.792, -3.901, -5.319, -7.671,
  ];
  bins.forEach((bin, i) => assert(Math.abs(a[0][bin] - kaldi[i]) < 0.0015));
  assert.deepEqual(b, a);
  assert(a.every((frame) => frame.length === 80 && frame.every(Number.isFinite)));
  const clone = extractor.fork(),
    left = [],
    right = [];
  clone.push(pcm.slice(0, 714), (f) => left.push(f));
  extractor.push(pcm.slice(0, 714), (f) => right.push(f));
  assert.deepEqual(left, right);
});

function fixture(pace = 'quick', strict = false) {
  const events = [];
  let score = 0,
    invocations = 0,
    seen = 0;
  const r = {
    reset() {
      seen = 0;
    },
    result() {
      return { text: '听到' + seen, confidence: 0.95 };
    },
    async accept() {
      seen++;
      return true;
    },
    async finish() {
      return this.result();
    },
    async preview() {
      return this.result();
    },
  };
  const v = {
    reset() {},
    async probability() {
      invocations++;
      return score;
    },
  };
  const unit = new Utterances(v, r, { pace, strict }, (x) => events.push(x));
  let time = 0;
  const wave = async (frames, level = 0.13, prob = 0.94) => {
    score = prob;
    for (let i = 0; i < frames; i++)
      await unit.push(new Float32Array(512).fill(level), (time += 32));
  };
  return { unit, events, wave, calls: () => invocations };
}

test('sustained digital silence bypasses the detector after its recurrent tail and emits nothing', async () => {
  const { unit, events, wave, calls } = fixture();
  await wave(5000, 0, 0);
  assert.deepEqual(events, []);
  assert(!unit.speaking);
  assert(calls() <= 8);
  await wave(25);
  await wave(10, 0, 0);
  assert.equal(events.filter((e) => e.type === 'onset').length, 1);
  const end = events.find((e) => e.type === 'final');
  assert(end);
  assert.equal(end.at - end.speechEnd, 256);
});

test('a brief pause does not consume an extra turn or duplicate a speculative tail', async () => {
  const { events, wave } = fixture();
  await wave(14);
  await wave(6, 0, 0);
  await wave(10);
  await wave(12, 0, 0);
  const complete = events.filter((e) => e.type === 'final');
  assert.equal(complete.length, 1);
  assert.equal(complete[0].text, '听到33');
});
test('clicks, low-energy packets, borderline noise, and long sustained input fail closed', async () => {
  const { unit, events, wave } = fixture('quick', true);
  await wave(4, 0.13, 0.87);
  await wave(10, 0, 0);
  await wave(300, 0.001, 0.96);
  await wave(20, 0.03, 0.49);
  assert.equal(events.filter((e) => e.type === 'final').length, 0);
  await wave(1000);
  assert(unit.paused);
  assert.equal(events.filter((e) => e.type === 'overflow').length, 1);
  await wave(18, 0, 0);
  assert(!unit.paused);
  assert.equal(events.filter((e) => e.type === 'final').length, 0);
});
test('spoken answers suppress speaker echo and remove noisy markup', () => {
  assert(probableEcho('有三个结果', '一共有三个结果，你要第几个？'));
  assert(probableEcho('一共有三个结过你要第几个', '一共有三个结果，你要第几个？'));
  assert(!probableEcho('打开第二个', '一共有三个结果，你要第几个？'));
  assert(!spokenText('**要点** https://example.com/long?private=foo').includes('private'));
});
test('wake phrase matches full initial syllables without accepting a word in the middle', () => {
  assert.equal(afterWake('小叶，打开第二个', '小页'), '打开第二个');
  assert.equal(afterWake('声夜请暂停', '声页'), '请暂停');
  assert.equal(afterWake('我们在说小叶暂停', '小页'), undefined);
  assert.equal(afterWake('小夜', '小页'), '');
  assert.equal(afterWake('小鱼打开百度', '小页'), undefined);
  assert.equal(afterWake('宵夜吃什么', '小页'), undefined);
  assert.equal(afterWake('Hey Browser, Search for maps', 'hey browser'), 'Search for maps');
});
test('non-addressed narration is ignored while playback is audible', () => {
  const prefs = initialSettings();
  for (const sample of ['嗯', '啊啊', '那个', '哦', '好嘞', '']) assert(!meaningfulSpeech(sample));
  for (const sample of [
    '欢迎来到本期视频',
    '喜欢的话记得一键三连',
    '今天我们学习剪辑',
    '风吹过那片深色的森林',
    '大家好帮我打开收藏夹',
    '先让面团醒五分钟',
  ])
    assert(!duringPlayback(sample, prefs), sample);
  for (const sample of [
    '暂停',
    '快进二十秒',
    '帮我总结一下',
    '刚才那段讲的什么',
    '这个网页适合谁',
    '去 B 站搜摄影教程',
    '停止',
    '关掉这个标签页',
    'what does that mean',
  ])
    assert(duringPlayback(sample, prefs), sample);
});
test('local correction dictionary can repair names without substitution-string expansion', () => {
  const settings = initialSettings();
  settings.corrections = [
    { phrase: '小叶', command: '小页' },
    { phrase: '价格', command: '$&' },
  ];
  assert.equal(corrected('小叶说价格', settings), '小页说$&');
});
