import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, webcrypto, verify } from 'node:crypto';
import { createApp, privateKeyDer, signValue, validateConfig, verifyValue } from '../src/index.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');
const SHA = 'a'.repeat(40);
const NEW_SHA = 'b'.repeat(40);
const COMMIT_SHA = 'c'.repeat(40);
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PKCS1 = keys.privateKey.export({ type: 'pkcs1', format: 'pem' });
const PKCS8 = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
const ENV = {
  GITHUB_OWNER: 'allexxex', GITHUB_REPO: 'allexxex.github.io',
  GITHUB_APP_ID: '123', GITHUB_CLIENT_ID: 'Iv1.example',
  GITHUB_CLIENT_SECRET: 'mock-oauth-secret', GITHUB_PRIVATE_KEY: PKCS1,
  GITHUB_INSTALLATION_ID: '456', ALLOWED_USER_ID: '789',
  SESSION_SECRET: 'only-a-test-secret-with-at-least-32-bytes',
  APP_ORIGIN: 'https://admin.example.test', PUBLIC_SITE_URL: 'https://allexxex.github.io/',
  ASSETS: { fetch: async () => new Response('admin assets') },
};
const BASE = '/repos/allexxex/allexxex.github.io';
const CONFIG = {
  version: 1,
  profile: { name: 'AllExxex', tagline: 'Small tools.', bio: '中文介绍', avatarUrl: '', links: [{ label: 'GitHub', url: 'https://github.com/allexxex' }] },
  appearance: { accent: '#8bd5a7' },
  sync: { minutes: 30, autoPublish: true, includeReleases: true, excludeForks: true, excludeArchived: true, excludedNames: ['Test'] },
  projects: { '12345': { title: '', description: '', coverUrl: '', category: '', featured: true, hidden: false, order: 0 } },
};
const clone = (value) => structuredClone(value);
test('local playlist schema requires audio and preserves timed or plain-text lyrics', () => {
  const song = {id:'local1', title:'歌名', artist:'歌手', duration:30, offset:-100,
    audioUrl:'https://admin.example.test/media/local.mp3', coverUrl:'', lyrics:'[00:01]第一行'};
  const music = {enabled:true, mode:'list', showLyrics:true, volume:30, first:'local1', tracks:[song]};
  const config = patch => validateConfig({...CONFIG, music:{...music,...patch}}).music;
  assert.deepEqual(config({}), music);
  for (const lyrics of ['[00:01.00]第一行\n[00:02.50]第二行', '第一行歌词\n第二行歌词', '']) {
    assert.equal(config({tracks:[{...song,lyrics}]}).tracks[0].lyrics, lyrics);
  }
  assert.equal(config({tracks:[song,{...song,id:'local2'}]}).tracks.length, 2);
  for (const patch of [{first:'missing'},{mode:'invalid'},{volume:101},{tracks:[song,song]},
    {tracks:[{...song,lyrics:'x'.repeat(30001)}]},
    {tracks:[{...song,audioUrl:'pending:forgotten'}]},{tracks:[{...song,coverUrl:'javascript:alert(1)'}]},
    {tracks:[{...song,audioUrl:''}]},{tracks:[{...song,audioUrl:undefined}]},
    {tracks:[{...song,audioUrl:null}]},{tracks:[{...song,audioUrl:'   '}]},
    {tracks:[{...song,secret:'removed'}]}]) {
    assert.throws(()=>config(patch), err=>err.code==='INVALID_CONFIG');
  }
});
test('unauthenticated, cross-site and malformed uploads never reach GitHub', async () => {
  let remoteCalls = 0;
  const app=createApp({now:()=>NOW,fetchImpl:async () => { remoteCalls++; throw new Error('Unexpected network request'); }});
  const cookie=await authCookie(), origin=ENV.APP_ORIGIN, csrf=sessionPayload().csrf;
  const path='/api/music/files', method='PUT';
  assert.equal((await app.fetch(request(path,{method}),ENV)).status,401);
  assert.equal((await app.fetch(request(path,{method,origin,cookie}),ENV)).status,403);
  assert.equal((await app.fetch(request(path,{method,origin:'https://other.test',cookie,csrf}),ENV)).status,403);
  assert.equal((await app.fetch(request('/api/music/files',{method:'PUT',origin,cookie,csrf}),ENV)).status,415);
  assert.equal(remoteCalls, 0);
});
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const sessionPayload = (extra = {}) => ({ kind: 'session', uid: '789', login: 'allexxex', name: 'AllExxex', avatarUrl: '', csrf: 'test-csrf-token-long-enough-123456', iat: NOW / 1000, exp: NOW / 1000 + 28800, ...extra });
async function authCookie(extra = {}) { return `__Host-allexxex_session=${await signValue(sessionPayload(extra), ENV.SESSION_SECRET, webcrypto)}`; }
function request(path, { method = 'GET', body, cookie, csrf, origin } = {}) {
  return new Request(`${ENV.APP_ORIGIN}${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      ...(origin ? { Origin: origin } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}
function backend(options = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const body = init.body instanceof ReadableStream ? await new Response(init.body).json() : init.body ? JSON.parse(init.body) : null;
    calls.push({ url: url.href, pathname: url.pathname, method: init.method ?? 'GET', body, headers: init.headers });
    if (options.fetchOverride) {
      const result = await options.fetchOverride(url, init, calls);
      if (result) return result;
    }
    if (url.pathname === '/app/installations/456/access_tokens') return response({ token: 'mock-install-token', expires_at: new Date(NOW + 3600000).toISOString() });
    if (url.pathname === `${BASE}/contents/content/site.json` && init.method === 'GET') {
      return response({ type: 'file', encoding: 'base64', sha: options.currentSha ?? SHA, size: 1000, content: Buffer.from(JSON.stringify(options.config ?? CONFIG)).toString('base64') });
    }
    if (url.pathname === `${BASE}/contents/content/site.json` && init.method === 'PUT') {
      if (options.putConflict) return response({ message: 'mock conflict' }, 409);
      return response({ content: { sha: NEW_SHA }, commit: { sha: COMMIT_SHA, html_url: `https://github.com/allexxex/allexxex.github.io/commit/${COMMIT_SHA}` } });
    }
    if (url.pathname === '/users/allexxex/repos') {
      if (options.repoPages) return response(options.repoPages[Number(url.searchParams.get('page')) - 1] ?? []);
      return response([
        { id: 12345, name: 'jellyfinvr', full_name: 'allexxex/jellyfinvr', owner: { login: 'allexxex' }, private: false, html_url: 'https://github.com/allexxex/jellyfinvr', description: 'VR plugin', language: 'JavaScript', stargazers_count: 6, forks_count: 3, updated_at: '2026-11-13T00:00:00Z', pushed_at: '2026-11-13T00:00:00Z', archived: false, fork: false, homepage: null, topics: ['vr'], ssh_url: 'not-returned' },
        { id: 2, name: 'private', owner: { login: 'allexxex' }, private: true },
        { id: 3, name: 'foreign', owner: { login: 'elsewhere' }, private: false },
      ]);
    }
    if (url.pathname === `${BASE}/dispatches`) return new Response(null, { status: 204 });
    if (url.pathname === `${BASE}/actions/workflows/pages.yml/runs`) return response({ workflow_runs: [{ id: 42, status: 'completed', conclusion: 'success', html_url: 'https://github.com/allexxex/allexxex.github.io/actions/runs/42', event: 'repository_dispatch', head_sha: COMMIT_SHA, created_at: '2026-12-12T23:30:00Z', updated_at: '2026-12-12T23:31:00Z' }] });
    if (url.href === 'https://allexxex.github.io/deployment.json') return response({ commitSha: COMMIT_SHA, builtAt: '2026-12-12T23:30:30Z', syncedAt: '2026-12-12T23:30:20Z' });
    throw new Error(`Unexpected mock request: ${url.pathname}`);
  };
  return { app: createApp({ fetchImpl, now: () => NOW, cryptoImpl: webcrypto }), calls };
}
async function writeRequest(path, body, extra = {}) {
  return request(path, { method: 'POST', body, cookie: await authCookie(), csrf: sessionPayload().csrf, origin: ENV.APP_ORIGIN, ...extra });
}

