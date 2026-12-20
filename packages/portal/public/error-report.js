// Errors in the portal's own pages, sent to the portal's error log
// (docs/error-logging.md). Only what failed and where in the code: never field
// values, page content or the full address.
(() => {
  const own = document.currentScript?.dataset ?? {};
  const seen = new Set();
  const place = value => { try { const url = new URL(value, location.href); return url.origin === location.origin ? url.pathname : url.origin; } catch { return undefined; } };
  const send = report => {
    const key = `${report.kind}:${report.message}:${report.source ?? ''}:${report.line ?? ''}`;
    // One page that keeps failing the same way is one error.
    if (seen.has(key) || seen.size >= 10) return;
    seen.add(key);
    fetch('/api/client-errors', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...report, route: own.route, site_id: own.site }) }).catch(() => {});
  };
  // Browser extensions run in the page too; their errors are not the portal's.
  const foreign = text => /(?:chrome|moz|safari-web|safari)-extension:\/\//.test(text ?? '');
  addEventListener('error', event => {
    const target = event.target;
    if (target instanceof HTMLScriptElement || target instanceof HTMLLinkElement) {
      const source = target.src || target.href;
      if (!foreign(source)) send({ kind: 'resource', message: 'A script or style sheet did not load', source: place(source) });
      return;
    }
    // Other elements (an image, a video) show their own failure; cross-origin scripts report nothing usable.
    if (!(event instanceof ErrorEvent) || (!event.error && event.message === 'Script error.')) return;
    if (/^ResizeObserver loop/.test(event.message) || foreign(event.filename) || foreign(event.error?.stack)) return;
    send({ kind: 'error', name: event.error?.name, message: event.message, source: place(event.filename), line: event.lineno, column: event.colno, stack: event.error?.stack });
  }, true);
  addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    // Leaving a page cancels its requests.
    if (reason?.name === 'AbortError' || foreign(reason?.stack)) return;
    send({ kind: 'rejection', name: reason?.name, message: String(reason?.message ?? reason), stack: reason?.stack });
  });
})();
