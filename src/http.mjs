import http from 'node:http';
import { once } from 'node:events';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

export async function serve(createServer, preferred) {
  process.once('disconnect', () => process.exit(0));
  if (!process.connected) process.exit(0);
  process.send({ ready:true });
  const [route] = await once(process, 'message');
  const listener = http.createServer(async (req, res) => {
    const host = '127.0.0.1:' + listener.address().port;
    if (req.headers.host !== host || req.headers.origin || req.url !== route) {
      res.writeHead(403).end(); return;
    }
    if (req.method !== 'POST') { res.writeHead(405, { Allow:'POST' }).end(); return; }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = createServer();
    res.once('close', () => server.close().catch(() => {}));
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
      if (res.statusCode < 300 && process.connected) process.send({ activity: Date.now() });
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  for (const port of [preferred, 0]) {
    try {
      listener.listen(port, '127.0.0.1');
      await once(listener, 'listening');
      process.send({ port: listener.address().port });
      return;
    } catch (err) {
      if (!port || !['EADDRINUSE','EACCES'].includes(err.code)) throw err;
    }
  }
}
