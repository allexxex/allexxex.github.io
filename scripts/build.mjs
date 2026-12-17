import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createSiteData, SyncError } from './sync.mjs';
import { addAudioStreams } from './audio.mjs';

const defaultRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const execFileAsync = promisify(execFile);

async function currentCommit(root) {
  try {
    const top = await execFileAsync('git', ['rev-parse', '--show-toplevel'], { cwd: root, windowsHide: true });
    if (path.resolve(top.stdout.trim()).toLowerCase() !== root.toLowerCase()) return null;
    const commit = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true });
    const sha = commit.stdout.trim();
    return /^[a-f0-9]{40,64}$/i.test(sha) ? sha : null;
  } catch {
    return null; // Local previews before the first commit have no deployment revision.
  }
}

function assertChild(target, root) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
    throw new SyncError('Refusing to modify a path outside the site checkout.');
  }
}

async function removeOwnedDirectory(target, root) {
  assertChild(target, root);
  await rm(target, { recursive: true, force: true });
}

function canonicalSiteUrl(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new SyncError('PUBLIC_SITE_URL must be an HTTPS URL without credentials, query or fragment.');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function xml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

const MEDIA_KEY = /^[a-f0-9]{64}\.(mp3|m4a|wav|ogg|flac|aac|jpg|png|webp)$/;

async function referencedMedia(root, config, canonical) {
  if (config.music?.enabled !== true) return [];
  const prefix = new URL('media/', canonical).pathname;
  const keys = new Set();
  for (const track of config.music.tracks) {
    for (const field of ['audioUrl', 'coverUrl']) {
      const value = track[field];
      if (!value) continue;
      const url = new URL(value);
      if (url.origin !== canonical.origin) continue;
      // Inspect the original path as well: URL() normalizes ../ and backslashes.
      const originalPath = value.trim().match(/^https:\/\/[^/?#]+([^?#]*)/i)?.[1] || '';
      let decodedPath;
      try { decodedPath = decodeURIComponent(originalPath); } catch { decodedPath = originalPath; }
      if (![url.pathname, originalPath, decodedPath].some(candidate => candidate.startsWith(prefix))) continue;
      const key = url.pathname.slice(prefix.length);
      if (!url.pathname.startsWith(prefix) || originalPath !== url.pathname || decodedPath !== originalPath
        || url.search || url.hash || !MEDIA_KEY.test(key)) {
        throw new SyncError(`Invalid local music media URL in ${field}; expected ${canonical.href}media/<64hex>.<extension>.`);
      }
      keys.add(key);
    }
  }
  if (!keys.size) return [];
  const directory = path.join(root, 'media');
  let directoryStat;
  try { directoryStat = await lstat(directory); }
  catch { throw new SyncError('Referenced local music media directory is missing or unreadable.'); }
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) throw new SyncError('Local media must be a regular directory, not a symbolic link.');
  const realRoot = await realpath(root);
  const expectedDirectory = path.join(realRoot, 'media');
  if (await realpath(directory) !== expectedDirectory) throw new SyncError('Local media directory resolves outside the site checkout.');
  const files = [];
  for (const key of keys) {
    const source = path.join(directory, key);
    let info;
    try { info = await lstat(source); }
    catch { throw new SyncError(`Referenced local music media is missing or unreadable: media/${key}.`); }
    if (info.isSymbolicLink() || !info.isFile()) throw new SyncError(`Local music media must be a regular file, not a symbolic link: media/${key}.`);
    if (await realpath(source) !== path.join(expectedDirectory, key)) throw new SyncError(`Local music media resolves outside its permitted path: media/${key}.`);
    files.push({ key, source });
  }
  return files;
}

export async function buildSite({
  root = defaultRoot,
  owner = process.env.GITHUB_OWNER || 'allexxex',
  siteRepository = process.env.SITE_REPOSITORY || 'allexxex.github.io',
  siteUrl = process.env.PUBLIC_SITE_URL || 'https://allexxex.github.io/',
  adminUrl = process.env.ADMIN_URL || '',
  token = process.env.GITHUB_TOKEN || '',
  fetchImpl = globalThis.fetch,
  runEncoder,
  now = new Date(),
  commitSha
} = {}) {
  root = path.resolve(root);
  const canonical = canonicalSiteUrl(siteUrl);
  const config = JSON.parse(await readFile(path.join(root, 'content', 'site.json'), 'utf8'));
  const source = path.join(root, 'web');
  if (!(await stat(path.join(source, 'index.html'))).isFile()) throw new SyncError('web/index.html is required.');
  // No generated directory is touched until the complete public repository scan succeeds.
  const data = await createSiteData(config, { owner, siteRepository, adminUrl, token, fetchImpl, now });
  const media = await referencedMedia(root, config, canonical);
  const revision = commitSha === undefined ? await currentCommit(root) : commitSha;
  if (revision !== null && !/^[a-f0-9]{40,64}$/i.test(revision)) throw new SyncError('Invalid deployment revision.');
  if (process.env.GITHUB_ACTIONS === 'true' && revision === null) throw new SyncError('The checkout revision is required for a production deployment.');
  const staging = await mkdtemp(path.join(root, '.build-stage-'));
  const output = path.join(root, 'dist');
  const backup = path.join(root, '.build-previous');
  let movedPrevious = false;
  try {
    await cp(source, staging, { recursive: true, force: true, dereference: false, filter: entry => {
      const parts = path.relative(source, entry).split(path.sep);
      return parts[0].toLowerCase() !== 'media' && !parts.some(part => part.startsWith('.'));
    } });
    if (media.length) {
      await mkdir(path.join(staging, 'media'));
      for (const file of media) {
        const destination = path.join(staging, 'media', file.key);
        await copyFile(file.source, destination);
        // Verify the actual staged bytes, so a changed source cannot publish an
        // immutable URL whose content differs from its SHA-256 filename.
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(destination)) hash.update(chunk);
        if (hash.digest('hex') !== file.key.slice(0, 64)) {
          throw new SyncError(`Local music media SHA-256 does not match its filename: media/${file.key}.`);
        }
      }
      await addAudioStreams(path.join(staging, 'media'), canonical, media, data.music?.tracks, runEncoder);
    }
    await mkdir(path.join(staging, 'data'), { recursive: true });
    await writeFile(path.join(staging, 'data', 'site.json'), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    // Use only the public payload. Escape the HTML parser's script delimiters
    // even for repository descriptions and lyrics containing literal markup.
    const snapshot = JSON.stringify(data).replaceAll('<', '\\u003c');
    if (data.music?.tracks?.length && Buffer.byteLength(snapshot) <= 65536) {
      const index = path.join(staging, 'index.html');
      const html = await readFile(index, 'utf8');
      await writeFile(index, html.replace('<!--site-snapshot-->', () =>
        `<script type="application/json" id="site-snapshot">${snapshot}</script>`), 'utf8');
    }
    // This timestamp belongs to the generated publication artifact. A successful HTTP
    // fetch of this file, with the expected SHA, is what confirms a live deployment.
    await writeFile(path.join(staging, 'deployment.json'), `${JSON.stringify({ commitSha: revision, builtAt: new Date(now).toISOString(), syncedAt: data.syncedAt }, null, 2)}\n`, 'utf8');
    await writeFile(path.join(staging, '.nojekyll'), '', 'utf8');
    await writeFile(path.join(staging, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${new URL('sitemap.xml', canonical).href}\n`, 'utf8');
    await writeFile(path.join(staging, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${xml(canonical.href)}</loc><lastmod>${data.syncedAt.slice(0, 10)}</lastmod></url></urlset>\n`, 'utf8');
    await removeOwnedDirectory(backup, root);
    try { await rename(output, backup); movedPrevious = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await rename(staging, output);
    if (movedPrevious) await removeOwnedDirectory(backup, root);
  } catch (error) {
    await removeOwnedDirectory(staging, root);
    if (movedPrevious) {
      try { await rename(backup, output); } catch { /* Keep the backup for manual recovery if the filesystem refuses rollback. */ }
    }
    throw error;
  }
  return { output, projectCount: data.projects.length, releaseWarnings: data.projects.filter(project => project.releaseStatus === 'unknown').length, syncedAt: data.syncedAt };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await buildSite();
    console.log(`Built ${result.projectCount} public projects. Release lookups unavailable: ${result.releaseWarnings}. Synced at ${result.syncedAt}.`);
  } catch (error) {
    console.error(error instanceof SyncError ? error.message : 'Site build failed. Check configuration and local source files; existing deployment was not changed.');
    process.exitCode = 1;
  }
}
