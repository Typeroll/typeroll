// Tools only the built-in assistant has, beside the catalog it shares with MCP.
//
// They exist because the assistant talks to a person through a page: it can
// put pictures of the Media library in its answer (`show_media`), and it can
// make a picture with the Organization's own OpenAI key and show it as a
// proposal before anything uses it (`generate_image`). An agent over MCP
// needs neither: it shows pictures in its own client and makes them where it
// runs.

import { createHash } from 'node:crypto';
import type { TyperollClient } from '@typeroll/mcp-server/client';
import type { EngineTool, EngineToolResult } from './engine';
import type { ChatMediaItem } from './types';

export const SHOW_MEDIA = 'show_media';
export const GENERATE_IMAGE = 'generate_image';
export const VIEW_MEDIA = 'view_media';
/** Pictures one call looks at, and one message. */
export const MAX_VIEWED_PER_CALL = 4;
export const MAX_VIEWED_PER_MESSAGE = 12;
/** Pictures one answer shows. */
export const MAX_SHOWN_MEDIA = 24;
/** Pictures one message may have made. */
export const MAX_GENERATED_IMAGES = 4;

const SHAPES = { landscape: '1536x1024', portrait: '1024x1536', square: '1024x1024' } as const;
const QUALITIES = { draft: 'low', standard: 'medium', high: 'high' } as const;

export const ASSISTANT_TOOLS: readonly EngineTool[] = [
  {
    name: VIEW_MEDIA,
    description: `Look at pictures of the Media library yourself: you are shown each picture, reduced in size when the file is large. Use it when the words stored with a picture (filename, alt text) do not tell you what it shows and you need to know: to write alt text, to say whether a picture fits, or to choose between pictures. Do not look at pictures whose alt text already answers the question. At most ${MAX_VIEWED_PER_CALL} per call and ${MAX_VIEWED_PER_MESSAGE} per message. The user sees nothing of this: use show_media to show them pictures.`,
    parameters: {
      type: 'object', additionalProperties: false, required: ['media_ids'],
      properties: { media_ids: { type: 'array', minItems: 1, maxItems: MAX_VIEWED_PER_CALL, items: { type: 'string' }, description: 'Ids of media items, as list_media returns them.' } },
    },
  },
  {
    name: SHOW_MEDIA,
    description: 'Show files of the Media library to the user in your answer, as thumbnails they can open at full size. Use it whenever the user asks what pictures there are or is to choose between pictures: find them with list_media (q searches filename, title, alt text and caption), then show the ones that fit. The user sees the pictures themselves, so do not list their addresses in your text. Returns what was shown.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['media_ids'],
      properties: { media_ids: { type: 'array', minItems: 1, maxItems: MAX_SHOWN_MEDIA, items: { type: 'string' }, description: 'Ids of media items, as list_media returns them, in the order to show them.' } },
    },
  },
  {
    name: GENERATE_IMAGE,
    description: `Make a picture from a description and show it to the user as a proposal. It is stored in the Media library and used nowhere: place it only after the user says yes, and when they say no, remove it with delete_media or make another. Write the prompt in English with subject, setting, light and style, and follow the site's own rules for pictures when it has them. Takes up to a minute. At most ${MAX_GENERATED_IMAGES} pictures per message. Returns media_id and cdn_url.`,
    parameters: {
      type: 'object', additionalProperties: false, required: ['prompt', 'alt_text'],
      properties: {
        prompt: { type: 'string', minLength: 10, maxLength: 4000 },
        alt_text: { type: 'string', minLength: 3, maxLength: 300, description: 'What the picture shows, in the site\'s language.' },
        filename: { type: 'string', maxLength: 80, description: 'A short name without extension, e.g. "arena-evening".' },
        shape: { type: 'string', enum: Object.keys(SHAPES), description: 'landscape (default), portrait or square.' },
        quality: { type: 'string', enum: Object.keys(QUALITIES), description: 'draft is fast and cheap, standard is the default, high for a picture that will be shown large.' },
      },
    },
  },
];

