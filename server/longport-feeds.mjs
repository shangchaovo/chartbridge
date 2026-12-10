// 长桥（Longbridge/Longport）OpenAPI 行情只读接入：港美股实时报价推送 + 原生多周期 K 线。
// 协议按官方开源实现自移植（帧格式/protobuf/签名），凭据读 longport_bridge/keys.json（90 天 Token）。
// 仅调用行情命令（鉴权 2/心跳 1/订阅 6/退订 7/K 线 19/历史 27）；不触碰任何交易接口。
// 无凭据或代理不可达时整条源自动缺席，不阻塞其他行情。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import https from 'node:https';
import zlib from 'node:zlib';
import WebSocket from 'ws';
import { MarketDataError } from './market-data.mjs';
import { proxyFromEnv, createTunnelAgent } from './exchange-feeds.mjs';

const TIMEOUT_MS = 12_000;
const region = process.env.LONGBRIDGE_REGION || (Intl.DateTimeFormat().resolvedOptions().timeZone==='Asia/Shanghai'?'cn':'hk');
const domain = region==='cn' ? 'longbridge.cn' : 'longbridge.com';
const HTTP_HOST = 'https://openapi.'+domain;
const WS_HOSTNAME = 'openapi-quote.'+domain;
const WS_URL = `wss://${WS_HOSTNAME}/v2?version=1&codec=1&platform=9`;
// 凭据在独立工程 longport_bridge（Token 具备下单权限,绝不在日志/错误里物化本体）。
const KEYS_PATH = 'D:/Projects/longport_bridge/keys.json';

const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const numberOrNull = value => finite(value) ? Number(value) : null;

// 命令码（官方 quote/pull 文档,与 lp_ws.py 实测一致）
const CMD_HEARTBEAT = 1, CMD_AUTH = 2, CMD_SUBSCRIBE = 6, CMD_UNSUBSCRIBE = 7;
const CMD_CANDLE = 19, CMD_HISTORY_CANDLE = 27;
const PUSH_QUOTE = 101;
// 周期码与图表 8 周期对齐;60m 原生即 1h 桶（美股 09:30 起算,按源披露不做交易所对齐）。
export const LP_PERIODS = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1000, '1w': 2000 };
const PERIOD_MS = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000, '1w': 604_800_000 };

// 图表符号 LONGPORT:AAPL → 长桥 AAPL.US；LONGPORT:00700 → 00700.HK（港股后缀 .HK,前导零必须保留）。
export const isLongportSymbol = symbol => /^LONGPORT:[A-Z0-9.]{1,16}$/.test(symbol);
export const longportCode = symbol => {
  if (!isLongportSymbol(symbol)) return null;
  const body = symbol.slice(9);
  if (/^[A-Z]{1,8}$/.test(body)) return `${body}.US`;
  if (/^\d{1,10}$/.test(body)) return `${body.padStart(5, '0')}.HK`;
  return /^[A-Z]{1,8}\.US$/.test(body) || /^\d{5}\.HK$/.test(body) || /^(SH|SZ)\d{6}$/.test(body) ? body : null;
};
export const longportSymbol = code => {
  if (typeof code !== 'string') return null;
  if (/^([A-Z]{1,8})\.US$/.test(code)) return `LONGPORT:${code.slice(0, -3)}`;
  if (/^(\d{5})\.HK$/.test(code)) return `LONGPORT:${code.slice(0, 5).replace(/^0+(?=\d)/, '')}`;
  if (/^(SH|SZ)\d{6}$/.test(code)) return `LONGPORT:${code}`;
  return null;
};

export async function loadKeys(path = KEYS_PATH) {
  try {
    const keys = JSON.parse(await fs.readFile(path, 'utf8'));
    const appKey = String(keys.app_key || '').trim();
    const appSecret = String(keys.app_secret || '').trim();
    const token = String(keys.access_token || '').trim();
    return appKey && appSecret && token ? { appKey, appSecret, token } : null;
  } catch { return null; }
}

