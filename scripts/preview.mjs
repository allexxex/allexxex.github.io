// Local-only UI preview. Configuration and uploaded files live in process memory.
// No GitHub credentials, repository writes, deployments, or R2 account are used.
import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { validateConfig } from '../worker/src/index.js';
import { handleMedia } from '../worker/src/media.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const portArg = process.argv.find((arg) => arg.startsWith('--port='));
const PORT = Number(portArg?.slice(7) || process.env.PREVIEW_PORT || 4193);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw new Error('预览端口必须为 1024 至 65535。');
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HOST = `127.0.0.1:${PORT}`;
const CSRF = randomBytes(32).toString('base64url');
const MAX_JSON = 256 * 1024;
const MEDIA_KEY = /^[a-f0-9]{64}\.(mp3|m4a|wav|ogg|flac|aac|jpg|png|webp)$/;
const base = JSON.parse(await readFile(resolve(ROOT, 'dist/data/site.json'), 'utf8'));
let config = validateConfig(JSON.parse(await readFile(resolve(ROOT, 'content/site.json'), 'utf8')));
const revision = () => createHash('sha1').update(JSON.stringify(config)).digest('hex');
let sha = revision();

class MemoryBucket {
  objects = new Map();
  total = 0;
  metadata(key) {
    const value = this.objects.get(key);
    return value ? { key, size: value.bytes.length, etag: value.etag, httpEtag: `"${value.etag}"`, uploaded: value.uploaded, httpMetadata: value.httpMetadata } : null;
  }
  async put(key, bytes, options) {
    const total = this.total - (this.objects.get(key)?.bytes.length || 0) + bytes.length;
    if (total > 128 * 1024 * 1024) throw new Error('本地预览的媒体内存已满，请重启预览服务。');
    const value = Buffer.from(bytes);
    this.objects.set(key, { bytes: value, etag: createHash('sha256').update(value).digest('hex'), uploaded: new Date(), httpMetadata: options.httpMetadata });
    this.total = total;
    return this.metadata(key);
  }
  async head(key) { return this.metadata(key); }
  async get(key, options = {}) {
    const metadata = this.metadata(key);
    if (!metadata) return null;
    const bytes = this.objects.get(key).bytes;
    const range = options.range;
    const selected = range ? bytes.subarray(range.offset, range.offset + range.length) : bytes;
    return { ...metadata, body: new Blob([selected]).stream(), ...(range ? { range } : {}) };
  }
}
const bucket = new MemoryBucket();
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });
function fail(status, message, code = 'LOCAL_PREVIEW') { throw Object.assign(new Error(message), { status, code }); }

function sameOrigin(request, write = false) {
  const origin = request.headers.get('Origin');
  if ((write && origin !== ORIGIN) || (origin && origin !== ORIGIN)) fail(403, '本地预览仅接受同源请求。');
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && !['same-origin', 'none'].includes(site)) fail(403, '本地预览仅接受同源请求。');
  if (write) {
    const supplied = Buffer.from(request.headers.get('X-CSRF-Token') || '');
    const expected = Buffer.from(CSRF);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) fail(403, '页面验证已失效，请刷新本地预览。', 'INVALID_CSRF');
  }
}

async function bodyJson(request) {
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) fail(415, '请使用 JSON 请求。');
  if (Number(request.headers.get('Content-Length')) > MAX_JSON) fail(413, '提交内容过大。');
  const reader = request.body?.getReader();
  if (!reader) fail(400, '缺少请求内容。');
  const chunks = []; let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > MAX_JSON) { await reader.cancel(); fail(413, '提交内容过大。'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail(400, '请求内容不是有效 JSON。'); }
}

// The production validator remains HTTPS-only. The exception is isolated here,
// restricted to this preview process's exact origin and validated media keys.
function translateMedia(value, reverse = false) {
  if (Array.isArray(value)) return value.map((item) => translateMedia(item, reverse));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, translateMedia(item, reverse)]));
  if (typeof value !== 'string') return value;
  const prefix = reverse ? 'https://preview.invalid/media/' : `${ORIGIN}/media/`;
  if (!value.startsWith(prefix) || !MEDIA_KEY.test(value.slice(prefix.length))) return value;
  return `${reverse ? ORIGIN : 'https://preview.invalid'}/media/${value.slice(prefix.length)}`;
}

const repositories = (base.projects || []).map((project) => ({
  id: project.id, name: project.name, full_name: `allexxex/${project.name}`,
  html_url: project.url, description: project.description, language: project.language,
  stargazers_count: project.stars, updated_at: project.updatedAt,
  fork: Boolean(project.fork), archived: Boolean(project.archived), private: false,
}));

