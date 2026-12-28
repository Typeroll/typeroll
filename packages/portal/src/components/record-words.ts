// The words of the record lists and forms inside a mounted component: the labels the component itself was
// given, or those of the component it is mounted in (i18n/model-words). English without either.
import { useMemo } from 'react';
import type { Labels } from '../i18n/client';
import { useSharedLabels } from '../i18n/model-words';
import { recordWords, type RecordsT } from './site-records-model';

export function useRecordWords(labels?: Labels | null): { t: RecordsT; locale: string | undefined } {
  const used = useSharedLabels(labels);
  return useMemo(() => ({ t: recordWords(used), locale: used && used.language !== 'en' ? used.language : undefined }), [used]);
}