interface MediaRecord { id?: string; cdn_url?: string; filename?: string; alt_text?: string; mime_type?: string; width?: number; height?: number; prepared_width?: number }

function shown(media: MediaRecord, id: string, proposed = false): ChatMediaItem | null {
  if (!media.cdn_url) return null;
  return {
    id, url: media.cdn_url,
    ...(media.filename ? { filename: media.filename } : {}),
    ...(media.alt_text ? { alt_text: media.alt_text } : {}),
    ...(media.mime_type ? { mime_type: media.mime_type } : {}),
    ...(media.width && media.height ? { width: media.width, height: media.height } : {}),
    ...(proposed ? { proposed: true } : {}),
  };
}

const fail = (text: string): EngineToolResult => ({ text, isError: true, wrote: false });

export async function showMedia(client: TyperollClient, siteId: string, args: Record<string, unknown>): Promise<EngineToolResult> {
  const ids = Array.isArray(args.media_ids) ? [...new Set(args.media_ids.filter((id): id is string => typeof id === 'string' && Boolean(id)))].slice(0, MAX_SHOWN_MEDIA) : [];
  if (!ids.length) return fail('media_ids must name at least one media item.');
  const items: ChatMediaItem[] = [], missing: string[] = [];
  await Promise.all(ids.map(async id => {
    try {
      const answer = await client.get<{ media?: MediaRecord } & MediaRecord>(siteId, `media/${encodeURIComponent(id)}`);
      const item = shown(answer.media ?? answer, id);
      if (item) items.push(item); else missing.push(id);
    } catch { missing.push(id); }
  }));
  items.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  if (!items.length) return fail(`None of these media items could be read: ${missing.join(', ')}. Use ids from list_media.`);
  return {
    text: JSON.stringify({ shown: items.map(item => ({ media_id: item.id, filename: item.filename ?? null, alt_text: item.alt_text ?? null })), ...(missing.length ? { not_found: missing } : {}), note: 'The user sees these as thumbnails in your answer.' }),
    isError: false, wrote: false, media: items,
  };
}

export interface ImageUsage { model: string; input_tokens: number; output_tokens: number }
export interface ImageGeneration {
  /** The Organization's OpenAI key for this site, or null. */
  key(): Promise<string | null>;
  used?(usage: ImageUsage): void;
  fetch?: typeof fetch;
}

const IMAGE_API = () => (process.env.OPENAI_BASE_URL?.trim().replace(/\/+$/, '') || 'https://api.openai.com/v1');
/** The family OpenAI describes as the one for everyday generation; any other is used when it is not offered. */
const EVERYDAY_FAMILY = 'flare';

/**
 * The image model to ask: the newest generation the key is offered, read from
 * the provider's own list, so a new one is used without a release of Typeroll.
 */
export async function newestImageModel(apiKey: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (process.env.OPENAI_IMAGE_MODEL?.trim()) return process.env.OPENAI_IMAGE_MODEL.trim();
  const response = await fetchImpl(`${IMAGE_API()}/models`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) return null;
  const listed = ((await response.json().catch(() => null)) as { data?: Array<{ id?: unknown }> } | null)?.data ?? [];
  const models = listed.flatMap(item => {
    // Undated names only: a dated one is a snapshot of the same model.
    const match = typeof item.id === 'string' ? item.id.match(/^gpt-image-(\d+)(?:\.(\d+))?(?:-([a-z]+))?$/) : null;
    return match ? [{ id: item.id as string, major: Number(match[1]), minor: Number(match[2] ?? 0), family: match[3] ?? '' }] : [];
  });
  models.sort((a, b) => b.major - a.major || b.minor - a.minor || Number(b.family === EVERYDAY_FAMILY) - Number(a.family === EVERYDAY_FAMILY) || a.id.localeCompare(b.id));
  return models[0]?.id ?? null;
}

const slug = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