function sampleAudio() {
  const audio = Buffer.alloc(1024 * 1024 + 3, 29);
  audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(16000, 24); audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40);
  return audio;
}
async function submitAudio(app, bytes) {
  return app.fetch(new Request(ENV.APP_ORIGIN + '/api/music/files?path=README.md', {
    method: 'PUT', body: bytes, headers: {
      Cookie: await authCookie(), Origin: ENV.APP_ORIGIN, 'X-CSRF-Token': sessionPayload().csrf,
      'Content-Type': 'audio/wav', 'Content-Length': String(bytes.length),
    },
  }), ENV);
}
test('uploads a binary file to the dedicated repository path, returning the Pages URL and skipping repeat writes', async () => {
  const bytes = sampleAudio();
  const key = createHash('sha256').update(bytes).digest('hex') + '.wav';
  const path = 'media/' + key;
  const file = { type: 'file', path, size: bytes.length, sha: NEW_SHA };
  let stored = false;
  const { app, calls } = backend({fetchOverride: (url, init) => {
    if (url.pathname !== BASE + '/contents/' + path) return;
    if (init.method === 'GET') return stored ? response(file) : response({}, 404);
    stored = true;
    return response({content:file, commit:{sha:COMMIT_SHA}}, 201);
  }});
  for (let i = 0; i < 2; i++) {
    const result = await submitAudio(app, bytes);
    assert.equal(result.status, 201);
    assert.deepEqual(await result.json(), {key, url: ENV.PUBLIC_SITE_URL + path});
  }
  const writes = calls.filter(c => c.method === 'PUT');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].pathname, BASE + '/contents/' + path);
  assert.equal(writes[0].body.branch, 'main');
  assert.equal(writes[0].body.sha, undefined);
  assert.equal(writes[0].body.content, bytes.toString('base64'));
  assert.equal(calls.filter(c => c.url.endsWith('?ref=main')).length, 2);
  const preview = await app.fetch(request('/' + path), ENV);
  assert.equal(preview.status, 302);
  assert.equal(preview.headers.get('location'), 'https://raw.githubusercontent.com/allexxex/allexxex.github.io/main/' + path);
  assert.equal((await app.fetch(request('/media/site.json'),ENV)).status,404);
});

