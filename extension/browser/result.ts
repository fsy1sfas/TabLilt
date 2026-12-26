export type Follow = (signal: AbortSignal) => Promise<Outcome>;
export type Choice = { label: string; hint?: string; choose: Follow };
export type UndoAction = { until: number; run: Follow };
export type Outcome = {
  text: string;
  spoken?: string;
  choices?: Choice[];
  undo?: UndoAction;
  tabId?: number;
  didNavigate?: boolean;
  localOnly?: boolean;
  details?: string;
};

export type Consent = {
  title: string;
  detail: string;
  accept: string;
  site?: string;
  image?: string;
};
export type Confirm = (consent: Consent, signal: AbortSignal) => Promise<boolean>;

export function reversible(text: string, run: Follow, ms = 90000): Outcome {
  return { text, undo: { until: Date.now() + ms, run } };
}

export function cancelled(): Outcome {
  return { text: '已取消。', spoken: '好。' };
}
