const breakpoints = new Set(['mobile', 'tablet', 'laptop', 'desktop', 'wide']);
/** ROUTE_KINDS in page-identity.ts; publication-projection.test.mjs keeps the two equal. */
export const PUBLICATION_ROUTE_KINDS = Object.freeze(['home', 'facet', 'item', 'page']);
const routeKinds = new Set(PUBLICATION_ROUTE_KINDS);
/**
 * Every Block field (types.ts), as projected or deliberately left behind.
 * publication-projection.test.mjs fails when a new Block field is missing
 * here: a rendered field the projection does not carry previews correctly and
 * silently publishes without effect.
 */
export const PUBLICATION_BLOCK_FIELDS = Object.freeze({
  projected: Object.freeze(['id', 'type', 'data', 'children', 'slots', 'hidden_on', 'responsive', 'route_overrides', 'style_overrides']),
  editorial: Object.freeze(['name', 'approval']),
});

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Only declared, rendered fields cross the publication boundary. */
export function projectPublicationData(data, schema) {
  if (!object(data)) throw new Error('Invalid publication block data');
  const result = {};
  for (const field of schema) {
    if (field.rendered === false || !Object.hasOwn(data, field.name)) continue;
    const value = data[field.name];
    if (field.type === 'object' && object(value) && Array.isArray(field.fields)) {
      result[field.name] = projectPublicationData(value, field.fields);
    } else if (field.type === 'array' && Array.isArray(value) && Array.isArray(field.fields)) {
      result[field.name] = value.map(item => projectPublicationData(item, field.fields));
    } else {
      // Field values are public content; JSON cloning rejects non-serializable input.
      result[field.name] = JSON.parse(JSON.stringify(value));
    }
  }
  return result;
}

function projectBlockData(data, definition, definitions, baseData = data) {
  const projected = projectPublicationData(data, definition.schema);
  let effective = definition, settings = { ...baseData, ...data };
  const seen = new Set();
  while (effective.expand_to) {
    if (seen.has(effective.id)) throw new Error('Cyclic publication block alias');
    seen.add(effective.id);
    settings = { ...effective.expand_to.defaults, ...settings };
    effective = definitions.find(candidate => candidate.id === effective.expand_to.target);
    if (!effective) throw new Error('Publication block alias target is missing');
  }
  if (effective.container !== 'repeater') return projected;
  // Without an item block, the repeater's children are the item template
  // (composed block types): its items are a binding or plain public rows.
  if (!settings.item_block) {
    if (Object.hasOwn(data, 'items')) projected.items = JSON.parse(JSON.stringify(data.items));
    return projected;
  }
  const item = definitions.find(candidate => candidate.id === settings.item_block);
  if (!item) throw new Error('Publication repeater item block is missing');
  const overrides = object(settings.item_overrides) ? settings.item_overrides : {};
  if (Object.hasOwn(data, 'item_overrides')) projected.item_overrides = projectPublicationData(data.item_overrides, item.schema);
  if (Object.hasOwn(data, 'items')) {
    if (!Array.isArray(data.items)) throw new Error('Invalid publication repeater items');
    projected.items = data.items.map(row => {
      const schema = [...item.schema];
      // Static rows can bind named source fields (e.g. url or pdf) as well as
      // the item block's own fields. Explicitly private declarations still win.
      for (const field of item.schema) {
        if (field.rendered === false || !field.name.endsWith('_field')) continue;
        const name = overrides[field.name] ?? row?.[field.name] ?? field.default;
        if (typeof name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name) || ['constructor', 'prototype'].includes(name) || schema.some(candidate => candidate.name === name)) continue;
        // Context mappings render scalar text/URLs, not arbitrary nested data.
        if (row[name] !== null && !['string', 'number', 'boolean', 'undefined'].includes(typeof row[name])) continue;
        schema.push({ name, type: 'text' });
      }
      const group = settings.group_by;
      if (typeof group === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(group) && !['constructor', 'prototype'].includes(group) && !schema.some(field => field.name === group)
        && (typeof row[group] === 'string' || Array.isArray(row[group]) && row[group].every(value => typeof value === 'string'))) schema.push({ name: group, type: 'text' });
      return projectPublicationData(row, schema);
    });
  }
  return projected;
}