test('GitHub conflicts, bad metadata and failed writes do not report a successful media upload', async () => {
  for (const status of [403, 409, 422, 201]) {
    const { app } = backend({fetchOverride: (url, init) => {
      if (url.pathname.startsWith(BASE + '/contents/media/')) return response({message:'sensitive upstream text'},init.method === 'GET' ? 404 : status);
    }});
    const result = await submitAudio(app, sampleAudio());
    assert.equal(result.status, [409,422].includes(status) ? 409 : 502);
    assert.doesNotMatch(await result.text(), /sensitive upstream text|mock-install-token|https:/);
  }
});

test('valid schema preserves optional empty presentation fields and Unicode', () => {
  const result = validateConfig(CONFIG);
  assert.equal(result.projects['12345'].title, '');
  assert.equal(result.profile.bio, '中文介绍');
  assert.equal(result.sync.autoPublish, true);
  const emptyName = clone(CONFIG); emptyName.profile.name = '';
  assert.equal(validateConfig(emptyName).profile.name, '');
});

test('row settings preserve explicit hide/unlimited values and do not add defaults to old configs', () => {
  assert.deepEqual(validateConfig(CONFIG).appearance, CONFIG.appearance);
  for (const field of ['recentRows', 'featuredRows']) {
    for (const value of [0, 1, 2, 3, 4, 5, 6, 'all']) {
      const input = clone(CONFIG); input.appearance[field] = value;
      assert.deepEqual(validateConfig(input).appearance, input.appearance);
    }
    for (const value of [-1, 7, 1.5, '0', '6', 'ALL', ' all ', '', null, undefined, true, [], {}, NaN, Infinity]) {
      const input = clone(CONFIG); input.appearance[field] = value;
      assert.throws(() => validateConfig(input), { code: 'INVALID_CONFIG' }, `${field}: ${String(value)}`);
    }
  }
});

test('partial project overrides preserve automatic visibility and normalize display defaults', () => {
  const input = clone(CONFIG);
  input.sync.autoPublish = false;
  input.projects['67890'] = { title: 'New title' };
  const result = validateConfig(input);
  assert.equal(result.projects['67890'].title, 'New title');
  assert.equal(result.projects['67890'].featured, false);
  assert.equal(result.projects['67890'].order, 1000);
  assert.equal(Object.hasOwn(result.projects['67890'], 'hidden'), false);
  assert.equal(result.sync.autoPublish, false);
  delete input.projects['12345'].hidden;
  delete input.projects['12345'].order;
  assert.equal(Object.hasOwn(validateConfig(input).projects['12345'], 'hidden'), false);
  assert.equal(validateConfig(input).projects['12345'].order, 1000);
  input.projects['67890'].hidden = false;
  assert.equal(validateConfig(input).projects['67890'].hidden, false);
});

test('schema rejects extra fields, invalid IDs, unsafe URLs, and non-boolean switches', () => {
  for (const modify of [
    (c) => { c.path = '.github/workflows/deploy.yml'; },
    (c) => { c.profile.links[0].url = 'javascript:alert(1)'; },
    (c) => { c.profile.avatarUrl = 'data:image/svg+xml,test'; },
    (c) => { c.profile.links[0].url = 'https://user:password@example.com'; },
    (c) => { c.projects['../config'] = c.projects['12345']; },
    (c) => { c.sync.minutes = 5; },
    (c) => { c.sync.autoPublish = 'true'; },
    (c) => { c.appearance.accent = 'red; background:url(x)'; },
    (c) => { c.profile.name = 'x'.repeat(81); },
    (c) => { c.projects['12345'].order = -1; },
    (c) => { c.projects['12345'].featured = null; },
  ]) {
    const changed = clone(CONFIG); modify(changed);
    assert.throws(() => validateConfig(changed), { code: 'INVALID_CONFIG' });
  }
  assert.throws(() => validateConfig(JSON.parse('{"version":1,"__proto__":{"polluted":true}}')), { code: 'INVALID_CONFIG' });
  assert.equal({}.polluted, undefined);
});

test('signed sessions reject tampering, expiration, wrong secret, and wrong purpose', async () => {
  const signed = await signValue(sessionPayload(), ENV.SESSION_SECRET, webcrypto);
  assert.equal((await verifyValue(signed, ENV.SESSION_SECRET, 'session', NOW, webcrypto)).uid, '789');
  assert.equal(await verifyValue(`${signed.slice(0, -2)}xx`, ENV.SESSION_SECRET, 'session', NOW, webcrypto), null);
  assert.equal(await verifyValue(signed, 'different-secret', 'session', NOW, webcrypto), null);
  assert.equal(await verifyValue(signed, ENV.SESSION_SECRET, 'oauth', NOW, webcrypto), null);
  assert.equal(await verifyValue(signed, ENV.SESSION_SECRET, 'session', NOW + 28800000, webcrypto), null);
});

