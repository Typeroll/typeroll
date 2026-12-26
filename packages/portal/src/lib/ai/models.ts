// The models the portal's own AI features run on, with the Organization's keys.
//
// An Organization chooses a model family, never a version: the newest model
// of the family that this release knows is used. Nothing about the models is
// written here: the families, their names, the model each stands for and its
// price are all read from the pinned model catalog (@earendil-works/pi-ai).
// A new family or a newer model arrives with the release that carries the
// catalog naming it, tested, not on the day a provider announces it. What
// this file holds per provider is only how its model ids name a family and a
// version, and the family used where an Organization has chosen nothing.

import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';

/** US dollars per million tokens. */
export interface ModelPrice { input: number; output: number; cacheRead: number; cacheWrite: number }

interface CatalogModel { id: string; name: string; cost: ModelPrice }

interface ProviderSpec {
  id: string;
  label: string;
  /** Where a person creates a key, named in the settings. */
  keyHint: string;
  catalog(): readonly CatalogModel[];
  /** The family and version a model id names; null for dated snapshots, aliases and models that belong to no family. */
  parse(id: string): { family: string; label: string; version: [number, number] } | null;
}

const titled = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** The first provider is the one whose key switches the AI features on. */
export const MODEL_PROVIDERS: readonly ProviderSpec[] = [
  {
    id: 'anthropic', label: 'Anthropic', keyHint: 'Anthropic Console',
    catalog: () => anthropicProvider().getModels() as readonly CatalogModel[],
    parse: id => {
      const match = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?$/.exec(id);
      return match ? { family: `claude-${match[1]}`, label: `Claude ${titled(match[1]!)}`, version: [Number(match[2]), Number(match[3] ?? 0)] } : null;
    },
  },
  {
    id: 'openai', label: 'OpenAI', keyHint: 'OpenAI Platform',
    catalog: () => openaiProvider().getModels() as readonly CatalogModel[],
    parse: id => {
      const match = /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-([a-z]+)$/.exec(id);
      return match ? { family: `gpt-${match[3]}`, label: `GPT ${titled(match[3]!)}`, version: [Number(match[1]), Number(match[2] ?? 0)] } : null;
    },
  },
];

export const PRIMARY_PROVIDER = MODEL_PROVIDERS[0]!.id;

export type ModelFamily = string;

export interface FamilyModel { id: string; name: string; price: ModelPrice }

export interface FamilyInfo {
  id: ModelFamily;
  label: string;
  provider: string;
  /** The newest model of the family. */
  model: FamilyModel;
  /** Whether the family has a model in its provider's newest generation: only those are offered for a new choice. */
  current: boolean;
}

export const DEFAULT_ASSISTANT_FAMILY: ModelFamily = 'claude-sonnet';
export const DEFAULT_REVIEW_FAMILY: ModelFamily = 'claude-haiku';

let known: { families: Map<ModelFamily, FamilyInfo>; prices: Map<string, ModelPrice>; providers: Map<string, string> } | undefined;

const newer = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

function catalog() {
  if (known) return known;
  const families = new Map<ModelFamily, FamilyInfo>(), prices = new Map<string, ModelPrice>(), providers = new Map<string, string>();
  for (const provider of MODEL_PROVIDERS) {
    const best = new Map<ModelFamily, { version: [number, number]; label: string; model: FamilyModel }>();
    for (const model of provider.catalog()) {
      const { input, output, cacheRead, cacheWrite } = model.cost;
      const price = { input, output, cacheRead, cacheWrite };
      prices.set(model.id, price);
      providers.set(model.id, provider.id);
      const parsed = provider.parse(model.id);
      if (!parsed) continue;
      const held = best.get(parsed.family);
      if (!held || newer(parsed.version, held.version)) best.set(parsed.family, { version: parsed.version, label: parsed.label, model: { id: model.id, name: model.name, price } });
    }
    const generation = Math.max(0, ...[...best.values()].map(entry => entry.version[0]));
    for (const [id, entry] of best) families.set(id, { id, label: entry.label, provider: provider.id, model: entry.model, current: entry.version[0] === generation });
  }
  known = { families, prices, providers };
  return known;
}

/** Every family the catalog knows, the ones of the newest generation and the older ones an Organization may still hold. */
export function modelFamilies(): FamilyInfo[] {
  return [...catalog().families.values()];
}

export function familyInfo(family: unknown): FamilyInfo | null {
  return typeof family === 'string' ? catalog().families.get(family) ?? null : null;
}

export function isModelFamily(value: unknown): value is ModelFamily {
  return familyInfo(value) !== null;
}

export function providerLabel(provider: string): string {
  return MODEL_PROVIDERS.find(spec => spec.id === provider)?.label ?? provider;
}

/** The model a family stands for in this release. */
export function familyModel(family: ModelFamily): FamilyModel {
  const info = familyInfo(family);
  if (!info) throw new Error(`No model of the ${family} family is known.`);
  return info.model;
}

/** The provider and list price of a model id of the catalog. */
export function modelProvider(modelId: string): string {
  return catalog().providers.get(modelId) ?? PRIMARY_PROVIDER;
}

export function modelPrice(modelId: string): ModelPrice | null {
  return catalog().prices.get(modelId) ?? null;
}

type Usable = (provider: string) => boolean;
const chosen = (value: unknown, fallback: ModelFamily, usable?: Usable): ModelFamily => {
  const info = familyInfo(value);
  return info && (!usable || usable(info.provider)) ? info.id : fallback;
};

/** The assistant's family: the chosen one while its provider has a key, otherwise the default. */
export function assistantFamily(settings: { assistant_model_family?: unknown } | null | undefined, usable?: Usable): ModelFamily {
  return chosen(settings?.assistant_model_family, DEFAULT_ASSISTANT_FAMILY, usable);
}

export function reviewFamily(settings: { review_model_family?: unknown } | null | undefined, usable?: Usable): ModelFamily {
  return chosen(settings?.review_model_family, DEFAULT_REVIEW_FAMILY, usable);
}

/** What tokens cost at a model's list price, in US dollars. */
export function tokenCost(price: ModelPrice, tokens: { input: number; output: number; cacheRead?: number; cacheWrite?: number }): number {
  return (tokens.input * price.input + tokens.output * price.output + (tokens.cacheRead ?? 0) * price.cacheRead + (tokens.cacheWrite ?? 0) * price.cacheWrite) / 1_000_000;
}

/** The AI workflows, and the assistant where an Organization has chosen nothing. */
export const ASSISTANT_MODEL = familyModel(DEFAULT_ASSISTANT_FAMILY).id;

/** The second reader of the assistant's changes where an Organization has chosen nothing. */
export const REVIEW_MODEL = familyModel(DEFAULT_REVIEW_FAMILY).id;
