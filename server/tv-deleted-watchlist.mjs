import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const tableMagic = Buffer.from('57fb808b247547db', 'hex');
const storageKey = /^_(https:\/\/(?:[a-z0-9-]+\.)?tradingview\.com)\x00[\x00\x01]?deleted_symbols_list$/i;
const maxEntrySize = 16_000_000;
const maxScannedBytes = 64_000_000;
const headerBytes = 7;
const logBlockSize = 32_768;

function varint(cursor) {
  let value = 0, multiplier = 1;
  for (let index = 0; index < 5 && cursor.offset < cursor.data.length; index++) {
    const byte = cursor.data[cursor.offset++];
    value += (byte & 127) * multiplier;
    if (!(byte & 128)) return value;
    multiplier *= 128;
  }
  throw new Error('Invalid LevelDB length');
}

function snappy(data) {
  const cursor = { data, offset: 0 };
  const length = varint(cursor);
  if (length > maxEntrySize) throw new Error('LevelDB block too large');
  const output = Buffer.alloc(length);
  let offset = 0;
  while (cursor.offset < data.length) {
    const tag = data[cursor.offset++], type = tag & 3;
    if (type === 0) {
      const size = tag >> 2;
      const extra = Math.max(0, size - 59);
      const count = (extra ? data.readUIntLE(cursor.offset, extra) : size) + 1;
      cursor.offset += extra;
      if (cursor.offset + count > data.length || offset + count > length) throw new Error('Incomplete LevelDB literal');
      data.copy(output, offset, cursor.offset, cursor.offset + count);
      cursor.offset += count;
      offset += count;
    } else {
      const extra = [0, 1, 2, 4][type];
      const count = type === 1 ? 4 + ((tag >> 2) & 7) : 1 + (tag >> 2);
      const distance = data.readUIntLE(cursor.offset, extra) + (type === 1 ? (tag & 224) << 3 : 0);
      cursor.offset += extra;
      if (!distance || distance > offset || offset + count > length) throw new Error('Invalid LevelDB copy');
      const end = offset + count;
      for (; offset < end; offset++) output[offset] = output[offset - distance];
    }
  }
  if (offset !== length) throw new Error('Incomplete LevelDB block');
  return output;
}

function tableBlock(data, handle) {
  const offset = varint(handle), size = varint(handle);
  if (size > maxEntrySize || offset + size + 5 > data.length) throw new Error('Incomplete LevelDB table');
  const block = data.subarray(offset, offset + size);
  const type = data[offset + size];
  if (type === 0) return block;
  if (type === 1) return snappy(block);
  throw new Error('Unknown LevelDB compression');
}

function* tableRecords(data) {
  const restartOffset = data.length - 4;
  const end = restartOffset - 4 * data.readUInt32LE(restartOffset);
  if (end < 0) throw new Error('Invalid LevelDB restart offsets');
  const cursor = { data, offset: 0 };
  let key = Buffer.alloc(0);
  while (cursor.offset < end) {
    const shared = varint(cursor), size = varint(cursor), length = varint(cursor);
    if (shared > key.length || cursor.offset + size + length > end) throw new Error('Incomplete LevelDB record');
    const afterKey = cursor.offset + size;
    key = Buffer.concat([key.subarray(0, shared), data.subarray(cursor.offset, afterKey)]);
    cursor.offset = afterKey + length;
    yield [key, data.subarray(afterKey, cursor.offset)];
  }
}

function readTable(data, observe) {
  if (data.length < 48 || !data.subarray(-8).equals(tableMagic)) return;
  const footer = { data, offset: data.length - 48 };
  varint(footer); varint(footer); // Meta-index handle.
  for (const [, handle] of tableRecords(tableBlock(data, footer))) {
    for (const [key, value] of tableRecords(tableBlock(data, { data: handle, offset: 0 }))) {
      if (key.length < 8) continue;
      const version = key.readBigUInt64LE(key.length - 8);
      observe(key.subarray(0, -8), version >> 8n, Number(version & 255n), value);
    }
  }
}

