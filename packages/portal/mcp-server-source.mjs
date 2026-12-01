// The portal compiles @typeroll/mcp-server from its workspace source. The
// published package exports the build in dist/, which a portal build must not
// depend on. tsconfig.json maps the same subpaths for type checking.
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../mcp-server/src/', import.meta.url));

export const mcpServerSourceAlias = { find: /^@typeroll\/mcp-server\/(.+)$/, replacement: `${source}$1.ts` };
