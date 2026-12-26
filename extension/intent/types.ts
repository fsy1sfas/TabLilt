export type Library = 'bookmarks' | 'history' | 'tabs';
export type WindowOfTime =
  'today' | 'yesterday' | 'dayBefore' | 'thisWeek' | 'lastWeek' | 'month' | 'recent';
export type MediaAction =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'seek'
  | 'position'
  | 'rate'
  | 'volume'
  | 'gain'
  | 'mute'
  | 'unmute';
export type TabAction =
  | 'next'
  | 'prev'
  | 'last'
  | 'index'
  | 'new'
  | 'close'
  | 'reopen'
  | 'duplicate'
  | 'pin'
  | 'unpin'
  | 'mute'
  | 'unmute'
  | 'others'
  | 'duplicates'
  | 'group'
  | 'ungroup'
  | 'list'
  | 'audible';
export type PageAction =
  | 'scroll'
  | 'find'
  | 'mark'
  | 'hide'
  | 'click'
  | 'point'
  | 'write'
  | 'focus'
  | 'result'
  | 'nextPage'
  | 'prevPage';
export type Reading = 'selection' | 'screen' | 'article' | 'title';
export type Control =
  | 'stop'
  | 'hangup'
  | 'quiet'
  | 'undo'
  | 'continue'
  | 'help'
  | 'cancel'
  | 'privacy'
  | 'usage'
  | 'clear';

export type Command =
  | { kind: 'control'; action: Control }
  | { kind: 'open'; url: string; name: string }
  | { kind: 'search'; site: string; query: string }
  | { kind: 'lookup'; in: Library; query: string; period?: WindowOfTime }
  | { kind: 'store' }
  | { kind: 'tab'; action: TabAction; n?: number }
  | { kind: 'navigate'; action: 'forward' | 'back' | 'reload' }
  | { kind: 'zoom'; step: number; absolute?: number }
  | { kind: 'media'; action: MediaAction; value?: number }
  | {
      kind: 'page';
      action: PageAction;
      text?: string;
      field?: string;
      n?: number;
      amount?: number;
      unit?: 'page' | 'end' | 'pixel';
    }
  | { kind: 'read'; target: Reading }
  | { kind: 'choice'; n: number }
  | { kind: 'results'; count: number; read: boolean }
  | { kind: 'saveNote'; source: 'selection' | 'page' | 'reply' }
  | { kind: 'notes' }
  | { kind: 'pinPage' }
  | { kind: 'forgetPage' }
  | {
      kind: 'ask';
      text: string;
      view: 'auto' | 'none' | 'text' | 'picture' | 'selection' | 'compare';
      act: boolean;
    };

export type RouteContext = {
  search: string;
  here?: string;
  previousSite?: string;
  lastSearch?: string;
  choices?: boolean;
  marked?: boolean;
  voice?: boolean;
  shortcuts?: { phrase: string; command: string }[];
};
