import {
  createElement,
  AudioLines,
  Bookmark,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  CirclePlus,
  CircleHelp,
  Clock,
  Compass,
  CornerDownLeft,
  Ear,
  Eye,
  FileText,
  Globe2,
  History,
  Keyboard,
  Languages,
  Layers,
  ListOrdered,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  Moon,
  MousePointer2,
  PanelRightOpen,
  Pause,
  Phone,
  PhoneOff,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Scan,
  ScanEye,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquarePen,
  Sun,
  TextCursorInput,
  Trash2,
  Undo2,
  Video,
  Volume2,
  VolumeX,
  AudioWaveform,
  MousePointerClick,
  GitCompareArrows,
  NotebookPen,
  Pin,
  PinOff,
  Ellipsis,
  CircleCheck,
  Settings,
  TextSelect,
  ArrowUpRight,
  PanelsTopLeft,
  Shield,
  KeyRound,
  ScanText,
  LogOut,
  Check,
  LoaderCircle,
  ArrowLeft,
  ArrowRight,
  Info,
  ExternalLink,
  X,
  Copy,
  Download,
  TriangleAlert,
  Folders,
  CircleStop,
  Headphones,
  ChevronUp,
  Gauge,
  Zap,
  CirclePause,
  MessageCircleQuestion,
  CirclePlay,
  WifiOff,
  Lightbulb,
  Database,
  CloudOff,
  NotebookText,
  Captions,
  SunMoon,
  Unplug,
  BookOpenCheck,
  CornerUpLeft,
  Mouse,
  ArrowUp,
  BookOpen,
  MessageCircle,
  Hand,
  Timer,
  Files,
  Type,
  FolderOpen,
  SearchCheck,
  ListChecks,
  Monitor,
  Link2,
  ShieldAlert,
  PanelLeft,
  ZoomIn,
  KeyboardMusic,
  ClipboardList,
  ClipboardCheck,
  ArrowDown,
} from 'lucide';
import type { Theme } from '../shared/settings.ts';
import { publicIssue } from '../shared/errors.ts';

const icons = {
  AudioLines,
  Bookmark,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  CirclePlus,
  CircleHelp,
  Clock,
  Compass,
  CornerDownLeft,
  Ear,
  Eye,
  FileText,
  Globe2,
  History,
  Keyboard,
  Languages,
  Layers,
  ListOrdered,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  Moon,
  MousePointer2,
  PanelRightOpen,
  Pause,
  Phone,
  PhoneOff,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Scan,
  ScanEye,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquarePen,
  Sun,
  TextCursorInput,
  Trash2,
  Undo2,
  Video,
  Volume2,
  VolumeX,
  AudioWaveform,
  MousePointerClick,
  GitCompareArrows,
  NotebookPen,
  Pin,
  PinOff,
  Ellipsis,
  CircleCheck,
  Settings,
  TextSelect,
  ArrowUpRight,
  PanelsTopLeft,
  Shield,
  KeyRound,
  ScanText,
  LogOut,
  Check,
  LoaderCircle,
  ArrowLeft,
  ArrowRight,
  Info,
  ExternalLink,
  X,
  Copy,
  Download,
  TriangleAlert,
  Folders,
  CircleStop,
  Headphones,
  ChevronUp,
  Gauge,
  Zap,
  CirclePause,
  MessageCircleQuestion,
  CirclePlay,
  WifiOff,
  Lightbulb,
  Database,
  CloudOff,
  NotebookText,
  Captions,
  SunMoon,
  Unplug,
  BookOpenCheck,
  CornerUpLeft,
  Mouse,
  ArrowUp,
  BookOpen,
  MessageCircle,
  Hand,
  Timer,
  Files,
  Type,
  FolderOpen,
  SearchCheck,
  ListChecks,
  Monitor,
  Link2,
  ShieldAlert,
  PanelLeft,
  ZoomIn,
  KeyboardMusic,
  ClipboardList,
  ClipboardCheck,
  ArrowDown,
};
export type IconName = keyof typeof icons;
export const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
export function icon(name: IconName, size = 18) {
  const svg = createElement(icons[name], {
    width: size,
    height: size,
    'aria-hidden': 'true',
    focusable: 'false',
  });
  svg.dataset.glyph = name;
  return svg;
}
export function fillIcons(root: ParentNode = document) {
  for (const holder of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    const name = holder.dataset.icon as IconName;
    if (icons[name]) holder.replaceChildren(icon(name, Number(holder.dataset.size) || 18));
  }
}
export function node<K extends keyof HTMLElementTagNameMap>(tag: K, classes = '', text?: string) {
  const el = document.createElement(tag);
  if (classes) el.className = classes;
  if (text !== undefined) el.textContent = text;
  return el;
}
export function setLabel(el: HTMLElement, label: string) {
  el.setAttribute('aria-label', label);
  el.title = label;
}
export function iconButton(name: IconName, label: string, click: () => void, size = 17) {
  const button = node('button', 'iconBtn');
  button.type = 'button';
  button.append(icon(name, size));
  setLabel(button, label);
  button.onclick = click;
  return button;
}
export function button(
  label: string,
  onClick: () => void,
  className = 'secondary',
  glyph?: IconName,
) {
  const el = node('button', className);
  if (glyph) el.append(icon(glyph, 16));
  el.append(document.createTextNode(label));
  el.type = 'button';
  el.onclick = onClick;
  return el;
}

let toastTimer = 0;
export function toast(message: string) {
  const box = $('toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (box.hidden = true), 3500);
}

export function errorToast(e: unknown) {
  if (e instanceof Error && e.name === 'AbortError') return;
  toast(publicIssue(e).message);
}

export function applyTheme(preference: Theme) {
  document.documentElement.dataset.theme =
    preference === 'system'
      ? matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : preference;
}

export function onTheme(read: () => Theme) {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(read()));
  applyTheme(read());
}

export function openPreferences(section = 'start') {
  void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') + '#' + section });
}
export function duration(seconds: number) {
  const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
  return (
    (seconds >= 3600 ? pad(seconds / 3600) + ':' : '') +
    pad((seconds % 3600) / 60) +
    ':' +
    pad(seconds % 60)
  );
}
export function number(n: number) {
  return n.toLocaleString('zh-CN');
}
export function option(text: string, value: string) {
  const el = node('option', '', text);
  el.value = value;
  return el;
}
