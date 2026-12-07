/**
 * Client-side twin of `workingCopyDiffers` (lib/working-copy.ts, server
 * only): does a page's working copy still change the saved page? An edit
 * and its undo bring the copy back to the saved state, and the editor then
 * has nothing left to save (F063). Values compare as stored JSON, key order
 * ignored; a missing value equals null; a page's custom `fields` compare
 * per key, as the server merges them.
 */

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => item === undefined ? null : canonical(item));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) out[key] = canonical(entry);
    }
    return out;
  }
  return value ?? null;
}

/** JSON with sorted object keys, so equal stored values give equal strings. */
export function stableJson(value: unknown): string {
  return JSON.stringify(canonical(value === undefined ? null : JSON.parse(JSON.stringify(value) ?? 'null')));
}

export function pageWorkingCopyDiffers(saved: Record<string, unknown>, fields: Record<string, unknown> | null | undefined): boolean {
  if (!fields) return false;
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'fields' && value && typeof value === 'object' && !Array.isArray(value)) {
      const savedFields = (saved.fields ?? {}) as Record<string, unknown>;
      for (const [name, fieldValue] of Object.entries(value as Record<string, unknown>)) {
        if (stableJson(savedFields[name]) !== stableJson(fieldValue)) return true;
      }
      continue;
    }
    const savedValue = key === 'blocks' ? saved.blocks ?? [] : saved[key];
    if (stableJson(savedValue) !== stableJson(value)) return true;
  }
  return false;
}
