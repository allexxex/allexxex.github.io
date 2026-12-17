import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../web/player.js', import.meta.url), 'utf8');
const audioUrl = id => `https://media.example.test/media/track-${id}.mp3`;
const song = (id, extra = {}) => ({ id: `l${id}`, title: `Track ${id}`, artist: 'Artist', audioUrl: audioUrl(id), lyrics: '[00:01.00]Line one', ...extra });

function harness(tracks, options = {}, initialPlayResults = []) {
  const created = [], playResults = initialPlayResults.slice(), timers = new Map();
  let timerId = 0, now = 100000;
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null;
      this.attributes = new Map(); this.events = new Map(); this.className = ''; this.hidden = false; this.disabled = false;
      this.style = { setProperty() {}, removeProperty() {} };
      this.classList = {
        contains: name => this.className.split(/\s+/).includes(name),
        add: (...names) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(' '); },
        remove: (...names) => { this.className = this.className.split(/\s+/).filter(name => !names.includes(name)).join(' '); },
        toggle: (name, force) => { const add = force ?? !this.classList.contains(name); this.classList[add ? 'add' : 'remove'](name); return add; }
      };
      this.clientHeight = 160; this.offsetHeight = 40; this.offsetTop = 0;
      if (tag === 'audio') {
        this.paused = true; this.error = null; this.duration = NaN; this.currentTime = 0;
        this.readyState = 0; this.volume = 1; this.playCalls = 0; this.loadCalls = 0;
        this.seekable = { length: 0, start: () => 0, end: () => this.duration };
        this.buffered = { length: 0, start: () => 0, end: () => 0 };
      }
      created.push(this);
    }
    get parentElement() { return this.parentNode; }
    contains(node) { for (; node; node = node.parentNode) if (node === this) return true; return false; }
    set src(url) { this.url = url; this.error = null; this.currentTime = 0; this.readyState = 0; }
    get src() { return this.url; }
    set textContent(value) { this.replaceChildren(); this.text = String(value); }
    get textContent() { return this.text || this.children.map(child => child.textContent).join(''); }
    append(...nodes) { for (const node of nodes) { node.remove(); node.parentNode = this; this.children.push(node); } }
    appendChild(node) { this.append(node); return node; }
    replaceChildren(...nodes) { for (const node of [...this.children]) node.remove(); this.text = ''; this.append(...nodes); }
    remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter(node => node !== this); this.parentNode = null; } }
    setAttribute(name, value) { this.attributes.set(name, String(value)); if (name === 'class') this.className = String(value); if (name === 'src') this.src = String(value); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); if (name === 'src') this.src = ''; }
    addEventListener(name, callback) { if (!this.events.has(name)) this.events.set(name, new Set()); this.events.get(name).add(callback); }
    removeEventListener(name, callback) { this.events.get(name)?.delete(callback); }
    emit(name, fields = {}) { for (const callback of [...(this.events.get(name) || [])]) callback({ type: name, target: this, ...fields }); }
    click(fields = {}) {
      if (this.disabled) return;
      const path = [];
      for (let n = this; n; n = n.parentNode) path.push(n);
      const event = { target: this, composedPath: () => [...path, document], isTrusted: true, button: 0, ...fields };
      document.emit('click', event);
      for (const n of path) n.emit('click', event);
    }
    querySelectorAll(selector) {
      const matches = node => selector.startsWith('.') ? node.classList.contains(selector.slice(1)) : selector.startsWith('#') ? node.id === selector.slice(1) : node.tagName.toLowerCase() === selector;
      return this.children.flatMap(node => [...(matches(node) ? [node] : []), ...node.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    focus() {}
    scrollTo(options) { this.scrollTop = options.top; }
    play() {
      this.playCalls++; this.paused = false;
      const result = playResults.length ? playResults.shift() : Promise.resolve();
      return typeof result === 'function' ? result() : result;
    }
    pause() { const changed = !this.paused; this.paused = true; if (changed) this.emit('pause'); }
    load() { this.loadCalls++; }
  }
  const document = Object.assign(new Element('#document'), { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; } });
  document.body = new Element('body');
  const host = new Element('div'), overview = new Element('div'); overview.id = 'workspace-overview'; host.append(overview);
  const schedule = (callback, delay) => { const id = ++timerId; timers.set(id, { callback, at: now + delay }); return id; };
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      timers.delete(next[0]); now = next[1].at; next[1].callback();
    }
    now = end;
  }
  const context = vm.createContext({ document, URL, console, location: { hostname: 'example.test', origin: 'https://example.test' },
    Date: { now: () => now }, performance: { now: () => now },
    setTimeout: schedule, clearTimeout: id => timers.delete(id), setInterval: schedule, clearInterval: id => timers.delete(id),
    addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: true }) });
  vm.runInContext(source, context, { filename: 'player.js' });
  const instance = context.TerminalMusic.mount(host, { enabled: true, volume: 30, mode: 'list', showLyrics: true, tracks, ...options });
  return { host, created, playResults, instance, document, advance, get: selector => host.querySelector(selector), all: selector => host.querySelectorAll(selector),
    audio: () => created.filter(node => node.tagName === 'AUDIO'), panel: () => host.querySelector('.tm-player') };
}

