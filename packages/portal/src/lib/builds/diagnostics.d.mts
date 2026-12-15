export interface BuildDiagnostic { cause: string | null; lines: string[] }
export const DIAGNOSTIC_LINES: number;
export const DIAGNOSTIC_LINE_LENGTH: number;
export const DIAGNOSTIC_CAUSE_LENGTH: number;
export function redactDiagnosticLine(line: string, secrets?: Iterable<string>): string;
export function secretValues(value: unknown, found?: Set<string>): Set<string>;
export function diagnosticCause(lines: string[]): string | null;
export function buildDiagnostic(output: string | undefined, secrets?: Iterable<string>): BuildDiagnostic;
export function normalizeDiagnostic(value: unknown): BuildDiagnostic | undefined;
export function mediaFailureCode(stage: string, code: string, diagnostic?: BuildDiagnostic | null): string;
export function transientFailureCode(stage: string, code: string, diagnostic?: BuildDiagnostic | null): string;
export function rendererFailureCode(stage: string, code: string, diagnostic?: BuildDiagnostic | null): string;
export function unsafeFileError(code: string, relative: string, rule: string): Error & { detail: string };
export function fileRule(stat: { isSymbolicLink(): boolean; isFile(): boolean; isDirectory(): boolean; isFIFO?(): boolean; isSocket?(): boolean; nlink: number; size: number }, limit?: number): string | null;
