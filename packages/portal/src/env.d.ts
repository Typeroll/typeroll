/// <reference types="astro/client" />

// A .wasm import is a compiled module: the Cloudflare Vite plugin ships the
// file with the Worker, and vitest.config.ts compiles it from disk.
declare module '*.wasm' {
  const module: WebAssembly.Module;
  export default module;
}

declare namespace App {
  interface Locals {
    /** Active site version. Set by middleware from the `typeroll_version` cookie. */
    versionId: string;
    /** The signed-in person's interface language on application pages (lib/interface-language.ts). */
    interfaceLanguage?: import('@typeroll/shared').InterfaceLanguage;
    /** Set by the middleware only to render pages/access-unavailable.astro (lib/access-provider/errors.ts). */
    accessUnavailable?: { status: number; message: string; retry: string };
  }
}

interface ImportMetaEnv {
  // Server-side
  /** Optional Anthropic-compatible endpoint. AI keys are per organization, not server variables. */
  readonly ANTHROPIC_BASE_URL?: string;
  readonly R2_ACCOUNT_ID: string;
  readonly R2_ACCESS_KEY_ID: string;
  readonly R2_SECRET_ACCESS_KEY: string;
  readonly R2_BUCKET: string;
  readonly R2_PUBLIC_BASE_URL: string;
  readonly POSTMARK_API_KEY?: string;
  readonly TYPEROLL_FIXTURES_DIR?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
