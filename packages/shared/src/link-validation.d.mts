export type LinkIssueCode =
  | 'link_invalid' | 'link_target_missing' | 'link_redirect_loop'
  | 'link_empty' | 'link_whitespace' | 'link_scheme_doubled' | 'link_scheme_slashes' | 'link_scheme_unknown' | 'link_host_invalid' | 'link_relative'
  | 'link_redirected' | 'link_target_planned' | 'link_target_owned_elsewhere' | 'link_target_unverified' | 'link_fragment_missing';
export type LinkIssueSeverity = 'error' | 'warning';

export const LINK_ISSUE_SEVERITY: Readonly<Record<LinkIssueCode, LinkIssueSeverity>>;
export const POST_BUILD_LINK_CODE: Readonly<Partial<Record<LinkIssueCode, string>>>;
export const RENDERED_LINK_SCHEMES: readonly string[];
export function linkIssueSeverity(code: LinkIssueCode, options?: { mayNotRender?: boolean }): LinkIssueSeverity;
export function linkHasBinding(href: string): boolean;
export function linkScheme(href: string): string | null;
export function linkSyntaxIssue(href: string, options?: { attribute?: boolean }): { code: LinkIssueCode; message: string } | null;
export interface LinkTargetResult { invalid?: boolean; loop?: boolean; external?: boolean; file?: unknown; redirected?: boolean }
export function linkTargetIssue(result: LinkTargetResult, options?: { demo?: boolean; owner?: string | null }): { code: LinkIssueCode } | null;
export function linkFragmentIssue(input: { href: string; fragment: string; resolves: boolean; targetPath: string; sourcePath?: string | null; sourceHasFragment?: boolean }): { code: 'link_fragment_missing'; message: string } | null;
export function decodeHtmlAttribute(value: string): string;
export interface CollectedLink {
  href: string;
  /** An href attribute in HTML (where an empty value is a finding), not a link field. */
  attribute: boolean;
  block: { id: string | null; type: string } | null;
  field: string;
  /** The value need not render as an `<a href>`, so it never blocks. */
  mayNotRender: boolean;
}
export function collectLinks(value: unknown, options?: { field?: string; mayNotRender?: boolean }): CollectedLink[];
export function normalizeLinkPath(path: string): string;
