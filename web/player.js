(() => {
  'use strict';
  const instances = new WeakMap();
  const make = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  function mediaUrl(value) {
    if (typeof value !== 'string' || value !== value.trim() || value.length > 4096) return '';
    try {
      const url = new URL(value);
      if (url.username || url.password) return '';
      if (url.protocol === 'https:') return url.href;
      if (globalThis.location?.hostname === '127.0.0.1' && url.protocol === 'http:' && url.origin === globalThis.location.origin && url.pathname.startsWith('/media/')) return url.href;
    } catch (_) {}
    return '';
  }
  function streamFor(track) {
    const source = mediaUrl(track.audioUrl), stream = mediaUrl(track.streamUrl);
    // Only accept a build-generated sibling of the corresponding site upload.
    if (!stream || !source || new URL(source).origin !== globalThis.location?.origin) return '';
    const match = source.match(/^(https:\/\/[^?#]+\/media\/[a-f0-9]{64})\.(?:mp3|m4a|ogg|flac|aac|wav)$/);
    return match && stream === match[1] + '.128.mp3' ? stream : '';
  }
  function parseLyrics(value, offset = 0) {
    if (typeof value !== 'string') return [];
    let lrcOffset = 0;
    for (const match of value.matchAll(/\[offset\s*:\s*([+-]?[0-9]+)\s*\]/gi)) {
      if (Number.isFinite(Number(match[1]))) lrcOffset = Number(match[1]) / 1000;
    }
    const result = [], stamp = /^\s*\[([0-9]+):([0-9]{1,2})(?:\.([0-9]+))?\]/;
    const delay = Number.isFinite(offset) ? offset / 1000 : 0;
    for (const raw of value.split(/\r\n|\n|\r/)) {
      let rest = raw.trim(), match; const times = [];
      while ((match = stamp.exec(rest))) {
        const at = Number(match[1]) * 60 + Number(match[2]) + Number('0.' + (match[3] || '0')) - lrcOffset + delay;
        if (Number(match[2]) < 60 && Number.isFinite(at)) times.push(Math.max(0, at));
        rest = rest.slice(match[0].length);
      }
      if (rest.trim()) for (const at of times) result.push({ at, text: rest.trim() });
    }
    return result.sort((a, b) => a.at - b.at);
  }
  function clock(seconds) { if (!Number.isFinite(seconds) || seconds < 0) return '--:--'; const whole = Math.floor(seconds); return String(Math.floor(whole / 60)).padStart(2, '0') + ':' + String(whole % 60).padStart(2, '0'); }
  function icon(name) {
    const paths = {
      play: 'M8 5v14l11-7z', pause: 'M7 5h3v14H7zm7 0h3v14h-3z',
      prev: 'M5 5h2v14H5zm14 0v14L8 12z', next: 'M17 5h2v14h-2zM5 5l11 7-11 7z',
      volume: 'M3 9h4l5-4v14l-5-4H3zM15 8v8h2V8zm4-3v14h2V5z',
      mute: 'M3 9h4l5-4v14l-5-4H3zm13-1-2 2 3 2-3 2 2 2 3-3 2 2 1-2-2-1 2-2-1-2-2 2z',
      list: 'M3 5h2v2H3zm4 0h14v2H7zM3 11h2v2H3zm4 0h14v2H7zM3 17h2v2H3zm4 0h14v2H7z',
      close: 'm6 4 6 6 6-6 2 2-6 6 6 6-2 2-6-6-6 6-2-2 6-6-6-6z'
    };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.classList.add('tm-icon');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', paths[name] || paths.play); svg.append(path); return svg;
  }
  function button(label, name, className = '') { const node = make('button', 'tm-button ' + className); node.type = 'button'; node.setAttribute('aria-label', label); node.title = label; if (name) node.append(icon(name)); return node; }

  function mount(host, config) {
    if (!host) return null;
    instances.get(host)?.destroy();
    const overview = host.querySelector('#workspace-overview');
    if (config?.enabled !== true || !Array.isArray(config.tracks) || !config.tracks.length) return null;
    const tracks = config.tracks.filter((track) => track && typeof track === 'object').map((track, index) => ({
      id: typeof track.id === 'string' ? track.id : String(index),
      title: typeof track.title === 'string' && track.title.trim() ? track.title : '未命名曲目',
      artist: typeof track.artist === 'string' ? track.artist : '',
      audioUrl: mediaUrl(track.audioUrl), streamUrl: streamFor(track), coverUrl: mediaUrl(track.coverUrl),
      lyricText: config.showLyrics !== false && typeof track.lyrics === 'string' ? track.lyrics.trim() : '',
      duration: Number.isFinite(track.duration) && track.duration > 0 ? track.duration : 0,
      lyrics: config.showLyrics === false ? [] : parseLyrics(track.lyrics, track.offset)
    })).filter((track) => track.audioUrl);
    if (!tracks.length) return null;

    const panel = make('section', 'tm-player'); panel.setAttribute('aria-label', '终端音乐播放器');
    const bar = make('div', 'terminal-bar tm-window');
    const dots = make('span', 'window-dots'); dots.setAttribute('aria-hidden', 'true'); dots.append(make('i'), make('i'), make('i'));
    bar.append(dots, make('span', '', 'workspace — radio'), make('span', 'tm-live-label', 'MUSIC'));
    const body = make('div', 'tm-body');
    const commandRow = make('div', 'tm-command-row'), command = make('p', 'tm-command'); command.append(make('b', '', '$'), document.createTextNode(' ./player'), make('span', 'tm-argument', ' --music'));
    const counter = make('span', 'tm-counter'); commandRow.append(command, counter);
    const titleRow = make('div', 'tm-title-row'), cover = make('div', 'tm-cover'), image = make('img'); image.alt = ''; image.referrerPolicy = 'no-referrer'; cover.append(image);
    const identity = make('div', 'tm-identity'), title = make('h2', 'tm-title'), artist = make('p', 'tm-artist'), sourceLabel = make('span', 'tm-source');
    title.setAttribute('aria-live', 'polite'); identity.append(title, artist, sourceLabel); titleRow.append(cover, identity);
    const lyricsBox = make('div', 'tm-lyrics'); lyricsBox.setAttribute('aria-label', '歌词，可选择时间定位'); lyricsBox.setAttribute('role', 'group');
    const lyricEmpty = make('div', 'tm-lyric-empty'), lyricIcon = make('span', 'tm-lyric-symbol', '♫'), lyricMessage = make('p'); lyricEmpty.append(lyricIcon, lyricMessage);
    const message = make('p', 'tm-message'); message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
    const progressRow = make('div', 'tm-progress'), elapsed = make('span', 'tm-elapsed', '00:00'), total = make('span', '', '--:--');
    const seek = make('input', 'tm-range'); seek.type = 'range'; seek.min = '0'; seek.max = '1'; seek.step = '0.01'; seek.value = '0'; seek.setAttribute('aria-label', '播放进度');
    progressRow.append(elapsed, seek, total);
    const controls = make('div', 'tm-controls'), transport = make('div', 'tm-transport');
    const previous = button('上一首', 'prev'), play = button('播放', 'play', 'tm-play'), next = button('下一首', 'next'); transport.append(previous, play, next);
    const modeButton = button('切换播放模式', '', 'tm-mode');
    const queueButton = button('播放列表', 'list', 'tm-queue-button'); queueButton.setAttribute('aria-expanded', 'false'); queueButton.setAttribute('aria-controls', 'terminal-playlist');
    controls.append(modeButton, transport, queueButton);
    const bottomRow = make('div', 'tm-bottom-row'), volumeRow = make('div', 'tm-volume');
    const mute = button('静音', 'volume'), volume = make('input', 'tm-range'); volume.type = 'range'; volume.min = '0'; volume.max = '100'; volume.step = '1'; volume.setAttribute('aria-label', '音量');
    volume.value = String(Number.isFinite(config.volume) ? clamp(config.volume, 0, 100) : 30); const volumeText = make('span', 'tm-volume-value'); volumeRow.append(mute, volume, volumeText);
    const ready = make('span', 'tm-ready', 'LISTEN AT YOUR PACE');
    bottomRow.append(volumeRow, ready);
    const queue = make('section', 'tm-queue'); queue.id = 'terminal-playlist'; queue.hidden = true; queue.setAttribute('aria-label', '播放列表');
    const queueHead = make('div', 'tm-queue-head'), closeQueue = button('关闭播放列表', 'close'); queueHead.append(make('h3', '', '~/music/playlist'), closeQueue); queue.append(queueHead);
    const queueList = make('div', 'tm-queue-list'); queue.append(queueList);
    body.append(commandRow, titleRow, lyricsBox, lyricEmpty, progressRow, controls, bottomRow, message, queue); panel.append(bar, body);

    let index = Math.max(0, tracks.findIndex((track) => track.id === config.first));
    let mode = ['list', 'shuffle', 'single'].includes(config.mode) ? config.mode : 'list';
    let audio = null, mediaBound = false, position = 0, pendingSeek = 0, activeLyric = -2, destroyed = false;
    let playing = false, pending = false, intent = 0, manualScrollUntil = 0, scrubbing = false, lastVolume = Number(volume.value) || 30;
    let wantsPlayback = false, timeout, slowTimer, failed = false, awaitingGesture = false;
    let useOriginal = false, bufferedUntil = 0, allowPageClick = true;
    const remainingMotion = new Set(['mousemove', 'wheel']);
    let lyricNodes = [], queueNodes = [], listenerCleanup = [];
    const currentTrack = () => tracks[index];
    const duration = () => audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : currentTrack().duration;
    const say = (text, error = false) => { message.textContent = text; message.hidden = !text; message.classList.toggle('tm-error', error); };
    function paintRange(node) { const max = Number(node.max) || 1; node.style.setProperty('--fill', clamp(Number(node.value) / max * 100, 0, 100) + '%'); }
    function updateControls() {
      const track = currentTrack(), labels = { list: '顺序', shuffle: '随机', single: '单曲' };
      const labelType = !track.lyricText ? '' : lyricNodes.length ? ' · 同步歌词' : ' · 文本歌词';
      sourceLabel.textContent = '本地音乐' + labelType;
      lyricsBox.hidden = !track.lyricText;
      lyricEmpty.hidden = !lyricsBox.hidden;
      lyricIcon.textContent = failed ? '!' : '♫';
      lyricMessage.textContent = failed ? '音频加载失败' : config.showLyrics === false ? '歌词显示已关闭' : '暂无歌词';
      play.replaceChildren(icon(playing || pending ? 'pause' : 'play'));
      const label = pending ? '取消加载' : playing ? '暂停' : awaitingGesture ? '点击播放音乐' : failed ? '重试播放' : '播放'; play.setAttribute('aria-label', label); play.title = label;
      ready.textContent = !awaitingGesture ? 'LISTEN AT YOUR PACE'
        : remainingMotion.size === 2 ? '$ MOVE / SCROLL' : '$ CLICK TO PLAY';
      play.setAttribute('aria-pressed', String(playing)); panel.classList.toggle('tm-playing', playing); panel.classList.toggle('tm-loading', pending);
      modeButton.textContent = labels[mode]; modeButton.setAttribute('aria-label', '播放模式：' + labels[mode] + '，点击切换'); modeButton.title = '播放模式：' + labels[mode];
      previous.disabled = next.disabled = tracks.length < 2;
      seek.disabled = !duration() || failed;
      volumeText.textContent = volume.value + '%'; mute.replaceChildren(icon(Number(volume.value) === 0 ? 'mute' : 'volume')); mute.setAttribute('aria-label', Number(volume.value) === 0 ? '取消静音' : '静音');
      queueNodes.forEach((node, i) => { node.setAttribute('aria-current', String(i === index)); });
      paintRange(volume);
    }
    function updateLyrics(force = false) {
      if (!lyricNodes.length || lyricsBox.hidden) return;
      let found = -1; currentTrack().lyrics.forEach((line, i) => { if (line.at <= position + 0.01) found = i; });
      if (found === activeLyric && !force) return; activeLyric = found;
      lyricNodes.forEach((node, i) => node.setAttribute('aria-current', String(i === found)));
      if (found >= 0 && Date.now() >= manualScrollUntil) {
        const node = lyricNodes[found], target = Math.max(0, node.offsetTop - (lyricsBox.clientHeight - node.offsetHeight) / 2);
        const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (lyricsBox.scrollTo) lyricsBox.scrollTo({ top: target, behavior: reduced || force ? 'auto' : 'smooth' }); else lyricsBox.scrollTop = target;
      }
    }
    function updateProgress() {
      const end = duration(); total.textContent = end ? clock(end) : '--:--'; elapsed.textContent = clock(position);
      seek.max = String(end || 1); if (!scrubbing) seek.value = String(clamp(position, 0, end || 0));
      seek.setAttribute('aria-valuetext', clock(position) + ' / ' + (end ? clock(end) : '时长未知')); paintRange(seek); updateLyrics();
    }
    function clearLoading() {
      clearTimeout(timeout); clearTimeout(slowTimer);
    }
    function disarmPageInput() {
      document.removeEventListener('click', onPageClick, true);
      document.removeEventListener('mousemove', onPageMotion, true);
      document.removeEventListener('wheel', onPageMotion, true);
      awaitingGesture = false;
    }
    function armPageInput() {
      awaitingGesture = true;
      document.addEventListener('click', onPageClick, true);
      for (const type of remainingMotion) {
        document.addEventListener(type, onPageMotion, { capture: true, passive: true });
      }
    }
    function onPageMotion(event) {
      if (!awaitingGesture || destroyed || !event.isTrusted || event.buttons || document.hidden) return;
      if (event.type === 'wheel') {
        if (event.ctrlKey || (!event.deltaX && !event.deltaY)) return;
      } else if (!event.movementX && !event.movementY) return;
      // Motion doesn't grant user activation. Try each signal at most once,
      // keeping a real click available if the browser still requires it.
      if (!remainingMotion.delete(event.type)) return;
      startPlayback('正在连接音频…', true);
    }
    function onPageClick(event) {
      if (!awaitingGesture || destroyed || !event.isTrusted || (event.button ?? 0) !== 0) return;
      // A click on a transport or volume control belongs to that control alone.
      const path = event.composedPath?.() || [];
      if ([play, previous, next, volumeRow, queueList].some(node =>
        path.includes(node) || node.contains(event.target))) return;
      // Stay inside the original event. An async request here can lose activation.
      startPlayback();
    }
    function releaseAudio() {
      clearLoading(); disarmPageInput(); wantsPlayback = false;
      intent++; listenerCleanup.forEach((remove) => remove()); listenerCleanup = [];
      if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); audio.remove(); audio = null; }
      bufferedUntil = 0; mediaBound = false; playing = pending = false;
    }
    function playbackFailed(reason) {
      if (!wantsPlayback) return;
      pendingSeek = position;
      if (reason === 'permission') {
        // Keep the same element and buffered data through refused attempts.
        clearLoading(); intent++; wantsPlayback = playing = pending = failed = false;
        if (allowPageClick) armPageInput();
        if (audio && !globalThis.navigator?.connection?.saveData) audio.preload = 'auto';
        say(awaitingGesture ? '$ play · 点击页面任意位置播放' : '请点击播放按钮开始。');
        updateControls(); updateProgress();
        return;
      }
      if (currentTrack().streamUrl && !useOriginal) {
        useOriginal = true; mediaBound = false; bufferedUntil = 0;
        startPlayback('正在切换到原音频…');
        return;
      }
      releaseAudio();
      failed = true; useOriginal = false;
      say(reason === 'timeout' ? '缓冲超时，点击播放重试。' : '音频加载失败，点击播放重试。', true);
      updateControls(); updateProgress();
    }
    function watchLoading() {
      clearLoading();
      slowTimer = setTimeout(() => {
        if (pending && wantsPlayback) say('网络较慢，正在缓冲…');
      }, 4000);
      timeout = setTimeout(() => playbackFailed('timeout'), 20000);
    }
    function prepareAudio() {
      if (audio || !currentTrack().audioUrl) return;
      const element = make('audio'); element.preload = 'metadata'; element.hidden = true; element.volume = Number(volume.value) / 100;
      audio = element; panel.append(element);
      const on = (event, callback) => { const handler = () => { if (!destroyed && audio === element) callback(); }; element.addEventListener(event, handler); listenerCleanup.push(() => element.removeEventListener(event, handler)); };
      on('loadedmetadata', () => {
        if (pending && wantsPlayback) watchLoading();
        if (pendingSeek > 0) { try { element.currentTime = clamp(pendingSeek, 0, duration() || pendingSeek); } catch (_) { say('该音源暂不支持定位。', true); } }
        updateControls(); updateProgress();
      });
      on('progress', () => {
        if (!pending || !wantsPlayback || !element.buffered?.length) return;
        const end = element.buffered.end(element.buffered.length - 1);
        if (end > bufferedUntil) {
          bufferedUntil = end;
          watchLoading();
          say('正在缓冲 · ' + clock(end));
        }
      });
      on('timeupdate', () => { if (!scrubbing) position = Math.max(0, element.currentTime || 0); updateProgress(); });
      on('durationchange', () => { updateProgress(); updateControls(); });
      on('canplay', updateControls);
      on('playing', () => {
        if (!wantsPlayback) { element.pause(); return; }
        clearLoading(); disarmPageInput(); allowPageClick = false;
        playing = true; pending = false; say(''); updateControls();
      });
      on('waiting', () => {
        if (wantsPlayback && !element.paused && !pending) {
          pending = true; playing = false; say('正在缓冲…'); watchLoading(); updateControls();
        }
      });
      on('pause', () => { if (element.paused && !pending) { playing = false; updateControls(); } });
      on('ended', () => { if (!wantsPlayback) return; playing = pending = false; if (mode === 'single') { position = pendingSeek = 0; element.currentTime = 0; startPlayback(); } else selectTrack(nextIndex(1), true); });
      on('error', () => playbackFailed('media'));
    }
    function bindAudio() {
      prepareAudio();
      if (!audio || mediaBound) return;
      mediaBound = true;
      const track = currentTrack();
      audio.src = (!useOriginal && track.streamUrl) || track.audioUrl;
    }
    function startPlayback(status = '正在连接音频…', fromMotion = false) {
      if (destroyed || !currentTrack().audioUrl) return;
      if (awaitingGesture && !fromMotion) allowPageClick = false;
      disarmPageInput();
      if (audio?.error && mediaBound) {
        if (currentTrack().streamUrl) useOriginal = true;
        mediaBound = false; bufferedUntil = 0;
      }
      failed = false; wantsPlayback = true; pending = true;
      bindAudio(); const element = audio, token = ++intent;
      say(status); watchLoading(); updateControls(); updateLyrics(true);
      const reject = (error) => {
        if (destroyed || token !== intent || audio !== element) return;
        playbackFailed(error?.name === 'NotAllowedError' ? 'permission' : 'media');
      };
      try { const promise = element.play(); if (promise?.catch) promise.catch(reject); } catch (error) { reject(error); }
    }
    function pausePlayback() {
      if (!wantsPlayback) return;
      allowPageClick = false; disarmPageInput();
      if (pending) { pendingSeek = position; releaseAudio(); }
      else { intent++; wantsPlayback = false; audio?.pause(); playing = false; }
      say(''); updateControls();
    }
    function seekTo(value) {
      if (!currentTrack().audioUrl || !Number.isFinite(value) || failed) return;
      position = pendingSeek = clamp(value, 0, duration() || Math.max(value, 0));
      if (audio && mediaBound && audio.readyState > 0) { try { audio.currentTime = position; } catch (_) { say('该音源暂不支持定位。', true); } }
      updateProgress(); updateLyrics(true);
    }
    function nextIndex(direction) {
      if (mode === 'shuffle' && tracks.length > 1) return (index + 1 + Math.floor(Math.random() * (tracks.length - 1))) % tracks.length;
      return (index + direction + tracks.length) % tracks.length;
    }
    function selectTrack(nextValue, autoplay = false) {
      useOriginal = false;
      releaseAudio(); index = nextValue; position = pendingSeek = 0; activeLyric = -2; manualScrollUntil = 0; scrubbing = false; say('');
      const track = currentTrack(); title.textContent = track.title; artist.textContent = track.artist; artist.hidden = !track.artist;
      failed = false; awaitingGesture = false;
      counter.textContent = String(index + 1).padStart(2, '0') + ' / ' + String(tracks.length).padStart(2, '0');
      image.onerror = () => { image.onerror = null; image.src = './assets/terminal-penguin.svg'; cover.classList.add('tm-pixel-cover'); };
      image.src = track.coverUrl || './assets/terminal-penguin.svg'; cover.classList.toggle('tm-pixel-cover', !track.coverUrl);
      lyricsBox.setAttribute('aria-label', track.lyrics.length ? '同步歌词，可选择时间定位' : '文本歌词');
      lyricNodes = track.lyrics.length ? track.lyrics.map((line) => {
        const row = make('button', 'tm-lyric-row'); row.type = 'button'; row.setAttribute('aria-label', '定位到 ' + clock(line.at) + '，' + line.text);
        row.append(make('time', 'tm-stamp', clock(line.at)), make('span', '', line.text)); row.addEventListener('click', () => { manualScrollUntil = 0; seekTo(line.at); }); return row;
      }) : [];
      lyricsBox.replaceChildren(...lyricNodes);
      if (!lyricNodes.length && track.lyricText) lyricsBox.append(make('p', 'tm-plain-lyrics', track.lyricText));
      lyricsBox.scrollTop = 0;
      updateControls(); updateProgress(); setQueue(false);
      if (autoplay) startPlayback();
    }
    function setQueue(open) { queue.hidden = !open; queueButton.setAttribute('aria-expanded', String(open)); }
    queueNodes = tracks.map((track, i) => {
      const row = make('button', 'tm-queue-item'); row.type = 'button'; const label = make('span', 'tm-queue-title'); label.append(make('strong', '', track.title), make('small', '', track.artist || '本地音乐'));
      row.append(make('span', 'tm-queue-index', String(i + 1).padStart(2, '0')), label, make('span', 'tm-queue-duration', clock(track.duration || NaN)));
      row.addEventListener('click', () => selectTrack(i, true)); return row;
    }); queueList.append(...queueNodes);
    play.addEventListener('click', () => playing || pending ? pausePlayback() : startPlayback());
    previous.addEventListener('click', () => selectTrack(nextIndex(-1), playing || pending || awaitingGesture));
    next.addEventListener('click', () => selectTrack(nextIndex(1), playing || pending || awaitingGesture));
    modeButton.addEventListener('click', () => { mode = mode === 'list' ? 'shuffle' : mode === 'shuffle' ? 'single' : 'list'; updateControls(); });
    volume.addEventListener('input', () => { if (audio) audio.volume = Number(volume.value) / 100; if (Number(volume.value) > 0) lastVolume = Number(volume.value); updateControls(); });
    mute.addEventListener('click', () => { if (Number(volume.value) > 0) { lastVolume = Number(volume.value); volume.value = '0'; } else volume.value = String(lastVolume || 30); if (audio) audio.volume = Number(volume.value) / 100; updateControls(); });
    seek.addEventListener('input', () => { scrubbing = true; position = Number(seek.value); elapsed.textContent = clock(position); paintRange(seek); });
    seek.addEventListener('change', () => { scrubbing = false; seekTo(Number(seek.value)); });
    seek.addEventListener('blur', () => { if (scrubbing) { scrubbing = false; seekTo(Number(seek.value)); } });
    lyricsBox.addEventListener('wheel', () => { manualScrollUntil = Date.now() + 4000; }, { passive: true });
    lyricsBox.addEventListener('touchstart', () => { manualScrollUntil = Date.now() + 4000; }, { passive: true });
    queueButton.addEventListener('click', () => setQueue(queue.hidden)); closeQueue.addEventListener('click', () => { setQueue(false); queueButton.focus(); });
    panel.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !queue.hidden) { setQueue(false); queueButton.focus(); } });
    const pageHide = () => pausePlayback(); globalThis.addEventListener('pagehide', pageHide);
    if (overview) overview.hidden = true; host.classList.add('has-music'); host.setAttribute('aria-label', '音乐工作区'); host.append(panel);
    // Try on arrival. Only a permission refusal arms the page input listeners.
    selectTrack(index, true);
    const instance = { destroy() { if (destroyed) return; destroyed = true; releaseAudio(); globalThis.removeEventListener('pagehide', pageHide); panel.remove(); host.classList.remove('has-music'); host.setAttribute('aria-label', '工作区概览'); if (overview) overview.hidden = false; instances.delete(host); } };
    instances.set(host, instance); return instance;
  }
  globalThis.TerminalMusic = Object.freeze({ mount });
})();
