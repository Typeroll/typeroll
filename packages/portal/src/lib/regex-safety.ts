// Bounds for caller-supplied regular expressions (search and bulk replace).
//
// JavaScript regexes backtrack, so a pattern such as `(a+)+$` or `.*a.*a.*b`
// can take exponential or high-polynomial time on ordinary page text. The
// check below accepts only patterns whose backtracking stays near-quadratic:
//
// - at most MAX_REGEX_PATTERN_LENGTH characters;
// - no backreferences;
// - a repeated group (`(...)+`, `(...){2,}`) contains no alternation and no
//   variable quantifier;
// - lookarounds contain no variable quantifier and are not quantified;
// - two variable-length parts that can match the same character are
//   separated by a required character that neither can match
//   (`\d+-\d+` is accepted, `\d+\d+`, `.*a.*` and `\d+\s*\d+` are not).
//
// The check is conservative: it can reject a pattern that would have been
// safe. Callers also bound the scanned text (see RegexScanBudget).

export const MAX_REGEX_PATTERN_LENGTH = 200;
/** Largest repetition count accepted in `{n}`, `{n,}` and `{n,m}`. */
export const MAX_REGEX_REPEAT = 1000;
/** Longest single text value a regex is run against. */
export const MAX_REGEX_TEXT_LENGTH = 50_000;
/** Total characters one request may run a regex against. */
export const MAX_REGEX_SCAN_CHARS = 10_000_000;
/** Wall-clock budget for regex evaluation in one request. */
export const REGEX_TIME_BUDGET_MS = 2_000;
/** Conservative matching-work allowance, enforced before entering the native engine. */
export const MAX_REGEX_WORK_UNITS = 100_000_000;

type Atom =
  | { kind: 'char'; src: string }
  | { kind: 'assert' }
  | { kind: 'group'; alts: Term[][]; lookaround: boolean };

interface Term {
  atom: Atom;
  min: number;
  max: number;
}

class UnsafeRegexError extends Error {}

function fail(message: string): never {
  throw new UnsafeRegexError(message);
}

/** Parses an already-compiled (syntactically valid) non-unicode pattern. */
function parse(source: string): Term[][] {
  let i = 0;

  const parseAlts = (): Term[][] => {
    const alts: Term[][] = [[]];
    while (i < source.length) {
      const ch = source[i];
      if (ch === ')') return alts;
      if (ch === '|') { i++; alts.push([]); continue; }
      const atom = parseAtom();
      const quantifier = parseQuantifier();
      const term: Term = { atom, min: 1, max: 1, ...quantifier };
      if (quantifier && atom.kind === 'assert') fail('Quantified assertions are not supported.');
      if (quantifier && atom.kind === 'group' && atom.lookaround) fail('Quantified lookarounds are not supported.');
      alts[alts.length - 1].push(term);
    }
    return alts;
  };

  const parseAtom = (): Atom => {
    const start = i;
    const ch = source[i];
    if (ch === '^' || ch === '$') { i++; return { kind: 'assert' }; }
    if (ch === '\\') {
      const next = source[i + 1];
      if (next === 'b' || next === 'B') { i += 2; return { kind: 'assert' }; }
      if (/[1-9]/.test(next ?? '') || next === 'k') fail('Backreferences are not supported.');
      i += 2;
      if (next === 'x') i += 2;
      else if (next === 'u') i += 4;
      else if (next === 'c' && /[A-Za-z]/.test(source[i] ?? '')) i += 1;
      return { kind: 'char', src: source.slice(start, i) };
    }
    if (ch === '[') {
      i++;
      if (source[i] === '^') i++;
      if (source[i] === ']') i++;
      while (i < source.length && source[i] !== ']') i += source[i] === '\\' ? 2 : 1;
      i++;
      return { kind: 'char', src: source.slice(start, i) };
    }
    if (ch === '(') {
      i++;
      let lookaround = false;
      if (source.startsWith('?:', i)) i += 2;
      else if (source.startsWith('?=', i) || source.startsWith('?!', i)) { i += 2; lookaround = true; }
      else if (source.startsWith('?<=', i) || source.startsWith('?<!', i)) { i += 3; lookaround = true; }
      else if (source.startsWith('?<', i)) i = source.indexOf('>', i) + 1;
      const alts = parseAlts();
      i++; // ')'
      return { kind: 'group', alts, lookaround };
    }
    i++;
    return { kind: 'char', src: source.slice(start, i) };
  };

  const parseQuantifier = (): { min: number; max: number } | undefined => {
    const ch = source[i];
    let q: { min: number; max: number } | undefined;
    if (ch === '*') { i++; q = { min: 0, max: Infinity }; }
    else if (ch === '+') { i++; q = { min: 1, max: Infinity }; }
    else if (ch === '?') { i++; q = { min: 0, max: 1 }; }
    else if (ch === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(i));
      if (!m) return undefined; // literal `{`
      i += m[0].length;
      const min = Number(m[1]);
      const max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
      if (min > MAX_REGEX_REPEAT || (max !== Infinity && max > MAX_REGEX_REPEAT)) {
        fail(`Repetition counts above ${MAX_REGEX_REPEAT} are not supported.`);
      }
      q = { min, max };
    }
    if (q && source[i] === '?') i++; // lazy
    return q;
  };

  const alts = parseAlts();
  if (i !== source.length) fail('Unbalanced parenthesis.');
  return alts;
}

