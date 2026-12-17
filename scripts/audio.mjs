import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';

const execute = promisify(execFile);
const formats = { mp3: 'mp3', m4a: 'mov', wav: 'wav', ogg: 'ogg', flac: 'flac', aac: 'aac' };

// Only the already verified, staged files are inputs. Keep the full-quality
// originals for fallback and never write generated streams to the repository.
export async function addAudioStreams(directory, canonical, media, tracks = [], runEncoder = execute) {
  const deadline = Date.now() + 240_000;
  for (const { key } of media) {
    if (Date.now() >= deadline) break;
    const format = formats[path.extname(key).slice(1)];
    if (!format) continue;
    const url = new URL('media/' + key, canonical).href;
    const matching = tracks.filter(track => track.audioUrl === url);
    if (!matching.length) continue;
    const input = path.join(directory, key);
    const { size } = await stat(input);
    // Skip small files and tracks already near or below the target bitrate.
    if (size < 256 * 1024 || size <= matching[0].duration * 16_000) continue;
    const name = key.slice(0, 64) + '.128.mp3';
    const output = path.join(directory, name);
    try {
      // Force an audio demuxer, prohibit network protocols and discard artwork.
      // A seekable output lets the MP3 muxer finish its gapless and seek index.
      await runEncoder(process.env.FFMPEG_PATH || 'ffmpeg', [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-n',
        '-protocol_whitelist', 'file', '-f', format, '-i', input,
        '-map', '0:a:0', '-vn', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
        '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', '-ac', '2',
        '-write_xing', '1', '-id3v2_version', '0', '-write_id3v1', '0', output,
      ], {
        timeout: 45_000, killSignal: 'SIGKILL', windowsHide: true,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      });
      const result = await stat(output);
      if (result.size > 0 && result.size < size) {
        const streamUrl = new URL('media/' + name, canonical).href;
        for (const track of matching) track.streamUrl = streamUrl;
        continue;
      }
    } catch (error) {
      console.warn('Audio optimization unavailable, serving original:', error.code || 'encoding failed');
      await rm(output, { force: true });
      if (error.code === 'ENOENT') break;
      continue;
    }
    await rm(output, { force: true });
  }
}
