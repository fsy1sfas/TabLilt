import { fail, isRecord, readString } from '../shared/errors.ts';

export const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof levels)[number];
export const levelNames: Record<Effort | 'auto', string> = {
  auto: '模型默认',
  none: '不思考',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
};
export type ModelInfo = {
  id: string;
  name: string;
  efforts: Effort[];
  defaultEffort?: Effort;
  images: boolean;
};
export type Selection = { model: string; effort: Effort | 'auto' };

function effort(v: unknown): v is Effort {
  return typeof v === 'string' && levels.some((x) => x === v);
}

function documentedLevels(id: string): Effort[] {
  if (/^gpt-6-luna(?:-|$)/.test(id)) return ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
  if (/^gpt-6\.(?:2-(?:sol|astra)|3-astra|1-terra)(?:-|$)/.test(id))
    return ['low', 'medium', 'high', 'xhigh', 'max'];
  return [];
}

export function parseCatalog(input: unknown): ModelInfo[] {
  if (!isRecord(input) || !Array.isArray(input.models))
    fail('catalog', '账号没有返回可用的订阅模型目录。');
  const seen = new Set<string>();
  const result: ModelInfo[] = [];
  for (const entry of input.models) {
    if (
      !isRecord(entry) ||
      entry.visibility !== 'list' ||
      typeof entry.slug !== 'string' ||
      !/^[\w.:-]{1,120}$/.test(entry.slug) ||
      seen.has(entry.slug)
    )
      continue;
    const id = entry.slug;
    seen.add(id);
    const raw =
      entry.supported_reasoning_levels ??
      entry.supported_reasoning_efforts ??
      entry.reasoning_efforts;
    const known = Array.isArray(raw)
      ? raw.map((v) => (isRecord(v) ? (v.effort ?? v.reasoning_effort) : v)).filter(effort)
      : documentedLevels(id);
    const efforts = levels.filter((l) => known.includes(l));
    const def = entry.default_reasoning_level ?? entry.default_reasoning_effort;
    const modalities = entry.input_modalities;
    const images = Array.isArray(modalities)
      ? modalities.includes('image')
      : /^gpt-(?:5|6)(?:[.-]|$)/.test(id);
    result.push({
      id,
      name: readString(entry.display_name, 70) || id,
      efforts,
      defaultEffort: effort(def) && efforts.includes(def) ? def : undefined,
      images,
    });
  }
  if (!result.length) fail('catalog', '这个账号目前没有可供开源应用使用的模型。');
  return result;
}

export function selectModel(catalog: ModelInfo[], saved?: Partial<Selection>): Selection {
  const model =
    catalog.find((m) => m.id === saved?.model) ??
    catalog.find((m) => m.id === 'gpt-6-luna') ??
    catalog[0];
  if (!model) fail('catalog', '请先连接 ChatGPT 账号。');
  const selected = saved?.model === model.id ? saved.effort : undefined;
  return {
    model: model.id,
    effort:
      selected === 'auto' || (selected && model.efforts.includes(selected))
        ? selected
        : (model.efforts[0] ?? 'auto'),
  };
}

export function requireModel(catalog: ModelInfo[], selection: Selection, image: boolean) {
  const model = catalog.find((m) => m.id === selection.model);
  if (!model || (selection.effort !== 'auto' && !model.efforts.includes(selection.effort)))
    fail('model_changed', '账号可用的模型或思考等级变了，请重新选择。');
  if (image && !model.images) fail('no_image', '当前模型不接受图片。请切换模型，或改用网页文字。');
  return model;
}
