export function stableJson(value: unknown): string;
export function compactStableJson(value: unknown): string;
export function compactStableJsonParts(value: unknown): Generator<string, void, undefined>;
export const MEDIA_PAGE_ENTRIES: number;
export function publicationContentEntries(publication: Record<string, any>, options?: { splitMedia?: boolean; deferMetadata?: boolean }): Generator<[string, string], Record<string, any> | void, undefined>;
export function publicationContentFiles(publication: Record<string, any>, options?: { splitMedia?: boolean }): Record<string, string>;
export function restorePublicationMedia(metadata: Record<string, any>, readFile: (name: string) => Promise<string>, manifest: { files: Record<string, string> }): Promise<Record<string, any>>;
export function readPublicationContent(metadata: Record<string, any>, readFile: (name: string) => Promise<string>, manifest: { files: Record<string, string> }): Promise<Record<string, any>>;
export function sortedJson(value: unknown): string;
