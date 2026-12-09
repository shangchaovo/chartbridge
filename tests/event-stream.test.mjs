import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { serveEventStream } from '../server/event-stream.mjs';

test('SSE stops events and heartbeats after end, even before the socket closes', t => {
  t.mock.timers.enable({apis: ['setInterval']});
  const res = new EventEmitter(), streams = new Set(), frames = [];
  res.writeHead = () => {};
  res.write = frame => frames.push(frame);
  res.writableLength = 0;
  let send;
  serveEventStream(res, streams, writer => { send = writer; });
  send('quote', {price: 1});
  t.mock.timers.tick(15_000);
  assert.deepEqual(frames, ['retry: 2000\n\n', 'event: quote\ndata: {"price":1}\n\n', ': keepalive\n\n']);
  res.writableEnded = true;
  send('quote', {price: 2});
  t.mock.timers.tick(15_000);
  assert.equal(frames.length, 3);
  res.emit('close');
  assert.equal(streams.size, 0);
});

test('a stalled SSE reader is disconnected and unsubscribed by the next heartbeat', t => {
  t.mock.timers.enable({apis: ['setInterval']});
  const res = new EventEmitter(), streams = new Set(), frames = [];
  res.writeHead = () => {};
  res.write = frame => frames.push(frame);
  res.destroy = () => { res.destroyed = true; res.emit('close'); };
  let released = 0, send;
  serveEventStream(res, streams, (writer, onClose) => {
    send = writer;
    onClose(() => released++);
  });
  res.writableLength = 2 * 1024 * 1024 + 1;
  t.mock.timers.tick(15_000);
  send('chart', {});
  t.mock.timers.tick(30_000);
  assert.equal(released, 1);
  assert.equal(streams.size, 0);
  assert.deepEqual(frames, ['retry: 2000\n\n']);
});
