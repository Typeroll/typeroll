interface ImageVariantCost { width: number; size_bytes?: unknown; sha256?: unknown }

/** A measured size is usable only with the verified immutable file identity. */
export function verifiedImageByteCost(variant: Pick<ImageVariantCost, 'size_bytes' | 'sha256'>): number | null {
  return typeof variant.size_bytes === 'number' && Number.isSafeInteger(variant.size_bytes) && variant.size_bytes > 0 &&
    typeof variant.sha256 === 'string' && /^[a-f0-9]{64}$/.test(variant.sha256) ? variant.size_bytes : null;
}

/** Callers supply candidates for one image and format. Keep unknown costs and
 * real widths; only a strictly wider proven candidate may displace a smaller one. */
export function efficientImageVariants<T extends ImageVariantCost>(variants: readonly T[]): T[] {
  if (variants.some(variant => !variant || !Number.isSafeInteger(variant.width) || variant.width <= 0)) return [...variants];
  const sorted = variants.map((variant, index) => ({ variant, index })).sort((a, b) => a.variant.width - b.variant.width);
  const retained = new Set<number>();
  let cheapestWider = Infinity;
  for (let index = sorted.length - 1; index >= 0;) {
    const end = index, width = sorted[index].variant.width;
    while (index >= 0 && sorted[index].variant.width === width) index--;
    for (let current = index + 1; current <= end; current++) {
      const cost = verifiedImageByteCost(sorted[current].variant);
      if (cost === null || cost < cheapestWider) retained.add(sorted[current].index);
    }
    for (let current = index + 1; current <= end; current++) {
      const cost = verifiedImageByteCost(sorted[current].variant);
      if (cost !== null) cheapestWider = Math.min(cheapestWider, cost);
    }
  }
  return variants.filter((_variant, index) => retained.has(index));
}