// 官方 how-to-access-api 签名:canonical = METHOD|uri|params|authorization:…\nx-api-key:…\nx-timestamp:…\n|…|
export function signatureHeaders(keys, method, uri, query, timestamp = (Date.now() / 1000).toFixed(3)) {
  const canonical = `${method.toUpperCase()}|${uri}|${query}|authorization:${keys.token}\nx-api-key:${keys.appKey}\nx-timestamp:${timestamp}\n|authorization;x-api-key;x-timestamp|`;
  const signString = `HMAC-SHA256|${crypto.createHash('sha1').update(canonical).digest('hex')}`;
  const signature = crypto.createHmac('sha256', keys.appSecret).update(signString).digest('hex');
  return { 'X-Api-Key': keys.appKey, Authorization: keys.token, 'X-Timestamp': timestamp,
    'X-Api-Signature': `HMAC-SHA256 SignedHeaders=authorization;x-api-key;x-timestamp, Signature=${signature}` };
}

// 本机到 openapi 主机直连不通（实测 0.6–1.1s 失败），走环境代理 CONNECT 隧道;无代理配置时直连。
// 统一返回 { status, json() } 形状,屏蔽 fetch Response 与 node:http ClientResponse 的差异。
async function tunnelRequest(url, headers) {
  const { hostname, port } = new URL(url);
  const proxy = proxyFromEnv();
  if (!proxy) {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: response.status, json: () => response.json() };
  }
  return await new Promise((resolve, reject) => {
    const agent = createTunnelAgent(hostname, Number(port) || 443, proxy);
    const request = https.request(url, { agent, headers, signal: AbortSignal.timeout(TIMEOUT_MS) }, incoming => {
      const chunks = [];
      incoming.on('data', chunk => chunks.push(chunk));
      incoming.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: incoming.statusCode, json: async () => JSON.parse(text) });
      });
      incoming.on('error', reject);
    });
    request.once('error', reject);
    request.end();
  });
}

export async function lpRequest(keys, method, uri, params = {}) {
  const query = new URLSearchParams(params).toString();
  let response;
  try {
    response = await tunnelRequest(`${HTTP_HOST}${uri}${query ? `?${query}` : ''}`, {
      ...signatureHeaders(keys, method, uri, query), 'User-Agent': 'ChartBridge-Local/1.0', accept: 'application/json',
    });
  } catch (error) {
    throw new MarketDataError(`长桥网络请求失败：${error.message}`, 'UPSTREAM_UNAVAILABLE', 502, { provider: 'longport' });
  }
  if (response.status !== 200) {
    throw new MarketDataError(`长桥请求失败（HTTP ${response.status}）。`, 'UPSTREAM_HTTP_ERROR', 502, { provider: 'longport' });
  }
  const payload = await response.json().catch(() => {
    throw new MarketDataError('长桥返回非 JSON 响应。', 'INVALID_UPSTREAM_RESPONSE', 502, { provider: 'longport' });
  });
  if (Number(payload?.code) !== 0) {
    throw new MarketDataError(`长桥接口错误 code=${payload?.code}：${payload?.message || '未知'}`, 'UPSTREAM_REJECTED', 502, { provider: 'longport' });
  }
  return payload.data;
}

// ══════════════ protobuf 最小编码/解码(字段号与 lp_ws.py 实测一致) ══════════════
function varint(value) {
  let n = BigInt(value);
  if (value < 0) n += 1n << 64n;
  const out = [];
  do { let byte = Number(n & 0x7Fn); n >>= 7n; if (n) byte |= 0x80; out.push(byte); } while (n);
  return Uint8Array.from(out);
}
const pbBytes = (fieldNo, bytes) => {
  return Buffer.concat([Buffer.from(varint((fieldNo << 3) | 2)), Buffer.from(varint(bytes.length)), bytes]);
};
const pbStr = (fieldNo, value) => pbBytes(fieldNo, Buffer.from(String(value), 'utf8'));
const pbInt = (fieldNo, value) => Buffer.concat([Buffer.from(varint(fieldNo << 3)), Buffer.from(varint(value))]);

