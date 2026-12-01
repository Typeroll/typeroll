import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import Faye from 'faye-websocket';
import WebSocket, { WebSocketServer } from 'ws';

// Firebase's existing Faye consumer and Miniflare's ws must still interoperate
// after their security updates. Every connection stays on an ephemeral loopback
// port: no DNS, Firebase service, external server or credentials are involved.
for (const fayeIsClient of [true, false]) {
  test(`${fayeIsClient ? 'Faye client → ws server' : 'ws client → Faye server'} preserves RFC6455 messages and control frames`, { timeout: 10000 }, async t => {
    const peers = new Set(), transports = new Set();
    const server = createServer((_request, response) => response.writeHead(404).end());
    const wsServer = fayeIsClient ? new WebSocketServer({ noServer: true }) : null;
    const event = (emitter, name) => once(emitter, name, { signal: t.signal });
    const opened = peer => peer.readyState === 1 ? Promise.resolve() : event(peer, 'open');
    server.on('connection', socket => {
      transports.add(socket);
      socket.once('close', () => transports.delete(socket));
    });
    t.after(async () => {
      for (const peer of peers) {
        if (peer instanceof WebSocket) peer.terminate();
        // Faye has no terminate API; destroy its owned transport so a failed
        // handshake cannot leave its 30-second graceful-close timer running.
        else peer._stream?.destroy();
      }
      for (const socket of transports) socket.destroy();
      await Promise.all([
        wsServer ? new Promise(resolve => wsServer.close(resolve)) : Promise.resolve(),
        server.listening ? new Promise(resolve => server.close(resolve)) : Promise.resolve(),
      ]);
    });

    const accepted = Promise.withResolvers();
    server.on('upgrade', (request, socket, head) => {
      try {
        assert.equal(request.method, 'GET');
        assert.equal(request.url, '/dependency-compatibility');
        assert.equal(request.headers.upgrade.toLowerCase(), 'websocket');
        assert.match(request.headers.connection.toLowerCase(), /\bupgrade\b/);
        assert.equal(request.headers['sec-websocket-version'], '13');
        const accept = peer => {
          peers.add(peer);
          accepted.resolve({ peer, opened: opened(peer) });
        };
        if (wsServer) wsServer.handleUpgrade(request, socket, head, accept);
        else accept(new Faye(request, socket, head, ['typeroll-probe']));
      } catch (error) {
        socket.destroy();
        accepted.reject(error);
      }
    });
    const listening = event(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    const address = server.address();
    assert.equal(address.address, '127.0.0.1');
    const url = `ws://127.0.0.1:${address.port}/dependency-compatibility`;
    const client = fayeIsClient ? new Faye.Client(url, ['typeroll-probe']) : new WebSocket(url, ['typeroll-probe']);
    peers.add(client);
    const clientOpened = opened(client);
    const connection = await accepted.promise, remote = connection.peer;
    await Promise.all([clientOpened, connection.opened]);
    assert.equal(client.protocol, 'typeroll-probe');
    assert.equal(remote.protocol, 'typeroll-probe');

    const received = async (peer, pending, payload) => {
      const [message, binary] = await pending;
      const data = peer instanceof WebSocket ? message : message.data;
      if (Buffer.isBuffer(payload)) {
        if (peer instanceof WebSocket) assert.equal(binary, true);
        assert(Buffer.isBuffer(data));
        assert.deepEqual(data, payload);
      } else {
        if (peer instanceof WebSocket) assert.equal(binary, false);
        else assert.equal(typeof data, 'string');
        assert.equal(Buffer.isBuffer(data) ? data.toString('utf8') : data, payload);
      }
    };
    for (const [sender, receiver] of [[client, remote], [remote, client]]) {
      for (const payload of ['Typeroll åäö 🐳', Buffer.from([0, 1, 127, 128, 255])]) {
        const pending = event(receiver, 'message');
        sender.send(payload);
        await received(receiver, pending, payload);
      }
    }
    const faye = fayeIsClient ? client : remote, ws = fayeIsClient ? remote : client;
    const fragment = event(faye, 'message');
    ws.send('Fragmented åäö ', { fin: false });
    ws.send('🐳', { fin: true });
    await received(faye, fragment, 'Fragmented åäö 🐳');

    const ping = event(ws, 'ping');
    const acknowledgement = new Promise((resolve, reject) => {
      if (!faye.ping('faye-ping', resolve)) reject(Error('Faye rejected an open-connection ping'));
    });
    assert.equal((await ping)[0].toString(), 'faye-ping');
    await acknowledgement;
    const pong = event(ws, 'pong');
    ws.ping('ws-ping');
    assert.equal((await pong)[0].toString(), 'ws-ping');

    const closed = Promise.all([event(client, 'close'), event(remote, 'close')]);
    client.close(1000, 'probe-complete');
    for (const [index, args] of (await closed).entries()) {
      const peer = index === 0 ? client : remote;
      const code = peer instanceof WebSocket ? args[0] : args[0].code;
      const reason = peer instanceof WebSocket ? args[1].toString() : args[0].reason;
      assert.equal(code, 1000);
      assert.equal(reason, 'probe-complete');
    }
  });
}
