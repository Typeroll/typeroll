export const BUILD_PROTOCOL: 1;
export const BUILD_RUNTIME: string;
export const LEGACY_BUILD_RUNTIME: string;
export const MAX_SOURCE_BYTES: number;
export const MAX_SOURCE_FILES: number;
export const MAX_LARGE_SOURCE_BYTES: number;
export const MAX_LARGE_SOURCE_FILES: number;
export function legacySource(bytes: number, fileCount: number): boolean;
export const MAX_ARTIFACT_BYTES: number;
export const MAX_RENDER_CACHE_BYTES: number;
export const CLAIM_WAIT_MS: number;
export const CLAIM_WAIT_INTERVAL_MS: number;
export interface RenderReport { format: 1; mode: 'full' | 'partial'; rendered: number; reused: number; total: number; removed: number; reason: string; cache?: NonNullable<import('@typeroll/shared').DeployJob['render_report']>['cache'] }
export function renderReport(value: unknown): RenderReport | undefined;
export type BuildReport = NonNullable<import('@typeroll/shared').DeployJob['build_report']>;
export function buildReport(value: unknown): BuildReport | undefined;
export interface BuildIdentity { protocol: 1; org_id: string; site_id: string; version_id: string; job_id: string; publication_id: string; source_sha256: string; commit: string; branch: string; node_version: string }
export function sha256(bytes: string | Uint8Array): string;
export function assertFilePath(name: string, options?: { artifact?: boolean }): void;
export function assertBuildIdentity(value: unknown): BuildIdentity;
export function encodeSource(files: Record<string, string>, limits?: { maxBytes?: number; maxFiles?: number }): Buffer;
export function decodeSource(bytes: Buffer, expectedHash: string, options?: { maxBytes?: number }): Record<string, string>;
export const SOURCE_PARTS_FORMAT: string;
export const MAX_SOURCE_PART_BYTES: number;
export const MAX_SOURCE_PARTS: number;
export const MAX_SOURCE_INDEX_BYTES: number;
export interface SourcePart { sha256: string; bytes: number; files: string[] }
export interface SourceIndex { format: string; protocol: 1; files: number; bytes: number; parts: SourcePart[] }
export function encodeSourcePart(entries: Array<[string, string]>): Buffer;
export function decodeSourcePart(bytes: Buffer, part: SourcePart): Array<[string, string]>;
export function encodeSourceIndex(parts: SourcePart[]): Buffer;
export function decodeSourceIndex(bytes: Buffer, expectedHash: string): SourceIndex;
export function encodeArtifact(identity: BuildIdentity, files: Record<string, Uint8Array>): Buffer;
export function decodeArtifact(bytes: Buffer, identity: BuildIdentity, expectedHash: string, options?: { marker?: boolean }): Record<string, Buffer>;

export const SEO_VALIDATOR_VERSION: number;
export const MAX_SEO_REPORT_CHARACTERS: number;
export const MAX_SEO_REPORT_BYTES: number;
export const MAX_RUNNER_RESULT_BYTES: number;
export interface SeoIssue { code: string; url: string; source: { file: string; line: number; element?: string; block_id?: string; page_id?: string; field?: string }; message: string; remediation: string }
export interface SeoReport { version: number; publication_id: string; source_sha256: string; configuration_sha256: string; artifact_tree_sha256: string; checked_pages: number; passed: boolean; error_count: number; warning_count: number; errors: SeoIssue[]; warnings: SeoIssue[]; artifact_sha256?: string }
export function seoReport(value: unknown, publicationId: string): SeoReport;
export function outputDigest(files: Record<string, { sha256: string; size: number }>): string;