/** A character class, reduced to a membership test plus the characters
 * needed to detect overlap with another class by probing. */
interface CharSet {
  test: (ch: string) => boolean;
  probes: string[];
}

const BASE_PROBES: string[] = (() => {
  const out: string[] = [];
  for (let c = 0; c <= 0x2ff; c++) out.push(String.fromCharCode(c));
  for (const c of [0x2028, 0x2029, 0x3000, 0xfeff, 0xffff, 0x212a, 0x2126]) out.push(String.fromCharCode(c));
  return out;
})();

function charSetOf(src: string, flags: string): CharSet {
  const re = new RegExp(`^(?:${src})$`, flags.replace(/[gy]/g, ''));
  const probes: string[] = [];
  // Literal characters and range endpoints. Two overlapping ranges always
  // contain an endpoint of one of them, so probing these finds the overlap.
  for (const m of src.matchAll(/\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})|\\.|[\s\S]/g)) {
    const hex = m[1] ?? m[2];
    probes.push(hex ? String.fromCharCode(parseInt(hex, 16)) : m[0].length === 1 ? m[0] : m[0][1]);
  }
  return { test: (ch) => re.test(ch), probes };
}

function unionCharSet(sets: CharSet[]): CharSet {
  return { test: (ch) => sets.some((set) => set.test(ch)), probes: sets.flatMap((set) => set.probes) };
}

function overlaps(a: CharSet, b: CharSet): boolean {
  for (const ch of [...BASE_PROBES, ...a.probes, ...b.probes]) {
    if (a.test(ch) && b.test(ch)) return true;
  }
  return false;
}

function hasVariableQuantifier(alts: Term[][]): boolean {
  return alts.some((seq) => seq.some((term) =>
    term.min !== term.max || (term.atom.kind === 'group' && hasVariableQuantifier(term.atom.alts))));
}

/** Character set of a group that is repeated: only plain characters and
 * fixed sub-groups are allowed inside. */
function repeatedGroupCharSet(alts: Term[][], flags: string): CharSet {
  if (alts.length > 1) fail('Repeated groups cannot contain alternation (`|`).');
  const sets: CharSet[] = [];
  for (const term of alts[0]) {
    if (term.min !== term.max) fail('Nested quantifiers are not supported.');
    if (term.atom.kind === 'char') sets.push(charSetOf(term.atom.src, flags));
    else if (term.atom.kind === 'group') {
      if (term.atom.lookaround) fail('Repeated groups cannot contain lookarounds.');
      sets.push(repeatedGroupCharSet(term.atom.alts, flags));
    }
  }
  return unionCharSet(sets);
}

const OVERLAP_MESSAGE = 'Pattern has repeated parts that can match the same text in more than one way '
  + '(for example `.*a.*`, `\\d+\\d+` or `(a+)+`). Separate them with a required character neither can match, '
  + 'or use a literal search.';

/** Walks one alternative. `pending` holds the variable-length parts since
 * the last required character that none of them can match. */
function walk(seq: Term[], pending: CharSet[], flags: string): CharSet[] {
  let current = pending;
  for (const term of seq) {
    const { atom } = term;
    if (atom.kind === 'assert' || term.max === 0) continue;
    if (atom.kind === 'group' && atom.lookaround) {
      if (hasVariableQuantifier(atom.alts)) fail('Lookarounds cannot contain variable quantifiers.');
      continue;
    }
    if (atom.kind === 'group' && term.max <= 1) {
      const inner = atom.alts.flatMap((alt) => walk(alt, current, flags));
      current = term.min === 0 ? [...current, ...inner] : inner;
      continue;
    }
    const set = atom.kind === 'group' ? repeatedGroupCharSet(atom.alts, flags) : charSetOf(atom.src, flags);
    const clashes = current.some((other) => overlaps(set, other));
    if (term.min === term.max) {
      // A required part no pending part can match ends their backtracking.
      if (!clashes) current = [];
      continue;
    }
    if (clashes) fail(OVERLAP_MESSAGE);
    current = term.min >= 1 ? [set] : [...current, set];
  }
  return current;
}

