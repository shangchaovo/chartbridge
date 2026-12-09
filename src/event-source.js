// 普通 HTTP 请求与 WebSocket 分开占用连接。旧服务或不支持升级的代理仍可使用 SSE。
export function openEventSource(path, eventTypes) {
  if (typeof window === 'undefined' || !window.WebSocket) return new EventSource(path);
  const url = new URL(path, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const source = new EventTarget();
  let socket, fallback, retry;
  let connected = false, closed = false;

  function useSse() {
    fallback = new EventSource(path);
    fallback.onopen = () => source.onopen?.();
    fallback.onerror = () => source.onerror?.();
    for (const type of eventTypes) {
      fallback.addEventListener(type, event => source.dispatchEvent(new MessageEvent(type, {data: event.data})));
    }
  }
  function connect() {
    try { socket = new window.WebSocket(url); } catch { useSse(); return; }
    socket.onopen = () => { connected = true; source.onopen?.(); };
    socket.onmessage = event => {
      if (closed || typeof event.data !== 'string') return;
      const split = event.data.indexOf('\n');
      if (split < 1) return;
      source.dispatchEvent(new MessageEvent(event.data.slice(0, split), {data: event.data.slice(split + 1)}));
    };
    socket.onclose = () => {
      if (closed) return;
      if (!connected) { useSse(); return; }
      source.onerror?.();
      retry = setTimeout(connect, 2000);
    };
  }
  source.close = () => {
    closed = true;
    clearTimeout(retry);
    socket?.close();
    fallback?.close();
  };
  connect();
  return source;
}
