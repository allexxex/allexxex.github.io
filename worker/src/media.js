// The caller authenticates uploads. Public reads expose only validated media keys.
const AUDIO_LIMIT = 30 * 1024 * 1024;
const COVER_LIMIT = 4 * 1024 * 1024;
const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const TYPES = {
  'audio/mpeg': ['mp3', 'audio/mpeg'], 'audio/mp3': ['mp3', 'audio/mpeg'],
  'audio/x-mp3': ['mp3', 'audio/mpeg'],
  'audio/mp4': ['m4a', 'audio/mp4'], 'audio/m4a': ['m4a', 'audio/mp4'],
  'audio/x-m4a': ['m4a', 'audio/mp4'],
  'audio/wav': ['wav', 'audio/wav'], 'audio/wave': ['wav', 'audio/wav'],
  'audio/x-wav': ['wav', 'audio/wav'],
  'audio/ogg': ['ogg', 'audio/ogg'], 'application/ogg': ['ogg', 'audio/ogg'],
  'audio/flac': ['flac', 'audio/flac'], 'audio/x-flac': ['flac', 'audio/flac'],
  'audio/aac': ['aac', 'audio/aac'], 'audio/x-aac': ['aac', 'audio/aac'],
  'image/jpeg': ['jpg', 'image/jpeg'], 'image/jpg': ['jpg', 'image/jpeg'],
  'image/png': ['png', 'image/png'], 'image/webp': ['webp', 'image/webp'],
};
const CONTENT_TYPES = Object.fromEntries(Object.values(TYPES));
const KEY = /^[a-f0-9]{64}\.(mp3|m4a|wav|ogg|flac|aac|jpg|png|webp)$/;
export const isMediaKey = key => typeof key === 'string' && KEY.test(key);
const ascii = (bytes, offset, value) => [...value].every((char, index) => bytes[offset + index] === char.charCodeAt(0));
const u32 = (bytes, offset, little = false) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, little);
const u16 = (bytes, offset, little = false) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, little);

function mp3(bytes) {
  let start = 0;
  if (ascii(bytes, 0, 'ID3')) {
    if (bytes.length < 10 || ![2, 3, 4].includes(bytes[3]) || bytes.slice(6, 10).some((x) => x > 127)) return false;
    start = 10 + bytes[6] * 2097152 + bytes[7] * 16384 + bytes[8] * 128 + bytes[9];
    if (bytes[3] === 4 && (bytes[5] & 16)) start += 10;
  }
  const rates = [44100, 48000, 32000];
  const v1 = [[0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448]];
  const v2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const v2Layer1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256];
  // ID3 padding is allowed, but an ID3 label alone is not an audio file.
  for (let i = start; i + 4 <= Math.min(bytes.length, start + 4096); i++) {
    if (bytes[i] !== 255 || (bytes[i + 1] & 224) !== 224) continue;
    const version = (bytes[i + 1] >> 3) & 3;
    const layer = (bytes[i + 1] >> 1) & 3;
    const bitrateIndex = bytes[i + 2] >> 4;
    const rateIndex = (bytes[i + 2] >> 2) & 3;
    if (version === 1 || !layer || !bitrateIndex || bitrateIndex === 15 || rateIndex === 3) continue;
    const rate = rates[rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const bitrate = (version === 3 ? v1[layer - 1] : layer === 3 ? v2Layer1 : v2)[bitrateIndex] * 1000;
    const padding = (bytes[i + 2] >> 1) & 1;
    const length = layer === 3 ? (Math.floor(12 * bitrate / rate) + padding) * 4
      : Math.floor((layer === 1 && version !== 3 ? 72 : 144) * bitrate / rate) + padding;
    if (i + length <= bytes.length) return true;
  }
  return false;
}

