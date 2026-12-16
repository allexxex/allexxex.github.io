// Shared between the authenticated editor and the static Pages build.
export function validateMusic(input) {
  function expect(ok, message) {
    if (!ok) throw new Error(message);
  }
  function fields(value, allowed) {
    expect(value && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).every(key => allowed.includes(key)), '歌单含有无法识别的字段。');
  }
  function str(value, limit, label) {
    expect(typeof value === 'string' && value.length <= limit &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value), label + '格式或长度有误。');
    return value.trim();
  }
  function link(raw) {
    if (!raw) return '';
    const value = str(raw, 2048, '音乐资源地址');
    let url;
    try { url = new URL(value); } catch {}
    expect(url && url.protocol === 'https:' && !url.username && !url.password, '音乐和封面仅支持公开 HTTPS 地址。');
    return url.href;
  }
  fields(input, ['enabled', 'mode', 'showLyrics', 'volume', 'tracks', 'first']);
  const {enabled, mode, showLyrics, volume, first} = input;
  expect(typeof enabled === 'boolean' && typeof showLyrics === 'boolean', '音乐开关无效。');
  expect(['list','shuffle','single'].includes(mode), '播放模式无效。');
  expect(Number.isInteger(volume) && volume >= 0 && volume <= 100, '音量范围为 0 到 100。');
  expect(Array.isArray(input.tracks) && input.tracks.length <= 200, '首页歌单最多可添加 200 首。');
  const ids = new Set();
  const tracks = input.tracks.map(item => {
    fields(item, ['id','title','artist','audioUrl','coverUrl','duration','lyrics','offset']);
    const id = str(item.id, 64, '歌曲 ID');
    expect(/^[a-z0-9_-]+$/i.test(id) && !ids.has(id), '无效或重复的歌曲 ID。');
    ids.add(id);
    const title = str(item.title, 200, '歌名'), artist = str(item.artist ?? '', 240, '歌手');
    const audioUrl = link(item.audioUrl), coverUrl = link(item.coverUrl);
    expect(title && audioUrl, '请填写歌名并上传音频文件。');
    const duration = item.duration ?? 0, offset = item.offset ?? 0;
    expect(Number.isFinite(duration) && duration >= 0 && duration <= 86400, '歌曲时长超出范围。');
    expect(Number.isInteger(offset) && Math.abs(offset) <= 60000, '歌词偏移范围为正负 60 秒。');
    const lyrics = str(item.lyrics ?? '', 30000, '歌词');
    return {id, title, artist, audioUrl, coverUrl, duration, lyrics, offset};
  });
  expect(tracks.length ? ids.has(first) : first === '', '首播歌曲不在歌单中。');
  return {enabled, mode, showLyrics, volume, first, tracks};
}