/** Account for fixed expansion and alternative paths as well as input length. */
function expressionWork(alts: Term[][]): { symbols: number; paths: number; variable: boolean } {
  const cap = (value: number) => Math.min(MAX_REGEX_WORK_UNITS + 1, value);
  let symbols = 1, paths = 0, variable = false;
  for (const seq of alts) {
    let size = 0, choices = 1;
    for (const term of seq) {
      const inner = term.atom.kind === 'group' ? expressionWork(term.atom.alts) : { symbols: 1, paths: 1, variable: false };
      const repetitions = Number.isFinite(term.max) ? term.max : 1;
      size = cap(size + inner.symbols * repetitions);
      choices = cap(choices * cap(inner.paths ** repetitions) * (Number.isFinite(term.max) ? term.max - term.min + 1 : 1));
      variable ||= !Number.isFinite(term.max) || inner.variable;
    }
    symbols = Math.max(symbols, size);
    paths = cap(paths + choices);
  }
  return { symbols, paths, variable };
}

function boundNativeWork(re: RegExp, alts: Term[][]): RegExp {
  const shape = expressionWork(alts);
  const quadratic = shape.variable && !(re.source.startsWith('^') && alts.length === 1 && !re.multiline);
  const units = (length: number) => shape.symbols * shape.paths * length * (quadratic ? length : 1);
  let spent = 0;
  // RegExp test, String match and String replace all dispatch through exec.
  // A wall timer cannot interrupt one synchronous native match, and Worker
  // clocks need not advance during CPU work, so it is only a secondary guard.
  Object.defineProperty(re, 'exec', { value(input: string): RegExpExecArray | null {
    const text = String(input);
    const start = re.global || re.sticky ? Math.min(text.length, Math.max(0, Math.floor(Number(re.lastIndex) || 0))) : 0;
    const remaining = text.length - start;
    if (text.length > MAX_REGEX_TEXT_LENGTH || units(remaining) > MAX_REGEX_WORK_UNITS - spent)
      throw new Error('Regex evaluation would exceed its work budget. Use a more specific pattern, a literal search or a narrower selection.');
    const match = RegExp.prototype.exec.call(re, text);
    // Global matching advances over the input. Charge the distance actually
    // consumed so many short matches do not repeatedly charge the whole tail.
    spent += units(match ? Math.min(remaining, Math.max(1, match.index + match[0].length - start)) : remaining);
    return match;
  } });
  return re;
}

/**
 * Compiles a caller-supplied regex after checking that its backtracking is
 * bounded. Throws an Error with a caller-facing message otherwise.
 */
export function compileBoundedRegex(source: string, flags: string): RegExp {
  if (source.length > MAX_REGEX_PATTERN_LENGTH) {
    throw new Error(`Invalid regex: patterns are limited to ${MAX_REGEX_PATTERN_LENGTH} characters.`);
  }
  let re: RegExp;
  try {
    re = new RegExp(source, flags);
  } catch (e) {
    throw new Error(`Invalid regex: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const alts = parse(source);
    for (const alt of alts) walk(alt, [], flags);
    return boundNativeWork(re, alts);
  } catch (e) {
    if (e instanceof UnsafeRegexError) throw new Error(`Unsupported regex: ${e.message}`);
    throw e;
  }
}

/** Tracks the text and time one request spends on regex evaluation. */
export class RegexScanBudget {
  private scanned = 0;
  private readonly deadline: number;

  constructor(private readonly now: () => number = Date.now) {
    this.deadline = now() + REGEX_TIME_BUDGET_MS;
  }

  /** Call before running the regex over `text`; `where` names it in errors. */
  charge(text: string, where: string): void {
    if (text.length > MAX_REGEX_TEXT_LENGTH) {
      throw new Error(`Regex search is limited to text values of ${MAX_REGEX_TEXT_LENGTH} characters; ${where} has ${text.length}. Use a literal search or narrow the selection.`);
    }
    this.scanned += text.length;
    if (this.scanned > MAX_REGEX_SCAN_CHARS) {
      throw new Error(`Regex search is limited to ${MAX_REGEX_SCAN_CHARS} characters per request. Use a literal search or narrow the selection.`);
    }
    if (this.now() > this.deadline) {
      throw new Error(`Regex evaluation exceeded ${REGEX_TIME_BUDGET_MS} ms. Use a more specific pattern, a literal search or a narrower selection.`);
    }
  }
}