function readVarint(data, offset) {
  let result = 0n, shift = 0n;
  for (;;) {
    if (offset >= data.length) throw new Error('varint 越界');
    const byte = data[offset++];
    result |= BigInt(byte & 0x7f) << shift;
    if (!(byte & 0x80)) return { value: result, offset };
    shift += 7n;
  }
}

// → [{fieldNo, wireType, value}];LEN 一律保留字节,不猜 utf8——嵌套消息与文本只能由调用方按字段号区分,
// （lp_ws.py 的"尽力解码"会把恰好可打印的嵌套消息变成 string,下游 Buffer.concat 随之炸,此处不复刻该坑）
export function pbDecode(data) {
  const out = [];
  let offset = 0;
  while (offset < data.length) {
    const key = readVarint(data, offset); offset = key.offset;
    const fieldNo = Number(key.value >> 3n), wireType = Number(key.value & 7n);
    if (wireType === 0) { const v = readVarint(data, offset); offset = v.offset; out.push({ fieldNo, wireType, value: Number(v.value) }); }
    else if (wireType === 1) { out.push({ fieldNo, wireType, value: data.subarray(offset, offset + 8) }); offset += 8; }
    else if (wireType === 2) {
      const len = readVarint(data, offset); offset = len.offset;
      out.push({ fieldNo, wireType, value: data.subarray(offset, offset + Number(len.value)) });
      offset += Number(len.value);
    }
    else if (wireType === 5) { out.push({ fieldNo, wireType, value: data.subarray(offset, offset + 4) }); offset += 4; }
    else throw new Error(`不支持的 wire type ${wireType}`);
  }
  return out;
}
export function pbFields(data) {
  const map = new Map();
  if (!(data instanceof Uint8Array) || !data.length) return map;
  for (const { fieldNo, value } of pbDecode(data)) {
    if (!map.has(fieldNo)) map.set(fieldNo, []);
    map.get(fieldNo).push(value);
  }
  return map;
}
const firstOf = (map, fieldNo) => map.get(fieldNo)?.[0];
const textOf = value => value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : String(value ?? '');

// ══════════════ 长桥帧协议(WS 分帧交给 ws 库,这里解析包结构) ══════════════
// 请求: [header u8][cmd u8][req_id u32BE][timeout u16BE][body_len u24BE][body]
// 响应: [header u8][cmd u8][req_id u32BE][status u8][body_len u24BE][body]
// 推送: [header u8][cmd u8][body_len u24BE][body];header 低 4 位=类型,bit5=gzip
export function encodeLpRequest(cmd, requestId, body, timeoutMs = 10_000) {
  const head = Buffer.alloc(8);
  head[0] = 0x01; head[1] = cmd;
  head.writeUInt32BE(requestId, 2);
  head.writeUInt16BE(timeoutMs, 6);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([head, len.subarray(1), body]);
}

export function decodeLpPacket(data) {
  if (!data?.length) throw new Error('长桥空包');
  const header = data[0], type = header & 0x0f, gzip = Boolean(header & 0x20);
  const unpack = raw => gzip ? zlib.gunzipSync(raw) : raw;
  if (type === 3) return { type, cmd: data[1], body: unpack(data.subarray(5)) };
  if (type === 2) return { type, cmd: data[1], requestId: data.readUInt32BE(2), status: data[6], body: unpack(data.subarray(10)) };
  if (type === 1) return { type, cmd: data[1], requestId: data.readUInt32BE(2), body: unpack(data.subarray(11)) };
  throw new Error(`长桥未知包类型 ${type}`);
}

