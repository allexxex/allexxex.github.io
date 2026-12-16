import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handleMedia } from '../src/media.js';

const ORIGIN = 'https://admin.example.test';
const KEY = `${'a'.repeat(64)}.wav`;
const bytes = (...values) => Uint8Array.from(values.flat());
const text = (value) => new TextEncoder().encode(value);
const join = (...parts) => Uint8Array.from(parts.flatMap((part) => [...part]));
const be32 = (n) => bytes(n >>> 24, n >>> 16, n >>> 8, n);
const le32 = (n) => bytes(n, n >>> 8, n >>> 16, n >>> 24);
const box = (kind, body) => join(be32(body.length + 8), text(kind), body);

function wav() {
  return join(text('RIFF'), le32(40), text('WAVEfmt '), le32(16), bytes(1, 0, 1, 0), le32(8000), le32(16000), bytes(2, 0, 16, 0), text('data'), le32(4), bytes(0, 0, 1, 0));
}
function m4a(handler = 'soun') {
  const hdlr = box('hdlr', join(new Uint8Array(8), text(handler), new Uint8Array(12)));
  return join(box('ftyp', text('M4A \0\0\0\0M4A ')), box('moov', box('trak', box('mdia', hdlr))), box('mdat', bytes(1, 2, 3, 4)));
}
function ogg(codec = 'OpusHead') {
  const header = new Uint8Array(28); header.set(text('OggS')); header[5] = 2; header[26] = 1; header[27] = 19;
  const packet = new Uint8Array(19); packet.set(text(codec)); return join(header, packet);
}
function fixture(ext) {
  if (ext === 'wav') return wav();
  if (ext === 'm4a') return m4a();
  if (ext === 'ogg') return ogg();
  if (ext === 'mp3') { const data = new Uint8Array(417); data.set(bytes(255, 251, 144, 0)); return data; }
  if (ext === 'aac') return bytes(255, 241, 80, 128, 1, 63, 252, 0, 0);
  if (ext === 'flac') return join(text('fLaC'), bytes(128, 0, 0, 34), new Uint8Array(34));
  if (ext === 'png') return Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+nQAAAAASUVORK5CYII=', 'base64'));
  if (ext === 'jpg') return bytes(255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 2, 0, 255, 217);
  if (ext === 'webp') return join(text('RIFF'), le32(22), text('WEBPVP8L'), le32(10), bytes(47, 0, 0, 0, 0, 1, 2, 3, 4, 5));
}

class Bucket {
  constructor() { this.objects = new Map(); this.reads = []; this.writes = []; }
  metadata(key) {
    const object = this.objects.get(key);
    return object ? { key, size: object.bytes.length, etag: 'mock-etag', httpEtag: '"mock-etag"', uploaded: new Date('2026-12-16T00:00:00Z'), httpMetadata: object.options.httpMetadata } : null;
  }
  async put(key, value, options = {}) {
    this.writes.push({ key, options }); this.objects.set(key, { bytes: Uint8Array.from(value), options }); return this.metadata(key);
  }
  async head(key) { return this.metadata(key); }
  async get(key, options = {}) {
    this.reads.push({ key, options });
    const metadata = this.metadata(key); if (!metadata) return null;
    const value = this.objects.get(key).bytes;
    const selected = options.range ? value.slice(options.range.offset, options.range.offset + options.range.length) : value;
    return { ...metadata, body: new Blob([selected]).stream(), range: options.range };
  }
}
const upload = (body, type, bucket, extra = {}) => handleMedia(new Request(`${ORIGIN}/api/music/files`, {
  method: 'PUT', body, headers: { 'Content-Type': type, ...extra }, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
}), { MUSIC: bucket });
const read = (key, bucket, headers = {}, method = 'GET') => handleMedia(new Request(`${ORIGIN}/media/${key}`, { method, headers }), { MUSIC: bucket });

test('valid audio and cover signatures store canonical MIME and SHA-256 keys', async () => {
  for (const [ext, type] of Object.entries({ mp3: 'audio/mpeg', m4a: 'audio/x-m4a', wav: 'audio/x-wav', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' })) {
    const bucket = new Bucket(), value = fixture(ext);
    const response = await upload(value, type, bucket);
    assert.equal(response.status, 201, `${ext}: ${response.status}`);
    const result = await response.json();
    assert.equal(result.key, `${createHash('sha256').update(value).digest('hex')}.${ext}`);
    assert.equal(result.url, `${ORIGIN}/media/${result.key}`);
    assert.deepEqual(bucket.objects.get(result.key).bytes, value);
    assert.ok(bucket.writes[0].options.sha256 instanceof ArrayBuffer);
  }
});

test('same content is deduplicated and declared MIME cannot disguise generic or mismatched content', async () => {
  const bucket = new Bucket();
  const first = await (await upload(wav(), 'audio/wav', bucket)).json();
  const second = await (await upload(wav(), 'audio/x-wav; charset=binary', bucket)).json();
  assert.equal(first.key, second.key); assert.equal(bucket.objects.size, 1);
  for (const [value, type] of [[text('<html>no audio</html>'), 'audio/mpeg'], [wav(), 'application/octet-stream'], [wav(), 'image/png'], [text('ID3\x04\0\0\0\0\0\0'), 'audio/mpeg'], [m4a('vide'), 'audio/mp4'], [ogg('theora'), 'application/ogg'], [fixture('png').slice(0, 24), 'image/png']]) {
    const response = await upload(value, type, bucket);
    assert.equal(response.status, 415); assert.match((await response.json()).error, /支持|格式/);
  }
  assert.equal(bucket.writes.length, 2);
});

test('limits are enforced before reading declared oversized files and during unknown-length streaming', async () => {
  const bucket = new Bucket();
  for (const [type, size] of [['audio/wav', 30 * 1024 * 1024 + 1], ['image/png', 4 * 1024 * 1024 + 1]]) {
    assert.equal((await upload(bytes(1), type, bucket, { 'Content-Length': String(size) })).status, 413);
  }
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
    cancel() { cancelled = true; },
  });
  assert.equal((await upload(stream, 'image/png', bucket)).status, 413);
  assert.equal(cancelled, true); assert.equal(bucket.writes.length, 0);
  assert.equal((await upload(new Uint8Array(), 'audio/wav', bucket)).status, 400);
  assert.equal((await upload(wav(), 'audio/wav', bucket, { 'Content-Length': '2' })).status, 400);
});