export function projectPublicationBlocks(blocks, definitions, depth = 0) {
  if (!Array.isArray(blocks) || depth > 50) throw new Error('Publication requires HTML content or a valid block tree');
  return blocks.map(block => {
    if (!object(block) || !/^[a-zA-Z0-9_-]{1,128}$/.test(block.id ?? '')) throw new Error('Invalid publication block ID');
    const definition = definitions.find(definition => definition.id === block.type);
    if (!definition) throw new Error('Unsupported publication block type');
    const result = { id: block.id, type: block.type, data: projectBlockData(block.data, definition, definitions) };
    if (block.children !== undefined) result.children = projectPublicationBlocks(block.children, definitions, depth + 1);
    if (block.slots !== undefined) {
      if (!Array.isArray(block.slots)) throw new Error('Invalid publication block slots');
      result.slots = block.slots.map(slot => projectPublicationBlocks(slot, definitions, depth + 1));
    }
    if (block.hidden_on !== undefined) {
      if (!Array.isArray(block.hidden_on) || block.hidden_on.some(value => !breakpoints.has(value))) throw new Error('Invalid block visibility');
      result.hidden_on = [...block.hidden_on];
    }
    if (block.responsive !== undefined) {
      if (!object(block.responsive)) throw new Error('Invalid responsive block data');
      result.responsive = {};
      for (const [breakpoint, override] of Object.entries(block.responsive)) {
        if (!breakpoints.has(breakpoint) || !object(override)) throw new Error('Invalid responsive block data');
        const projected = {};
        if (override.hidden !== undefined) {
          if (typeof override.hidden !== 'boolean') throw new Error('Invalid responsive visibility');
          projected.hidden = override.hidden;
        }
        if (override.data_overrides !== undefined) projected.data_overrides = projectBlockData(override.data_overrides, definition, definitions, block.data);
        if (typeof override.class_overrides === 'string') projected.class_overrides = override.class_overrides;
        result.responsive[breakpoint] = projected;
      }
    }
    // Per-route settings (route-overrides.ts): a shared header that is primary
    // on the home page only. Left out, every route renders the base data while
    // the portal preview, which reads the stored block, shows the override.
    if (block.route_overrides !== undefined) {
      if (!object(block.route_overrides)) throw new Error('Invalid block route overrides');
      result.route_overrides = {};
      for (const [route, override] of Object.entries(block.route_overrides)) {
        if (!routeKinds.has(route) || !object(override)) throw new Error('Invalid block route overrides');
        if (Object.keys(override).some(key => key !== 'data_overrides')) throw new Error('Invalid block route overrides');
        const projected = {};
        if (override.data_overrides !== undefined) projected.data_overrides = projectBlockData(override.data_overrides, definition, definitions, block.data);
        result.route_overrides[route] = projected;
      }
    }
    if (block.style_overrides !== undefined) {
      if (!object(block.style_overrides)) throw new Error('Invalid block style overrides');
      result.style_overrides = {};
      for (const field of ['spacing_before', 'spacing_after', 'custom_css', 'custom_class', 'html_id']) {
        if (typeof block.style_overrides[field] === 'string') result.style_overrides[field] = block.style_overrides[field];
      }
    }
    return result;
  });
}