function siteData() {
  const excluded = new Set(config.sync.excludedNames.map((name) => name.toLowerCase()));
  const projects = (base.projects || []).filter((project) => {
    const override = config.projects[String(project.id)] || {};
    return !excluded.has(project.name.toLowerCase()) && override.hidden !== true
      && (config.sync.autoPublish || override.hidden === false)
      && !(config.sync.excludeForks && project.fork) && !(config.sync.excludeArchived && project.archived);
  }).map((project) => {
    const override = config.projects[String(project.id)] || {};
    return { ...project, title: override.title || project.name, description: override.description || project.description,
      coverUrl: override.coverUrl || '', category: override.category || '', featured: Boolean(override.featured),
      order: override.order ?? 1000, ...(!config.sync.includeReleases ? { release: null, releaseStatus: 'disabled' } : {}) };
  }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || a.order - b.order || a.name.localeCompare(b.name));
  return { ...base, profile: config.profile, appearance: config.appearance, projects,
    ...(config.music ? { music: config.music } : {}), adminUrl: `${ORIGIN}/`, localPreview: true };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
async function staticFile(pathname) {
  const isSite = pathname.startsWith('/site/');
  const directory = resolve(ROOT, isSite ? 'web' : 'admin');
  let relative;
  try { relative = decodeURIComponent(isSite ? pathname.slice(6) : pathname.slice(1)); }
  catch { fail(400, '无效的路径。'); }
  if (!relative) relative = 'index.html';
  if (relative.includes('\0') || relative.includes('\\')) fail(404, '页面不存在。');
  const candidate = resolve(directory, relative);
  if (!candidate.startsWith(directory + sep)) fail(404, '页面不存在。');
  let actual;
  try { actual = await realpath(candidate); } catch { fail(404, '页面不存在。'); }
  if (!actual.startsWith(directory + sep) || !(await stat(actual)).isFile()) fail(404, '页面不存在。');
  return new Response(await readFile(actual), { headers: { 'Content-Type': MIME[extname(actual).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' } });
}

async function route(request) {
  const pathname = new URL(request.url).pathname;
  if (pathname.startsWith('/media/')) return handleMedia(request, { MUSIC: bucket });
  if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) {
    sameOrigin(request, !['GET', 'HEAD'].includes(request.method));
    if (request.method === 'GET' && pathname === '/api/state') return json({ config, sha, csrfToken: CSRF, user: { login: 'allexxex' }, musicStorage: true, localPreview: true, repositories });
    if (request.method === 'GET' && pathname === '/api/status') return json({ localPreview: true, run: null, publicSiteUrl: `${ORIGIN}/site/`, adminUrl: `${ORIGIN}/`, lastPublishedAt: null, deployedCommitSha: null, builtAt: null, syncedAt: base.syncedAt || null });
    if (request.method === 'POST' && pathname === '/api/config') {
      const body = await bodyJson(request);
      if (!body || typeof body !== 'object' || Object.keys(body).some((key) => !['config', 'sha'].includes(key))) fail(400, '提交内容无效。');
      if (body.sha !== sha) fail(409, '本地配置版本已改变，请重新读取。', 'CONFIG_CONFLICT');
      config = translateMedia(validateConfig(translateMedia(body.config)), true);
      sha = revision();
      return json({ ok: true, sha, localPreview: true });
    }
    if (request.method === 'POST' && pathname === '/api/sync') {
      await bodyJson(request);
      return json({ ok: true, status: 'queued', localPreview: true, message: '本地预览无需发布，未触发任何远端任务。' }, 202);
    }
    if (request.method === 'PUT' && pathname === '/api/music/files') return handleMedia(request, { MUSIC: bucket });
    if (request.method === 'POST' && pathname === '/auth/logout') return json({ ok: true, localPreview: true });
    if (request.method === 'GET' && pathname === '/auth/login') return Response.redirect(`${ORIGIN}/`, 302);
    fail(404, '本地预览接口不存在。');
  }
  if (!['GET', 'HEAD'].includes(request.method)) fail(405, '不支持此请求方法。');
  if (pathname === '/site') return Response.redirect(`${ORIGIN}/site/`, 302);
  if (pathname === '/site/data/site.json') return json(siteData());
  return staticFile(pathname);
}

const server = createServer(async (incoming, outgoing) => {
  let response;
  try {
    if (incoming.headers.host !== HOST) fail(403, '本地预览仅接受 127.0.0.1 访问。');
    if (!incoming.url?.startsWith('/') || incoming.url.startsWith('//')) fail(400, '无效的请求地址。');
    const method = incoming.method || 'GET';
    const request = new Request(`${ORIGIN}${incoming.url}`, { method, headers: incoming.headers,
      ...(!['GET', 'HEAD'].includes(method) ? { body: Readable.toWeb(incoming), duplex: 'half' } : {}) });
    response = await route(request);
  } catch (error) {
    response = json({ error: { code: error.code || 'LOCAL_PREVIEW', message: error.status ? error.message : '本地预览请求失败，请检查终端。' } }, error.status || 500);
    if (!error.status) console.error(error);
  }
  outgoing.writeHead(response.status, { ...Object.fromEntries(response.headers), 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
  if (!response.body || incoming.method === 'HEAD') { outgoing.end(); return; }
  const stream = Readable.fromWeb(response.body);
  stream.on('error', () => outgoing.destroy());
  outgoing.on('close', () => stream.destroy());
  stream.pipe(outgoing);
});
server.requestTimeout = 180000;
server.listen(PORT, '127.0.0.1', () => {
  console.log(`本地后台：${ORIGIN}/#music`);
  console.log(`本地首页：${ORIGIN}/site/`);
  console.log('配置与媒体只保存在内存；关闭预览后清空。不会发布或写入 GitHub。');
});
server.on('error', (error) => { console.error(`本地预览无法启动：${error.message}`); process.exitCode = 1; });