// ── protobuf 行情/K 线解码 ──
// 标的行情: 1=symbol 2=last 3=prev_close 4=open 5=high 6=low 7=timestamp 8=volume 9=turnover
export function decodeLpQuoteItems(body, providerName = '长桥 OpenAPI 推送') {
  const events = [];
  for (const item of pbFields(body).get(1) || []) {
    if (!(item instanceof Uint8Array)) continue;
    const d = pbFields(item);
    const symbol = longportSymbol(textOf(firstOf(d, 1)));
    const last = firstOf(d, 2), timestamp = firstOf(d, 7);
    if (!symbol || !finite(last) || !finite(timestamp)) continue;
    const price = Number(last), prevClose = numberOrNull(firstOf(d, 3));
    events.push({
      type: 'quote', symbol,
      quote: {
        price, previousClose: prevClose,
        change: prevClose > 0 ? price - prevClose : null,
        changePercent: prevClose > 0 ? (price / prevClose - 1) * 100 : null,
        open: numberOrNull(firstOf(d, 4)), high: numberOrNull(firstOf(d, 5)), low: numberOrNull(firstOf(d, 6)),
        timestamp: Number(timestamp) * 1000, volume: numberOrNull(firstOf(d, 8)), turnover: numberOrNull(firstOf(d, 9)),
        changePeriod: 'source-session',
      },
      meta: {
        provider: 'longport-ws', providerName, sourceUrl: WS_URL,
        feedType: 'push', delayMinutes: 0, sourceTime: Number(timestamp) * 1000,
      },
    });
  }
  return events;
}

// 推送 101: Quote{...} 嵌套;剥一层后再走标的行情解码。
export function decodeLpPush(body, receivedAt = Date.now()) {
  for (const item of pbFields(body).get(1) || []) {
    if (!(item instanceof Uint8Array)) continue;
    const events = decodeLpQuoteItems(item);
    if (events.length) {
      return events.map(event => ({ ...event, meta: { ...event.meta, receivedAt, ageMs: Math.max(0, receivedAt - event.quote.timestamp) } }));
    }
  }
  return [];
}

// K 线: 2=[bar];bar: 1=close 2=open 3=low 4=high 5=volume 6=turnover 7=timestamp
export function decodeLpCandles(body) {
  const rows = [];
  for (const item of pbFields(body).get(2) || []) {
    if (!(item instanceof Uint8Array)) continue;
    const d = pbFields(item);
    const close = firstOf(d, 1), open = firstOf(d, 2), low = firstOf(d, 3), high = firstOf(d, 4);
    const volume = firstOf(d, 5), timestamp = firstOf(d, 7);
    if (![close, open, low, high, timestamp].every(finite)) continue;
    // 长桥时间戳为秒;项目内统一毫秒(exchange-feeds 同约定)。
    const tsMs = Number(timestamp) * 1000;
    rows.push({ timestamp: tsMs, open: Number(open), high: Number(high), low: Number(low), close: Number(close),
      volume: finite(volume) ? Number(volume) : 0 });
  }
  return rows;
}

