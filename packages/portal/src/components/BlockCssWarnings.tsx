import { blockCustomCssWarnings, type Block } from '@typeroll/shared';

/**
 * A block's own CSS (style_overrides.custom_css, written through the API or
 * MCP) with declarations outside any rule never applies. The inspector shows
 * the same warning the write returned, with the rule to write instead.
 */
export default function BlockCssWarnings({ block }: { block: Pick<Block, 'id' | 'style_overrides'> }) {
  const warnings = blockCustomCssWarnings(block.style_overrides, 'style_overrides.custom_css', block.id);
  if (!warnings.length) return null;
  return <>{warnings.map(warning =>
    <p key={warning.code} role="note" className="block-field-help" data-custom-css-warning="" style={{ color: '#fcd34d' }}>{warning.message}</p>)}</>;
}
