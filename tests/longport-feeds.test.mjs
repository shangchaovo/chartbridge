import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  encodeLpRequest, decodeLpPacket, pbDecode, pbFields, pbStr, pbInt,
  longportCode, longportSymbol, isLongportSymbol,
  decodeLpCandles, decodeLpQuoteItems, decodeLpPush, LongportSession, fetchLongportCandles,
} from '../server/longport-feeds.mjs';
import { MarketHub } from '../server/market-hub.mjs';

test('an older Longport request encodes exchange-local history offset and excludes an inclusive boundary',async()=>{
  const before=Date.UTC(2026,10,10,15,30), requested=[];
  const session={ensureConnected:async()=>{},request:async(cmd,body)=>{
    requested.push(cmd);
    const root=pbFields(body), offset=pbFields(root.get(5)[0]);
    assert.equal(root.get(4)[0],1);assert.equal(String(offset.get(2)[0]),'20261110');
    assert.equal(String(offset.get(3)[0]),'1030');assert.equal(offset.get(4)[0],3);
    return Buffer.concat([0,1,2].map(i=>{
      const bar=Buffer.concat([pbStr(1,'2'),pbStr(2,'2'),pbStr(3,'1'),pbStr(4,'3'),pbInt(5,20),pbInt(7,before/1000-i*300)]);
      return Buffer.concat([Buffer.from([18,bar.length]),bar]);
    }));
  }};
  const result=await fetchLongportCandles({symbol:'LONGPORT:NVDA',interval:'5m',limit:2,before},{},session);
  assert.deepEqual(requested,[27]);assert.deepEqual(result.candles.map(b=>b.timestamp),[before-600000,before-300000]);
  assert.equal(result.meta.exhausted,false);
});

test('frame codec round-trips request and response layouts at documented offsets', () => {
  const body = Buffer.from([1, 2, 3]);
  const request = decodeLpPacket(encodeLpRequest(19, 42, body, 9000));
  assert.equal(request.type, 1); assert.equal(request.cmd, 19); assert.equal(request.requestId, 42);
  assert.equal(Buffer.compare(Buffer.from(request.body), body), 0);
  // 响应: [header][cmd][rid u32][status u8][len u24][body] → body 从 offset 10
  const responseRaw = Buffer.concat([Buffer.from([0x02, 19]), (() => { const b = Buffer.alloc(4); b.writeUInt32BE(42); return b; })(),
    Buffer.from([0]), Buffer.from([0, 0, 3]), body]);
  const response = decodeLpPacket(responseRaw);
  assert.equal(response.type, 2); assert.equal(response.status, 0); assert.equal(response.requestId, 42);
  assert.equal(Buffer.compare(Buffer.from(response.body), body), 0);
  // 推送: [header][cmd][len u24][body] → body 从 offset 5
  const pushRaw = Buffer.concat([Buffer.from([0x03, 101]), Buffer.from([0, 0, 3]), body]);
  const push = decodeLpPacket(pushRaw);
  assert.equal(push.type, 3); assert.equal(push.cmd, 101);
  assert.equal(Buffer.compare(Buffer.from(push.body), body), 0);
});

test('protobuf codec encodes fields and preserves nested length-delimited bytes', () => {
  const encoded = Buffer.concat([pbStr(1, 'AAPL.US'), pbInt(7, 1792785600)]);
  const decoded = pbDecode(encoded);
  assert.equal(decoded[0].fieldNo, 1); assert.equal(decoded[0].wireType, 2);
  assert.equal(Buffer.from(decoded[0].value).toString(), 'AAPL.US');
  assert.equal(decoded[1].fieldNo, 7); assert.equal(decoded[1].value, 1792785600);
  // 嵌套:field2 的值是另一条消息,解码后必须保留为字节(而不是猜测 utf8)
  const inner = pbStr(1, 'AAPL.US');
  const outer = Buffer.concat([Buffer.from([0x12]), inner.length >= 128 ? [] : Buffer.from([inner.length]), inner]);
  const fields = pbFields(outer);
  assert.ok(fields.get(2)[0] instanceof Uint8Array);
  assert.equal(Buffer.from(fields.get(2)[0]).toString('hex'), inner.toString('hex'));
});

test('symbol conversion maps chart prefix to Longbridge codes and back', () => {
  assert.equal(longportCode('LONGPORT:AAPL'), 'AAPL.US');
  assert.equal(longportCode('LONGPORT:00700'), '00700.HK');
  assert.equal(longportCode('LONGPORT:5'), '00005.HK');
  assert.equal(longportSymbol('AAPL.US'), 'LONGPORT:AAPL');
  assert.equal(longportSymbol('00700.HK'), 'LONGPORT:700');
  assert.equal(longportSymbol('NVDA'), null);
  assert.equal(isLongportSymbol('AAPL.US'), false);
});