function setup(t, tracks, options, initialPlayResults) { const h = harness(tracks, options, initialPlayResults); t.after(() => h.instance?.destroy()); return h; }
function assertPlaying(h, value) {
  assert.equal(h.panel().classList.contains('tm-playing'), value);
  assert.equal(h.get('.tm-play').getAttribute('aria-pressed'), String(value));
}

test('the preferred track attempts audible autoplay once and waits for a real playing event', t => {
  const h = setup(t, [song(123), song(123456)], { first: 'l123456' });
  assert.equal(h.audio().length, 1);
  assert.equal(h.created.some(node => node.tagName === 'IFRAME'), false);
  assert.equal(h.get('.tm-play').disabled, false);
  const audio = h.audio()[0];
  assert.ok(audio);
  assert.equal(audio.src, audioUrl(123456));
  assert.equal(audio.playCalls, 1);
  assert.equal(audio.volume, 0.3);
  assertPlaying(h, false);
  audio.emit('playing');
  assertPlaying(h, true);
  assert.equal(h.panel().classList.contains('tm-loading'), false);
  assert.equal(h.created.some(node => node.tagName === 'IFRAME'), false);
});

const refused = () => Promise.reject(Object.assign(new Error('Blocked'), { name: 'NotAllowedError' }));
const streamBase = 'https://example.test/media/' + 'a'.repeat(64);
const optimized = song(123, { audioUrl: streamBase + '.mp3', streamUrl: streamBase + '.128.mp3' });

test('blocked autoplay preloads and starts synchronously on the first trusted page click only', async t => {
  const h = setup(t, [song(123)], {}, [refused()]);
  await Promise.resolve(); await Promise.resolve();
  assertPlaying(h, false);
  assert.equal(h.panel().classList.contains('tm-loading'), false);
  assert.equal(h.get('.tm-play').disabled, false);
  assert.equal(h.get('.tm-message').hidden, false);
  assert.equal(h.get('.tm-message').classList.contains('tm-error'), false);
  assert.equal(h.audio().length, 1);
  const audio = h.audio()[0];
  assert.equal(audio.preload, 'auto');
  assert.equal(audio.src, audioUrl(123));
  assert.match(h.get('.tm-message').textContent, /点击页面任意位置/);
  h.document.body.click({ isTrusted: false });
  h.document.body.click({ button: 2 });
  assert.equal(audio.playCalls, 1);
  h.document.body.click({ pointerType: 'touch' });
  assert.equal(audio.playCalls, 2);
  assert.equal(h.audio().length, 1);
  audio.emit('playing'); assertPlaying(h, true);
  h.get('.tm-play').click(); h.document.body.click();
  assert.equal(audio.playCalls, 2);
  assertPlaying(h, false);
});

