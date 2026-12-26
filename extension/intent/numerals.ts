const digits: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  幺: 1,
  两: 2,
  俩: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
export const numeric = '[零〇一幺两俩二三四五六七八九十百千0-9]+';
export function numberOf(input: string): number {
  const normalized = input.normalize('NFKC').replace(/点/g, '.');
  if (/^\d+(?:\.\d+)?$/.test(normalized)) return Number(normalized);
  if (!/^[零〇一幺两俩二三四五六七八九十百千]+(?:\.[零〇一二三四五六七八九]+)?$/.test(normalized))
    return NaN;
  const [main, fraction] = normalized.split('.');
  let total = 0,
    value = 0,
    base = 10000;
  for (const c of main) {
    if (c in digits) value = value * 10 + digits[c];
    else {
      if (units[c] >= base) return NaN;
      total += (value || 1) * units[c];
      value = 0;
      base = units[c];
    }
  }
  return (
    total + value + (fraction ? Number('0.' + [...fraction].map((c) => digits[c]).join('')) : 0)
  );
}
export function parseTime(text: string): number {
  const value = text
    .trim()
    .replace(/钟$/, '')
    .replace(/个半小时/, '小时三十分')
    .replace(/半小时/, '三十分')
    .replace(/半分钟?/, '三十秒')
    .replace(/分钟/, '分');
  if (/^(?:\d+:)?\d+:\d{1,2}$/.test(value)) {
    const parts = value.split(':').map(Number);
    if (parts.slice(1).some((p) => p > 59)) return NaN;
    return parts.reduce((a, b) => 60 * a + b, 0);
  }
  const match = new RegExp(
    '^(?:(' + numeric + ')(?:个)?小时)?(?:(' + numeric + ')分)?(?:(' + numeric + ')(?:秒)?)?$',
  ).exec(value);
  if (!match || !value) return NaN;
  return (
    (match[1] ? numberOf(match[1]) * 3600 : 0) +
    (match[2] ? numberOf(match[2]) * 60 : 0) +
    (match[3] ? numberOf(match[3]) : 0)
  );
}
