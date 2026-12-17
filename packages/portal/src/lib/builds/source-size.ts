import { encodeSource } from './contract.mjs';
import { ConnectionError } from '../publishing/connections';

/**
 * Engines in customer accounts enforce the same source limit and do not update
 * with Core, so the limit stays; a source over it is a named, actionable
 * failure instead of an internal error. A dry run checks it too.
 */
export function encodeBuildSource(files: Record<string, string>) {
  try { return encodeSource(files); }
  catch (error: any) {
    if (error?.code !== 'build_source_too_large') throw error;
    const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
    const largest = Object.entries(files).map(([name, text]) => [name, Buffer.byteLength(text)] as const).sort((a, b) => b[1] - a[1]).slice(0, 3);
    throw new ConnectionError(`The publication source is ${mib(error.bytes)} MiB, over the ${mib(error.limit)} MiB build limit. Largest files: ${largest.map(([name, bytes]) => `${name} (${mib(bytes)} MiB)`).join(', ')}. Remove unused media or variants and publish again.`, 409, 'build_source_too_large',
      { source_bytes: error.bytes, limit_bytes: error.limit, largest_files: largest.map(([name, bytes]) => ({ name, bytes })) });
  }
}
