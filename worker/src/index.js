import { validateMusic } from './music.js';
import { isMediaKey, uploadMedia } from './media.js';
import { contentsBody } from './github-upload.js';
const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const CONFIG_PATH = 'content/site.json';
const SESSION_COOKIE = '__Host-allexxex_session';
const OAUTH_COOKIE = '__Host-allexxex_oauth';
const SESSION_SECONDS = 8 * 60 * 60;
const OAUTH_SECONDS = 10 * 60;
const MAX_BODY_BYTES = 256 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) { throw new AppError(status, code, message); }
function plain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function record(value, allowed, path) {
  if (!plain(value)) fail(400, 'INVALID_CONFIG', `${path} 必须是对象。`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(400, 'INVALID_CONFIG', `${path} 包含不支持的字段。`);
  }
  return value;
}
function text(value, max, path, { empty = true } = {}) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    fail(400, 'INVALID_CONFIG', `${path} 文本无效或过长。`);
  }
  return value;
}
function boolean(value, path) {
  if (typeof value !== 'boolean') fail(400, 'INVALID_CONFIG', `${path} 必须为布尔值。`);
  return value;
}
function https(value, path, empty = true) {
  text(value, 2048, path, { empty });
  if (value === '' && empty) return value;
  let url;
  try { url = new URL(value); } catch { fail(400, 'INVALID_CONFIG', `${path} 必须是 HTTPS 链接。`); }
  if (value !== value.trim() || url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    fail(400, 'INVALID_CONFIG', `${path} 必须是 HTTPS 链接。`);
  }
  return value;
}

export function validateConfig(input) {
  record(input, ['version', 'profile', 'appearance', 'sync', 'projects', 'music'], '配置');
  let music;
  if (input.music !== undefined) {
    try { music = validateMusic(input.music); }
    catch (err) { fail(400, 'INVALID_CONFIG', err.message); }
  }
  if (input.version !== 1) fail(400, 'INVALID_CONFIG', '不支持的配置版本。');
  const p = record(input.profile, ['name', 'tagline', 'bio', 'avatarUrl', 'links'], 'profile');
  if (!Array.isArray(p.links) || p.links.length > 12) fail(400, 'INVALID_CONFIG', '最多允许 12 个个人链接。');
  const links = p.links.map((link) => {
    record(link, ['label', 'url'], '个人链接');
    return { label: text(link.label, 40, '链接名称', { empty: false }), url: https(link.url, '链接地址', false) };
  });
  const a = record(input.appearance, ['accent', 'recentRows', 'featuredRows'], 'appearance');
  if (typeof a.accent !== 'string' || !/^#[0-9a-f]{6}$/i.test(a.accent)) fail(400, 'INVALID_CONFIG', '强调色必须使用 #RRGGBB 格式。');
  const rowSettings = {};
  for (const key of ['recentRows', 'featuredRows']) {
    if (!Object.hasOwn(a, key)) continue;
    const value = a[key];
    if (value !== 'all' && !(Number.isInteger(value) && value >= 0 && value <= 6)) {
      fail(400, 'INVALID_CONFIG', `${key} 必须是 0 至 6 的整数或 all。`);
    }
    rowSettings[key] = value;
  }
  const s = record(input.sync, ['minutes', 'autoPublish', 'includeReleases', 'excludeForks', 'excludeArchived', 'excludedNames'], 'sync');
  if (![30, 60, 360].includes(s.minutes)) fail(400, 'INVALID_CONFIG', '同步间隔只能为 30、60 或 360 分钟。');
  if (!Array.isArray(s.excludedNames) || s.excludedNames.length > 200) fail(400, 'INVALID_CONFIG', '排除仓库列表无效。');
  const excludedNames = s.excludedNames.map((name) => {
    text(name, 100, '排除仓库名', { empty: false });
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) fail(400, 'INVALID_CONFIG', '排除仓库名含有无效字符。');
    return name;
  });
  if (!plain(input.projects) || Object.keys(input.projects).length > 500) fail(400, 'INVALID_CONFIG', '项目配置无效或超过 500 项。');
  const projects = Object.create(null);
  for (const [id, project] of Object.entries(input.projects)) {
    if (!/^[1-9]\d{0,19}$/.test(id)) fail(400, 'INVALID_CONFIG', '项目键必须是 GitHub 仓库数字 ID。');
    record(project, ['title', 'description', 'coverUrl', 'category', 'featured', 'hidden', 'order'], '项目');
    const order = project.order === undefined ? 1000 : project.order;
    if (!Number.isInteger(order) || order < 0 || order > 100000) fail(400, 'INVALID_CONFIG', '项目排序必须为 0 到 100000 的整数。');
    projects[id] = {
      title: text(project.title ?? '', 120, '项目标题'),
      description: text(project.description ?? '', 1000, '项目描述'),
      coverUrl: https(project.coverUrl ?? '', '项目封面'),
      category: text(project.category ?? '', 60, '项目分类'),
      featured: project.featured === undefined ? false : boolean(project.featured, '项目精选'),
      // Absence means follow autoPublish, not an explicit request to publish.
      ...(project.hidden === undefined ? {} : { hidden: boolean(project.hidden, '项目隐藏') }),
      order,
    };
  }
  return {
    version: 1,
    profile: {
      name: text(p.name ?? '', 80, '姓名'),
      tagline: text(p.tagline ?? '', 160, '简短介绍'),
      bio: text(p.bio ?? '', 1200, '个人介绍'),
      avatarUrl: https(p.avatarUrl ?? '', '头像'),
      links,
    },
    appearance: { accent: a.accent, ...rowSettings },
    ...(music ? { music } : {}),
    sync: {
      minutes: s.minutes,
      autoPublish: boolean(s.autoPublish, '自动展示新仓库'),
      includeReleases: boolean(s.includeReleases, '同步 Release'),
      excludeForks: boolean(s.excludeForks, '排除 Fork'),
      excludeArchived: boolean(s.excludeArchived, '排除归档'),
      excludedNames: [...new Set(excludedNames)],
    },
    projects,
  };
}