test('missing preview storage and failed writes return unavailable errors without claiming an upload', async () => {
  assert.equal((await upload(wav(), 'audio/wav', undefined)).status, 503);
  for (const bucket of [{ put: async () => { throw new Error('sensitive internal message'); } }, { put: async () => null }]) {
    const response = await upload(wav(), 'audio/wav', bucket);
    assert.equal(response.status, 503);
    const body = await response.json(); assert.ok(body.error); assert.equal(body.url, undefined);
    assert.doesNotMatch(body.error, /sensitive/);
  }
  const response = await read(KEY, { head: async () => { throw new Error('Preview unavailable'); } });
  assert.equal(response.status, 503); assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
});

test('public full GET and HEAD provide playback metadata, CORS and an immutable URL', async () => {
  const bucket = new Bucket(); await bucket.put(KEY, wav());
  const response = await read(KEY, bucket);
  assert.equal(response.status, 200); assert.deepEqual(new Uint8Array(await response.arrayBuffer()), wav());
  assert.equal(response.headers.get('Content-Type'), 'audio/wav');
  assert.equal(response.headers.get('Content-Length'), String(wav().length));
  assert.equal(response.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.match(response.headers.get('Cache-Control'), /immutable/);
  const head = await read(KEY, bucket, { Range: 'bytes=1-3' }, 'HEAD');
  assert.equal(head.status, 200); assert.equal(await head.text(), ''); assert.equal(bucket.reads.length, 1);
  const options = await read(KEY, bucket, {}, 'OPTIONS');
  assert.equal(options.status, 204); assert.match(options.headers.get('Access-Control-Allow-Headers'), /Range/);
});

test('single byte ranges implement audio seeking, suffix and open-ended reads', async () => {
  const bucket = new Bucket(); const value = Uint8Array.from({ length: 100 }, (_, i) => i); await bucket.put(KEY, value);
  for (const [range, start, end] of [['bytes=20-29', 20, 29], ['bytes=95-', 95, 99], ['bytes=-7', 93, 99], ['bytes=97-500', 97, 99], ['bytes=-500', 0, 99]]) {
    const response = await read(KEY, bucket, { Range: range });
    assert.equal(response.status, 206); assert.equal(response.headers.get('Content-Range'), `bytes ${start}-${end}/100`);
    assert.equal(response.headers.get('Content-Length'), String(end - start + 1));
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), value.slice(start, end + 1));
    assert.deepEqual(bucket.reads.at(-1).options.range, { offset: start, length: end - start + 1 });
  }
});

test('invalid, multiple and unsatisfiable ranges never cause a full object download', async () => {
  const bucket = new Bucket(); await bucket.put(KEY, wav());
  for (const range of ['bytes=999-', 'bytes=2-1', 'bytes=-0', 'bytes=0-1,4-5', 'bytes=-', 'items=0-2', 'bytes=999999999999999999999-']) {
    const response = await read(KEY, bucket, { Range: range });
    assert.equal(response.status, 416); assert.equal(response.headers.get('Content-Range'), `bytes */${wav().length}`);
  }
  assert.equal(bucket.reads.length, 0);
});

test('conditional reads avoid downloads; If-Range mismatches return the complete file', async () => {
  const bucket = new Bucket(); await bucket.put(KEY, wav());
  const cached = await read(KEY, bucket, { 'If-None-Match': 'W/"mock-etag"' });
  assert.equal(cached.status, 304); assert.equal(await cached.text(), ''); assert.equal(bucket.reads.length, 0);
  const full = await read(KEY, bucket, { Range: 'bytes=0-3', 'If-Range': '"old-etag"' });
  assert.equal(full.status, 200); assert.equal(full.headers.get('Content-Range'), null);
  assert.deepEqual(new Uint8Array(await full.arrayBuffer()), wav());
});

test('only known media keys are exposed and methods are limited', async () => {
  const bucket = new Bucket();
  for (const key of ['config.json', '../secret', `${'a'.repeat(64)}.html`, `${'a'.repeat(63)}.wav`]) assert.equal((await read(key, bucket)).status, 404);
  assert.equal((await read(KEY, bucket)).status, 404);
  assert.equal((await read(KEY, bucket, {}, 'POST')).status, 405);
  assert.equal((await handleMedia(new Request(`${ORIGIN}/api/music/files`), { MUSIC: bucket })).status, 405);
});
