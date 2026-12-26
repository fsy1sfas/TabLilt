import type { MediaAction } from '../intent/types.ts';

// Content scripts inherit the document's secure-context status. randomUUID()
// is unavailable on plain HTTP, but getRandomValues works in both contexts.
export function actionId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export type Box = { x: number; y: number; width: number; height: number };
export type TargetSummary = {
  id: number;
  label: string;
  role: string;
  destination?: string;
  risk: 'read' | 'review' | 'blocked';
  reason?: string;
  result?: boolean;
  visible: boolean;
  focused?: boolean;
  center?: [number, number];
};
export interface Snapshot {
  stamp: string;
  title: string;
  text: string;
  selection: string;
  items: TargetSummary[];
  truncated: boolean;
  viewport: {
    width: number;
    height: number;
    scroll: number;
    scrollX: number;
    bottom: boolean;
    scale: number;
    offsetX: number;
    offsetY: number;
    visualWidth: number;
    visualHeight: number;
  };
  masks: Box[];
  sensitive: boolean;
}
export type Scan = 'viewport' | 'article' | 'selection' | 'controls' | 'results' | 'marks' | 'mask';
export type PageJob =
  | { op: 'scan'; scope: Scan; limit: number; count: number }
  | {
      op: 'use';
      stamp: string;
      id: number;
      action: 'click' | 'point' | 'focus' | 'write';
      text?: string;
      fromModel?: boolean;
      approved?: boolean;
    }
  | { op: 'scroll'; amount: number; unit: 'page' | 'end' | 'pixel' }
  | { op: 'find'; term: string; direction?: number }
  | { op: 'media'; action: MediaAction; value?: number }
  | { op: 'probeMedia' }
  | { op: 'hide' | 'stop' }
  | { op: 'undo'; id: string };
export type ActionResult = {
  ok: boolean;
  message: string;
  undo?: string;
  code?:
    | 'stale'
    | 'unavailable'
    | 'confirm'
    | 'blocked'
    | 'missing'
    | 'gesture'
    | 'bad_request'
    | 'paused';
  preview?: string;
  changed?: boolean;
};
export type PageResult = ActionResult & {
  snapshot?: Snapshot;
  mediaScore?: number;
  embedded?: boolean;
};
export type WireMessage = {
  target: 'surface:v1';
  url: string;
  embedded?: boolean;
  request: PageJob;
};
export function bad(message: string, code: ActionResult['code'] = 'unavailable'): ActionResult {
  return { ok: false, code, message };
}
export function ok(message: string, undo?: string): ActionResult {
  return { ok: true, message, ...(undo ? { undo } : {}) };
}
