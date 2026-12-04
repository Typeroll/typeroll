/** The prepared-entry key format a frozen media script declares (PREPARED_ENTRY_KEY_FORMAT), or null. */
export function preparedEntryKeyFormat(mediaSource: unknown): number | null {
  const declared = typeof mediaSource === 'string' ? /^export const PREPARED_ENTRY_KEY_FORMAT = (\d{1,6});$/m.exec(mediaSource)?.[1] : undefined;
  return declared ? Number(declared) : null;
}
