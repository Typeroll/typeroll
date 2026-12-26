// Pi's model registry for one Organization: every provider the assistant can
// run on, authenticated with nothing but the Organization's own key.

import { createModels } from '@earendil-works/pi-ai/models';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { AI_NOT_ENABLED_MESSAGE } from './organization-ai';

/** The providers whose models the assistant may run on, each at another address when the server names one (tests, a proxy). */
const PROVIDERS = [
  { id: 'anthropic', create: anthropicProvider, baseUrl: () => process.env.ANTHROPIC_BASE_URL },
  { id: 'openai', create: openaiProvider, baseUrl: () => process.env.OPENAI_BASE_URL },
] as const;

export function organizationModels(key: (provider: string) => Promise<string | null>) {
  const models = createModels();
  for (const provider of PROVIDERS) {
    const base = provider.create();
    const baseUrl = provider.baseUrl()?.trim().replace(/\/+$/, '') || null;
    models.setProvider({
      ...base,
      // Without a list of every model type, the provider's chat models are read through getModels.
      ...(baseUrl ? { getModels: () => base.getModels().map(model => ({ ...model, baseUrl })), getAllModels: undefined } : {}),
      // Only the Organization's own key: never a sign-in or a key of the server's environment.
      auth: { apiKey: { ...base.auth.apiKey!, resolve: async () => {
        const apiKey = await key(provider.id);
        // The key was removed, or this site lost its access, after the message was sent.
        if (!apiKey) throw new Error(AI_NOT_ENABLED_MESSAGE);
        return { auth: { apiKey }, source: 'organization' };
      } } },
    } as never);
  }
  return models;
}