function batchValue(cursor) {
  const length = varint(cursor), start = cursor.offset;
  cursor.offset += length;
  if (cursor.offset > cursor.data.length) throw new Error('Incomplete LevelDB batch');
  return cursor.data.subarray(start, cursor.offset);
}

function readWriteBatch(data, observe) {
  if (data.length < 12) return;
  const sequence = data.readBigUInt64LE(0), count = data.readUInt32LE(8);
  const cursor = { data, offset: 12 }, records = [];
  for (let index = 0; index < count && cursor.offset < data.length; index++) {
    const type = data[cursor.offset++];
    if (type !== 0 && type !== 1) return;
    const key = batchValue(cursor);
    records.push([key, sequence + BigInt(index), type, type === 1 ? batchValue(cursor) : null]);
  }
  if (records.length !== count || cursor.offset !== data.length) return;
  for (const record of records) observe(...record);
}

function readLog(data, observe) {
  let fragments = [];
  for (let start = 0; start < data.length; start += logBlockSize) {
    const end = Math.min(start + logBlockSize, data.length);
    for (let offset = start; offset + headerBytes <= end;) {
      const length = data.readUInt16LE(offset + 4), type = data[offset + 6];
      const afterHeader = offset + headerBytes;
      offset = afterHeader + length;
      if (!type || offset > end) break;
      const payload = data.subarray(afterHeader, offset);
      if (type === 1) { fragments = []; readWriteBatch(payload, observe); }
      else if (type === 2) fragments = [payload];
      else if (type === 3 && fragments.length) fragments.push(payload);
      else if (type === 4 && fragments.length) {
        fragments.push(payload);
        readWriteBatch(Buffer.concat(fragments), observe);
        fragments = [];
      }
    }
  }
}

function decodeList(value) {
  if (!value?.length || (value[0] !== 0 && value[0] !== 1)) return null;
  try {
    const list = JSON.parse(value.subarray(1).toString(value[0] === 0 ? 'utf16le' : 'latin1'));
    if (!list || !['string', 'number'].includes(typeof list.id) || typeof list.name !== 'string' || !list.name.trim() ||
        !Array.isArray(list.symbols) || list.symbols.length > 2000 || !list.symbols.every(symbol => typeof symbol === 'string')) return null;
    return { id: String(list.id), name: list.name, type: list.type, symbols: list.symbols };
  } catch { return null; }
}

// Chromium keeps this built-in watchlist in origin-local LevelDB rather than
// in the HTTP response cache. Read the current logical value without taking
// the application database lock or importing any other key or origin.
export function scanDeletedWatchlists(directory) {
  let entries;
  try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return []; }
  const files = entries.filter(entry => entry.isFile() && /^\d+\.(?:ldb|sst|log)$/.test(entry.name))
    .sort((left, right) => Number.parseInt(right.name, 10) - Number.parseInt(left.name, 10)).slice(0, 80);
  const newest = new Map();
  const observe = (key, sequence, type, value) => {
    const origin = storageKey.exec(key.toString('latin1'))?.[1];
    if (!origin || (type !== 0 && type !== 1) || (newest.get(origin)?.sequence ?? -1n) > sequence) return;
    newest.set(origin, { sequence, list: type === 1 ? decodeList(value) : null });
  };
  let scanned = 0;
  for (const entry of files) {
    try {
      const path = join(directory, entry.name), { size } = statSync(path);
      if (size > maxEntrySize || scanned + size > maxScannedBytes) continue;
      const data = readFileSync(path);
      scanned += data.length;
      if (entry.name.endsWith('.log')) readLog(data, observe);
      else readTable(data, observe);
    } catch { /* The running app can compact or replace a file during scan. */ }
  }
  return [...newest.values()].sort((left, right) => left.sequence < right.sequence ? -1 : 1).flatMap(entry => entry.list ? [entry.list] : []);
}