test('missing session and non-allowlisted signed identity are rejected before API access', async () => {
  const { app, calls } = backend();
  for (const cookie of [undefined, await authCookie({ uid: '1' })]) {
    const result = await app.fetch(request('/api/state', { cookie }), ENV);
    assert.equal(result.status, 401);
    assert.equal((await result.json()).error.code, 'UNAUTHENTICATED');
  }
  assert.equal(calls.length, 0);
});

test('OAuth start issues an expiring Secure HttpOnly state cookie without broad scopes', async () => {
  const { app, calls } = backend();
  const result = await app.fetch(request('/auth/login'), ENV);
  assert.equal(result.status, 302);
  const destination = new URL(result.headers.get('Location'));
  assert.equal(destination.origin, 'https://github.com');
  assert.equal(destination.searchParams.get('redirect_uri'), `${ENV.APP_ORIGIN}/auth/callback`);
  assert.equal(destination.searchParams.has('scope'), false);
  const cookie = result.headers.get('Set-Cookie');
  assert.match(cookie, /Secure; HttpOnly; SameSite=Lax/);
  assert.match(cookie, /Max-Age=600/);
  assert.equal(calls.length, 0);
});

async function oauthCase(userId) {
  const calls = [];
  const app = createApp({ now: () => NOW, cryptoImpl: webcrypto, fetchImpl: async (input, init) => {
    const url = new URL(input); calls.push(url.pathname);
    if (url.pathname === '/login/oauth/access_token') {
      const body = new URLSearchParams(init.body);
      assert.equal(body.get('client_secret'), ENV.GITHUB_CLIENT_SECRET);
      return response({ access_token: 'mock-sensitive-oauth-token' });
    }
    if (url.pathname === '/user') return response({ id: userId, login: 'allexxex', name: 'AllExxex', avatar_url: 'https://avatars.githubusercontent.com/u/789' });
    throw new Error('Unexpected mock call');
  } });
  const login = await app.fetch(request('/auth/login'), ENV);
  const state = new URL(login.headers.get('Location')).searchParams.get('state');
  const cookie = login.headers.get('Set-Cookie').split(';')[0];
  return { app, calls, state, cookie };
}

test('OAuth callback binds state and only issues a session for the numeric allowlist ID', async () => {
  const allowed = await oauthCase(789);
  const result = await allowed.app.fetch(request(`/auth/callback?code=mock-code&state=${allowed.state}`, { cookie: allowed.cookie }), ENV);
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('Location'), `${ENV.APP_ORIGIN}/`);
  const cookies = result.headers.getSetCookie();
  const session = cookies.find((value) => value.startsWith('__Host-allexxex_session='));
  assert.match(session, /Secure; HttpOnly; SameSite=Lax/);
  assert.equal(cookies.some((value) => value.startsWith('__Host-allexxex_oauth=;') && value.includes('Max-Age=0')), true);
  const payload = await verifyValue(session.split(';')[0].split('=')[1], ENV.SESSION_SECRET, 'session', NOW, webcrypto);
  assert.equal(payload.uid, '789');
  assert.equal(JSON.stringify(payload).includes('oauth-token'), false);
  assert.ok(payload.csrf.length >= 24);
  const denied = await oauthCase(123);
  const denial = await denied.app.fetch(request(`/auth/callback?code=mock-code&state=${denied.state}`, { cookie: denied.cookie }), ENV);
  assert.equal(denial.status, 403);
  assert.equal(denial.headers.get('Set-Cookie').includes('__Host-allexxex_session='), false);
  assert.equal((await denial.text()).includes('mock-sensitive-oauth-token'), false);
});

test('invalid OAuth state cannot reach the token exchange', async () => {
  const { app, calls, cookie } = await oauthCase(789);
  const result = await app.fetch(request('/auth/callback?code=mock-code&state=wrong', { cookie }), ENV);
  assert.equal(result.status, 400);
  assert.equal(calls.length, 0);
});

test('writes require both same-origin and session-bound CSRF tokens', async () => {
  const { app, calls } = backend();
  const cookie = await authCookie();
  for (const options of [
    { origin: 'https://evil.example', csrf: sessionPayload().csrf },
    { origin: ENV.APP_ORIGIN, csrf: 'wrong' },
    { origin: undefined, csrf: sessionPayload().csrf },
  ]) {
    const result = await app.fetch(request('/api/config', { method: 'POST', cookie, body: { config: CONFIG, sha: SHA }, ...options }), ENV);
    assert.equal(result.status, 403);
  }
  assert.equal(calls.length, 0);
});