function wav(bytes) {
  if (bytes.length < 44 || !ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WAVE')) return false;
  const end = u32(bytes, 4, true) + 8;
  if (end > bytes.length || end < 44) return false;
  let format = false, data = false;
  for (let i = 12; i + 8 <= end;) {
    const length = u32(bytes, i + 4, true);
    if (i + 8 + length > end) return false;
    if (ascii(bytes, i, 'fmt ')) {
      format = length >= 16 && [1, 3, 65534].includes(u16(bytes, i + 8, true))
        && u16(bytes, i + 10, true) > 0 && u32(bytes, i + 12, true) > 0;
    }
    if (ascii(bytes, i, 'data') && length > 0) data = true;
    i += 8 + length + (length % 2);
  }
  return format && data;
}

function ogg(bytes) {
  if (bytes.length < 28 || !ascii(bytes, 0, 'OggS') || bytes[4] !== 0 || !(bytes[5] & 2)) return false;
  const segments = bytes[26];
  const payload = 27 + segments;
  if (!segments || payload > bytes.length) return false;
  const length = bytes.slice(27, payload).reduce((sum, n) => sum + n, 0);
  if (payload + length > bytes.length) return false;
  return (length >= 19 && ascii(bytes, payload, 'OpusHead'))
    || (length >= 30 && bytes[payload] === 1 && ascii(bytes, payload + 1, 'vorbis'))
    || (length >= 9 && bytes[payload] === 127 && ascii(bytes, payload + 1, 'FLAC'));
}

function m4a(bytes) {
  let branded = false, audio = false, video = false, count = 0;
  const walk = (start, end, depth) => {
    if (depth > 4) return false;
    for (let i = start; i < end;) {
      if (i + 8 > end || ++count > 10000) return false;
      let size = u32(bytes, i), header = 8;
      if (size === 1) {
        if (i + 16 > end || u32(bytes, i + 8) !== 0) return false;
        size = u32(bytes, i + 12); header = 16;
      } else if (size === 0) size = end - i;
      if (size < header || i + size > end) return false;
      const body = i + header;
      if (depth === 0 && ascii(bytes, i + 4, 'ftyp') && size >= header + 8) {
        const brands = ['M4A ', 'M4B ', 'isom', 'iso2', 'mp41', 'mp42', 'qt  '];
        for (let j = body; j + 4 <= i + size; j += j === body ? 8 : 4) {
          if (brands.some((brand) => ascii(bytes, j, brand))) branded = true;
        }
      }
      if (depth === 3 && ascii(bytes, i + 4, 'hdlr') && size >= header + 12) {
        audio ||= ascii(bytes, body + 8, 'soun');
        video ||= ascii(bytes, body + 8, 'vide');
      }
      const container = ['moov', 'trak', 'mdia'][depth];
      if (container && ascii(bytes, i + 4, container) && !walk(body, i + size, depth + 1)) return false;
      i += size;
    }
    return true;
  };
  return bytes.length >= 32 && walk(0, bytes.length, 0) && branded && audio && !video;
}

function png(bytes) {
  if (bytes.length < 57 || ![137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n)
    || u32(bytes, 8) !== 13 || !ascii(bytes, 12, 'IHDR') || !u32(bytes, 16) || !u32(bytes, 20)) return false;
  let imageData = false;
  for (let i = 8; i + 12 <= bytes.length;) {
    const length = u32(bytes, i);
    if (i + length + 12 > bytes.length) return false;
    if (ascii(bytes, i + 4, 'IDAT') && length) imageData = true;
    if (ascii(bytes, i + 4, 'IEND')) return length === 0 && imageData && i + 12 === bytes.length;
    i += length + 12;
  }
  return false;
}

function jpeg(bytes) {
  if (bytes.length < 12 || bytes[0] !== 255 || bytes[1] !== 216
    || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return false;
  for (let i = 2; i + 4 <= bytes.length;) {
    if (bytes[i++] !== 255) return false;
    while (bytes[i] === 255) i++;
    const marker = bytes[i++];
    if ([218, 217].includes(marker) || i + 2 > bytes.length) return false;
    const length = u16(bytes, i);
    if (length < 2 || i + length > bytes.length) return false;
    if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
      return length >= 8 && u16(bytes, i + 3) > 0 && u16(bytes, i + 5) > 0;
    }
    i += length;
  }
  return false;
}

function validSignature(bytes, extension) {
  if (extension === 'mp3') return mp3(bytes);
  if (extension === 'm4a') return m4a(bytes);
  if (extension === 'wav') return wav(bytes);
  if (extension === 'ogg') return ogg(bytes);
  if (extension === 'flac') return bytes.length >= 42 && ascii(bytes, 0, 'fLaC')
    && (bytes[4] & 127) === 0 && bytes[5] === 0 && bytes[6] === 0 && bytes[7] === 34;
  if (extension === 'aac') {
    if (bytes.length < 7 || bytes[0] !== 255 || (bytes[1] & 246) !== 240 || ((bytes[2] >> 2) & 15) > 12) return false;
    const length = ((bytes[3] & 3) << 11) | (bytes[4] << 3) | (bytes[5] >> 5);
    return length >= (bytes[1] & 1 ? 7 : 9) && length <= bytes.length;
  }
  if (extension === 'png') return png(bytes);
  if (extension === 'jpg') return jpeg(bytes);
  if (extension === 'webp') return bytes.length >= 30 && ascii(bytes, 0, 'RIFF')
    && u32(bytes, 4, true) + 8 === bytes.length && ascii(bytes, 8, 'WEBP')
    && ['VP8 ', 'VP8L', 'VP8X'].some((tag) => ascii(bytes, 12, tag))
    && u32(bytes, 16, true) >= 5 && u32(bytes, 16, true) + 20 <= bytes.length;
  return false;
}

function error(message, status, headers = {}) {
  return new Response(JSON.stringify({ error: message }), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export async function uploadMedia(request, put, publicBase = new URL('/', request.url).href) {
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  const format = Object.hasOwn(TYPES, type) ? TYPES[type] : null;
  if (!format) return error('仅支持 MP3、M4A、WAV、OGG、FLAC、AAC 音频或 JPG、PNG、WebP 封面。', 415);
  const [extension, contentType] = format;
  const isCover = contentType.startsWith('image/');
  const limit = isCover ? COVER_LIMIT : AUDIO_LIMIT;
  const sizeError = () => error(isCover ? '封面不能超过 4 MB。' : '音频不能超过 30 MB。', 413);
  const declared = request.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) return error('文件长度无效。', 400);
  if (Number(declared) > limit) return sizeError();
  if (!request.body) return error('请选择非空文件。', 400);
  const reader = request.body.getReader();
  // Browser uploads normally include a length. Allocate their binary buffer once.
  const fixed = declared === null ? null : new Uint8Array(Number(declared));
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); return sizeError(); }
      if (fixed) {
        if (size > fixed.byteLength) { await reader.cancel(); return error('文件长度与请求不一致，请重新上传。', 400); }
        fixed.set(value, size - value.byteLength);
      } else chunks.push(value);
    }
  } catch {
    return error('文件读取失败，请重新上传。', 400);
  } finally {
    reader.releaseLock();
  }
  if (!size) return error('请选择非空文件。', 400);
  if (declared !== null && Number(declared) !== size) return error('文件长度与请求不一致，请重新上传。', 400);
  const bytes = fixed || new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  chunks.length = 0;
  if (!validSignature(bytes, extension)) return error('文件内容与所选音频或图片格式不符，或文件已损坏。', 415);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
  const key = `${hash}.${extension}`;
  const saved = await put(key, bytes, { sha256: digest, httpMetadata: { contentType, cacheControl: CACHE_CONTROL } });
  if (!saved) return error('文件未能保存，请稍后重试。', 503);
  const root = new URL(publicBase.replace(/\/?$/, '/'));
  return new Response(JSON.stringify({ key, url: new URL(`media/${key}`, root).href }), {
    status: 201, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const PUBLIC_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, If-Range, If-None-Match',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, ETag',
  'X-Content-Type-Options': 'nosniff',
};

function parseRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2]) || !size) return null;
  const first = match[1] ? Number(match[1]) : null;
  const last = match[2] ? Number(match[2]) : null;
  if ([first, last].some((n) => n !== null && !Number.isSafeInteger(n))) return null;
  if (first === null) return last > 0 ? { offset: Math.max(0, size - last), length: Math.min(last, size) } : null;
  if (first >= size || (last !== null && last < first)) return null;
  return { offset: first, length: Math.min(last ?? size - 1, size - 1) - first + 1 };
}

