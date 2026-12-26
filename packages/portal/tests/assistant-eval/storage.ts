import { createServer, type Server } from 'node:http';
import type { test as base } from '@playwright/test';

// Object storage for the Organization's media, kept in memory and served at
// the address the evaluation Worker is given (playwright.assistant-eval.config.ts).

export function useDraftStorage(test: typeof base): void {
  const objects = new Map<string, { body: Buffer; type: string }>();
  let storage: Server;

  test.beforeAll(async () => {
    storage = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => {
        const key = decodeURIComponent(new URL(request.url!, 'http://storage').pathname);
        const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,PUT,HEAD,DELETE', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'etag' };
        if (request.method === 'OPTIONS') { response.writeHead(204, cors).end(); return; }
        if (request.method === 'PUT') {
          const source = request.headers['x-amz-copy-source'];
          const copied = typeof source === 'string' ? objects.get(decodeURIComponent(source.startsWith('/') ? source : `/${source}`)) : undefined;
          objects.set(key, copied ?? { body: Buffer.concat(chunks), type: String(request.headers['content-type'] ?? 'application/octet-stream') });
          response.writeHead(200, { ...cors, etag: '"eval"', 'content-type': 'application/xml' }).end(typeof source === 'string' ? '<CopyObjectResult><ETag>"eval"</ETag></CopyObjectResult>' : '');
          return;
        }
        // DeleteObjects: every named key is removed.
        if (request.method === 'POST' && new URL(request.url!, 'http://storage').searchParams.has('delete')) {
          const bucket = key.replace(/\/$/, '');
          for (const [, name] of Buffer.concat(chunks).toString().matchAll(/<Key>([^<]+)<\/Key>/g)) objects.delete(`${bucket}/${name.replace(/&amp;/g, '&')}`);
          response.writeHead(200, { ...cors, 'content-type': 'application/xml' }).end('<DeleteResult></DeleteResult>');
          return;
        }
        if (request.method === 'DELETE') { objects.delete(key); response.writeHead(204, cors).end(); return; }
        const held = objects.get(key);
        if (!held) { response.writeHead(404, { ...cors, 'content-type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>'); return; }
        response.writeHead(200, { ...cors, 'content-type': held.type, 'content-length': String(held.body.length), etag: '"eval"', 'last-modified': new Date().toUTCString() });
        response.end(request.method === 'HEAD' ? undefined : held.body);
      });
    });
    await new Promise<void>(resolve => storage.listen(4330, '127.0.0.1', resolve));
  });

  test.afterAll(async () => {
    await new Promise(resolve => storage.close(resolve));
  });
}
