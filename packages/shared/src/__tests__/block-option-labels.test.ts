// Editor metadata: every select's labels line up with its stored values.

import { describe, expect, it } from 'vitest';
import { CORE_BLOCK_TYPES, type FieldDefinition } from '../index';

function* selects(fields: readonly FieldDefinition[] | undefined, path: string): Generator<[string, FieldDefinition]> {
  for (const field of fields ?? []) {
    if (field.type === 'select' || field.type === 'multiselect') yield [`${path}.${field.name}`, field];
    yield* selects(field.fields, `${path}.${field.name}`);
  }
}

describe('core block option labels', () => {
  it('give one label per option', () => {
    for (const type of CORE_BLOCK_TYPES) {
      for (const [path, field] of selects(type.schema, type.id)) {
        if (!field.option_labels) continue;
        expect(field.option_labels.length, path).toBe(field.options?.length);
        expect(field.option_labels.every(label => typeof label === 'string' && label.trim() !== ''), path).toBe(true);
      }
    }
  });
});
