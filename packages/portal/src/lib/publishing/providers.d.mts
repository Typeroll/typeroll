export type ProviderClient = (route: string, options?: { method?: string; body?: unknown; missing?: boolean; envelope?: boolean }) => Promise<any>;
export function createProviderClient(provider: 'GitHub' | 'Cloudflare', token: string, fetchImpl?: typeof fetch): ProviderClient;
export function githubInstallationClient(config: { appId: string; installationId: string; privateKey: string; owner: string; accountId?: string; accountType?: 'Organization' | 'User' }, fetchImpl?: typeof fetch): Promise<ProviderClient>;
export function githubAppClient(config: { appId: string; privateKey: string }, fetchImpl?: typeof fetch): ProviderClient;
export function assertInstallation(installation: any, config: { appId: string; installationId: string; owner: string; accountId?: string; accountType?: 'Organization' | 'User' }): void;
export type ProviderErrorType = { resource?: string; code?: string; field?: string };
export class ProviderError extends Error { constructor(provider: string, status: number, codes?: number[], details?: { retryAfter?: number | null; ssoUrl?: string | null; rateLimited?: boolean; reason?: string | null; operation?: string | null; errorTypes?: ProviderErrorType[] }); provider: string; status: number; codes: number[]; retryAfter: number | null; ssoUrl: string | null; rateLimited: boolean; reason: string | null; operation: string | null; errorTypes: ProviderErrorType[]; }
export function providerOperation(method: string, route: string): string;
export function githubErrorTypes(body: unknown): ProviderErrorType[];
export function githubSsoUrl(value: unknown): string | null;
export function digest(value: string | Uint8Array): string;
/** `maxFiles` defaults to MAX_LARGE_SOURCE_FILES and cannot exceed it; `concurrency` (at most 6) and `writeIntervalMs` (spacing of writes in a push large enough to reach GitHub's per-minute limit) are for tests and tuning. */
export function publishTree(client: ProviderClient, options: { owner: string; repo: string; branch?: string; files: Record<string, string>; message: string; retryDelays?: number[]; maxFiles?: number; concurrency?: number; writeIntervalMs?: number }): Promise<{ commit: string; changed: boolean; branch: string }>;
export const MAX_GITHUB_FILE_BYTES: number;
export class PublicationFileTooLargeError extends Error { constructor(file: string, bytes: number); code: 'build_source_file_too_large'; status: 409; file: string; bytes: number; limit_bytes: number; details: { file: string; bytes: number; limit_bytes: number }; }
export function pagesProjectBody(options: { owner: string; repo: string; repository: any; project: string }): any;
export const PAGES_BUILD_COMMAND: string;
export const LEGACY_PAGES_BUILD_COMMAND: string;
export function isPagesBuildCommand(command: unknown): boolean;
export function matchingDeployment(deployments: any[], target: { project: string; commit: string; branch: string; ignoreSkipped?: boolean }): any;
export function assertSuccessfulStaticDeployment(deployment: any, project?: any): void;

export function findPublicationDeployment(provider: ProviderClient, projectRoot: string, target: { project: string; commit: string; branch: string; ignoreSkipped?: boolean }): Promise<any>;
export function setPagesBuildMediaAccess(provider: ProviderClient, projectRoot: string, environment: string, access: unknown): Promise<any>;
export function setPagesNodeVersion(provider: ProviderClient, projectRoot: string): Promise<any>;
export function clearPagesBuildMediaAccess(provider: ProviderClient, projectRoot: string, environment: string): Promise<any>;
export function setPagesBuildCommand(provider: ProviderClient, projectRoot: string): Promise<any>;

export function ensureGithubMainBranch(client: ProviderClient, options: { owner: string; repo: string; repository: any }): Promise<any>;

export class ProviderTransportError extends Error { constructor(provider: string); provider: string; code: 'provider_transport_unavailable'; }

export function githubFailureHint(error: ProviderError): string;

export const PROVIDER_USER_AGENT: string;