/** Renderer declarations are public code; editor ownership and provenance are excluded. */
// The site's taxonomies (render version 37, shared taxonomy-terms.ts): id,
// label, archive address and the terms with their public texts and their own
// content blocks (projected as a Page's blocks), nothing else.
const TERM_STRINGS = ['id', 'label', 'slug', 'heading', 'intro', 'seo_title', 'seo_description'];
const TERM_BLOCKS = ['blocks_before', 'blocks_after'];
const TAXONOMY_ID = /^[a-z][a-z0-9_-]{0,62}$/;
export function projectPublicationTaxonomies(taxonomies, definitions) {
  if (!Array.isArray(taxonomies) || taxonomies.length > 50) throw new Error('Invalid publication taxonomies');
  return taxonomies.map(taxonomy => projectPublicationTaxonomy(taxonomy, definitions));
}
function projectPublicationTaxonomy(taxonomy, definitions) {
  if (!object(taxonomy) || typeof taxonomy.id !== 'string' || !TAXONOMY_ID.test(taxonomy.id) || typeof taxonomy.label !== 'string'
    || typeof taxonomy.archive_path !== 'string' || !Array.isArray(taxonomy.terms) || taxonomy.terms.length > 500) throw new Error('Invalid publication taxonomy');
  return { id: taxonomy.id, label: taxonomy.label, archive_path: taxonomy.archive_path, terms: taxonomy.terms.map(term => {
    if (!object(term) || typeof term.id !== 'string' || typeof term.label !== 'string' || typeof term.slug !== 'string') throw new Error('Invalid publication taxonomy term');
    const projected = Object.fromEntries(TERM_STRINGS.filter(name => typeof term[name] === 'string').map(name => [name, term[name]]));
    for (const name of TERM_BLOCKS) {
      if (term[name] === undefined || (Array.isArray(term[name]) && term[name].length === 0)) continue;
      if (!definitions) throw new Error('Publication taxonomy term blocks need the block definitions');
      projected[name] = projectPublicationBlocks(term[name], definitions);
    }
    return projected;
  }) };
}

/** `definitions`: the block types, for field defaults; block type schemas have none. */
export function projectPublicationSchema(schema, definitions) {
  if (!Array.isArray(schema)) throw new Error('Invalid publication schema');
  return schema.filter(field => field.rendered !== false).map(field => {
    if (!object(field) || typeof field.name !== 'string' || !field.name || ['__proto__', 'constructor', 'prototype'].includes(field.name)) throw new Error('Invalid publication field');
    const result = { name: field.name, type: field.type };
    for (const name of ['label', 'placeholder', 'choices_markup', 'ref_content_type', 'css_unit', 'design_token', 'style_target', 'style_default_role', 'item_label']) if (typeof field[name] === 'string') result[name] = field[name];
    for (const name of ['required', 'responsive']) if (typeof field[name] === 'boolean') result[name] = field[name];
    for (const name of ['min', 'max', 'min_render_version']) if (typeof field[name] === 'number' && Number.isFinite(field[name])) result[name] = field[name];
    for (const name of ['options', 'option_labels']) if (field[name] !== undefined) {
      if (!Array.isArray(field[name]) || field[name].some(value => typeof value !== 'string')) throw new Error('Invalid publication field options');
      result[name] = [...field[name]];
    }
    if (field.fields !== undefined) result.fields = projectPublicationSchema(field.fields, definitions);
    // A choice field's link to a site taxonomy (render version 37): its id.
    if (field.taxonomy !== undefined) {
      if (typeof field.taxonomy !== 'string' || !TAXONOMY_ID.test(field.taxonomy)) throw new Error('Invalid publication field taxonomy');
      result.taxonomy = field.taxonomy;
    }
    if (field.responsive_css !== undefined) {
      if (!object(field.responsive_css) || Object.values(field.responsive_css).some(value => typeof value !== 'string')) throw new Error('Invalid publication responsive CSS');
      result.responsive_css = Object.fromEntries(Object.entries(field.responsive_css));
    }
    if (field.default !== undefined) result.default = projectPublicationData({ [field.name]: field.default }, [field])[field.name];
    return result;
  });
}