function b64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function unb64(value) { return Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0)); }
function b64url(bytes) { return b64(bytes).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_'); }
function unb64url(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url');
  return unb64(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
}
function random(cryptoImpl, bytes = 24) { return b64url(cryptoImpl.getRandomValues(new Uint8Array(bytes))); }
function validSha(value) { return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value); }

export async function signValue(value, secret, cryptoImpl = globalThis.crypto) {
  const payload = b64url(enc.encode(JSON.stringify(value)));
  const key = await cryptoImpl.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${payload}.${b64url(new Uint8Array(await cryptoImpl.subtle.sign('HMAC', key, enc.encode(payload))))}`;
}
export async function verifyValue(value, secret, kind, now = Date.now(), cryptoImpl = globalThis.crypto) {
  try {
    if (typeof value !== 'string' || value.length > 4096) return null;
    const parts = value.split('.');
    if (parts.length !== 2) return null;
    const key = await cryptoImpl.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    if (!(await cryptoImpl.subtle.verify('HMAC', key, unb64url(parts[1]), enc.encode(parts[0])))) return null;
    const data = JSON.parse(dec.decode(unb64url(parts[0])));
    const current = Math.floor(now / 1000);
    const duration = kind === 'session' ? SESSION_SECONDS : OAUTH_SECONDS;
    if (!plain(data) || data.kind !== kind || !Number.isInteger(data.iat) || !Number.isInteger(data.exp) || data.iat > current + 60 || data.exp <= current || data.exp <= data.iat || data.exp - data.iat > duration) return null;
    return data;
  } catch { return null; }
}
function cookies(request) {
  const result = Object.create(null);
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) result[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return result;
}
function cookie(name, value, seconds) { return `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`; }
function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}
function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });
}
function errorResponse(error) {
  return error instanceof AppError
    ? json({ error: { code: error.code, message: error.message } }, error.status)
    : json({ error: { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试。' } }, 500);
}
function secure(response) {
  const result = new Response(response.body, response);
  result.headers.set('X-Content-Type-Options', 'nosniff');
  result.headers.set('Referrer-Policy', 'same-origin');
  result.headers.set('X-Frame-Options', 'DENY');
  result.headers.set('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
  return result;
}
function environment(env) {
  const required = ['GITHUB_OWNER', 'GITHUB_REPO', 'GITHUB_APP_ID', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GITHUB_PRIVATE_KEY', 'GITHUB_INSTALLATION_ID', 'ALLOWED_USER_ID', 'SESSION_SECRET', 'APP_ORIGIN', 'PUBLIC_SITE_URL'];
  if (required.some((key) => typeof env[key] !== 'string' || !env[key])) fail(503, 'NOT_CONFIGURED', '后台尚未完成服务配置。');
  if (!/^[A-Za-z0-9-]+$/.test(env.GITHUB_OWNER) || !/^[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPO) || !/^\d+$/.test(env.GITHUB_APP_ID) || !/^\d+$/.test(env.GITHUB_INSTALLATION_ID) || !/^\d+$/.test(env.ALLOWED_USER_ID) || enc.encode(env.SESSION_SECRET).length < 32) fail(503, 'NOT_CONFIGURED', '后台服务配置无效。');
  try {
    const origin = new URL(env.APP_ORIGIN);
    const site = new URL(env.PUBLIC_SITE_URL);
    if (origin.protocol !== 'https:' || origin.origin !== env.APP_ORIGIN || site.protocol !== 'https:' || origin.username || origin.password || site.username || site.password || site.search || site.hash) throw new Error();
  } catch { fail(503, 'NOT_CONFIGURED', '后台地址配置无效。'); }
  return `/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}`;
}
async function bodyJson(request) {
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) fail(415, 'INVALID_CONTENT_TYPE', '请使用 JSON 格式提交。');
  const advertised = Number(request.headers.get('Content-Length'));
  if (advertised > MAX_BODY_BYTES) fail(413, 'BODY_TOO_LARGE', '提交内容过大。');
  // Enforce the bound while streaming; Content-Length is untrusted.
  const reader = request.body?.getReader();
  if (!reader) fail(400, 'INVALID_JSON', '缺少 JSON 内容。');
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) { await reader.cancel(); fail(413, 'BODY_TOO_LARGE', '提交内容过大。'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(dec.decode(bytes)); } catch { fail(400, 'INVALID_JSON', 'JSON 内容无效。'); }
}
function concat(...parts) {
  const result = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let index = 0;
  for (const part of parts) { result.set(part, index); index += part.length; }
  return result;
}
function der(tag, bytes) {
  let length = bytes.length;
  const lengths = [];
  if (length < 128) lengths.push(length);
  else { while (length) { lengths.unshift(length & 255); length >>>= 8; } lengths.unshift(0x80 | lengths.length); }
  return concat(new Uint8Array([tag, ...lengths]), bytes);
}
export function privateKeyDer(pem) {
  const normalized = pem.replace(/\\n/g, '\n').trim();
  const match = normalized.match(/^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----\s+([A-Za-z0-9+/=\r\n\s]+)\s+-----END \1-----$/);
  if (!match) fail(503, 'NOT_CONFIGURED', 'GitHub App 密钥格式无效。');
  const bytes = unb64(match[2].replace(/\s/g, ''));
  if (match[1] === 'PRIVATE KEY') return bytes;
  // GitHub downloads PKCS#1 RSA keys. WebCrypto expects the PKCS#8 wrapper.
  const algorithm = new Uint8Array([0x30,0x0d,0x06,0x09,0x2a,0x86,0x48,0x86,0xf7,0x0d,0x01,0x01,0x01,0x05,0x00]);
  return der(0x30, concat(new Uint8Array([0x02,0x01,0x00]), algorithm, der(0x04, bytes)));
}

export function createApp({ fetchImpl = (...args) => fetch(...args), now = () => Date.now(), cryptoImpl = globalThis.crypto } = {}) {
  let tokenCache = null;
  let pendingToken = null;
  const manualSyncTimes = new Map();

  async function remote(url, options = {}, timeout = 15000) {
    try { return await fetchImpl(url, { ...options, signal: AbortSignal.timeout(timeout) }); }
    catch { fail(502, 'UPSTREAM_UNAVAILABLE', 'GitHub 服务暂时不可用，请稍后重试。'); }
  }
  async function api(path, token, { method = 'GET', body, accept = 'application/vnd.github+json' } = {}) {
    const stream = body instanceof ReadableStream;
    return remote(`${API}${path}`, {
      method, redirect: 'manual',
      headers: { Accept: accept, 'X-GitHub-Api-Version': API_VERSION, 'User-Agent': 'Allexxex-Profile-Admin', Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: stream ? body : JSON.stringify(body) }),
    }, stream ? 90000 : 15000);
  }
  async function readJson(response) {
    try { return await response.json(); } catch { fail(502, 'INVALID_UPSTREAM_RESPONSE', 'GitHub 返回了无法读取的响应。'); }
  }
  function requireOK(response) {
    if (!response.ok) fail(502, 'GITHUB_REQUEST_FAILED', 'GitHub 请求失败，请检查应用权限或稍后重试。');
  }
  async function appJwt(env) {
    const seconds = Math.floor(now() / 1000);
    const header = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
    const payload = b64url(enc.encode(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: env.GITHUB_APP_ID })));
    let key;
    try { key = await cryptoImpl.subtle.importKey('pkcs8', privateKeyDer(env.GITHUB_PRIVATE_KEY), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']); }
    catch (error) { if (error instanceof AppError) throw error; fail(503, 'NOT_CONFIGURED', 'GitHub App 密钥无法读取。'); }
    const signature = await cryptoImpl.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${header}.${payload}`));
    return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
  }
  async function installationToken(env) {
    const identity = `${env.GITHUB_APP_ID}:${env.GITHUB_INSTALLATION_ID}:${env.GITHUB_REPO}`;
    if (tokenCache?.identity === identity && tokenCache.expiry > now() + 60000) return tokenCache.token;
    if (pendingToken?.identity === identity) return pendingToken.promise;
    const promise = (async () => {
      const response = await api(`/app/installations/${env.GITHUB_INSTALLATION_ID}/access_tokens`, await appJwt(env), {
        method: 'POST', body: { repositories: [env.GITHUB_REPO], permissions: { contents: 'write', actions: 'read' } },
      });
      requireOK(response);
      const result = await readJson(response);
      const expiry = Date.parse(result.expires_at);
      if (typeof result.token !== 'string' || !result.token || !Number.isFinite(expiry) || expiry <= now()) fail(502, 'INVALID_UPSTREAM_RESPONSE', 'GitHub 应用授权响应无效。');
      tokenCache = { identity, token: result.token, expiry };
      return result.token;
    })();
    pendingToken = { identity, promise };
    try { return await promise; } finally { if (pendingToken?.promise === promise) pendingToken = null; }
  }
  async function auth(request, env) {
    const value = await verifyValue(cookies(request)[SESSION_COOKIE], env.SESSION_SECRET, 'session', now(), cryptoImpl);
    if (!value || value.uid !== env.ALLOWED_USER_ID || typeof value.login !== 'string' || typeof value.csrf !== 'string' || value.csrf.length < 24) fail(401, 'UNAUTHENTICATED', '请先登录。');
    return value;
  }
  function authorizeWrite(request, env, session) {
    if (request.headers.get('Origin') !== env.APP_ORIGIN || request.headers.get('Sec-Fetch-Site') === 'cross-site') fail(403, 'INVALID_ORIGIN', '此操作必须从管理后台发起。');
    if (!same(request.headers.get('X-CSRF-Token'), session.csrf)) fail(403, 'INVALID_CSRF', '页面验证已失效，请刷新后重试。');
  }
  async function config(env, base, token) {
    const response = await api(`${base}/contents/${CONFIG_PATH}`, token);
    if (response.status === 404) fail(503, 'CONFIG_NOT_FOUND', '站点配置尚未创建。');
    requireOK(response);
    const file = await readJson(response);
    try {
      if (file.type !== 'file' || file.encoding !== 'base64' || !validSha(file.sha) || typeof file.content !== 'string' || file.size > MAX_BODY_BYTES) throw new Error();
      const bytes = unb64(file.content.replace(/\s/g, ''));
      if (bytes.length > MAX_BODY_BYTES) throw new Error();
      return { config: validateConfig(JSON.parse(dec.decode(bytes))), sha: file.sha };
    } catch { fail(503, 'INVALID_STORED_CONFIG', '仓库中的站点配置格式无效，请修复后重试。'); }
  }
  async function repositories(env, token) {
    const results = [];
    for (let page = 1; page <= 20; page++) {
      const response = await api(`/users/${encodeURIComponent(env.GITHUB_OWNER)}/repos?type=owner&sort=updated&per_page=100&page=${page}`, token);
      requireOK(response);
      const data = await readJson(response);
      if (!Array.isArray(data)) fail(502, 'INVALID_UPSTREAM_RESPONSE', '仓库列表响应无效。');
      for (const repo of data) {
        if (repo.private !== false || repo.owner?.login?.toLowerCase() !== env.GITHUB_OWNER.toLowerCase() || !/^\d+$/.test(String(repo.id))) continue;
        results.push({
          id: String(repo.id), name: repo.name, full_name: repo.full_name, html_url: repo.html_url,
          description: typeof repo.description === 'string' ? repo.description : null,
          language: typeof repo.language === 'string' ? repo.language : null,
          stargazers_count: Number.isInteger(repo.stargazers_count) ? repo.stargazers_count : 0,
          forks_count: Number.isInteger(repo.forks_count) ? repo.forks_count : 0,
          updated_at: repo.updated_at, pushed_at: repo.pushed_at,
          archived: repo.archived === true, fork: repo.fork === true,
          homepage: typeof repo.homepage === 'string' ? repo.homepage : null,
          topics: Array.isArray(repo.topics) ? repo.topics.filter((topic) => typeof topic === 'string') : [],
          visibility: 'public',
        });
      }
      if (data.length < 100) return results;
    }
    fail(502, 'REPOSITORY_LIST_TOO_LARGE', '仓库列表未完整读取，请稍后重试。');
  }
  async function dispatch(env, base, token, source) {
    const response = await api(`${base}/dispatches`, token, {
      method: 'POST', body: { event_type: 'site-sync', client_payload: { source, requested_at: new Date(now()).toISOString() } },
    });
    requireOK(response);
  }
  async function saveMedia(env, base, key, bytes) {
    // Only server-generated SHA-256 names can reach this path. Never supply
    // 'sha' on PUT: an existing file must not be replaced, even after a race.
    if (!isMediaKey(key)) fail(400, 'INVALID_MEDIA', '媒体文件名无效。');
    const token = await installationToken(env);
    const path = `media/${key}`;
    const endpoint = `${base}/contents/${path}`;
    async function exists() {
      const response = await api(endpoint + '?ref=main', token, { accept: 'application/vnd.github.object+json' });
      if (response.status === 404) { await response.body?.cancel(); return false; }
      requireOK(response);
      const file = await readJson(response);
      if (file.type !== 'file' || file.path !== path || file.size !== bytes.byteLength || !validSha(file.sha)) {
        fail(409, 'MEDIA_CONFLICT', '仓库中已有不匹配的同名文件，未覆盖原文件。');
      }
      return true;
    }
    if (await exists()) return true;
    const result = await api(endpoint, token, { method: 'PUT', body: contentsBody(bytes) });
    if ([409, 422].includes(result.status)) {
      await result.body?.cancel();
      if (await exists()) return true;
      fail(409, 'MEDIA_WRITE_CONFLICT', '未写入媒体，仓库可能正在更新，请稍后重试。');
    }
    requireOK(result);
    const saved = await readJson(result);
    if (result.status !== 201 || saved.content?.path !== path || !validSha(saved.content?.sha) || !validSha(saved.commit?.sha)) {
      fail(502, 'MEDIA_WRITE_UNCONFIRMED', 'GitHub 尚未确认文件写入，请稍后重试。');
    }
    return true;
  }
  // Only names owned by the previously saved playlist are eligible for cleanup.
  // Keep shared files even when a track is hidden or the player is disabled.
  function removedMedia(env, previous, next) {
    const prefix = new URL('media/', env.PUBLIC_SITE_URL.replace(/\/?$/, '/')).href;
    const candidates = new Map();
    for (const track of previous.music?.tracks || []) {
      for (const url of [track.audioUrl, track.coverUrl]) {
        if (!url?.startsWith(prefix)) continue;
        const key = url.slice(prefix.length);
        if (isMediaKey(key)) candidates.set(url, 'media/' + key);
      }
    }
    const retain = value => {
      if (!value) return;
      try {
        const url = new URL(value);
        url.hash = url.search = '';
        candidates.delete(url.href);
      } catch { /* empty or non-URL field */ }
    };
    for (const track of next.music?.tracks || []) {
      retain(track.audioUrl);
      retain(track.coverUrl);
    }
    retain(next.profile.avatarUrl);
    for (const link of next.profile.links) retain(link.url);
    for (const project of Object.values(next.projects)) retain(project.coverUrl);
    return [...candidates.values()];
  }

  async function commitRemoval(base, token, previousSha, content, paths) {
    const conflict = () => fail(409, 'CONFIG_CONFLICT', '仓库已变动或分支规则阻止写入，请保留草稿并刷新后重试。');
    const invalid = () => fail(502, 'INVALID_UPSTREAM_RESPONSE', 'GitHub 未能确认歌单变更，请刷新后检查。');
    async function git(path, method = 'GET', body) {
      const res = await api(base + '/git/' + path, token, { method, body });
      if (res.status === 409 || res.status === 422) conflict();
      requireOK(res);
      return readJson(res);
    }
    // Pin reads to one immutable revision, then advance main only by fast-forward.
    const parent = (await git('ref/heads/main')).object?.sha;
    if (!validSha(parent)) invalid();
    const treeSha = (await git('commits/' + parent)).tree?.sha;
    if (!validSha(treeSha)) invalid();
    async function list(sha) {
      const data = await git('trees/' + sha + '?recursive=1');
      if (data.truncated || !Array.isArray(data.tree)) invalid();
      return new Map(data.tree.map(file => [file.path, file]));
    }
    const before = await list(treeSha);
    if (before.get(CONFIG_PATH)?.sha !== previousSha) conflict();
    const tree = [{ path: CONFIG_PATH, mode: '100644', type: 'blob', content }];
    for (const path of paths) {
      const file = before.get(path);
      if (!file) continue;
      if (file.type !== 'blob' || file.mode !== '100644' || !validSha(file.sha)) conflict();
      tree.push({ path, type: 'blob', mode: '100644', sha: null });
    }
    const updated = await git('trees', 'POST', { base_tree: treeSha, tree });
    if (!validSha(updated.sha)) invalid();
    // GitHub can return only root entries for a tree with nested paths.
    let sha = updated.tree?.find(item => item.path === CONFIG_PATH)?.sha;
    if (!sha) sha = (await list(updated.sha)).get(CONFIG_PATH)?.sha;
    if (!validSha(sha)) invalid();
    const commit = await git('commits', 'POST', {
      message: 'Update playlist and remove unused media', tree: updated.sha, parents: [parent],
    });
    if (!validSha(commit.sha)) invalid();
    const ref = await git('refs/heads/main', 'PATCH', { sha: commit.sha, force: false });
    if (ref.object?.sha !== commit.sha) invalid();
    return json({ ok: true, sha, commitSha: commit.sha, commitUrl: commit.html_url, removedFiles: tree.length - 1 });
  }

  async function route(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/media/')) {
      const key = url.pathname.slice('/media/'.length);
      if (!isMediaKey(key)) fail(404, 'NOT_FOUND', '文件不存在。');
      if (!['GET','HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: {Allow:'GET, HEAD'} });
      environment(env);
      // An editor can preview just-uploaded files before the Pages build finishes.
      const raw = `https://raw.githubusercontent.com/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/main/media/${key}`;
      return new Response(null, { status: 302, headers: { Location: raw, 'Cache-Control': 'no-store' } });
    }
    const isDynamic = url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/');
    if (!isDynamic) {
      if (!['GET', 'HEAD'].includes(request.method)) return json({ error: { code: 'METHOD_NOT_ALLOWED', message: '不支持此请求方式。' } }, 405, { Allow: 'GET, HEAD' });
      if (!env.ASSETS?.fetch) fail(503, 'ASSETS_NOT_CONFIGURED', '管理界面尚未部署。');
      return env.ASSETS.fetch(request);
    }
    const base = environment(env);
    if (url.origin !== env.APP_ORIGIN) fail(403, 'INVALID_ORIGIN', '后台访问地址无效。');
    const methods = { '/auth/login': 'GET', '/auth/callback': 'GET', '/auth/logout': 'POST', '/api/state': 'GET', '/api/status': 'GET', '/api/config': 'POST', '/api/sync': 'POST' };
    methods['/api/music/files'] = 'PUT';
    if (!(url.pathname in methods)) fail(404, 'NOT_FOUND', '接口不存在。');
    if (request.method !== methods[url.pathname]) return json({ error: { code: 'METHOD_NOT_ALLOWED', message: '不支持此请求方式。' } }, 405, { Allow: methods[url.pathname] });

    if (url.pathname === '/auth/login') {
      const state = random(cryptoImpl);
      const seconds = Math.floor(now() / 1000);
      const value = await signValue({ kind: 'oauth', nonce: state, iat: seconds, exp: seconds + OAUTH_SECONDS }, env.SESSION_SECRET, cryptoImpl);
      const destination = new URL('https://github.com/login/oauth/authorize');
      destination.search = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, redirect_uri: `${env.APP_ORIGIN}/auth/callback`, state }).toString();
      return new Response(null, { status: 302, headers: { Location: destination.href, 'Set-Cookie': cookie(OAUTH_COOKIE, value, OAUTH_SECONDS), 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/auth/callback') {
      const clearState = cookie(OAUTH_COOKIE, '', 0);
      try {
        const state = await verifyValue(cookies(request)[OAUTH_COOKIE], env.SESSION_SECRET, 'oauth', now(), cryptoImpl);
        if (!state || !same(state.nonce, url.searchParams.get('state'))) fail(400, 'INVALID_OAUTH_STATE', '登录验证已失效，请重新登录。');
        if (url.searchParams.has('error')) fail(400, 'AUTH_DENIED', 'GitHub 登录未完成，请重试。');
        const code = url.searchParams.get('code');
        if (!code || code.length > 1024) fail(400, 'INVALID_OAUTH_CODE', '登录授权码无效。');
        const exchange = await remote('https://github.com/login/oauth/access_token', {
          method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Allexxex-Profile-Admin' },
          body: new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: `${env.APP_ORIGIN}/auth/callback` }).toString(),
        });
        requireOK(exchange);
        const authorization = await readJson(exchange);
        if (typeof authorization.access_token !== 'string' || !authorization.access_token) fail(401, 'AUTH_FAILED', 'GitHub 登录授权失败，请重新登录。');
        const response = await api('/user', authorization.access_token);
        requireOK(response);
        const user = await readJson(response);
        if (String(user.id) !== env.ALLOWED_USER_ID) fail(403, 'USER_NOT_ALLOWED', '此账号没有后台管理权限。');
        if (typeof user.login !== 'string' || !user.login || user.login.length > 100) fail(502, 'INVALID_UPSTREAM_RESPONSE', 'GitHub 用户响应无效。');
        const seconds = Math.floor(now() / 1000);
        const session = await signValue({ kind: 'session', uid: String(user.id), login: user.login, name: typeof user.name === 'string' ? user.name.slice(0, 100) : user.login, avatarUrl: typeof user.avatar_url === 'string' && user.avatar_url.startsWith('https://') ? user.avatar_url.slice(0, 2048) : '', csrf: random(cryptoImpl), iat: seconds, exp: seconds + SESSION_SECONDS }, env.SESSION_SECRET, cryptoImpl);
        const headers = new Headers({ Location: `${env.APP_ORIGIN}/`, 'Cache-Control': 'no-store' });
        headers.append('Set-Cookie', clearState);
        headers.append('Set-Cookie', cookie(SESSION_COOKIE, session, SESSION_SECONDS));
        return new Response(null, { status: 303, headers });
      } catch (error) {
        const response = errorResponse(error);
        response.headers.append('Set-Cookie', clearState);
        return response;
      }
    }

    const session = await auth(request, env);
    if (request.method !== 'GET') authorizeWrite(request, env, session);
    if (url.pathname === '/api/music/files') {
      return uploadMedia(request, (key, bytes) => saveMedia(env, base, key, bytes), env.PUBLIC_SITE_URL);
    }
    if (url.pathname === '/auth/logout') return json({ ok: true }, 200, { 'Set-Cookie': cookie(SESSION_COOKIE, '', 0) });
    const token = await installationToken(env);
    if (url.pathname === '/api/state') {
      const [stored, repos] = await Promise.all([config(env, base, token), repositories(env, token)]);
      return json({ ...stored, musicStorage: true, musicStorageProvider: 'github', publicSiteUrl: env.PUBLIC_SITE_URL, repositories: repos, user: { id: session.uid, login: session.login, name: session.name, avatarUrl: session.avatarUrl }, csrfToken: session.csrf });
    }
    if (url.pathname === '/api/config') {
      const body = await bodyJson(request);
      record(body, ['config', 'sha'], '提交内容');
      if (!validSha(body.sha)) fail(400, 'INVALID_SHA', '缺少有效的配置版本，请刷新页面。');
      const validated = validateConfig(body.config);
      const current = await config(env, base, token);
      if (body.sha !== current.sha) fail(409, 'CONFIG_CONFLICT', '配置已被修改。请保留当前草稿，刷新后再合并保存。');
      const content = JSON.stringify(validated, null, 2) + '\n';
      if (enc.encode(content).length > MAX_BODY_BYTES) fail(413, 'BODY_TOO_LARGE', '提交内容过大。');
      const removed = removedMedia(env, current.config, validated);
      if (removed.length) return commitRemoval(base, token, current.sha, content, removed);
      const response = await api(`${base}/contents/${CONFIG_PATH}`, token, {
        method: 'PUT', body: { message: 'Update personal site settings', content: b64(enc.encode(content)), sha: body.sha },
      });
      if ([409, 422].includes(response.status)) fail(409, 'CONFIG_CONFLICT', '配置版本冲突或分支规则阻止写入。请保留草稿并刷新检查。');
      requireOK(response);
      const result = await readJson(response);
      if (!validSha(result.content?.sha) || !validSha(result.commit?.sha)) fail(502, 'INVALID_UPSTREAM_RESPONSE', '配置可能已保存，请刷新确认，避免重复提交。');
      return json({ ok: true, sha: result.content.sha, commitSha: result.commit.sha, commitUrl: result.commit.html_url });
    }
    if (url.pathname === '/api/sync') {
      const body = await bodyJson(request);
      record(body, [], '同步请求');
      const previous = manualSyncTimes.get(session.uid);
      if (previous !== undefined && now() - previous < 30000) return json({ error: { code: 'SYNC_TOO_FREQUENT', message: '同步请求已发送，请稍后查看任务状态。' } }, 429, { 'Retry-After': '30' });
      await dispatch(env, base, token, 'admin');
      manualSyncTimes.set(session.uid, now());
      return json({ ok: true, status: 'queued' }, 202);
    }
    if (url.pathname === '/api/status') {
      const response = await api(`${base}/actions/workflows/pages.yml/runs?per_page=10`, token);
      requireOK(response);
      const data = await readJson(response);
      if (!Array.isArray(data.workflow_runs)) fail(502, 'INVALID_UPSTREAM_RESPONSE', '任务状态响应无效。');
      const latest = data.workflow_runs[0];
      let lastPublishedAt = null;
      let deployedCommitSha = null;
      let builtAt = null;
      let syncedAt = null;
      try {
        const manifestUrl = new URL('deployment.json', env.PUBLIC_SITE_URL.endsWith('/') ? env.PUBLIC_SITE_URL : `${env.PUBLIC_SITE_URL}/`);
        const manifestResponse = await remote(manifestUrl.href, { headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' } });
        if (manifestResponse.ok) {
          const manifest = await manifestResponse.json();
          if (validSha(manifest.commitSha) && typeof manifest.builtAt === 'string' && Number.isFinite(Date.parse(manifest.builtAt))) {
            deployedCommitSha = manifest.commitSha;
            builtAt = manifest.builtAt;
            if (typeof manifest.syncedAt === 'string' && Number.isFinite(Date.parse(manifest.syncedAt))) syncedAt = manifest.syncedAt;
            // A manifest proves the artifact is publicly reachable. Its builtAt is
            // not the deployment time. Only attach a completion timestamp if a
            // successful Pages run matches both that revision and build interval.
            const built = Date.parse(builtAt);
            const completed = data.workflow_runs.find((run) => run.status === 'completed' && run.conclusion === 'success' && run.head_sha === deployedCommitSha && Date.parse(run.created_at) <= built && Date.parse(run.updated_at) >= built);
            if (completed) lastPublishedAt = completed.updated_at;
          }
        }
      } catch { /* Publishing status must not depend on the public site's availability. */ }
      return json({
        run: latest ? { id: latest.id, status: latest.status, conclusion: latest.conclusion, url: latest.html_url, event: latest.event, headSha: latest.head_sha, createdAt: latest.created_at, updatedAt: latest.updated_at } : null,
        publicSiteUrl: env.PUBLIC_SITE_URL,
        lastPublishedAt,
        deployedCommitSha,
        builtAt,
        syncedAt,
      });
    }
    fail(404, 'NOT_FOUND', '接口不存在。');
  }
  return {
    async fetch(request, env) {
      try { return secure(await route(request, env)); } catch (error) { return secure(errorResponse(error)); }
    },
    async scheduled(controller, env) {
      const base = environment(env);
      const token = await installationToken(env);
      const stored = await config(env, base, token);
      const scheduledAt = Number.isFinite(controller.scheduledTime) ? controller.scheduledTime : now();
      if (Math.floor(scheduledAt / 60000) % stored.config.sync.minutes !== 0) return;
      await dispatch(env, base, token, 'schedule');
    },
  };
}

export default createApp();
