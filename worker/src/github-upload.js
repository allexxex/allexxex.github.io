// The Contents API requires Base64 inside JSON. Keep only a bounded encoded
// chunk in memory, in addition to the validated binary. Only the tail may pad.
const encoder = new TextEncoder();
const CHUNK = 3 * 128 * 1024;
const START = encoder.encode('{"branch":"main","message":"Store uploaded site media","content":"');
const END = encoder.encode('"}');

function encode(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export function contentsBody(bytes) {
  const length = START.length + 4 * Math.ceil(bytes.length / 3) + END.length;
  let offset = 0;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(START); },
    pull(controller) {
      if (offset >= bytes.length) {
        controller.enqueue(END);
        controller.close();
        return;
      }
      const block = bytes.subarray(offset, offset + CHUNK);
      const ascii = encode(block);
      controller.enqueue(encoder.encode(ascii));
      offset += block.length;
    },
  });
  if (typeof FixedLengthStream === 'undefined') return stream;
  // Workers derive Content-Length from the stream, ignoring a manual header.
  const fixed = new FixedLengthStream(length);
  stream.pipeTo(fixed.writable).catch(() => { /* fetch handles aborts */ });
  return fixed.readable;
}
