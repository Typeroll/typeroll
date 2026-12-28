// Workflow-friendly helpers around the Anthropic SDK.
//
// These wrap a single non-streaming request and return either text or
// parsed JSON, on the model family the Organization chose for its assistant
// (models.ts); a family of another provider is asked through Pi.
// The key is the Site owner organization's own key (organization-ai.ts);
// there is no platform key. Without access for the Site they throw
// AiNotEnabledError, which fails the workflow step with a message that points
// to Organization settings.
//
// The model thinks by default and its thinking counts toward `max_tokens`, so
// the default leaves room for both. No sampling parameters and no `thinking`
// parameter are sent. A refusal arrives as a normal response with
// `stop_reason: 'refusal'`; it and an answer cut off before any text are
// failures, not empty results.
//
// Every answered request is added to the Organization's usage ledger
// (usage-ledger.ts) for the Site, whatever becomes of the answer.

import type Anthropic from '@anthropic-ai/sdk';
import { PRIMARY_PROVIDER, assistantFamily, familyModel, modelProvider } from './models';
import { AiNotEnabledError, getAnthropicForSite, readAiSettings, resolveProviderKey, settingsHaveProvider, type AiScope } from './organization-ai';
import { organizationModels } from './provider-models';
import { recordAiUsage, type AiUsagePurpose } from './usage-ledger';

// Also the floor: a caller's own limit was set when thinking did not count,
// so a smaller one would now cut the answer off.
const DEFAULT_MAX_TOKENS = 16000;

async function client(scope: AiScope): Promise<Anthropic> {
  const c = await getAnthropicForSite({ orgId: scope.orgId, siteId: scope.siteId });
  if (!c) throw new AiNotEnabledError();
  return c;
}

export interface GenerateOptions {
  maxTokens?: number;
  /** What the request is for in the usage ledger; an AI workflow unless named. */
  purpose?: AiUsagePurpose;
}

export async function generateText(
  scope: AiScope,
  system: string,
  user: string,
  opts: GenerateOptions = {}
): Promise<string> {
  const purpose = opts.purpose ?? 'workflow';
  const settings = await readAiSettings(scope.orgId);
  const model = familyModel(assistantFamily(settings, provider => settingsHaveProvider(settings, provider))).id;
  const maxTokens = Math.max(opts.maxTokens ?? 0, DEFAULT_MAX_TOKENS);
  if (modelProvider(model) !== PRIMARY_PROVIDER) return generateElsewhere(scope, model, system, user, maxTokens, purpose);
  const c = await client(scope);
  const res = await c.messages.create({
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
  });
  // The pinned SDK's types predate the cache counts.
  const used = (res.usage ?? {}) as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
  await recordAiUsage({
    orgId: scope.orgId, siteId: scope.siteId, provider: PRIMARY_PROVIDER, model, purpose,
    input_tokens: used.input_tokens ?? 0, output_tokens: used.output_tokens ?? 0,
    cache_read_tokens: used.cache_read_input_tokens ?? 0, cache_write_tokens: used.cache_creation_input_tokens ?? 0,
  });
  // The pinned SDK's types predate these stop reasons.
  const stopReason = res.stop_reason as string | null;
  if (stopReason === 'refusal') throw new Error('The model declined this request.');
  const text = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!text && stopReason === 'max_tokens') {
    throw new Error('The model ran out of room before it wrote an answer. Try again with a smaller request.');
  }
  return text;
}

/** The same request on a model of another provider. */
async function generateElsewhere(scope: AiScope, modelId: string, system: string, user: string, maxTokens: number, purpose: AiUsagePurpose): Promise<string> {
  const provider = modelProvider(modelId);
  if (!await resolveProviderKey(scope, provider)) throw new AiNotEnabledError();
  const models = organizationModels(asked => resolveProviderKey(scope, asked));
  const model = models.getModel(provider, modelId);
  if (!model) throw new Error(`Unknown model ${modelId}.`);
  const answer = await models.completeSimple(model, {
    systemPrompt: system,
    messages: [{ role: 'user', content: [{ type: 'text', text: user }], timestamp: Date.now() }],
  }, { maxTokens } as never);
  if (answer.usage) {
    await recordAiUsage({
      orgId: scope.orgId, siteId: scope.siteId, provider, model: modelId, purpose,
      input_tokens: answer.usage.input ?? 0, output_tokens: answer.usage.output ?? 0,
      cache_read_tokens: answer.usage.cacheRead ?? 0, cache_write_tokens: answer.usage.cacheWrite ?? 0,
    });
  }
  if (answer.stopReason === 'error') throw new Error(answer.errorMessage || 'The model could not answer.');
  const text = answer.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').trim();
  if (!text && answer.stopReason === 'length') {
    throw new Error('The model ran out of room before it wrote an answer. Try again with a smaller request.');
  }
  if (!text) throw new Error('The model declined this request.');
  return text;
}

export async function generateJson<T>(
  scope: AiScope,
  system: string,
  user: string,
  opts: GenerateOptions = {}
): Promise<T> {
  const text = await generateText(
    scope,
    `${system}\n\nRespond with valid JSON only. Do not wrap in markdown code fences. Do not include any text before or after the JSON.`,
    user,
    opts
  );
  return parseJsonLoose<T>(text);
}

function parseJsonLoose<T>(s: string): T {
  // Tolerate ```json fences and stray prose before/after.
  let body = s.trim();
  const fenced = body.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  if (fenced) body = fenced[1];
  const firstBrace = body.indexOf('{');
  const firstBracket = body.indexOf('[');
  const start = [firstBrace, firstBracket].filter((n) => n >= 0).sort((a, b) => a - b)[0] ?? 0;
  body = body.slice(start);
  // Trim trailing prose by walking back from the end to the matching closer.
  const last = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'));
  if (last >= 0) body = body.slice(0, last + 1);
  return JSON.parse(body) as T;
}