test('state returns a complete public repository list and never exposes GitHub tokens', async () => {
  const { app, calls } = backend();
  const result = await app.fetch(request('/api/state', { cookie: await authCookie() }), ENV);
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.repositories.length, 1);
  assert.equal(data.repositories[0].id, '12345');
  assert.equal('ssh_url' in data.repositories[0], false);
  assert.equal(data.sha, SHA);
  assert.equal(data.user.id, '789');
  assert.equal(data.csrfToken, sessionPayload().csrf);
  assert.equal(data.musicStorage, true);
  assert.equal(data.musicStorageProvider, 'github');
  assert.equal(data.publicSiteUrl, ENV.PUBLIC_SITE_URL);
  assert.equal(JSON.stringify(data).includes('mock-install-token'), false);
  const issuance = calls.find((call) => call.pathname.includes('access_tokens'));
  assert.deepEqual(issuance.body, { repositories: [ENV.GITHUB_REPO], permissions: { contents: 'write', actions: 'read' } });
  const jwt = issuance.headers.Authorization.slice(7);
  const [header, payload, signature] = jwt.split('.');
  assert.equal(verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), keys.publicKey, Buffer.from(signature, 'base64url')), true);
  assert.equal(JSON.parse(Buffer.from(payload, 'base64url')).iss, ENV.GITHUB_APP_ID);
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
});

test('repository pagination continues after 100 results', async () => {
  const first = Array.from({ length: 100 }, (_, index) => ({ id: index + 1, name: `repo-${index}`, owner: { login: 'allexxex' }, private: false }));
  const { app, calls } = backend({ repoPages: [first, [{ id: 101, name: 'last', owner: { login: 'allexxex' }, private: false }]] });
  const result = await app.fetch(request('/api/state', { cookie: await authCookie() }), ENV);
  assert.equal((await result.json()).repositories.length, 101);
  assert.equal(calls.filter((call) => call.pathname === '/users/allexxex/repos').length, 2);
});

test('installation tokens are reused while valid', async () => {
  const { app, calls } = backend();
  const cookie = await authCookie();
  await app.fetch(request('/api/state', { cookie }), ENV);
  await app.fetch(request('/api/status', { cookie }), ENV);
  assert.equal(calls.filter((call) => call.pathname.includes('access_tokens')).length, 1);
});

const MEDIA_A = `${'1'.repeat(64)}.mp3`;
const MEDIA_B = `${'2'.repeat(64)}.png`;
const HEAD_SHA = 'd'.repeat(40);
const TREE_SHA = 'e'.repeat(40);
const NEXT_TREE_SHA = 'f'.repeat(40);
function mediaSong(id, audioUrl = `${ENV.PUBLIC_SITE_URL}media/${MEDIA_A}`, coverUrl = '') {
  return { id, title: id, artist: '', audioUrl, coverUrl, duration: 1, lyrics: '', offset: 0 };
}
function withMusic(tracks) {
  return { ...clone(CONFIG), music: { enabled: true, mode: 'list', showLyrics: true, volume: 30, first: tracks[0]?.id || '', tracks } };
}
function atomicBackend(previous, options = {}) {
  return backend({ config: previous, fetchOverride: async (url, init, calls) => {
    const method = init.method || 'GET';
    if (url.pathname === `${BASE}/git/ref/heads/main`) return response({ object: { sha: HEAD_SHA } });
    if (url.pathname === `${BASE}/git/commits/${HEAD_SHA}`) return response({ sha: HEAD_SHA, tree: { sha: TREE_SHA } });
    if (url.pathname === `${BASE}/git/trees/${TREE_SHA}` && method === 'GET') {
      assert.equal(url.searchParams.get('recursive'), '1');
      return response({ sha: TREE_SHA, truncated: Boolean(options.truncated), tree: [
        { path: 'content/site.json', type: 'blob', mode: '100644', sha: options.pinnedConflict ? NEW_SHA : SHA },
        ...(options.missing ? [] : [MEDIA_A, MEDIA_B].map(key => ({ path: `media/${key}`, type: 'blob', mode: '100644', sha: SHA, size: 42 }))),
      ] });
    }
    if (url.pathname === `${BASE}/git/trees` && method === 'POST') {
      if (options.treeFailure) return response({ message: 'write failed' }, 500);
      if (options.rootOnly) return response({ sha: NEXT_TREE_SHA, tree: [{ path: 'content', mode: '040000', type: 'tree', sha: '9'.repeat(40) }] }, 201);
      return response({ sha: NEXT_TREE_SHA, tree: [{ path: 'content/site.json', mode: '100644', type: 'blob', sha: NEW_SHA }] }, 201);
    }
    if (url.pathname === `${BASE}/git/trees/${NEXT_TREE_SHA}` && method === 'GET') {
      assert.equal(url.searchParams.get('recursive'), '1');
      return response({ sha: NEXT_TREE_SHA, truncated: false, tree: [{ path: 'content/site.json', mode: '100644', type: 'blob', sha: NEW_SHA }] });
    }
    if (url.pathname === `${BASE}/git/commits` && method === 'POST') {
      return response({ sha: COMMIT_SHA, html_url: `https://github.com/allexxex/allexxex.github.io/commit/${COMMIT_SHA}`, tree: { sha: NEXT_TREE_SHA } }, 201);
    }
    if (url.pathname === `${BASE}/git/refs/heads/main` && method === 'PATCH') {
      if (options.refConflict) return response({ message: 'not a fast forward' }, 422);
      return response({ ref: 'refs/heads/main', object: { sha: COMMIT_SHA } });
    }
    return undefined;
  } });
}