async function read(request, bucket, key) {
  const metadata = await bucket.head(key);
  if (!metadata) return error('文件不存在。', 404, PUBLIC_HEADERS);
  const headers = new Headers({
    ...PUBLIC_HEADERS, 'Content-Type': CONTENT_TYPES[key.split('.').pop()],
    'Content-Length': String(metadata.size), 'Accept-Ranges': 'bytes',
    'Cache-Control': CACHE_CONTROL, 'Content-Disposition': `inline; filename="${key}"`,
  });
  const etag = metadata.httpEtag || (metadata.etag ? `"${metadata.etag}"` : undefined);
  if (etag) headers.set('ETag', etag);
  if (metadata.uploaded) headers.set('Last-Modified', metadata.uploaded.toUTCString());
  const condition = request.headers.get('If-None-Match');
  if (condition && (condition.trim() === '*' || (etag && condition.split(',').some((item) => item.trim().replace(/^W\//, '') === etag)))) {
    headers.delete('Content-Length');
    return new Response(null, { status: 304, headers });
  }
  // Range is defined for GET; HEAD reports the complete representation without downloading it.
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  const rangeHeader = request.headers.get('Range');
  const ifRange = request.headers.get('If-Range');
  const matchesIfRange = !ifRange || ifRange === etag
    || (metadata.uploaded && Number.isFinite(Date.parse(ifRange)) && metadata.uploaded.getTime() <= Date.parse(ifRange));
  let range;
  if (rangeHeader && matchesIfRange) {
    range = parseRange(rangeHeader, metadata.size);
    if (!range) return error('请求的文件字节范围无效。', 416, { ...PUBLIC_HEADERS, 'Content-Range': `bytes */${metadata.size}`, 'Accept-Ranges': 'bytes' });
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${metadata.size}`);
    headers.set('Content-Length', String(range.length));
  }
  const object = await bucket.get(key, range ? { range } : undefined);
  if (!object) return error('文件不存在。', 404, PUBLIC_HEADERS);
  if (!object.body) return error('文件暂时无法读取，请稍后重试。', 503, PUBLIC_HEADERS);
  return new Response(object.body, { status: range ? 206 : 200, headers });
}

// Local preview only. Production uses GitHub Contents and the Pages artifact.
export async function handleMedia(request, env) {
  const path = new URL(request.url).pathname;
  const isUpload = path === '/api/music/files';
  const key = path.startsWith('/media/') ? path.slice('/media/'.length) : '';
  const isPublic = KEY.test(key);
  if (!isUpload && !isPublic) return error('文件接口不存在。', 404, path.startsWith('/media/') ? PUBLIC_HEADERS : {});
  if (isPublic && request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...PUBLIC_HEADERS, 'Access-Control-Max-Age': '86400' } });
  if ((isUpload && request.method !== 'PUT') || (isPublic && !['GET', 'HEAD'].includes(request.method))) {
    return error('不支持此请求方法。', 405, { ...(isPublic ? PUBLIC_HEADERS : {}), Allow: isUpload ? 'PUT' : 'GET, HEAD, OPTIONS' });
  }
  if (!env.MUSIC) return error('预览媒体存储不可用。', 503, isPublic ? PUBLIC_HEADERS : {});
  try {
    return isUpload ? await uploadMedia(request, env.MUSIC.put.bind(env.MUSIC)) : await read(request, env.MUSIC, key);
  } catch {
    return error('媒体存储暂时不可用，请稍后重试。', 503, isPublic ? PUBLIC_HEADERS : {});
  }
}