const moveMouse = (h, fields = {}) => h.document.emit('mousemove', {
  target: h.document.body, isTrusted: true, buttons: 0, movementX: 3, movementY: 0, ...fields,
});
const scrollWheel = (h, fields = {}) => h.document.emit('wheel', {
  target: h.document.body, isTrusted: true, buttons: 0, deltaY: -100, deltaX: 0, ...fields,
});
function assertActivityRemoved(h) {
  for (const event of ['mousemove', 'wheel', 'click']) {
    assert.equal(h.document.events.get(event)?.size || 0, 0, event + ' should be disarmed');
  }
}

for (const [name, trigger] of [['mouse movement', moveMouse], ['wheel scrolling', scrollWheel]]) {
  test('trusted ' + name + ' starts once and cannot override a later pause', async t => {
    const h = setup(t, [song(123)], {}, [refused()]);
    await Promise.resolve();
    const audio = h.audio()[0];
    trigger(h); trigger(h);
    assert.equal(audio.playCalls, 2);
    audio.emit('playing');
    assertActivityRemoved(h);
    h.get('.tm-play').click();
    moveMouse(h); scrollWheel(h); h.document.body.click();
    assertPlaying(h, false);
    assert.equal(audio.playCalls, 2);
  });
}

test('rejected movement and scrolling each consume one attempt and leave the click available', async t => {
  const h = setup(t, [song(123)], {}, [refused()]);
  await Promise.resolve();
  const audio = h.audio()[0];
  h.playResults.push(refused);
  moveMouse(h, { movementX: 0, movementY: -1 });
  await Promise.resolve();
  moveMouse(h);
  assert.equal(audio.playCalls, 2);
  h.playResults.push(refused);
  scrollWheel(h, { deltaX: 5, deltaY: 0 });
  await Promise.resolve();
  scrollWheel(h); moveMouse(h);
  assert.equal(audio.playCalls, 3);
  h.document.body.click();
  assert.equal(audio.playCalls, 4);
  audio.emit('playing'); assertPlaying(h, true); assertActivityRemoved(h);
});

test('synthetic, motionless, zoom and drag events do not initiate playback', async t => {
  const h = setup(t, [song(123)], {}, [refused()]);
  await Promise.resolve();
  moveMouse(h, { isTrusted: false }); scrollWheel(h, { isTrusted: false });
  moveMouse(h, { movementX: 0 }); scrollWheel(h, { deltaY: 0 });
  moveMouse(h, { buttons: 1 }); scrollWheel(h, { ctrlKey: true });
  assert.equal(h.audio()[0].playCalls, 1);
  h.get('.tm-play').click();
  h.audio()[0].emit('playing');
  assertActivityRemoved(h);
});

test('player controls handle their own clicks without triggering page playback twice', async t => {
  const h = setup(t, [song(123)], {}, [refused()]);
  await Promise.resolve();
  const audio = h.audio()[0];
  h.get('.tm-volume').querySelector('svg').click();
  h.get('.tm-volume').querySelector('input').click();
  assert.equal(audio.playCalls, 1);
  h.get('.tm-play').querySelector('svg').click();
  assert.equal(audio.playCalls, 2);
  audio.emit('playing'); assertPlaying(h, true);
});

test('the page listener is removed after destruction or a second refusal', async t => {
  const h = setup(t, [song(123)], {}, [refused()]);
  await Promise.resolve();
  h.instance.destroy();
  moveMouse(h); scrollWheel(h); h.document.body.click();
  assertActivityRemoved(h);
  assert.equal(h.audio()[0].playCalls, 1);
  const other = setup(t, [song(456)], {}, [refused(), refused()]);
  await Promise.resolve();
  other.document.body.click();
  await Promise.resolve();
  other.document.body.click();
  assert.equal(other.audio().reduce((n, audio) => n + audio.playCalls, 0), 2);
  assert.equal(other.document.events.get('click')?.size || 0, 0);
});