test('removing the last local media reference updates config and deletes media in one fast-forward commit', async () => {
  const previous = withMusic([mediaSong('one', undefined, `${ENV.PUBLIC_SITE_URL}media/${MEDIA_B}`)]);
  const changed = withMusic([]);
  const { app, calls } = atomicBackend(previous);
  const result = await app.fetch(await writeRequest('/api/config', { config: changed, sha: SHA }), ENV);
  assert.equal(result.status, 200);
  const saved = await result.json();
  assert.equal(saved.ok, true);
  assert.equal(saved.sha, NEW_SHA);
  assert.equal(saved.commitSha, COMMIT_SHA);
  const tree = calls.find(call => call.pathname === `${BASE}/git/trees` && call.method === 'POST');
  assert.ok(tree, 'must create one combined Git tree');
  assert.equal(tree.body.base_tree, TREE_SHA);
  const configEntry = tree.body.tree.find(entry => entry.path === 'content/site.json');
  assert.deepEqual(JSON.parse(configEntry.content), JSON.parse(JSON.stringify(validateConfig(changed))));
  assert.equal(configEntry.mode, '100644');
  assert.equal(configEntry.type, 'blob');
  assert.deepEqual(tree.body.tree.filter(entry => entry.sha === null).map(entry => entry.path).sort(), [`media/${MEDIA_A}`, `media/${MEDIA_B}`].sort());
  const commit = calls.find(call => call.pathname === `${BASE}/git/commits` && call.method === 'POST');
  assert.deepEqual(commit.body.parents, [HEAD_SHA]);
  assert.equal(commit.body.tree, NEXT_TREE_SHA);
  const refs = calls.filter(call => call.pathname === `${BASE}/git/refs/heads/main`);
  assert.equal(refs.length, 1);
  assert.deepEqual(refs[0].body, { sha: COMMIT_SHA, force: false });
  assert.equal(calls.some(call => ['PUT', 'DELETE'].includes(call.method)), false, 'no separate config save or destructive delete request');
  assert.ok(calls.some(call => call.pathname === `${BASE}/git/trees/${TREE_SHA}` && new URL(call.url).searchParams.get('recursive') === '1'), 'the old config and media must be confirmed in the pinned commit tree');
});

test('removing a song preserves media still referenced by another song and uses the original config API', async () => {
  const previous = withMusic([mediaSong('one'), mediaSong('two')]);
  const changed = withMusic([mediaSong('two')]);
  const { app, calls } = atomicBackend(previous);
  const result = await app.fetch(await writeRequest('/api/config', { config: changed, sha: SHA }), ENV);
  assert.equal(result.status, 200);
  assert.equal(calls.filter(call => call.method === 'PUT' && call.pathname === `${BASE}/contents/content/site.json`).length, 1);
  assert.equal(calls.some(call => call.pathname.includes('/git/')), false);
  assert.equal(calls.some(call => call.pathname.includes('/contents/media/')), false);
});

test('a root-only created tree resolves the nested config blob SHA with a recursive read', async () => {
  const { app, calls } = atomicBackend(withMusic([mediaSong('one')]), { rootOnly: true });
  const result = await app.fetch(await writeRequest('/api/config', { config: withMusic([]), sha: SHA }), ENV);
  assert.equal(result.status, 200);
  const saved = await result.json();
  assert.equal(saved.sha, NEW_SHA);
  assert.equal(saved.commitSha, COMMIT_SHA);
  const reads = calls.filter(call => call.pathname === `${BASE}/git/trees/${NEXT_TREE_SHA}` && call.method === 'GET');
  assert.equal(reads.length, 1);
  assert.equal(new URL(reads[0].url).searchParams.get('recursive'), '1');
  assert.equal(calls.filter(call => call.pathname === `${BASE}/git/refs/heads/main` && call.method === 'PATCH').length, 1);
});

test('third-party audio and covers never become repository deletion targets', async () => {
  const previous = withMusic([mediaSong('external', `https://cdn.example.test/media/${MEDIA_A}`, `https://cdn.example.test/media/${MEDIA_B}`)]);
  const { app, calls } = atomicBackend(previous);
  const result = await app.fetch(await writeRequest('/api/config', { config: withMusic([]), sha: SHA }), ENV);
  assert.equal(result.status, 200);
  assert.equal(calls.filter(call => call.method === 'PUT' && call.pathname === `${BASE}/contents/content/site.json`).length, 1);
  assert.equal(calls.some(call => call.pathname.includes('/git/') || call.pathname.includes('/contents/media/')), false);
});

test('an atomic removal preserves a shared audio while deleting only the unused cover', async () => {
  const previous = withMusic([mediaSong('one', undefined, `${ENV.PUBLIC_SITE_URL}media/${MEDIA_B}`), mediaSong('two')]);
  const { app, calls } = atomicBackend(previous);
  const result = await app.fetch(await writeRequest('/api/config', { config: withMusic([mediaSong('two')]), sha: SHA }), ENV);
  assert.equal(result.status, 200);
  const tree = calls.find(call => call.pathname === `${BASE}/git/trees` && call.method === 'POST');
  assert.ok(tree);
  assert.deepEqual(tree.body.tree.filter(entry => entry.sha === null).map(entry => entry.path), [`media/${MEDIA_B}`]);
});

