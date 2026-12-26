import { readFile } from 'node:fs/promises';
import { route } from '../extension/intent/route.ts';
import { fold } from '../extension/browser/library.ts';
const report = JSON.parse(await readFile(process.argv[2], 'utf8'));
const items = report.items;
const delays = [];
let missing = 0,
  extra = 0,
  literal = 0,
  equivalent = 0,
  kind = 0;
const changes = new Map();
const describe = (s, voice = false) =>
  route(s, { search: 'bing', voice }).map((c) => {
    if (c.kind === 'ask') return { kind: c.kind, view: c.view, act: c.act };
    if ('query' in c) return { ...c, query: fold(c.query) };
    return c;
  });
for (const item of items) {
  const finals = item.events.filter((e) => e.type === 'final');
  const result = finals.map((f) => f.text).join('');
  if (!finals.length) missing++;
  if (finals.length > 1) extra++;
  if (fold(result) === fold(item.transcript)) literal++;
  const expected = describe(item.transcript);
  const actual = describe(result, true);
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  if (same) equivalent++;
  if (actual[0]?.kind === expected[0]?.kind) kind++;
  if (!same) {
    const desc = item.transcript + ' → ' + (result || '∅');
    changes.set(desc, (changes.get(desc) ?? 0) + 1);
  }
  if (item.finalClock) delays.push(item.finalClock - item.end);
}
delays.sort((a, b) => a - b);
const percentile = (p) =>
  Math.round(delays[Math.min(Math.floor(delays.length * p), delays.length - 1)]);
console.log({
  pack: report.pack,
  pace: report.pace,
  unique: items.length,
  missing,
  extra,
  literal,
  equivalent,
  kind,
  p50EstimatedLatency: percentile(0.5),
  p95EstimatedLatency: percentile(0.95),
  initMs: Math.round(report.init),
});
for (const [diff, count] of changes) console.log(count + ' × ' + diff);