test('a stream error switches to the original once, reusing the element and position', t => {
  const h = setup(t, [optimized]), audio = h.audio()[0];
  assert.equal(audio.src, optimized.streamUrl);
  audio.emit('playing'); audio.currentTime = 14; audio.emit('timeupdate');
  audio.error = { code: 2 }; audio.emit('error');
  assert.equal(h.audio().length, 1);
  assert.equal(audio.src, optimized.audioUrl);
  assert.equal(audio.playCalls, 2);
  audio.readyState = 1; audio.duration = 100; audio.emit('loadedmetadata');
  assert.equal(audio.currentTime, 14);
  audio.error = { code: 2 }; audio.emit('error');
  h.advance(60000);
  assert.equal(audio.playCalls, 2);
  assertPlaying(h, false);
});

test('a growing buffer extends the timeout but identical progress cannot stall playback forever', t => {
  const h = setup(t, [optimized]), audio = h.audio()[0];
  const starting = h.get('.tm-message').textContent;
  h.advance(4100);
  assert.notEqual(h.get('.tm-message').textContent, starting);
  h.advance(11000);
  audio.buffered = { length: 1, start: () => 0, end: () => 2 };
  audio.emit('progress');
  h.advance(15000); audio.emit('progress');
  assert.equal(audio.src, optimized.streamUrl);
  h.advance(5100);
  assert.equal(audio.src, optimized.audioUrl);
  assert.equal(audio.playCalls, 2);
  h.get('.tm-play').click(); h.advance(60000);
  assert.equal(audio.playCalls, 2);
});

test('cancelling a slow start prevents fallback and later page clicks cannot restart it', t => {
  const h = setup(t, [optimized]), audio = h.audio()[0];
  h.get('.tm-play').click(); h.advance(60000);
  audio.emit('error'); h.document.body.click();
  assert.equal(audio.playCalls, 1);
  assert.equal(h.audio().length, 1);
  assertPlaying(h, false);
});

test('manual pause after autoplay stays paused until the next play click', async t => {
  const h = setup(t, [song(123)]), audio = h.audio()[0];
  audio.emit('playing'); h.get('.tm-play').click();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(audio.paused, true); assert.equal(audio.playCalls, 1);
  assertPlaying(h, false);
  audio.emit('playing'); assert.equal(audio.paused, true); assertPlaying(h, false);
  h.get('.tm-play').click(); assert.equal(audio.playCalls, 2);
  audio.emit('playing'); assertPlaying(h, true);
});

test('timed lyrics highlight from media time and select the delayed timestamp', t => {
  const h = setup(t, [song(123, { lyrics: '[00:01.00]First line\n[00:05.50]Second line\n[00:09.00]Third line', offset: 500 })]);
  const rows = h.all('.tm-lyric-row');
  assert.equal(rows.length, 3);
  assert.equal(h.get('.tm-lyrics').hidden, false);
  const audio = h.audio()[0];
  audio.duration = 120; audio.readyState = 1; audio.seekable.length = 1; audio.emit('loadedmetadata');
  audio.currentTime = 1.4; audio.emit('timeupdate');
  assert.equal(rows.some(row => row.getAttribute('aria-current') === 'true'), false);
  audio.currentTime = 1.5; audio.emit('timeupdate');
  assert.equal(rows[0].getAttribute('aria-current'), 'true');
  audio.currentTime = 6.2; audio.emit('timeupdate');
  assert.equal(rows[0].getAttribute('aria-current'), 'false');
  assert.equal(rows[1].getAttribute('aria-current'), 'true');
  rows[2].click();
  assert.equal(audio.currentTime, 9.5);
  assert.equal(rows[2].getAttribute('aria-current'), 'true');
  assert.equal(rows[1].getAttribute('aria-current'), 'false');
});