export async function generateImage(client: TyperollClient, siteId: string, args: Record<string, unknown>, generation: ImageGeneration): Promise<EngineToolResult> {
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
  const alt = typeof args.alt_text === 'string' ? args.alt_text.trim() : '';
  if (prompt.length < 10 || !alt) return fail('prompt and alt_text are required.');
  const fetchImpl = generation.fetch ?? fetch;
  const apiKey = await generation.key();
  if (!apiKey) return fail('Making pictures needs the Organization\'s own OpenAI API key (Organization settings → AI assistant). Tell the user; an owner or admin adds it there.');
  const model = await newestImageModel(apiKey, fetchImpl).catch(() => null);
  if (!model) return fail('OpenAI offered this key no image model. Tell the user that the picture could not be made.');
  const size = SHAPES[(typeof args.shape === 'string' && args.shape in SHAPES ? args.shape : 'landscape') as keyof typeof SHAPES];
  const quality = QUALITIES[(typeof args.quality === 'string' && args.quality in QUALITIES ? args.quality : 'standard') as keyof typeof QUALITIES];

  let answer: { data?: Array<{ b64_json?: string }>; usage?: { input_tokens?: number; output_tokens?: number }; error?: { message?: string } } | null;
  let status: number;
  try {
    const response = await fetchImpl(`${IMAGE_API()}/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, size, quality, n: 1, output_format: 'jpeg', output_compression: 90 }),
      signal: AbortSignal.timeout(170_000),
    });
    status = response.status;
    answer = await response.json().catch(() => null);
  } catch (error) {
    return fail(`The picture could not be made: ${error instanceof Error && error.name === 'TimeoutError' ? 'OpenAI did not answer in time' : 'OpenAI could not be reached'}. Nothing was stored.`);
  }
  const encoded = answer?.data?.[0]?.b64_json;
  if (status !== 200 || !encoded) return fail(`OpenAI did not make the picture (${status}): ${(answer?.error?.message ?? 'no picture in the answer').slice(0, 300)} Nothing was stored.`);
  generation.used?.({ model, input_tokens: answer?.usage?.input_tokens ?? 0, output_tokens: answer?.usage?.output_tokens ?? 0 });

  const bytes = Uint8Array.from(Buffer.from(encoded, 'base64'));
  const filename = `${slug(typeof args.filename === 'string' ? args.filename : '') || slug(alt) || 'picture'}.jpg`;
  const mint = await client.post<{ upload_url: string; cdn_url: string; media_id: string; filename?: string }>(siteId, 'media/upload-url', { filename, content_type: 'image/jpeg', size: bytes.byteLength, alt_text: alt });
  const put = await fetchImpl(mint.upload_url, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: bytes });
  if (!put.ok) {
    await client.del(siteId, `media/${encodeURIComponent(mint.media_id)}`).catch(() => {});
    return fail(`The picture was made and could not be stored (${put.status}). Nothing was stored.`);
  }
  try {
    await client.post(siteId, `media/${encodeURIComponent(mint.media_id)}/finalize`, { expected_sha256: createHash('sha256').update(bytes).digest('hex') });
  } catch (error) {
    await client.del(siteId, `media/${encodeURIComponent(mint.media_id)}`).catch(() => {});
    return fail(`The picture was made and the Media library refused it: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown reason'}`);
  }
  const [width, height] = size.split('x').map(Number);
  const item: ChatMediaItem = { id: mint.media_id, url: mint.cdn_url, filename: mint.filename ?? filename, alt_text: alt, mime_type: 'image/jpeg', width, height, proposed: true };
  return {
    text: JSON.stringify({ media_id: mint.media_id, cdn_url: mint.cdn_url, filename: item.filename, model, size, note: 'Shown to the user as a proposal in your answer. It is in the Media library and used nowhere. Ask whether to use it; place it only after a yes. After a no, delete_media it or make another.' }),
    // In the library and used nowhere: nothing for the second check to read.
    isError: false, wrote: false, media: [item],
  };
}