// ══════════════ 推送会话(与 OKX/Kraken PushSession 同语义:增量订阅、退避重连、stale 自检) ══════════════
export class LongportSession {
  constructor({ keys, onEvent, onStatus, staleMs = 60_000, socketFactory = null } = {}) {
    this.keys = keys; this.onEvent = onEvent; this.onStatus = onStatus; this.staleMs = staleMs;
    this.socketFactory = socketFactory; // 测试注入
    this.sent = new Set(); this.wanted = new Set(); this.pending = new Map();
    this.ws = null; this.attempt = 0; this.closed = false; this.connecting = null;
    this.requestId = 0; this.lastFrame = 0; this.heartbeatTimer = null; this.lastControl = 0;
  }
  status(status, message) { this.onStatus?.({ provider: 'longport-ws', status, message, at: Date.now() }); }
  openSocket() {
    if (this.socketFactory) return new Promise((resolve, reject) => this.socketFactory((error, socket) => error ? reject(error) : resolve(socket)));
    const proxy = proxyFromEnv();
    const options = { handshakeTimeout: 15_000 };
    if (proxy) options.agent = createTunnelAgent(WS_HOSTNAME, 443, proxy);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(WS_URL, options);
      ws.once('open', () => resolve(ws));
      ws.once('error', reject);
    });
  }
  // socket token 一次性:取 token → 连接 → 鉴权 → 订阅,全部就绪才算 live。
  async ensureConnected() {
    if (this.connecting) return this.connecting;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    this.connecting = (async () => {
      try {
        const data = await lpRequest(this.keys, 'GET', '/v1/socket/token', {});
        const otp = data?.otp;
        if (!otp) throw new MarketDataError('长桥未发放 socket token。', 'UPSTREAM_REJECTED', 502, { provider: 'longport' });
        const ws = await this.openSocket();
        this.ws = ws;
        this.bindSocket(ws);
        await this.request(CMD_AUTH, pbStr(1, otp));
        this.attempt = 0;
        this.status('connected', '长桥推送已鉴权。');
        if (!this.heartbeatTimer) {
          this.heartbeatTimer = setInterval(() => this.heartbeat(), 20_000);
          this.heartbeatTimer.unref?.();
        }
        if (this.wanted.size) this.reconcile();
      } finally { this.connecting = null; }
    })();
    return this.connecting;
  }
  bindSocket(ws) {
    ws.on('message', raw => {
      if (this.ws !== ws) return;
      try { this.handlePacket(decodeLpPacket(raw)); } catch { /* 断言失败的帧直接丢弃 */ }
    });
    ws.on('error', () => { /* close 事件统一处理 */ });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null; this.sent.clear();
      this.pending.forEach(entry => { clearTimeout(entry.timer); entry.reject(new Error('长桥连接中断。')); });
      this.pending.clear();
      if (this.closed) return;
      this.retryAt = Date.now() + Math.min(30_000, 1000 * 2 ** Math.min(5, this.attempt++));
      this.status('reconnecting', '长桥连接中断,将自动重连。');
    });
  }
  heartbeat() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.lastFrame && Date.now() - this.lastFrame > this.staleMs) {
      this.status('stale', '长桥超过 60 秒未收到帧,主动重连。');
      this.ws.terminate();
      return;
    }
    this.requestId += 1;
    this.ws.send(encodeLpRequest(CMD_HEARTBEAT, this.requestId, pbInt(1, Date.now())));
  }
  request(cmd, body) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('长桥连接未就绪。'));
    this.requestId += 1;
    const requestId = this.requestId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error(`长桥命令 ${cmd} 超时。`)); }, 10_000);
      this.pending.set(requestId, { resolve, reject, cmd, timer });
      ws.send(encodeLpRequest(cmd, requestId, body), error => {
        if (error) { clearTimeout(timer); this.pending.delete(requestId); reject(error); }
      });
    });
  }
  reconcile(codes) {
    if (codes) this.wanted = new Set(codes);
    if (!this.wanted.size) {
      if (this.ws) { const ws = this.ws; this.ws = null; ws.close(); }
      this.sent.clear();
      return;
    }
    if (!this.ws) { this.ensureConnected().catch(() => {}); return; }
    if (this.ws.readyState !== WebSocket.OPEN) return;
    const remove = [...this.sent].filter(code => !this.wanted.has(code));
    const add = [...this.wanted].filter(code => !this.sent.has(code));
    // 限流只挡空操作;真实的增减订阅必须立即下发,否则增量变更被静默丢弃。
    if (!remove.length && !add.length) return;
    try {
      // 订阅码 1=行情推送;bool 3=isFirstPush 要求订阅后立即推一次快照。
      if (remove.length) {
        this.request(CMD_UNSUBSCRIBE, Buffer.concat([...remove.map(code => pbStr(1, code)), pbInt(2, 1)]));
        remove.forEach(code => this.sent.delete(code));
      }
      if (add.length) {
        this.request(CMD_SUBSCRIBE, Buffer.concat([...add.map(code => pbStr(1, code)), pbInt(2, 1), pbInt(3, 1)]));
        add.forEach(code => this.sent.add(code));
      }
      this.lastControl = Date.now();
    } catch (error) { this.status('error', error.message); }
  }
  handlePacket(packet) {
    this.lastFrame = Date.now();
    if (packet.type === 2) {
      const pending = this.pending.get(packet.requestId);
      if (!pending) return;
      this.pending.delete(packet.requestId);
      clearTimeout(pending.timer);
      if (packet.status !== 0) pending.reject(new Error(`长桥命令 ${packet.cmd} 失败 status=${packet.status}`));
      else pending.resolve(packet.body);
      return;
    }
    if (packet.type === 3 && packet.cmd === PUSH_QUOTE) {
      const events = decodeLpPush(packet.body, Date.now());
      if (events.length) this.onEvent(events);
    }
  }
  connect() {
    if (this.closed || this.connecting || this.ws) return;
    if (Date.now() < (this.retryAt || 0)) return;
    this.status('connecting');
    this.ensureConnected().catch(error => {
      if (this.closed) return;
      this.status('reconnecting', `长桥连接失败：${error.message}`);
      this.retryAt = Date.now() + Math.min(30_000, 1000 * 2 ** Math.min(5, this.attempt++));
    });
  }
  snapshot() { return { provider: 'longport-ws', status: this.ws?.readyState === WebSocket.OPEN ? 'live' : this.connecting ? 'connecting' : 'idle', subscriptions: this.sent.size, lastFrameAt: this.lastFrame || null }; }
  close() {
    this.closed = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    const ws = this.ws; this.ws = null;
    ws?.close();
  }
}