test('already missing media is not emitted as an invalid Git tree deletion', async () => {
  const { app, calls } = atomicBackend(withMusic([mediaSong('one')]), { missing: true });
  const result = await app.fetch(await writeRequest('/api/config', { config: withMusic([]), sha: SHA }), ENV);
  assert.equal(result.status, 200);
  const tree = calls.find(call => call.pathname === `${BASE}/git/trees` && call.method === 'POST');
  if (tree) assert.equal(tree.body.tree.some(entry => entry.sha === null), false);
});

test('a config change at the pinned head prevents every atomic write', async () => {
  const { app, calls } = atomicBackend(withMusic([mediaSong('one')]), { pinnedConflict: true });
  const result = await app.fetch(await writeRequest('/api/config', { config: withMusic([]), sha: SHA }), ENV);
  assert.equal(result.status, 409);
  assert.equal(calls.some(call => call.pathname.startsWith(BASE) && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(call.method)), false);
});

test('atomic deletion never force-updates or retries a racing branch head', async () => {
  const { app, calls } = atomicBackend(withMusic([mediaSong('one')]), { refConflict: true });
  const result = await app.fetch(await writeRequest('/api/config', { config: withMusic([]), sha: SHA }), ENV);
  assert.equal(result.status, 409);
  const refs = calls.filter(call => call.pathname === `${BASE}/git/refs/heads/main`);
  assert.equal(refs.length, 1);
  assert.deepEqual(refs[0].body, { sha: COMMIT_SHA, force: false });
  assert.equal(calls.some(call => ['PUT', 'DELETE'].includes(call.method)), false);
});

test('a failed combined tree leaves the branch and existing media untouched', async () => {
  const { app, calls } = atomicBackend(withMusic([mediaSong('one')]), { treeFailure: true });
  const result = await app.fetch(await writeRequest('/api/config', { config: withMusic([]), sha: SHA }), ENV);
  assert.equal(result.status, 502);
  assert.equal(calls.some(call => call.pathname === `${BASE}/git/commits` || call.pathname === `${BASE}/git/refs/heads/main` || ['PUT', 'DELETE'].includes(call.method)), false);
});

test('save writes exactly the allowlisted configuration path with the base SHA', async () => {
  const { app, calls } = backend();
  const changed = clone(CONFIG); changed.profile.bio = '<script>alert(1)</script> stays plain JSON text';
  const result = await app.fetch(await writeRequest('/api/config', { config: changed, sha: SHA }), ENV);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ok: true, sha: NEW_SHA, commitSha: COMMIT_SHA, commitUrl: `https://github.com/allexxex/allexxex.github.io/commit/${COMMIT_SHA}` });
  const writes = calls.filter((call) => call.method === 'PUT');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].pathname, `${BASE}/contents/content/site.json`);
  assert.equal(writes[0].body.sha, SHA);
  assert.equal(JSON.parse(Buffer.from(writes[0].body.content, 'base64')).profile.bio, changed.profile.bio);
  assert.equal(calls.filter((call) => call.pathname.endsWith('/dispatches')).length, 0);
});

test('saving a new title-only override does not silently publish it', async () => {
  const { app, calls } = backend();
  const changed = clone(CONFIG);
  changed.sync.autoPublish = false;
  changed.projects['56789'] = { title: 'Draft title' };
  const result = await app.fetch(await writeRequest('/api/config', { config: changed, sha: SHA }), ENV);
  assert.equal(result.status, 200);
  const write = calls.find((call) => call.method === 'PUT');
  const saved = JSON.parse(Buffer.from(write.body.content, 'base64'));
  assert.equal(Object.hasOwn(saved.projects['56789'], 'hidden'), false);
  assert.equal(saved.sync.autoPublish, false);
});

test('row settings survive the authenticated save and subsequent state read', async () => {
  const changed = clone(CONFIG);
  changed.appearance.recentRows = 0;
  changed.appearance.featuredRows = 'all';
  const { app, calls } = backend({ config: changed });
  const saved = await app.fetch(await writeRequest('/api/config', { config: changed, sha: SHA }), ENV);
  assert.equal(saved.status, 200);
  const write = calls.find(call => call.method === 'PUT');
  const written = JSON.parse(Buffer.from(write.body.content, 'base64').toString('utf8'));
  assert.deepEqual(written.appearance, changed.appearance);
  const state = await app.fetch(request('/api/state', { cookie: await authCookie() }), ENV);
  assert.equal(state.status, 200);
  assert.deepEqual((await state.json()).config.appearance, changed.appearance);
});

test('a stale SHA rejects the save without any write', async () => {
  const { app, calls } = backend({ currentSha: NEW_SHA });
  const result = await app.fetch(await writeRequest('/api/config', { config: CONFIG, sha: SHA }), ENV);
  assert.equal(result.status, 409);
  assert.equal((await result.json()).error.code, 'CONFIG_CONFLICT');
  assert.equal(calls.some((call) => call.method === 'PUT'), false);
});