test('kline and quote decoders extract rows from wire-shaped payloads', () => {
  // K 线: SecurityCandlestickResponse{ f1=symbol, f2=[bar{1=close,2=open,3=low,4=high,5=volume,7=ts}] }
  const bar = (close, open, low, high, volume, ts) => Buffer.concat([pbStr(1, String(close)), pbStr(2, String(open)), pbStr(3, String(low)), pbStr(4, String(high)), pbInt(5, volume), pbInt(7, ts)]);
  const symbolMessage = pbStr(1, 'AAPL.US');
  const root = Buffer.concat([Buffer.from([0x0a, symbolMessage.length]), symbolMessage,
    ...[[343.06, 339.86, 338.7, 343.06, 100, 1792468800], [344, 343, 342, 345, 200, 1792468860]].map(row => {
      const item = bar(...row);
      return Buffer.concat([Buffer.from([0x12, item.length]), item]);
    })]);
  const rows = decodeLpCandles(root);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { timestamp: 1792468800000, open: 339.86, high: 343.06, low: 338.7, close: 343.06, volume: 100 });
  // 报价: { f1=[{1=symbol,2=last,3=prev_close,7=ts}] }
  const quoteItem = Buffer.concat([pbStr(1, 'NVDA.US'), pbStr(2, '210.96'), pbStr(3, '212.21'), pbInt(7, 1792785600)]);
  const quoteRoot = Buffer.concat([Buffer.from([0x0a, quoteItem.length]), quoteItem]);
  const events = decodeLpQuoteItems(quoteRoot);
  assert.equal(events.length, 1);
  assert.equal(events[0].symbol, 'LONGPORT:NVDA');
  assert.equal(events[0].quote.price, 210.96);
  assert.equal(events[0].quote.changePercent, (210.96 / 212.21 - 1) * 100);
  // 推送 101 再剥一层
  const pushBody = Buffer.concat([Buffer.from([0x0a, quoteRoot.length]), quoteRoot]);
  const pushed = decodeLpPush(pushBody, 1792785700000);
  assert.equal(pushed[0].quote.price, 210.96);
  assert.equal(pushed[0].meta.ageMs, 1792785700000 - 1792785600000);
});

test('session reconciles incremental subscriptions and fails soft on packet errors', async () => {
  const socket = new class extends EventEmitter { constructor(){super();this.readyState=1;this.sent=[];} send(raw, cb){this.sent.push(raw);cb?.();} close(){this.emit('close');} terminate(){this.emit('close');} }();
  const events = [];
  const session = new LongportSession({ keys: { appKey: 'k', appSecret: 's', token: 't' }, onEvent: batch => events.push(...batch) });
  session.ws = socket;
  session.bindSocket(socket);
  session.reconcile(['AAPL.US', 'NVDA.US']);
  // 增量订阅:一次 subscribe,未退订
  assert.equal(session.sent.size, 2);
  session.reconcile(['AAPL.US']);
  assert.equal(session.sent.size, 1);
  // 未知 rid 的响应被忽略;订阅请求的 pending 定时器在 close 时被清理
  session.handlePacket({ type: 2, requestId: 999, status: 0, body: Buffer.alloc(0) });
  // 推送帧进入 onEvent
  const quoteItem = Buffer.concat([pbStr(1, 'NVDA.US'), pbStr(2, '210.96'), pbInt(7, 1792785600)]);
  const pushBody = Buffer.concat([Buffer.from([0x0a, quoteItem.length]), quoteItem]);
  session.handlePacket({ type: 3, cmd: 101, body: Buffer.concat([Buffer.from([0x0a, pushBody.length]), pushBody]) });
  assert.equal(events.length, 1);
  assert.equal(events[0].symbol, 'LONGPORT:NVDA');
  session.pending.forEach(entry => clearTimeout(entry.timer));
  session.pending.clear();
  socket.close();
});

test('hub lazily initializes longport only when a subscription needs it and falls back cleanly', async () => {
  const hub = new MarketHub({ socketFactory: () => new EventEmitter(), publicQuotes: async () => [], longportKeys: null });
  try {
    const frames = [];
    hub.subscribe([{ symbol: 'AAPL', interval: '1m' }], e => frames.push(e));
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(hub.longport, null); // 无 LONGPORT 订阅,从不加载凭据/建会话
    assert.equal(hub.snapshot().feeds.longport.status, 'absent');
  } finally { hub.close(); }
  // 注入 mock 会话:订阅 LONGPORT 符号触发 reconcile
  const reconcileCalls = [];
  const mockSession = { keys: { appKey: 'k' }, reconcile: codes => reconcileCalls.push([...codes]),
    snapshot: () => ({ provider: 'longport-ws', status: 'live', subscriptions: 1, lastFrameAt: Date.now() }), close() {} };
  const hub2 = new MarketHub({ socketFactory: () => new EventEmitter(), publicQuotes: async () => [], longportSession: mockSession });
  try {
    hub2.subscribe([{ symbol: 'LONGPORT:AAPL' }], () => {});
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(reconcileCalls.at(-1), ['AAPL.US']);
    assert.equal(hub2.snapshot().feeds.longport.status, 'live');
  } finally { hub2.close(); }
});
