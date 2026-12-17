export const UPLOAD_CHUNK_BYTES: number;
export const UPLOAD_CHUNK_FILES: number;
export const DIRECT_RECEIPT: string;
export interface DirectReceipt { prepared_entries?: Record<string, unknown>; prepared_parts?: PreparedPartRef[]; format: 1; target?: { account: string; project: string }; files: Record<string, { sha256: string; size: number }>; manifest: Record<string, string>; controls: Record<string, string> }
export function describeStaticOutput(root: string): Promise<Omit<DirectReceipt, 'format' | 'manifest'>>;
export function validateDirectReceipt(value: unknown): DirectReceipt;
export interface PreparedPartRef { sha256: string; bytes: number; entries: number }
export const PREPARED_INLINE_BYTES: number;
export const PREPARED_PART_BYTES: number;
export const MAX_PREPARED_PARTS: number;
export const MAX_PREPARED_ENTRIES: number;
export function validatePreparedParts(value: unknown): PreparedPartRef[];
export function preparedEntryParts(entries: Record<string, unknown>, limits?: { partBytes?: number; maxParts?: number }): { refs: PreparedPartRef[]; parts: Buffer[] };
export function joinPreparedEntryParts(refs: PreparedPartRef[], read: (ref: PreparedPartRef, index: number) => Promise<Uint8Array>): Promise<Record<string, unknown>>;
export interface PreparedOmission { code: 'prepared_metadata_inline_limit'; entries: number; bytes: number }
export function preparedMetadataFields(input?: { preparedEntries?: unknown; preparedParts?: unknown }): { fields: { prepared_entries?: Record<string, unknown>; prepared_parts?: PreparedPartRef[] }; omitted: PreparedOmission | null };
export function mediaAvailabilityReceipt(previous: unknown, references: unknown, preparedEntries?: Record<string, unknown>): DirectReceipt | null;

export function availablePagesAssets(receipt: DirectReceipt, grant: { jwt: string; target: { account: string; project: string } }, fetchImpl?: typeof fetch): Promise<DirectReceipt['files']>;
export function reusedMediaReceipt(preparedFiles: unknown[], previous: DirectReceipt): DirectReceipt;
export function mergeDirectReceipt(description: Omit<DirectReceipt, 'format' | 'manifest'>, manifest: DirectReceipt['manifest'], reused: DirectReceipt, target: NonNullable<DirectReceipt['target']>): DirectReceipt;
export function retainPagesAssets(receipt: DirectReceipt, grant: { jwt: string }, fetchImpl?: typeof fetch): Promise<boolean>;
export function planUploadChunks(files: DirectReceipt['files'], limits?: { maxBytes?: number; maxFiles?: number }): string[][];
export function withUploadChunk<T>(root: string, directory: string, names: string[], upload: (directory: string) => Promise<T>): Promise<T>;
export const UPLOAD_ARTIFACT_FORMAT: 1;
export const UPLOAD_PART_BYTES: number;
export const MAX_UPLOAD_PARTS: number;
export const MAX_UPLOAD_INDEX_BYTES: number;
export const MAX_UPLOAD_MANIFEST_BYTES: number;
export interface UploadArtifactIndex {
  format: 1; identity: import('./contract.mjs').BuildIdentity; tree_sha256: string; validation: import('./contract.mjs').SeoReport;
  files: DirectReceipt['files']; controls: DirectReceipt['controls']; reused: { files: DirectReceipt['files']; manifest: DirectReceipt['manifest'] };
  marker: string; parts: Array<{ names: string[]; sha256: string; bytes: number }>; prepared_entries?: Record<string, unknown>; prepared_parts?: PreparedPartRef[];
  prepared_omitted?: PreparedOmission; render_report?: unknown;
}
export function validateUploadArtifactIndex(value: unknown, identity: import('./contract.mjs').BuildIdentity, expected?: { source_sha256?: string; configuration_sha256?: string; tree_sha256?: string }): UploadArtifactIndex;
export function uploadArtifactIndex(input: { identity: import('./contract.mjs').BuildIdentity; description: Omit<DirectReceipt, 'format' | 'manifest'>; reused: Pick<DirectReceipt, 'files' | 'manifest'>;
  preparedEntries?: unknown; preparedParts?: PreparedPartRef[]; validation: unknown; marker: Uint8Array; parts: UploadArtifactIndex['parts']; renderReport?: unknown }): UploadArtifactIndex;
type UploadRequest = (action: string, body: Record<string, unknown>) => Promise<any>;
export function retainUploadArtifact(input: { dist: string; identity: import('./contract.mjs').BuildIdentity; description: Omit<DirectReceipt, 'format' | 'manifest'>; reused: Pick<DirectReceipt, 'files' | 'manifest'>;
  preparedEntries?: unknown; preparedParts?: PreparedPartRef[]; validation: unknown; marker: Uint8Array; renderReport?: unknown; request: UploadRequest; put: (url: string, bytes: Buffer) => Promise<void>; log?: (line: string) => void; partBytes?: number }): Promise<{ chunks: string[][]; retained: boolean }>;
export function recordUploadedPart(input: { index: number; manifest: Record<string, string>; request: UploadRequest; put: (url: string, bytes: Buffer) => Promise<void>; log?: (line: string) => void }): Promise<boolean>;
export function uploadRetainedArtifact(input: {
  retry: { index_sha256: string; tree_sha256: string; parts: string[]; uploaded?: Record<string, string> };
  identity: import('./contract.mjs').BuildIdentity; get: (object: 'index' | 'part' | 'manifest', index: number | null, limit: number) => Promise<Buffer>; grant: () => Promise<{ jwt: string; target: { account: string; project: string } }>;
  uploadPart: (directory: string, jwt: string) => Promise<Record<string, string>>; request: UploadRequest; put: (url: string, bytes: Buffer) => Promise<void>; temp: string; fetchImpl?: typeof fetch; log?: (line: string) => void;
}): Promise<{ index: UploadArtifactIndex; manifest: Record<string, string>; target: { account: string; project: string } | null; skipped: number; uploaded: number; marker: Buffer }>;
