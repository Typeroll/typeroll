// The words of the package models inside a mounted component: its own labels, or those of the component it
// is mounted in (i18n/model-words). English without either.
import { useMemo } from 'react';
import type { Labels } from '../i18n/client';
import { useSharedLabels } from '../i18n/model-words';
import { packageWords, type PackagesT } from './package-import-model';

export function usePackageWords(labels?: Labels | null): PackagesT {
  const used = useSharedLabels(labels);
  return useMemo(() => packageWords(used), [used]);
}
