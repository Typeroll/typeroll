const INCLUDE_TAG_GLOBAL = /<x-include\s+name=(?:"([^"]+)"|'([^']+)')\s*(?:\/>|>\s*<\/x-include>)/gi;

/** Parse a single page body and return the ids of every block it embeds. */
export function listBlocksUsedInHtml(html: string): string[] {
  if (!html || !html.includes('<x-include')) return [];
  INCLUDE_TAG_GLOBAL.lastIndex = 0;
  const ids = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = INCLUDE_TAG_GLOBAL.exec(html)) !== null) {
    const id = (m[1] ?? m[2] ?? '').trim();
    if (id) ids.add(id);
  }
  return Array.from(ids);
}
