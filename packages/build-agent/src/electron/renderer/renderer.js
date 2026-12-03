// Renders the agent's snapshot. Values from the portal are always set as text, never as HTML.
'use strict';

const app = document.getElementById('app');
const STATUS = { ready: 'Ready', busy: 'Busy', paused: 'Paused', deactivated: 'Deactivated', unavailable: 'Unavailable', revoked: 'Revoked', stopping: 'Stopping', stopped: 'Stopped' };
const KIND = { publication: 'Publication', media_preparation: 'Media preparation', static_verification: 'Verification', qualification: 'Engine check' };
const STAGE = { source: 'Downloading source', dependencies: 'Installing dependencies', sandbox: 'Preparing sandbox', media: 'Preparing media', extension_assets: 'Extension assets',
  rendering: 'Rendering pages', artifact: 'Uploading', verification: 'Verifying', uploader: 'Preparing uploader' };
let snapshot = null, form = { portal: '', scopeType: 'organization', name: '' }, busy = false, screen = 'main';

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value; else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'style') node.style.cssText = value; else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}
/** A portal button. Its id follows its label, so keyboard focus survives a redraw. */
let labels = new Map();
function button(attrs, label) {
  const count = (labels.get(label) ?? 0) + 1; labels.set(label, count);
  return el('button', { type: 'button', id: `button-${label}-${count}`, ...attrs, class: `btn ${attrs.class ?? ''}`.trim() }, label);
}
function open(next) { screen = next; if (next === 'setup') window.agent.setupDetect(); render(); }
const duration = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const ago = iso => { const t = typeof iso === 'number' ? iso : Date.parse(iso); if (!Number.isFinite(t)) return ''; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`; };
const sentence = text => /[.!?]$/.test(text) ? text : `${text}.`;
const gib = bytes => bytes ? `${Math.round(bytes / 1024 ** 3)} GiB` : '';
async function act(fn) { busy = true; render(); try { await fn(); } finally { busy = false; render(); } }

function siteName(siteId) { return snapshot?.agent?.queue?.find(item => item.site_id === siteId)?.site_name ?? siteId; }

function runnerCell(item) {
  const mine = snapshot.agent?.active?.some(build => build.task === item.task) || (item.runner?.agent_id && item.runner.agent_id === snapshot.credential?.agent_id);
  if (!item.runner) return el('span', { class: 'muted' }, item.held_until ? `Held for a computer until ${new Date(item.held_until).toLocaleTimeString()}` : 'Waiting');
  if (mine) return el('span', { class: 'runner me' }, 'This computer');
  if (item.runner.type === 'agent') return el('span', { class: 'runner' }, item.runner.name || 'Another computer');
  return el('span', { class: 'runner cloud' }, `Cloud (${item.runner.type === 'github' ? 'GitHub' : 'Cloudflare'})`);
}

function signInView() {
  const signing = snapshot.signing_in;
  form.portal ||= snapshot.settings.portal; form.scopeType = form.scopeType || snapshot.settings.scope_type;
  return el('section', { class: 'card signin' },
    el('p', { class: 'muted' }, 'Sign in with your Typeroll account. Organization owners and admins can let this computer build every Site enabled for local builds; Site admins can connect it to one Site.'),
    el('label', { for: 'portal' }, 'Typeroll portal'),
    el('input', { id: 'portal', type: 'url', value: form.portal, oninput: e => { form.portal = e.target.value; } }),
    el('label', {}, 'Build for'),
    el('div', { class: 'choice' }, ['organization', 'site'].map(type => el('label', {},
      el('input', { type: 'radio', name: 'scope', value: type, checked: form.scopeType === type, onchange: () => { form.scopeType = type; } }),
      ' ', type === 'organization' ? 'The Organization' : 'One Site',
      el('small', {}, type === 'organization' ? 'Every Site enabled for local builds' : 'You choose the Site when you approve')))),
    el('label', { for: 'name' }, 'Name of this computer'),
    el('input', { id: 'name', type: 'text', placeholder: 'Shown to your Organization', value: form.name, oninput: e => { form.name = e.target.value; } }),
    el('div', { class: 'row' },
      signing ? button({ onclick: () => window.agent.cancelSignIn() }, 'Cancel')
        : button({ class: 'primary', disabled: busy, onclick: () => act(async () => { const result = await window.agent.signIn(form); if (!result.ok) snapshot.error = result.error; }) }, 'Sign in with browser')));
}

function accountCard() {
  const c = snapshot.credential, sites = snapshot.agent?.settings?.enabled_sites;
  return el('section', { class: 'card' }, el('h2', {}, 'Signed in'),
    el('div', { class: 'big' }, c.org_name ?? c.org_id),
    el('div', { class: 'muted' }, c.site_id ? `Site: ${c.site_name ?? c.site_id}` : sites === 'all' ? 'All Sites enabled for local builds' : Array.isArray(sites) ? `${sites.length} Site(s) enabled for local builds` : 'Organization'),
    el('dl', { class: 'kv' }, el('dt', {}, 'Computer'), el('dd', {}, c.name), el('dt', {}, 'Portal'), el('dd', {}, c.portal.replace(/^https:\/\//, ''))),
    el('div', { class: 'row' }, button({ disabled: busy, onclick: () => act(() => window.agent.signOut()) }, 'Sign out')));
}

function engineCard() {
  const e = snapshot.engine, image = snapshot.image;
  const ok = e.ok && image.state === 'ready';
  const label = !e.installed && e.state === 'missing' ? 'No container engine found' : e.ok ? `${e.engine === 'podman' ? 'Podman' : 'Docker'} ${e.version ?? ''}` : e.state === 'checking' ? 'Checking…' : `${e.engine ?? 'Engine'} is not running`;
  return el('section', { class: 'card' }, el('h2', {}, 'Container engine'),
    el('div', { class: 'big' }, el('span', { class: `dot ${ok ? 'ok' : e.ok ? 'warn' : 'bad'}` }), label),
    el('div', { class: 'muted' }, e.ok ? [`${e.cpus ?? '?'} CPUs`, gib(e.memory), 'running'].filter(Boolean).join(' · ') : e.error ?? ''),
    el('dl', { class: 'kv' }, el('dt', {}, 'Image'), el('dd', {}, image.state === 'ready' ? `${image.tag} · ${image.platform ?? ''} · ready` : image.state === 'building' ? `Building ${image.tag ?? ''}…` : image.state === 'error' ? image.error : '—'),
      el('dt', {}, 'Sandbox'), el('dd', {}, snapshot.sandbox ? (snapshot.sandbox.sandbox === 'bubblewrap' ? 'Bubblewrap' : 'Unavailable') : '—')),
    snapshot.sandbox?.explanation ? el('p', { class: 'muted' }, snapshot.sandbox.explanation) : null,
    el('div', { class: 'row' }, button({ disabled: busy, onclick: () => act(() => window.agent.refreshEngine()) }, 'Check again'),
      button({ class: ok ? '' : 'primary', onclick: () => open('setup') }, ok ? 'Setup assistant' : 'Set up a container engine')));
}

const STEP = { pending: '○', running: '◐', done: '●', failed: '✕' };
const mbText = bytes => `${Math.round(bytes / 1024 ** 2)} MB`;

function commandBlock(command) {
  return el('div', { class: 'command' }, el('code', {}, command), button({ onclick: () => window.agent.copy(command) }, 'Copy'));
}

function environmentSummary(env) {
  const os = env.platform === 'darwin' ? 'macOS' : env.platform === 'win32' ? 'Windows' : env.distribution?.name ?? 'Linux';
  const rows = [['Computer', `${os} (${env.arch})`], ['Your account', env.admin.is_admin ? `Administrator (${env.admin.how})` : `Not an administrator (${env.admin.how})`],
    ['Container engines', env.engines.length ? env.engines.map(engine => `${engine.label}${engine.version ? ` ${engine.version}` : ''}: ${engine.running ? 'running' : 'stopped'}`).join(' · ') : 'None found']];
  if (env.wsl) rows.push(['WSL 2', env.wsl.installed ? `On (default version ${env.wsl.default_version ?? '?'})` : env.wsl.virtualization === 'disabled_in_firmware' ? 'Off; virtualization is off in firmware' : 'Off']);
  if (env.rootless) rows.push(['Rootless Podman', env.rootless.ready ? 'Ready (subordinate ids and newuidmap present)' : `Not ready (${[!env.rootless.subuid && 'no subuid', !env.rootless.subgid && 'no subgid', !env.rootless.newuidmap && 'no newuidmap'].filter(Boolean).join(', ')})`]);
  if (env.docker?.docker_group) rows.push(['Docker group', 'You are in the docker group, which is equivalent to root access.']);
  if (env.managed) rows.push(['Typeroll runtime', env.managed.running ? 'Installed and running' : env.managed.installed ? 'Installed, stopped' : 'Downloaded']);
  return el('dl', { class: 'kv' }, rows.flatMap(([key, value]) => [el('dt', {}, key), el('dd', {}, value)]));
}

function setupPathCard(entry, recommended, setup) {
  const running = setup.status === 'running' && setup.path === entry.id;
  const manual = entry.id.includes('ask-') ;
  const actionLabel = entry.id.startsWith('use:') || entry.id === 'managed' ? 'Use this' : entry.id.startsWith('start:') ? 'Start it' : entry.id === 'wsl:enable' ? 'Turn on WSL 2 (Windows asks for approval)'
    : entry.needs_admin ? 'Run (asks for your password)' : 'Install';
  return el('section', { class: `card setup-path ${recommended ? 'recommended' : ''}` },
    el('div', { class: 'build-head' }, el('div', {}, el('span', { class: 'title' }, entry.title), recommended ? el('span', { class: 'tag' }, 'Recommended') : null, entry.needs_admin ? el('span', { class: 'tag' }, 'Needs administrator') : null)),
    el('p', { class: 'muted' }, entry.summary),
    el('ol', { class: 'steps' }, entry.steps.map(step => el('li', {},
      el('span', { class: `step-state ${setup.steps?.[step.id] ?? ''}` }, setup.path === entry.id ? STEP[setup.steps?.[step.id] ?? 'pending'] : '○'), ' ', step.title,
      step.download ? el('span', { class: 'muted' }, ` · ${step.download.size} · SHA-256 ${step.download.sha256.slice(0, 12)}…`) : null,
      running && step.id === 'download' && setup.progress ? el('div', { class: 'bar' }, el('div', { style: `width:${Math.round(setup.progress.received / setup.progress.total * 100)}%` })) : null,
      running && step.id === 'download' && setup.progress ? el('div', { class: 'muted' }, `${mbText(setup.progress.received)} of ${mbText(setup.progress.total)}`) : null,
      step.command ? commandBlock(step.command) : null))),
    (entry.notes ?? []).map(note => el('p', { class: 'note' }, note)),
    entry.blocked_reason ? el('p', { class: 'muted' }, entry.blocked_reason) : null,
    el('div', { class: 'row' }, running ? button({ onclick: () => window.agent.setupCancel() }, 'Cancel')
      : manual ? button({ onclick: () => window.agent.copy((entry.notes ?? []).join('\n')) }, 'Copy message')
      : button({ class: recommended ? 'primary' : '', disabled: !entry.available || setup.status === 'running', onclick: () => window.agent.setupRun(entry.id) }, actionLabel)));
}

function setupScreen() {
  const setup = snapshot.setup;
  if (!setup || setup.status === 'detecting' || !setup.environment) return [];
  const sandbox = snapshot.sandbox;
  const result = setup.status === 'ready' || (sandbox && snapshot.engine.ok) ? (sandbox?.sandbox === 'bubblewrap'
    ? el('div', { class: 'notice ok' }, el('strong', {}, 'Ready · sandboxed builds'), ' · Bubblewrap runs inside the container, as on Typeroll Cloud. Rendering has no network access.')
    : sandbox ? el('div', { class: 'notice warn' }, el('strong', {}, 'No builds start'), ` · ${sentence(sandbox.explanation ?? sandbox.reason ?? 'The build sandbox could not be prepared')} The cloud engine builds instead.`) : null) : null;
  return [
    el('section', { class: 'card' }, el('h2', {}, 'This computer'),
      el('p', { class: 'muted' }, 'Nothing here asks for an administrator password unless you click a step that says so, and every such command is shown first.'),
      environmentSummary(setup.environment),
      el('div', { class: 'row' }, button({ disabled: setup.status === 'running', onclick: () => window.agent.setupDetect() }, 'Check again'))),
    result, setup.notice ? el('div', { class: 'notice' }, setup.notice) : null,
    setup.status === 'needs_restart' ? el('div', { class: 'notice warn' }, el('strong', {}, 'Restart needed'), ' · Restart Windows; setup continues when the app starts again.') : null,
    setup.status === 'failed' ? el('div', { class: 'banner' }, `Setup stopped: ${setup.error}`) : null,
    setup.status === 'manual' ? el('div', { class: 'notice' }, setup.notice ?? 'Run the command shown, then select Check again.') : null,
    ...setup.plan.paths.map(entry => setupPathCard(entry, entry.id === setup.plan.recommended, setup)),
  ].filter(Boolean);
}

function slotsCard() {
  const a = snapshot.agent, total = snapshot.settings.concurrency, used = a ? a.active.length : 0;
  return el('section', { class: 'card' }, el('h2', {}, 'This computer'),
    el('div', { class: 'big' }, a?.deactivated ? 'Deactivated' : a?.paused ? 'Paused' : `${Math.max(0, total - used)} of ${total} slots free`),
    el('div', { class: 'slots' }, Array.from({ length: total }, (_, i) => el('div', { class: `slot ${i < used ? 'used' : ''}` }))),
    el('div', { class: 'row' },
      el('span', { class: 'muted' }, 'Parallel builds'),
      el('span', { class: 'stepper' },
        el('button', { type: 'button', id: 'fewer', 'aria-label': 'Fewer parallel builds', disabled: busy || total <= 1, onclick: () => act(() => window.agent.setConcurrency(total - 1)) }, '−'),
        el('span', {}, total),
        el('button', { type: 'button', id: 'more', 'aria-label': 'More parallel builds', disabled: busy || total >= 8, onclick: () => act(() => window.agent.setConcurrency(total + 1)) }, '+')),
      a?.paused ? button({ class: 'primary', disabled: busy, onclick: () => act(() => window.agent.resume()) }, 'Resume')
        : button({ disabled: busy || !a, onclick: () => act(() => window.agent.pause()) }, 'Pause')),
    el('div', { class: 'muted', style: 'margin-top:8px' }, a?.paused ? 'Running builds finish; no new builds start.' : a?.last_heartbeat_at ? `Online · last contact ${ago(a.last_heartbeat_at)}` : 'Connecting…'));
}

/** Whether builds can be sandboxed here. Shown above the builds when they cannot: then none start. */
function sandboxNotice() {
  const sandbox = snapshot.sandbox;
  if (!sandbox) return null;
  if (sandbox.sandbox === 'bubblewrap') return el('div', { class: 'notice ok' }, el('strong', {}, 'Sandboxed builds'),
    ' · Each build step runs in bubblewrap inside the container, as on Typeroll Cloud. Rendering has no network access; other steps reach only the public internet.');
  return el('div', { class: 'notice warn' }, el('strong', {}, 'No builds start'),
    ` · ${sentence(sandbox.explanation ?? sandbox.reason ?? 'The build sandbox could not be prepared')} The cloud engine builds instead. `,
    el('a', { href: '#', onclick: event => { event.preventDefault(); open('setup'); } }, 'Open the setup assistant'));
}

const UPDATE = {
  disabled: state => state.reason ?? 'Automatic updates are off',
  idle: () => '', checking: () => 'Checking for updates…',
  up_to_date: () => 'Up to date',
  available: state => `Version ${state.version} is available: download it`,
  downloading: state => `Downloading ${state.version ?? 'update'}${state.progress ? ` · ${Math.round(state.progress * 100)}%` : ''}`,
  downloaded: state => `${state.version} downloaded`,
  waiting_for_builds: state => `Installing ${state.version} after running builds finish`,
  installing: state => `Restarting into ${state.version}…`,
  error: state => `Update failed: ${state.error}`,
};

/** This version is below the coordinator's minimum: it claims nothing until it updates. */
function updateNotice() {
  const gate = snapshot.version_gate, update = snapshot.update;
  if (!gate?.update_required) return null;
  return el('div', { class: 'notice warn' }, el('strong', {}, 'Update required'),
    ` · Version ${snapshot.app_version} is below the minimum ${gate.min_version ?? ''} this Typeroll server accepts, so this computer builds nothing until it updates.`,
    update && UPDATE[update.status] ? ` ${UPDATE[update.status](update)}.` : '',
    update?.status === 'available' ? [' ', el('a', { href: '#', onclick: event => { event.preventDefault(); window.agent.openRelease(); } }, 'Open the release page')] : null);
}

/** An Organization owner or admin deactivated this computer in the portal. */
function deactivatedNotice() {
  if (!snapshot.agent?.deactivated) return null;
  return el('div', { class: 'notice warn' }, el('strong', {}, 'Deactivated in the portal'), ' · This computer builds nothing until an Organization owner or admin activates it again. You stay signed in. ',
    el('a', { href: '#', onclick: event => { event.preventDefault(); window.agent.openPortal(); } }, 'Open portal'));
}

/** A newer release this copy will not install itself (Linux, or a copy that is not the signed release). */
function availableNotice() {
  const update = snapshot.update;
  if (update?.status !== 'available' || snapshot.version_gate?.update_required) return null;
  return el('div', { class: 'notice' }, el('strong', {}, `Version ${update.version} is available`),
    ` · ${update.notice ?? 'Download it from the release page.'} `,
    el('a', { href: '#', onclick: event => { event.preventDefault(); window.agent.openRelease(); } }, 'Open the release page'));
}

function activeBuilds() {
  const active = snapshot.agent?.active ?? [];
  return el('section', { class: 'card' }, el('h2', {}, `Building on this computer (${active.length})`),
    active.length ? el('div', { class: 'builds' }, active.map(build => el('div', {},
      el('div', { class: 'build-head' }, el('div', {}, el('span', { class: 'title' }, siteName(build.site_id)), el('span', { class: 'tag' }, KIND[build.kind] ?? build.kind)),
        el('span', { class: 'muted' }, `${STAGE[build.stage] ?? build.stage}`)),
      el('div', { class: 'bar' }, el('div', { style: `width:${Math.round((build.progress ?? 0) * 100)}%` })),
      el('div', { class: 'meta' }, el('span', {}, `${Math.round((build.progress ?? 0) * 100)}%`), el('span', {}, `Elapsed ${duration(build.elapsed_ms)}`)),
      el('pre', { class: 'log' }, (build.log ?? []).slice(-8).join('\n') || 'Starting container…'))))
      : el('div', { class: 'empty' }, snapshot.agent?.deactivated ? 'Deactivated.' : snapshot.agent?.paused ? 'Paused.' : 'Nothing is building here right now.'));
}

function queueTable() {
  const queue = snapshot.agent?.queue ?? [];
  return el('section', { class: 'card' }, el('h2', {}, 'Organization queue'),
    queue.length ? el('div', { class: 'table-wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ['Site', 'Kind', 'Status', 'Runner', 'Progress', 'Queued'].map(h => el('th', {}, h)))),
      el('tbody', {}, queue.map(item => el('tr', {},
        el('td', {}, item.site_name ?? item.site_id), el('td', {}, KIND[item.kind] ?? item.kind), el('td', {}, item.status === 'running' ? 'Running' : item.status === 'queued' ? 'Queued' : item.status),
        el('td', {}, runnerCell(item)),
        el('td', {}, item.status === 'running' ? [el('span', { class: 'mini' }, el('div', { style: `width:${Math.round((item.progress ?? 0) * 100)}%` })), STAGE[item.stage] ?? item.stage ?? ''] : '—'),
        el('td', { class: 'muted' }, ago(item.queued_at)))))))
      : el('div', { class: 'empty' }, 'The queue is empty.'));
}

/** What is in progress right now, or null. The T-wheel animation runs exactly while this returns something. */
function workInProgress() {
  const { update, setup, image, engine, agent } = snapshot;
  if (update?.status === 'installing') return { title: 'Updating', detail: `The app restarts into version ${update.version}.` };
  if (snapshot.signing_in) return { title: 'Waiting for your approval', detail: 'Approve this computer in your browser.' };
  if (setup?.status === 'running') return { title: 'Setting up', detail: setup.plan?.paths.find(entry => entry.id === setup.path)?.title ?? 'Preparing a container engine.' };
  if (image.state === 'building') return { title: 'Preparing', detail: 'Building the container image this computer uses for every build.' };
  const active = agent?.active ?? [];
  if (active.length) {
    const sites = [...new Set(active.map(build => siteName(build.site_id)))];
    return { title: active.length === 1 ? 'Building' : `${active.length} builds running`, detail: sites.join(', ') };
  }
  if (screen === 'setup' && (!setup?.environment || setup.status === 'detecting')) return { title: 'Checking', detail: 'Looking at this computer.' };
  if (engine.state === 'checking') return { title: 'Checking', detail: 'Looking for a container engine.' };
  return null;
}

const setText = (id, text) => { const node = document.getElementById(id); if (node.textContent !== text) node.textContent = text; };

function renderSidebar() {
  const state = snapshot.signed_in ? (snapshot.agent?.state ?? 'unavailable') : null;
  document.getElementById('status').className = `status ${state ?? ''}`;
  setText('status', state ? STATUS[state] ?? state : 'Signed out');
  for (const [id, name] of [['nav-main', 'main'], ['nav-setup', 'setup']]) {
    const link = document.getElementById(id);
    link.classList.toggle('active', screen === name);
    if (screen === name) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  setText('nav-main', snapshot.signed_in ? 'Builds' : 'Connect');
  document.getElementById('nav-portal').hidden = !snapshot.signed_in;
  const account = snapshot.credential;
  document.getElementById('account').hidden = !account;
  if (account) {
    const name = account.org_name ?? account.org_id;
    setText('avatar', name.slice(0, 1).toUpperCase()); setText('account-name', name); setText('account-meta', account.name ?? '');
  }
  setText('version', `Version ${snapshot.app_version}`);
  const update = snapshot.update, text = update && UPDATE[update.status] ? UPDATE[update.status](update) : '';
  const action = update?.status === 'available' ? () => window.agent.openRelease() : update?.status === 'up_to_date' || update?.status === 'error' ? () => window.agent.checkUpdates() : null;
  const node = document.getElementById('update');
  setText('update', text); node.className = `update ${update?.status ?? ''}`; node.onclick = action; node.disabled = !action;
  node.title = update?.status === 'available' ? `${update.notice ?? ''} Opens the release page.`.trim() : action ? 'Click to check again' : '';
}

function renderWork() {
  const work = workInProgress(), panel = document.getElementById('work');
  panel.hidden = !work;
  if (work) { setText('work-title', work.title); setText('work-detail', work.detail); }
}

function render() {
  if (!snapshot) return;
  labels = new Map();
  renderSidebar(); renderWork();
  setText('title', screen === 'setup' ? 'Container engine' : snapshot.signed_in ? 'Builds' : 'Connect this computer');
  setText('subtitle', screen === 'setup' ? 'Builds run in a Linux container on this computer' : snapshot.signed_in ? 'Builds your Organization’s publications on this computer' : 'Let your own computer build your publications');
  const error = snapshot.error ?? snapshot.agent?.last_error ?? (snapshot.engine.ok ? null : snapshot.signed_in ? snapshot.engine.error : null);
  document.getElementById('banner').hidden = !error; setText('banner', error ?? '');
  const focused = document.activeElement?.id, sandboxed = snapshot.sandbox?.sandbox === 'bubblewrap';
  app.replaceChildren(...(screen === 'setup' ? setupScreen()
    : snapshot.signed_in ? [updateNotice(), deactivatedNotice(), availableNotice(), sandboxed ? null : sandboxNotice(), activeBuilds(), queueTable(), sandboxed ? sandboxNotice() : null, el('div', { class: 'cards' }, slotsCard(), engineCard(), accountCard())].filter(Boolean)
      : [signInView(), el('div', { class: 'signin' }, engineCard())]));
  for (const log of app.querySelectorAll('.log')) log.scrollTop = log.scrollHeight;
  if (focused && document.activeElement?.id !== focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

document.getElementById('nav-main').addEventListener('click', () => open('main'));
document.getElementById('nav-setup').addEventListener('click', () => open('setup'));
document.getElementById('nav-portal').addEventListener('click', () => window.agent.openPortal());

window.agent.onChange(next => { snapshot = next; render(); });
window.agent.snapshot().then(next => { snapshot = next; if (new URLSearchParams(location.search).has('setup') || next.setup?.status === 'running') screen = 'setup'; render(); });
setInterval(() => { if (snapshot?.agent?.active?.length) { for (const build of snapshot.agent.active) build.elapsed_ms += 1000; render(); } }, 1000);
