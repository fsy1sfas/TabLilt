import type { Selection } from '../cloud/catalog.ts';
import { levels } from '../cloud/catalog.ts';
import { isRecord, readString } from './errors.ts';
import type { Sensitivity } from '../voice/endpoint.ts';
import { siteById } from '../intent/sites.ts';

export type Theme = 'system' | 'light' | 'dark';
export type Shortcut = { phrase: string; command: string };
export type Settings = {
  onboarded: boolean;
  search: string;
  newTabs: boolean;
  autoCall: boolean;
  warmOnStartup: boolean;
  holdReady: boolean;
  mediaGuard: boolean;
  shortcuts: Shortcut[];
  corrections: Shortcut[];
  style: string;
  oneShot: 'send' | 'review';
  speak: boolean;
  announce: boolean;
  voiceId: string;
  micId: string;
  rate: number;
  volume: number;
  pace: Sensitivity;
  strict: boolean;
  wake: string;
  theme: Theme;
  shareText: boolean;
  sharePicture: boolean;
  sharePrivate: boolean;
  preview: boolean;
  mode: 'smart' | 'chat' | 'offline';
  steps: number;
  perCall: number;
  models: Record<string, Selection>;
};

const defaults: Settings = {
  onboarded: false,
  search: 'bing',
  newTabs: true,
  autoCall: true,
  warmOnStartup: false,
  // The browser-reported memory figure is coarse and may be unavailable.
  // Only capable devices start in low-latency mode. The user can override it.
  holdReady:
    typeof navigator !== 'undefined' &&
    'deviceMemory' in navigator &&
    Number(navigator.deviceMemory) >= 8 &&
    navigator.hardwareConcurrency >= 6,
  mediaGuard: true,
  shortcuts: [],
  corrections: [],
  style: '',
  oneShot: 'send',
  speak: true,
  announce: false,
  voiceId: '',
  micId: '',
  rate: 1.1,
  volume: 0.9,
  pace: 'smart',
  strict: false,
  wake: '',
  theme: 'system',
  shareText: false,
  sharePicture: false,
  sharePrivate: false,
  preview: false,
  mode: 'smart',
  steps: 2,
  perCall: 20,
  models: {},
};
function pairs(list: unknown): Shortcut[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter(isRecord)
    .map((x) => ({
      phrase: readString(x.phrase, 48).trim(),
      command: readString(x.command, 600).trim(),
    }))
    .filter((s) => s.phrase && s.command)
    .slice(0, 50);
}

export function normalizeSettings(raw: unknown): Settings {
  const prefs = {
    ...defaults,
    models: {} as Record<string, Selection>,
    shortcuts: [] as Shortcut[],
    corrections: [] as Shortcut[],
  };
  if (!isRecord(raw)) return prefs;
  for (const key of Object.keys(defaults) as (keyof Settings)[]) {
    const input = raw[key];
    if (typeof defaults[key] === 'boolean' && typeof input === 'boolean')
      Object.assign(prefs, { [key]: input });
  }
  const number = (n: unknown, min: number, max: number, backup: number) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : backup;
  const oneOf = <T extends string>(key: keyof Settings, choices: T[], fallback: T): T =>
    choices.find((c) => raw[key] === c) ?? fallback;
  prefs.oneShot = oneOf('oneShot', ['send', 'review'], 'send');
  prefs.pace = oneOf('pace', ['smart', 'quick', 'balanced', 'relaxed'], 'smart');
  prefs.mode = oneOf('mode', ['smart', 'chat', 'offline'], 'smart');
  prefs.theme = oneOf('theme', ['light', 'dark', 'system'], 'system');
  const search = readString(raw.search);
  if (siteById(search)?.search) prefs.search = search;
  prefs.shortcuts = pairs(raw.shortcuts);
  prefs.corrections = pairs(raw.corrections);
  prefs.rate = number(raw.rate, 0.65, 1.8, defaults.rate);
  prefs.volume = number(raw.volume, 0, 1, defaults.volume);
  prefs.steps = Math.round(number(raw.steps, 1, 5, defaults.steps));
  prefs.perCall = Math.round(number(raw.perCall, 1, 200, defaults.perCall));
  prefs.micId = readString(raw.micId, 256);
  prefs.voiceId = readString(raw.voiceId, 256);
  prefs.wake = readString(raw.wake, 12).trim();
  prefs.style = readString(raw.style, 600).trim();
  if (isRecord(raw.models))
    for (const [client, value] of Object.entries(raw.models)) {
      if (
        !isRecord(value) ||
        !/^[-.a-zA-Z0-9_]{3,180}$/.test(client) ||
        ['__proto__', 'constructor', 'prototype'].includes(client)
      )
        continue;
      const effort = levels.find((t) => t === value.effort) ?? 'auto';
      const model = readString(value.model, 120);
      if (model) prefs.models[client] = { model, effort };
    }
  return prefs;
}
export const initialSettings = () => normalizeSettings(undefined);

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return normalizeSettings(settings);
}

export function setSettings(patch: Partial<Settings>) {
  return navigator.locks.request('tablilt-settings', async () => {
    const initial = await getSettings();
    const settings = normalizeSettings({ ...initial, ...patch });
    await chrome.storage.local.set({ settings });
    return settings;
  });
}

export async function setSelection(client: string, selection: Selection) {
  return navigator.locks.request('tablilt-settings', async () => {
    const initial = await getSettings();
    const settings = normalizeSettings({
      ...initial,
      models: { ...initial.models, [client]: selection },
    });
    await chrome.storage.local.set({ settings });
    return settings;
  });
}

export function corrected(text: string, preferences: Settings) {
  let result = text;
  for (const item of preferences.corrections) {
    if (!item.phrase || !item.command) continue;
    result = result.replaceAll(item.phrase, () => item.command).slice(0, 1200);
  }
  return result.trim();
}

export const allPermissions: chrome.permissions.Permissions = {
  permissions: ['tabs', 'bookmarks', 'history', 'sessions', 'tabGroups'],
  origins: ['<all_urls>'],
};
export const accessLabels = {
  tabs: '标签页标题',
  bookmarks: '书签',
  history: '历史记录',
  sessions: '最近关闭的标签页',
  tabGroups: '标签分组',
  pages: '网站访问',
};

export function permissionFor(code: string): chrome.permissions.Permissions | undefined {
  if (code === 'permission' || code === 'capture') return { origins: ['<all_urls>'] };
  if (code.startsWith('grant_')) {
    const key = code.slice(6);
    const permission = allPermissions.permissions?.find((p) => p === key);
    if (permission) return { permissions: [permission] };
  }
  return;
}
