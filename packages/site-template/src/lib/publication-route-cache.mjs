import fs from 'node:fs/promises';
import path from 'node:path';
import { digest, routeFingerprint, validCacheEntry, domainRouteFingerprint, canRebaseCache, replaceRenderOrigins, inspectRenderCache, MAX_RENDER_CACHE_BYTES, RENDER_CACHE_INPUT_FILE } from './publication-render-cache.mjs';
import { createDependencyMatcher, refreshDependencies } from './publication-dependencies.mjs';

let input;
export async function readRenderCacheInput(directory) {
  return fs.readFile(path.join(directory, 'input.json'), 'utf8').then(JSON.parse).then(async value => {
    // Older frozen renderers supplied inline JSON. New publications pass the
    // original compressed snapshot, avoiding a second full-HTML serialization.
    if (!Object.hasOwn(value, 'cache_file')) return value;
    const cold = { ...value, cache: null, cache_snapshot_sha256: null };
    if (value.cache_file !== RENDER_CACHE_INPUT_FILE || !/^[a-f0-9]{64}$/.test(value.cache_snapshot_sha256 ?? '')) return cold;
    try {
      const file = path.join(path.dirname(directory), RENDER_CACHE_INPUT_FILE);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_RENDER_CACHE_BYTES) return cold;
      const bytes = await fs.readFile(file);
      if (bytes.length > MAX_RENDER_CACHE_BYTES || digest(bytes) !== value.cache_snapshot_sha256) return cold;
      const inspected = inspectRenderCache(bytes);
      return inspected.cache ? { ...value, cache: inspected.cache } : cold;
    } catch { return cold; }
  });
}
export async function renderCacheInput() {
  const directory = process.env.TYPEROLL_RENDER_CACHE_WORK;
  if (!directory) return null;
  input ??= readRenderCacheInput(directory);
  return input;
}
export async function writeRouteReceipt(receipt) {
  await fs.writeFile(path.join(process.env.TYPEROLL_RENDER_CACHE_WORK, digest(receipt.pathname) + '.json'), JSON.stringify(receipt));
}
export async function selectChangedRoutes(routes, resolvers, trailingSlash) {
  const input = await renderCacheInput();
  if (!input) return routes;
  const base = process.env.TYPEROLL_SITE_URL;
  await fs.writeFile(path.join(path.dirname(process.env.TYPEROLL_RENDER_CACHE_WORK), 'routes.json'), JSON.stringify(routes.map(route => {
    const pathname = new URL(encodeURI(route.params.slug ? `/${route.params.slug}${trailingSlash === 'never' ? '' : '/'}` : '/'), base).pathname;
    const page = route.props.page;
    const canonical = page.canonical_url || new URL(pathname, base).href;
    const parents = (route.props.breadcrumbs ?? []).filter(crumb => !crumb.current && crumb.href !== '/');
    return { pathname, page_id: page.id, canonical, nofollow: page.nofollow === true, breadcrumbs: pathname === '/' ? [] : [
      { item: new URL('/', base).href }, ...parents.map(crumb => ({ item: new URL(crumb.href, base).href })), { item: canonical },
    ], ...(route.props.category_conflicts?.length ? { category_conflicts: route.props.category_conflicts } : {}) };
  })));
  const changed = [];
  const dependenciesMatch = createDependencyMatcher(resolvers);
  for (const route of routes) {
    const rawPath = route.params.slug ? `/${route.params.slug}${trailingSlash === 'never' ? '' : '/'}` : '/';
    const pathname = new URL(encodeURI(rawPath), 'https://publication.invalid').pathname;
    const previous = input.cache?.routes?.[pathname];
    const fingerprint = routeFingerprint(input.plan, pathname, route.props);
    if (validCacheEntry(previous, fingerprint) && dependenciesMatch(previous.dependencies)) {
      await writeRouteReceipt(/^[a-f0-9]{64}$/.test(input.cache_snapshot_sha256 ?? '')
        ? { pathname, reused: true, reason: 'unchanged', cache_reference: { snapshot_sha256: input.cache_snapshot_sha256,
          html_sha256: previous.sha256, fingerprint, dependency_hash: previous.dependencyHash } }
        : { ...previous, pathname, reused: true, reason: 'unchanged' });
    } else if (canRebaseCache(input.cache, input.plan) && previous?.domain_fingerprint === domainRouteFingerprint(input.plan, pathname, route.props) && validCacheEntry(previous, previous.fingerprint)) {
      try {
        const html = replaceRenderOrigins(previous.html, input.cache.origins, input.plan.origins);
        const dependencies = refreshDependencies(previous.dependencies, resolvers, input.cache.origins, input.plan.origins, replaceRenderOrigins);
        await writeRouteReceipt({ ...previous, pathname, html, sha256: digest(html), fingerprint,
          domain_fingerprint: domainRouteFingerprint(input.plan, pathname, route.props), dependencies, dependencyHash: digest(dependencies), reused: true, reason: 'origins_rebased' });
      } catch { changed.push(route); }
    } else changed.push(route);
  }
  // A batched publication renders its changed routes over several build runs:
  // this run renders the first `portion` of them, in route order, and defers
  // the rest. Deferred routes are neither rendered nor emitted and get no
  // receipt, so the next run finds them changed and renders them, while the
  // routes rendered here reach it through the render cache.
  const portion = Number(process.env.TYPEROLL_RENDER_PORTION ?? '');
  if (Number.isSafeInteger(portion) && portion > 0) {
    const selected = changed.slice(0, portion);
    await fs.writeFile(path.join(path.dirname(process.env.TYPEROLL_RENDER_CACHE_WORK), 'render-portion.json'), JSON.stringify({
      format: 1, limit: portion, routes: routes.length, changed: changed.length, rendered: selected.length, deferred: changed.length - selected.length }));
    return selected;
  }
  return changed;
}
