/**
 * How a Site's own block type crops a picture with its CSS.
 *
 * A core block has settings for shape and fit; a block type made for one Site
 * usually writes `aspect-ratio` and `object-fit` in its stylesheet instead,
 * on the image or on the box around it. This reads those declarations, so the
 * editor can say how a picture is cropped there. What it cannot tell is
 * reported as unknown rather than guessed at.
 */
import { cssDeclarations, cssRules } from './site-css-lint.js';
import type { BlockType } from './types.js';

export interface OwnImageCrop {
  /** The shape of the crop. Absent when it changes with the screen or follows the box. */
  ratio?: string;
  /** The point kept for a picture without a focal point of its own. */
  position?: { x: number; y: number };
}

const IMG = /<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const classesOf = (tag: string): string[] => /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)?.slice(1).find(value => value !== undefined)?.split(/\s+/).filter(name => /^[\w-]+$/.test(name)) ?? [];

/** Split a selector into the part before its last element and that element. */
function lastElement(selector: string): { parent: string; element: string } {
  let depth = 0, cut = -1;
  for (let i = 0; i < selector.length; i++) {
    const char = selector[i]!;
    if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (depth === 0 && /[\s>+~]/.test(char)) cut = i;
  }
  return { parent: selector.slice(0, cut + 1).replace(/[\s>+~]+$/, ''), element: selector.slice(cut + 1) };
}

/** Selectors of one rule, not split inside parentheses. */
function selectorList(selector: string): string[] {
  const out: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i <= selector.length; i++) {
    const char = selector[i];
    if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (char === undefined || (char === ',' && depth === 0)) { out.push(selector.slice(start, i).trim()); start = i + 1; }
  }
  return out.filter(Boolean);
}

function ratioOf(value: string): string | undefined {
  const match = /^(?:auto\s+)?(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?$/.exec(value);
  return match && Number(match[1]) > 0 && Number(match[2] ?? 1) > 0 ? `${match[1]}:${match[2] ?? 1}` : undefined;
}

const KEYWORD: Readonly<Record<string, number>> = { left: 0, top: 0, center: 50, right: 100, bottom: 100 };
function positionOf(value: string): { x: number; y: number } | undefined {
  const parts = value.trim().toLowerCase().split(/\s+/);
  if (!parts.length || parts.length > 2) return undefined;
  const vertical = (part: string | undefined) => part === 'top' || part === 'bottom';
  const [x, y] = vertical(parts[0]) ? [parts[1] ?? 'center', parts[0]!] : [parts[0]!, parts[1] ?? 'center'];
  const at = (part: string) => part === '0' ? 0 : KEYWORD[part] ?? (/^\d+(?:\.\d+)?%$/.test(part) ? Math.min(100, parseFloat(part)) : undefined);
  const point = { x: at(x), y: at(y) };
  return point.x === undefined || point.y === undefined ? undefined : { x: point.x, y: point.y };
}

/** The crop that the type's own stylesheet gives its pictures, or null when it gives none that can be read. */
export function ownImageCrop(type: Pick<BlockType, 'styles' | 'template'>, field?: string): OwnImageCrop | null {
  if (!type.styles || !/object-fit/i.test(type.styles)) return null;
  const tags = [...(type.template ?? '').matchAll(IMG)].map(match => match[0]);
  const named = field ? tags.filter(tag => new RegExp(`\\{\\{[{#&\\s]*${field.replace(/[^\w]/g, '\\$&')}\\b`).test(tag)) : [];
  const classes = new Set((named.length ? named : tags).flatMap(classesOf));
  const isImage = (element: string) => /^img(?![\w-])/i.test(element) || [...element.matchAll(/\.([\w-]+)/g)].some(match => classes.has(match[1]!));

  const rules = cssRules(type.styles).filter(rule => !rule.selector.startsWith('@')).map(rule => ({
    selectors: selectorList(rule.selector), at: rule.at,
    set: new Map(cssDeclarations(rule.body).map(({ property, value }) => [property, value.replace(/\s*!important$/i, '').toLowerCase()])),
  }));
  let fit: string | undefined, ratio: string | undefined, position: OwnImageCrop['position'], varies = false;
  const boxes = new Set<string>();
  for (const rule of rules) {
    const images = rule.selectors.map(lastElement).filter(({ element }) => isImage(element));
    if (!images.length) continue;
    for (const { parent } of images) if (parent) boxes.add(parent);
    if (rule.at) { varies ||= rule.set.has('aspect-ratio') || rule.set.has('object-fit') || rule.set.has('height'); continue; }
    fit = rule.set.get('object-fit') ?? fit;
    if (rule.set.has('aspect-ratio')) ratio = ratioOf(rule.set.get('aspect-ratio')!);
    if (rule.set.has('object-position')) position = positionOf(rule.set.get('object-position')!);
  }
  if (fit !== 'cover') return null;
  // An image that fills its box has the shape of the box.
  if (!ratio) for (const rule of rules) {
    if (!rule.set.has('aspect-ratio') || !rule.selectors.some(selector => boxes.has(selector))) continue;
    if (rule.at) varies = true; else ratio = ratioOf(rule.set.get('aspect-ratio')!);
  }
  return { ...(ratio && !varies ? { ratio } : {}), ...(position ? { position } : {}) };
}