// ── K 线:复用模块级共享会话(热连接 ~0.5s);空闲 10 分钟自动回收,失败降级临时会话 ──
let sharedCandleSession = null, sharedCandleIdleTimer = null;
function candleSession(keys) {
  if (sharedCandleSession) {
    clearTimeout(sharedCandleIdleTimer);
    sharedCandleIdleTimer = setTimeout(() => { sharedCandleSession?.close(); sharedCandleSession = null; }, 600_000);
    sharedCandleIdleTimer.unref?.();
    return sharedCandleSession;
  }
  sharedCandleSession = new LongportSession({ keys, onEvent: () => {} });
  sharedCandleIdleTimer = setTimeout(() => { sharedCandleSession?.close(); sharedCandleSession = null; }, 600_000);
  sharedCandleIdleTimer.unref?.();
  return sharedCandleSession;
}

export async function fetchLongportCandles({ symbol, interval, limit, before, adjust = 'forward' }, keys = null, sharedSession = null) {
  const code = longportCode(symbol);
  const period = LP_PERIODS[interval];
  const adjustMode = adjust === 'none' ? 'none' : 'forward';
  const adjustType = adjustMode === 'none' ? 0 : 1; // Longbridge AdjustType: 0=NoAdjust, 1=ForwardAdjust（含拆股+分红）
  if (!code) throw new MarketDataError('长桥标的代码无效。', 'INVALID_SYMBOL', 400, { provider: 'longport' });
  if (!period) throw new MarketDataError('长桥不支持该周期。', 'UNSUPPORTED_INTERVAL', 422, { provider: 'longport' });
  const loaded = keys || await loadKeys();
  if (!loaded) throw new MarketDataError('长桥凭据未配置（longport_bridge/keys.json）。', 'CREDENTIALS_MISSING', 422, { provider: 'longport' });
  const warnings = ['长桥 OpenAPI K 线;最后一根 K 线可能仍在形成。'];
  const requested = Number(limit) || 500;
  const timezone = code.endsWith('.US') ? 'America/New_York' : 'Asia/Hong_Kong';
  const clock = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
  let exhausted = false, historyIncomplete = false;
  const rows = await withLpSession(loaded, async session => {
    const result = new Map();
    let cursor = before;
    while (result.size < requested) {
      const count = Math.min(1000, requested - result.size + (cursor == null ? 0 : 1));
      let command = CMD_CANDLE;
      let fields = [pbStr(1,code), pbInt(2,period), pbInt(3,count), pbInt(4,adjustType)];
      if (cursor != null) {
        const p = Object.fromEntries(clock.formatToParts(cursor).map(part => [part.type, part.value]));
        const offset = [pbInt(1,0), pbStr(2,p.year+p.month+p.day), ...(period<1000 ? [pbStr(3,p.hour+p.minute)] : []), pbInt(4,count)];
        command = CMD_HISTORY_CANDLE;
        fields = [pbStr(1,code), pbInt(2,period), pbInt(3,adjustType), pbInt(4,1), pbBytes(5,Buffer.concat(offset))];
      }
      let page;
      try { page = decodeLpCandles(await session.request(command, Buffer.concat(fields))); }
      catch (error) {
        if (!result.size) throw error;
        historyIncomplete = true;
        warnings.push('更早的长桥历史暂未取回，可继续向左重试。');
        break;
      }
      const older = page.filter(row => cursor == null || row.timestamp < cursor);
      if (!older.length) { exhausted = true; break; }
      for (const row of older) result.set(row.timestamp,row);
      cursor = Math.min(...older.map(row => row.timestamp));
      // 最近行情和历史接口可能有不同的单页上限，短页仍用时间游标继续验证。
    }
    return [...result.values()];
  }, sharedSession);
  const span = PERIOD_MS[interval];
  const valid = rows.map(row => ({
    ...row, closeTime: row.timestamp + span - 1,
    closed: row.timestamp + span <= Date.now(),
  })).filter(row => row.high >= Math.max(row.open, row.close) && row.low <= Math.min(row.open, row.close) && row.volume >= 0)
    .filter(row => before == null || row.timestamp < before);
  if (!valid.length) throw new MarketDataError('长桥未返回有效 K 线。', 'NO_DATA', 404, { provider: 'longport' });
  const candles = [...new Map(valid.map(row => [row.timestamp, row])).values()].sort((a, b) => a.timestamp - b.timestamp).slice(-Number(limit));
  const last = candles.at(-1);
  return {
    symbol, interval, candles,
    quote: { price: last.close, timestamp: last.closeTime, change: null, changePercent: null, volume: last.volume, changePeriod: 'source-session' },
    meta: {
      provider: 'longport', providerName: '长桥 OpenAPI', sourceUrl: `${HTTP_HOST} → wss://${WS_HOSTNAME}（K 线命令 19/27）`, exchange: 'LONGPORT',
      currency: code.endsWith('.US') ? 'USD' : code.endsWith('.HK') ? 'HKD' : 'CNY',
      name: symbol, timezone,
      delayMinutes: 0, feedType: 'snapshot', priceBasis: adjustMode === 'none' ? 'unadjusted' : 'forward-adjusted', fetchedAt: Date.now(), lastCandleTime: last.timestamp,
      requestedLimit: requested, returnedCount: candles.length, exhausted, historyIncomplete, warnings,
    },
  };
}

// 复用模块级 K 线会话(热 ~0.5s)或调用方注入的推送会话;冷启动 4–6s,受本机代理 RTT 支配。
async function withLpSession(keys, run, sharedSession = null) {
  const session = sharedSession || candleSession(keys);
  try {
    await session.ensureConnected();
    return await run(session);
  } catch (error) {
    // 共享会话坏掉(断连/鉴权过期)时重建一次;仍失败则如实抛出。
    if (!sharedSession && session === sharedCandleSession) {
      session.close(); sharedCandleSession = null;
      const retry = candleSession(keys);
      await retry.ensureConnected();
      return await run(retry);
    }
    throw error;
  } finally {
    if (!sharedSession && sharedCandleIdleTimer) { clearTimeout(sharedCandleIdleTimer); sharedCandleIdleTimer = setTimeout(() => { sharedCandleSession?.close(); sharedCandleSession = null; }, 600_000); sharedCandleIdleTimer.unref?.(); }
  }
}

export { pbStr, pbInt };
