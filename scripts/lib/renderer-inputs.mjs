import path from 'node:path';
import ts from 'typescript';

const SHARED = 'packages/shared/src/';
// build.mjs bundles scripts/postprocess.ts, where the walk also starts, and loads the result.
const BUNDLED = new Map([['scripts/build.mjs', "path.join(work, 'postprocess.mjs')"]]);
const CODE = /\.(?:ts|mjs|js|astro)$/;

/** Frontmatter and inline scripts; markup cannot import. */
function sourceOf(name, text) {
  if (!name.endsWith('.astro')) return text;
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
  return [frontmatter, ...[...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1])].join('\n;\n');
}

/**
 * The files of a frozen publication project that its page renderer can run.
 * Everything outside packages/shared starts the walk. An import through a
 * module that only passes names on (index.ts, types.ts) leads to the module
 * that declares the name, never to all the others. Type imports are erased by
 * the build. A form this cannot follow throws instead of being skipped.
 */
export function rendererModules(files) {
  const shared = JSON.parse(files['packages/shared/package.json']).exports;
  const modules = new Map();

  const resolve = (from, specifier) => {
    let target;
    if (specifier === '@typeroll/shared' || specifier.startsWith('@typeroll/shared/')) {
      const entry = shared[`.${specifier.slice('@typeroll/shared'.length)}`];
      if (!entry) throw new Error(`${from} imports an unknown entry: ${specifier}`);
      target = path.posix.join('packages/shared', entry);
    } else if (specifier.startsWith('.')) {
      target = path.posix.join(path.posix.dirname(from), specifier.replace(/\?.*$/, ''));
    } else return null;
    const found = [target, target.replace(/\.js$/, '.ts'), `${target}.ts`, `${target}.mjs`].find(name => name in files);
    if (!found) throw new Error(`${from} imports a file outside the project: ${specifier}`);
    return found;
  };

  function read(name) {
    if (modules.has(name)) return modules.get(name);
    const source = ts.createSourceFile(name, sourceOf(name, files[name]), ts.ScriptTarget.Latest, true, /\.m?js$/.test(name) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
    const module = { imports: [], declared: new Set(), passesAll: [], effects: false };
    modules.set(name, module);
    const add = (specifier, imported) => { const target = resolve(name, specifier); if (target) module.imports.push([target, imported]); };
    const bind = binding => { if (ts.isIdentifier(binding)) module.declared.add(binding.text); else for (const item of binding.elements) if (item.name) bind(item.name); };
    const erased = node => ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || node.modifiers?.some(item => item.kind === ts.SyntaxKind.DeclareKeyword);

    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause, specifier = statement.moduleSpecifier.text;
        if (clause?.isTypeOnly) continue;
        const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : null;
        if (!clause || clause.name || !named) add(specifier, null);
        for (const item of named ?? []) if (!item.isTypeOnly) add(specifier, (item.propertyName ?? item.name).text);
      } else if (ts.isExportDeclaration(statement)) {
        if (statement.isTypeOnly) continue;
        const specifier = statement.moduleSpecifier?.text;
        if (specifier && !statement.exportClause) { const target = resolve(name, specifier); if (target) module.passesAll.push(target); }
        else if (ts.isNamedExports(statement.exportClause)) for (const item of statement.exportClause.elements) {
          if (item.isTypeOnly) continue;
          module.declared.add(item.name.text);
          if (specifier) add(specifier, (item.propertyName ?? item.name).text);
        } else { module.declared.add(statement.exportClause.name.text); add(specifier, null); }
      } else if (!erased(statement)) {
        if (ts.isExpressionStatement(statement)) module.effects = true;
        if (statement.name) module.declared.add(statement.name.text);
        for (const declaration of statement.declarationList?.declarations ?? []) bind(declaration.name);
      }
    }
    const visit = node => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const specifier = node.arguments[0];
        if (specifier && BUNDLED.get(name) === specifier.getText(source)) return;
        if (!specifier || !ts.isStringLiteralLike(specifier)) throw new Error(`${name} imports a computed address`);
        // const { a, b } = await import('…') names what it uses; any other form uses everything.
        const holder = ts.isAwaitExpression(node.parent) ? node.parent.parent : null;
        const names = holder && ts.isVariableDeclaration(holder) && ts.isObjectBindingPattern(holder.name) && holder.name.elements.every(item => !item.dotDotDotToken)
          ? holder.name.elements.map(item => (item.propertyName ?? item.name).text) : [null];
        for (const imported of names) add(specifier.text, imported);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return module;
  }

  const declaring = (name, imported, seen = new Set()) => {
    if (seen.has(name) || !CODE.test(name)) return null;
    seen.add(name);
    const module = read(name);
    if (module.declared.has(imported)) return name;
    for (const next of module.passesAll) { const found = declaring(next, imported, seen); if (found) return found; }
    return null;
  };

  /** A module used as a whole brings everything it passes on. */
  const whole = (name, seen = new Set()) => {
    if (seen.has(name) || !CODE.test(name)) return [name];
    seen.add(name);
    return [name, ...read(name).passesAll.flatMap(next => whole(next, seen))];
  };

  const reached = new Set(), queue = Object.keys(files).filter(name => CODE.test(name) && !name.startsWith(SHARED));
  while (queue.length) {
    const name = queue.pop();
    if (reached.has(name)) continue;
    reached.add(name);
    if (!CODE.test(name)) continue;
    for (const [target, imported] of read(name).imports) {
      if (imported === null) { queue.push(...whole(target)); continue; }
      // A name nothing declares is a type imported without the keyword.
      const found = declaring(target, imported);
      if (found) queue.push(found);
    }
  }
  return { reached, hasEffects: name => read(name).effects };
}