test('a concurrent GitHub update rejects the write without force or retry', async () => {
  const { app, calls } = backend({ putConflict: true });
  const result = await app.fetch(await writeRequest('/api/config', { config: CONFIG, sha: SHA }), ENV);
  assert.equal(result.status, 409);
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 1);
});

test('unrecognized writable paths and oversized request bodies are rejected', async () => {
  const { app, calls } = backend();
  const pathAttempt = await app.fetch(await writeRequest('/api/config', { config: CONFIG, sha: SHA, path: '.github/workflows/run.yml' }), ENV);
  assert.equal(pathAttempt.status, 400);
  const large = await app.fetch(await writeRequest('/api/config', JSON.stringify({ config: 'x'.repeat(270000), sha: SHA })), ENV);
  assert.equal(large.status, 413);
  assert.equal(calls.some((call) => call.method === 'PUT'), false);
});

test('manual sync dispatches an accepted job, not a false published state', async () => {
  const { app, calls } = backend();
  const result = await app.fetch(await writeRequest('/api/sync', {}), ENV);
  assert.equal(result.status, 202);
  assert.deepEqual(await result.json(), { ok: true, status: 'queued' });
  assert.equal(calls.find((call) => call.pathname.endsWith('/dispatches')).body.event_type, 'site-sync');
  const again = await app.fetch(await writeRequest('/api/sync', {}), ENV);
  assert.equal(again.status, 429);
});

test('cron respects 30-minute, hourly, and 6-hour configuration', async () => {
  for (const [minutes, offsetMinutes, expected] of [[30, 30, true], [60, 30, false], [60, 60, true], [360, 60, false], [360, 360, true]]) {
    const changed = clone(CONFIG); changed.sync.minutes = minutes;
    const { app, calls } = backend({ config: changed });
    await app.scheduled({ scheduledTime: NOW + offsetMinutes * 60000 }, ENV);
    assert.equal(calls.some((call) => call.pathname.endsWith('/dispatches')), expected);
  }
});

test('status reports the latest task separately from confirmed publication metadata', async () => {
  const { app } = backend();
  const result = await app.fetch(request('/api/status', { cookie: await authCookie() }), ENV);
  const data = await result.json();
  assert.equal(data.run.id, 42);
  assert.equal(data.publicSiteUrl, ENV.PUBLIC_SITE_URL);
  assert.equal(data.lastPublishedAt, '2026-12-12T23:31:00Z');
  assert.equal(data.deployedCommitSha, COMMIT_SHA);
  assert.equal(data.builtAt, '2026-12-12T23:30:30Z');
});

test('a failed or unrelated run is never reported as a confirmed publication time', async () => {
  const { app } = backend({ fetchOverride: async (url) => url.pathname.endsWith('/actions/workflows/pages.yml/runs') ? response({ workflow_runs: [{ id: 43, status: 'completed', conclusion: 'failure', head_sha: COMMIT_SHA, created_at: '2026-12-12T23:30:00Z', updated_at: '2026-12-12T23:31:00Z' }] }) : undefined });
  const result = await app.fetch(request('/api/status', { cookie: await authCookie() }), ENV);
  const data = await result.json();
  assert.equal(data.lastPublishedAt, null);
  assert.equal(data.deployedCommitSha, COMMIT_SHA);
  assert.equal(data.builtAt, '2026-12-12T23:30:30Z');
});

test('upstream errors never copy tokens or response bodies into the client response', async () => {
  const { app } = backend({ fetchOverride: async (url) => url.pathname.includes('access_tokens') ? response({ message: 'mock-secret-must-never-escape' }, 403) : undefined });
  const result = await app.fetch(request('/api/state', { cookie: await authCookie() }), ENV);
  assert.equal(result.status, 502);
  assert.equal((await result.text()).includes('mock-secret-must-never-escape'), false);
});

test('logout is a CSRF-protected POST and expires the session', async () => {
  const { app, calls } = backend();
  const bad = await app.fetch(request('/auth/logout', { cookie: await authCookie() }), ENV);
  assert.equal(bad.status, 405);
  const result = await app.fetch(await writeRequest('/auth/logout', {}), ENV);
  assert.equal(result.status, 200);
  assert.match(result.headers.get('Set-Cookie'), /Max-Age=0; Secure; HttpOnly; SameSite=Lax/);
  assert.equal(calls.length, 0);
});

test('both GitHub PKCS#1 and standard PKCS#8 key files can be imported', async () => {
  for (const value of [PKCS1, PKCS8, PKCS1.replace(/\n/g, '\\n')]) {
    const key = await webcrypto.subtle.importKey('pkcs8', privateKeyDer(value), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    assert.equal(key.type, 'private');
  }
});

test('static assets remain available before configuration, while APIs fail closed', async () => {
  const { app } = backend();
  const env = { ASSETS: ENV.ASSETS };
  assert.equal(await (await app.fetch(request('/'), env)).text(), 'admin assets');
  const result = await app.fetch(request('/api/state'), env);
  assert.equal(result.status, 503);
  assert.equal((await result.json()).error.code, 'NOT_CONFIGURED');
});