export function projectPublicationBlockTypes(blockTypes, coreBlockTypes) {
  if (!Array.isArray(blockTypes)) throw new Error('Invalid publication block definitions');
  const definitions = [...coreBlockTypes, ...blockTypes];
  if (new Set(definitions.map(definition => definition.id)).size !== definitions.length) throw new Error('Duplicate publication block definition');
  return blockTypes.map(definition => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(definition.id ?? '')) throw new Error('Invalid publication block definition ID');
    const result = { id: definition.id, schema: projectPublicationSchema(definition.schema) };
    if (definition.extension) {
      result.extension = {};
      for (const field of ['extension_id', 'installation_id', 'component_id', 'render_mode']) {
        if (typeof definition.extension[field] !== 'string') throw new Error('Invalid publication Extension block');
        result.extension[field] = definition.extension[field];
      }
    }
    for (const name of ['name', 'label', 'icon', 'category', 'template', 'styles', 'script', 'origin', 'style_element_class']) {
      if (typeof definition[name] === 'string') result[name] = definition[name];
    }
    if (definition.css_scope !== undefined) {
      if (definition.css_scope !== 'block') throw new Error('Invalid publication block CSS scope');
      result.css_scope = 'block';
    }
    if (definition.render_versions !== undefined) {
      if (!Array.isArray(definition.render_versions) || definition.render_versions.some(entry => !object(entry) || !Number.isInteger(entry.from)
        || (entry.template !== undefined && typeof entry.template !== 'string') || (entry.styles !== undefined && typeof entry.styles !== 'string'))) throw new Error('Invalid publication render versions');
      result.render_versions = definition.render_versions.map(entry => ({ from: entry.from, ...(entry.template !== undefined ? { template: entry.template } : {}), ...(entry.styles !== undefined ? { styles: entry.styles } : {}) }));
    }
    // A composed block type's tree is public markup like a template; its block
    // data crosses the boundary through the same projection as page blocks.
    if (definition.composition !== undefined) result.composition = projectPublicationBlocks(definition.composition, definitions);
    if (definition.container !== undefined) {
      if (![true, false, 'slots', 'repeater', 'conditional'].includes(definition.container)) throw new Error('Invalid publication container kind');
      result.container = definition.container;
    }
    if (Number.isInteger(definition.slot_count)) result.slot_count = definition.slot_count;
    if (typeof definition.item_compatible === 'boolean') result.item_compatible = definition.item_compatible;
    for (const name of ['slot_labels', 'script_fields']) if (definition[name] !== undefined) {
      if (!Array.isArray(definition[name]) || definition[name].some(value => typeof value !== 'string')) throw new Error('Invalid publication block metadata');
      result[name] = [...definition[name]];
    }
    // Block parts are public renderer declarations like the template; part
    // styles in block data and site styles resolve against them.
    if (definition.parts !== undefined) {
      if (!Array.isArray(definition.parts) || definition.parts.some(part => !object(part))) throw new Error('Invalid publication block parts');
      result.parts = definition.parts.map(part => {
        const projected = {};
        for (const name of ['name', 'label', 'selector', 'target', 'style_field', 'color', 'background', 'background_field']) {
          if (part[name] === undefined) continue;
          if (typeof part[name] !== 'string') throw new Error('Invalid publication block part');
          projected[name] = part[name];
        }
        if (part.decorative !== undefined) {
          if (typeof part.decorative !== 'boolean') throw new Error('Invalid publication block part');
          projected.decorative = part.decorative;
        }
        if (part.min_render_version !== undefined) {
          if (!Number.isInteger(part.min_render_version)) throw new Error('Invalid publication block part');
          projected.min_render_version = part.min_render_version;
        }
        return projected;
      });
    }
    if (definition.expand_to !== undefined) {
      const target = definitions.find(candidate => candidate.id === definition.expand_to.target);
      if (!target) throw new Error('Publication block alias target is missing');
      result.expand_to = { target: target.id, defaults: projectPublicationData(definition.expand_to.defaults, target.schema) };
    }
    return result;
  });
}
