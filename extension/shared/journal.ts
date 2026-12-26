import type { Meter } from '../cloud/transport.ts';
import { isRecord, fail } from './errors.ts';

export interface Counters extends Meter {
  local: number;
  requests: number;
  metered: number;
  pictures: number;
}
export type Note = { id: string; at: number; source: string; text: string };

export const emptyMeter = (): Counters => ({
  local: 0,
  requests: 0,
  metered: 0,
  pictures: 0,
  input: 0,
  output: 0,
  cached: 0,
  reasoning: 0,
});
export const today = (when = new Date()) =>
  [
    when.getFullYear(),
    String(when.getMonth() + 1).padStart(2, '0'),
    String(when.getDate()).padStart(2, '0'),
  ].join('-');

export function increment(meter: Counters, patch: Partial<Counters>): Counters {
  const next = emptyMeter();
  for (const k of Object.keys(next) as (keyof Counters)[]) {
    const count = Number.isSafeInteger(meter[k]) ? meter[k] : 0;
    next[k] = count + (patch[k] ?? 0);
  }
  return next;
}

export async function usage() {
  const { counters } = await chrome.storage.local.get('counters');
  const day = today();
  const result: Record<string, Counters> = {};
  if (isRecord(counters))
    for (const [date, record] of Object.entries(counters)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isRecord(record)) continue;
      result[date] = increment(record as unknown as Counters, {});
    }
  const daily = result[day] ?? emptyMeter();
  const monthly = Object.entries(result)
    .filter(([key]) => new Date(key + 'T00:00:00').getTime() >= Date.now() - 30 * 86400000)
    .reduce((n, [, value]) => increment(n, value), emptyMeter());
  return { day, result, daily, monthly };
}

export function addUsage(change: Partial<Counters>) {
  return navigator.locks.request('tablilt-usage', async () => {
    const { day, result, daily } = await usage();
    result[day] = increment(daily, change);
    const counters = Object.fromEntries(
      Object.entries(result)
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(-30),
    );
    await chrome.storage.local.set({ counters });
    return result[day];
  });
}

export async function getNotes(): Promise<Note[]> {
  const { notes } = await chrome.storage.local.get('notes');
  if (!Array.isArray(notes)) return [];
  return notes.filter(
    (n) =>
      typeof n?.text === 'string' && typeof n?.id === 'string' && typeof n?.source === 'string',
  );
}
export function saveNote(source: string, text: string) {
  return navigator.locks.request('tablilt-notes', async () => {
    if (!text.trim()) fail('nothing', '还没有可保存的内容。');
    const notes = await getNotes();
    const note = {
      id: crypto.randomUUID(),
      at: Date.now(),
      source: source.slice(0, 140),
      text: text.trim().slice(0, 8000),
    };
    if (notes.some((n) => n.text === note.text && n.source === note.source))
      fail('duplicate', '这一条已经保存在摘记里。');
    if (notes.length >= 160) fail('full', '摘记已满。请先导出或移除几条。');
    await chrome.storage.local.set({ notes: [note, ...notes] });
    return note;
  });
}
export function deleteNote(id: string) {
  return navigator.locks.request('tablilt-notes', async () => {
    const notes = (await getNotes()).filter((n) => n.id !== id);
    await chrome.storage.local.set({ notes });
  });
}
export function exportNotes(notes: Note[]) {
  return notes
    .map((n) => '## ' + n.source + '\n\n' + new Date(n.at).toLocaleString() + '\n\n' + n.text)
    .join('\n\n---\n\n');
}
