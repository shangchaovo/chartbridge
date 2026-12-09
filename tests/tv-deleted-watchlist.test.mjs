import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanDeletedWatchlists } from '../server/tv-deleted-watchlist.mjs';
import { scanTradingViewDesktopProfile } from '../server/tv-local.mjs';

const key = Buffer.from('_https://cn.tradingview.com\0\x01deleted_symbols_list');
const unrelatedKey = Buffer.from('_https://other.example\0\x01deleted_symbols_list');
const list = { id: 'deleted_symbols_list_id', type: 'custom', name: '已删除的商品', symbols: ['IG:NASDAQ', 'TVC:DXY', 'BINANCE:MUUSDT.P'] };
const storageValue = value => Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(value), 'utf16le')]);
const uint32 = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
const uint64 = value => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(value)); return bytes; };

function varint(value) {
  const bytes = [];
  while (value >= 128) { bytes.push((value & 127) | 128); value >>= 7; }
  return Buffer.from([...bytes, value]);
}

function tableBlock(key, value) {
  return Buffer.concat([Buffer.from([0]), varint(key.length), varint(value.length), key, value, uint32(0), uint32(1)]);
}

function compressedTable() {
  const block = tableBlock(Buffer.concat([key, uint64((10 << 8) | 1)]), storageValue(list));
  const tag = Buffer.alloc(3);
  tag[0] = 61 << 2;
  tag.writeUInt16LE(block.length - 1, 1);
  const snappy = Buffer.concat([varint(block.length), tag, block]);
  const dataRecord = Buffer.concat([snappy, Buffer.from([1]), Buffer.alloc(4)]);
  const index = tableBlock(key, Buffer.concat([varint(0), varint(snappy.length)]));
  const footer = Buffer.alloc(48);
  Buffer.concat([varint(0), varint(0), varint(dataRecord.length), varint(index.length)]).copy(footer);
  Buffer.from('57fb808b247547db', 'hex').copy(footer, 40);
  return Buffer.concat([dataRecord, index, Buffer.alloc(5), footer]);
}

function logBatch(sequence, updated, recordKey = key) {
  const fields = [uint64(sequence), uint32(1), Buffer.from([updated ? 1 : 0]), varint(recordKey.length), recordKey];
  if (updated) {
    const value = storageValue(updated);
    fields.push(varint(value.length), value);
  }
  const payload = Buffer.concat(fields), header = Buffer.alloc(7);
  header.writeUInt16LE(payload.length, 4);
  header[6] = 1;
  return Buffer.concat([header, payload]);
}

test('the local importer reads the deleted-symbol watchlist and exact symbol order from Chromium storage', t => {
  const base = mkdtempSync(join(tmpdir(), 'chartbridge-tradingview-lists-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const store = join(base, 'TradingView', 'Local Storage', 'leveldb');
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, '000001.ldb'), compressedTable());
  writeFileSync(join(store, '000002.log'), logBatch(30, { ...list, name: 'Unrelated' }, unrelatedKey));
  assert.deepEqual(scanTradingViewDesktopProfile({ APPDATA: base }).lists, [list]);
});

test('newer writes and tombstones supersede older compacted data, with malformed tails ignored', t => {
  const store = mkdtempSync(join(tmpdir(), 'chartbridge-tradingview-lists-'));
  t.after(() => rmSync(store, { recursive: true, force: true }));
  writeFileSync(join(store, '000001.ldb'), compressedTable());
  const updated = { ...list, symbols: ['TVC:GOLD', ...list.symbols] };
  writeFileSync(join(store, '000002.log'), Buffer.concat([logBatch(20, updated), logBatch(25, list).subarray(0, 24)]));
  assert.deepEqual(scanDeletedWatchlists(store), [updated]);
  writeFileSync(join(store, '000003.log'), logBatch(40));
  assert.deepEqual(scanDeletedWatchlists(store), []);
});
