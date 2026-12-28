// The chat's own words in the person's interface language, for the browser.
//
// The chat is a client component: a page hands it the `chat.` messages of the
// person's language as `labels` (chatLabels() in ./index), and it reads them
// here. Only the English catalog is bundled, as what a missing message or a
// chat without labels reads. No server imports.
import { translate, type Catalog, type InterfaceLanguage } from '@typeroll/shared';
import en from './catalogs/en/chat.json' with { type: 'json' };

type ChatKey = Extract<keyof typeof en, `chat.${string}`>;
/** A chat message, or the base of one that has plural forms (`chat.steps` for `chat.steps.one`). */
export type ChatMessageKey = ChatKey | (ChatKey extends infer Key ? Key extends `${infer Base}.${'one' | 'other'}` ? Base : never : never);

/** The chat's messages in one language, as a page passes them to the component. */
export interface ChatLabels {
  language: InterfaceLanguage;
  messages: Catalog;
}

export type ChatTranslator = (key: ChatMessageKey, values?: Readonly<Record<string, string | number>>) => string;

const ENGLISH: Catalog = en;

/** The chat's translator: the given language, and English for what it lacks or when no labels are given. */
export function chatTranslator(labels?: ChatLabels | null): ChatTranslator {
  const language = labels?.language ?? 'en';
  const catalogs = language === 'en' ? { en: ENGLISH } : { en: ENGLISH, [language]: labels!.messages };
  return (key, values) => translate(catalogs, language, key, values);
}

/** `update_block` → "Update block": the name of a tool the catalog has no words for. */
export function readableToolName(name: string): string {
  const words = name.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}

/**
 * What a person reads for a tool: the catalog's words for it, else the
 * server's own English text (`fallback`), else the tool's name as a sentence.
 * Tools of apps and tools added later have no words of their own.
 */
export function toolLabel(t: ChatTranslator, name: string, fallback?: string): string {
  const key = `chat.tool.${name}`;
  if (key in ENGLISH) return t(key as ChatMessageKey);
  return fallback || readableToolName(name) || t('chat.step.unnamed');
}

/** Kinds of changed item that have an editor in the portal, with the words of its link. */
const EDIT_KEYS: Readonly<Record<string, ChatMessageKey>> = {
  page: 'chat.edit.page', partial: 'chat.edit.partial', page_template: 'chat.edit.page_template', block_type: 'chat.edit.block_type',
  menu: 'chat.edit.menu', site_fields: 'chat.edit.site_fields', snippet: 'chat.edit.snippet',
};

/** The words of an action's editor link: by the kind of item it changed, else the server's own, else "Edit". */
export function editLinkLabel(t: ChatTranslator, itemType: string | undefined, fallback?: string): string {
  const key = itemType ? EDIT_KEYS[itemType] : undefined;
  return key ? t(key) : fallback || t('chat.edit.generic');
}