test('plain lyrics preserve line breaks and do not create seek buttons', t => {
  const lyrics = '海风经过窗口\n键盘轻轻作响\n今晚慢一点';
  const h = setup(t, [song(123, { lyrics })]);
  const box = h.get('.tm-lyrics');
  assert.equal(box.hidden, false);
  assert.equal(box.textContent, lyrics);
  assert.equal(box.querySelectorAll('button').length, 0);
  assert.equal(h.all('.tm-lyric-row').length, 0);
  const audio = h.audio()[0]; audio.emit('playing'); audio.currentTime = 12; audio.emit('timeupdate');
  assert.equal(box.textContent, lyrics);
  assertPlaying(h, true);
});

test('a media error leaves a retryable control and a fresh audio request', t => {
  const h = setup(t, [song(123)]);
  const failed = h.audio()[0]; assert.ok(failed);
  failed.error = { code: 4 }; failed.emit('error');
  assertPlaying(h, false);
  assert.equal(h.panel().classList.contains('tm-loading'), false);
  assert.equal(h.get('.tm-play').disabled, false);
  h.get('.tm-play').click();
  const retried = h.audio().at(-1);
  assert.notEqual(retried, failed);
  assert.equal(retried.src, audioUrl(123));
  assert.equal(retried.playCalls, 1);
  retried.emit('playing'); assertPlaying(h, true);
});

test('changing tracks releases the old audio and ignores its late events', t => {
  const h = setup(t, [song(123), song(456, { audioUrl: 'https://media.example.test/second.ogg' })]);
  const old = h.audio()[0]; assert.ok(old); old.emit('playing');
  h.all('.tm-queue-item')[1].click();
  const current = h.audio().at(-1);
  assert.notEqual(current, old);
  assert.equal(old.paused, true);
  assert.equal(old.src, '');
  assert.equal(old.parentNode, null);
  assert.ok(old.loadCalls > 0);
  assert.equal(current.src, 'https://media.example.test/second.ogg');
  old.emit('playing'); old.emit('error');
  assertPlaying(h, false);
  current.emit('playing'); assertPlaying(h, true);
});

test('a rejected play promise from the previous track cannot stop the current track', async t => {
  let rejectOld;
  const oldPlay = new Promise((_, reject) => { rejectOld = reject; });
  const h = setup(t, [song(123), song(456)], {}, [oldPlay]);
  assert.ok(h.audio()[0]);
  h.all('.tm-queue-item')[1].click();
  const current = h.audio().at(-1);
  assert.equal(current.src, audioUrl(456)); current.emit('playing');
  rejectOld(Object.assign(new Error('Old request failed'), { name: 'NotSupportedError' }));
  await Promise.resolve(); await Promise.resolve();
  assertPlaying(h, true);
  assert.equal(h.panel().classList.contains('tm-loading'), false);
  assert.equal(current.paused, false);
  assert.equal(h.get('.tm-message').classList.contains('tm-error'), false);
});

test('disabled lyrics remain safe through metadata, playback, progress and track changes', t => {
  const h = setup(t, [song(123), song(456, { lyrics: 'First plain line\nSecond plain line' })], { showLyrics: false });
  assert.equal(h.all('.tm-lyric-row').length, 0);
  assert.equal(h.get('.tm-lyrics').hidden, true);
  const first = h.audio()[0]; assert.ok(first);
  first.duration = 120; first.readyState = 1; first.emit('loadedmetadata');
  first.emit('playing'); first.currentTime = 12; first.emit('timeupdate');
  assertPlaying(h, true);
  first.emit('ended');
  assert.equal(h.audio().at(-1).src, audioUrl(456));
  assert.equal(h.all('.tm-lyric-row').length, 0);
  assert.equal(h.get('.tm-lyrics').hidden, true);
});
