// A fake coordinator, build storage and Pages candidate on one HTTPS port,
// inside an internal Docker network with no route to the internet.
import fs from 'node:fs';
import https from 'node:https';

const config = JSON.parse(fs.readFileSync('/smoke/config.json', 'utf8'));
const sources = Object.fromEntries(config.jobs.map(job => [job.name, Buffer.from(job.source_base64, 'base64')]));
let artifact = null;
const send = (response, status, body, type = 'application/json') => { response.writeHead(status, { 'Content-Type': type }); response.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };

https.createServer({ key: fs.readFileSync('/smoke/server.key'), cert: fs.readFileSync('/smoke/server.pem') }, async (request, response) => {
  const chunks = []; for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks), host = request.headers.host?.split(':')[0], url = new URL(request.url, `https://${host}`);
  const job = config.jobs.find(candidate => request.headers.authorization === `Bearer ${candidate.token}`);
  const entry = { method: request.method, host, path: url.pathname, authorization_ok: Boolean(job), job: job?.name };
  if (host === 'coordinator.typeroll.test') {
    const input = body.length ? JSON.parse(body) : {};
    Object.assign(entry, { revision_ok: input.revision === config.revision, lease_ok: Boolean(job) && input.key === job.key && input.lease_id === job.lease_id,
      body: { ...input, revision: undefined, key: undefined, lease_id: undefined, seo_report: input.seo_report ? { passed: input.seo_report.passed } : undefined, build_report: undefined, diagnostic: input.diagnostic } });
    console.log('SMOKE_REQUEST ' + JSON.stringify(entry));
    if (!entry.authorization_ok || !entry.revision_ok || !entry.lease_ok) return send(response, 409, { error: 'lease' });
    const action = url.pathname.split('/').pop();
    if (action === 'upload') return send(response, 200, { artifact_url: `https://${config.storage}/artifact`, content_type: 'application/octet-stream' });
    if (action === 'complete') { entry.artifact_matches = artifact && input.sha256 === (await import('node:crypto')).createHash('sha256').update(artifact).digest('hex'); console.log('SMOKE_COMPLETE ' + JSON.stringify({ artifact_matches: entry.artifact_matches, bytes: artifact?.length })); return send(response, 200, {}); }
    return send(response, 200, {});
  }
  console.log('SMOKE_REQUEST ' + JSON.stringify(entry));
  if (host === config.storage && request.method === 'GET' && url.pathname.startsWith('/source/') && sources[url.pathname.slice(8)]) return send(response, 200, sources[url.pathname.slice(8)], 'application/octet-stream');
  if (host === config.storage && request.method === 'PUT' && url.pathname === '/artifact') {
    artifact = body;
    const network = /SMOKE_NETWORK(\{.*?\})END/.exec(body.toString('latin1'))?.[1];
    if (network) console.log('SMOKE_NETWORK ' + network);
    return send(response, 200, '');
  }
  if (host === config.candidate && url.pathname === '/') return send(response, 200, config.page, 'text/html');
  return send(response, 404, 'not found', 'text/plain');
}).listen(443, () => console.log('SMOKE_READY'));
