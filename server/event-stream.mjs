import { STATUS_CODES } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

const MAX_PENDING_BYTES = 2 * 1024 * 1024;
const HEARTBEAT_MS = 15_000;

export function serveEventStream(res, streams, subscribe) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store',
    'Connection': 'keep-alive', 'X-Accel-Buffering': 'no',
  });
  function writable() {
    if (res.destroyed || res.writableEnded) return false;
    if (res.writableLength <= MAX_PENDING_BYTES) return true;
    res.destroy();
    return false;
  }
  const heartbeat = setInterval(() => { if (writable()) res.write(': keepalive\n\n'); }, HEARTBEAT_MS);
  streams.add(res);
  res.on('error', () => res.destroy());
  res.once('close', () => { clearInterval(heartbeat); streams.delete(res); });
  res.write('retry: 2000\n\n');
  subscribe((type, data) => {
    if (writable()) res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  }, cleanup => res.once('close', cleanup));
}

// 浏览器的实时订阅走独立的 WebSocket，给同源 HTTP 留出加载页面和保存图表的连接。
export function attachEventSockets(server, access, subscriptionFor) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    const reject = status => {
      socket.once('error', () => socket.destroy());
      socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (!access.allowed(req)) return reject(403);
    if (!access.principal(req)) return reject(401);
    let subscribe;
    try { subscribe = subscriptionFor(new URL(req.url, 'http://localhost')); }
    catch (error) { return reject(error.status || 400); }
    if (!subscribe) return reject(404);
    sockets.handleUpgrade(req, socket, head, ws => {
      let alive = true;
      const heartbeat = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (!alive) return ws.terminate();
        alive = false;
        ws.ping();
      }, HEARTBEAT_MS);
      ws.on('pong', () => { alive = true; });
      ws.once('close', () => clearInterval(heartbeat));
      ws.on('error', () => ws.terminate());
      ws.on('message', () => ws.close(1008)); // 此通道只发送事件，写操作仍走原有 HTTP 接口。
      try {
        subscribe((type, data) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (ws.bufferedAmount > MAX_PENDING_BYTES) return ws.terminate();
          ws.send(`${type}\n${JSON.stringify(data)}`);
        }, cleanup => ws.once('close', cleanup));
      } catch { ws.close(1011); }
    });
  });
  return () => { for (const ws of sockets.clients) ws.terminate(); sockets.close(); };
}
