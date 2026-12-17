import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite } from '../scripts/build.mjs';
import { createGitHubClient, createSiteData, listPublicRepositories, selectRepositories, SyncError } from '../scripts/sync.mjs';

const repository = (id, extra = {}) => ({ id, name: `project-${id}`, owner: { login: 'allexxex' }, private: false, visibility: 'public', fork: false, archived: false, description: 'Repository description', language: 'JavaScript', stargazers_count: 1, pushed_at: '2026-12-01T00:00:00Z', ...extra });
const config = (extra = {}) => ({ version: 1, profile: { name: 'AllExxex', tagline: 'Small tools.', bio: 'Practical tools', avatarUrl: '', links: [{ label: 'GitHub', url: 'https://github.com/allexxex' }] }, appearance: { accent: '#91d6ab' }, sync: { minutes: 30, autoPublish: true, includeReleases: false, excludeForks: true, excludeArchived: true, excludedNames: [] }, projects: {}, ...extra });
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('row settings pass through without defaults or truncating the underlying project data', async () => {
  const build = appearance => createSiteData(config({ appearance }), { fetchImpl: async () => response([repository(1), repository(2)]) });
  assert.deepEqual((await build(config().appearance)).appearance, config().appearance);
  for (const field of ['recentRows', 'featuredRows']) {
    for (const value of [0, 1, 2, 3, 4, 5, 6, 'all']) {
      const appearance = { accent: '#91d6ab', [field]: value };
      const data = await build(appearance);
      assert.deepEqual(data.appearance, appearance);
      assert.equal(data.projects.length, 2);
    }
  }
  const appearance = { accent: '#91d6ab', recentRows: 0, featuredRows: 'all' };
  assert.deepEqual((await build(appearance)).appearance, appearance);
});

test('invalid row settings fail before fetching repository data', async () => {
  let requests = 0;
  const fetchImpl = async () => { requests++; return response([]); };
  for (const field of ['recentRows', 'featuredRows']) {
    for (const value of [-1, 7, 1.5, '0', '6', 'ALL', ' all ', '', null, undefined, true, [], {}, NaN, Infinity]) {
      await assert.rejects(createSiteData(config({ appearance: { accent: '#91d6ab', [field]: value } }), { fetchImpl }), /Invalid appearance setting/);
    }
  }
  for (const appearance of [null, [], 'all', { accent: '#91d6ab', recentRow: 2 }]) {
    await assert.rejects(createSiteData(config({ appearance }), { fetchImpl }), /Invalid appearance settings/);
  }
  assert.equal(requests, 0);
});

test('project updatedAt prefers the last push over repository metadata changes', async () => {
  const data = await createSiteData(config(), { fetchImpl: async () => response([
    repository(1, { pushed_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-15T00:00:00Z' }),
    repository(2, { pushed_at: null, updated_at: '2026-12-10T00:00:00Z' }),
  ]) });
  assert.equal(data.projects.find(project => project.id === 1).updatedAt, '2026-12-01T00:00:00.000Z');
  assert.equal(data.projects.find(project => project.id === 2).updatedAt, '2026-12-10T00:00:00.000Z');
});

test('only enabled playlists publish, with no pending local files or private editor fields', async () => {
  const music = { enabled: true, mode: 'list', showLyrics: true, volume: 30, first: 'demo',
    tracks: [{ id: 'demo', title: 'Demo', artist: 'Someone', duration: 10,
      audioUrl: 'https://example.org/media/demo.wav', coverUrl: '', lyrics: '[00:01.00]demo', offset: 0 }] };
  const build = (playlist) => createSiteData(config({ music: playlist }), { fetchImpl: async () => response([]) });
  assert.deepEqual((await build(music)).music, music);
  assert.equal('music' in await build({ ...music, enabled: false }), false);
  assert.equal('music' in await build(undefined), false);
  for (const lyrics of ['[00:01.00]First line\n[00:02.00]Second line', 'First line\nSecond line', '']) {
    const localMusic = { ...music, tracks: [{ ...music.tracks[0], lyrics }] };
    assert.deepEqual((await build(localMusic)).music, localMusic);
  }
  for (const audioUrl of ['', undefined, null, '   ']) {
    await assert.rejects(build({ ...music, tracks: [{ ...music.tracks[0], audioUrl }] }), /音频|HTTPS/);
  }
  await assert.rejects(build({ ...music, tracks: [{ ...music.tracks[0], audioUrl: 'pending:sample' }] }), /HTTPS/);
  await assert.rejects(build({ ...music, draft: 'private' }), /字段/);
});

test('repository scan follows all full pages and does not accept repeated records', async () => {
  const calls = [];
  const get = async route => { calls.push(route); return route.endsWith('page=1') ? Array.from({ length: 100 }, (_, i) => repository(i + 1)) : [repository(101)]; };
  const repos = await listPublicRepositories('allexxex', get);
  assert.equal(repos.length, 101);
  assert.equal(calls.length, 2);
  await assert.rejects(listPublicRepositories('allexxex', async () => Array.from({ length: 100 }, (_, i) => repository(i + 1))), /pagination changed/);
});

test('private and foreign repositories cannot enter generated site data', async () => {
  const repos = await listPublicRepositories('allexxex', async () => [repository(1), repository(2, { private: true }), repository(3, { visibility: 'private' }), repository(4, { owner: { login: 'someone-else' } })]);
  assert.deepEqual(repos.map(repo => repo.id), [1]);
});

test('visibility rules exclude forks, archives, own site and hidden projects', () => {
  const cfg = config();
  cfg.sync.excludedNames = ['Excluded'];
  cfg.projects['6'] = { hidden: true };
  const repos = [repository(1), repository(2, { fork: true }), repository(3, { archived: true }), repository(4, { name: 'allexxex.github.io' }), repository(5, { name: 'excluded' }), repository(6)];
  assert.deepEqual(selectRepositories(repos, cfg, { owner: 'allexxex' }).map(repo => repo.id), [1]);
});

test('manual approval mode publishes only explicit non-hidden repository IDs', () => {
  const cfg = config();
  cfg.sync.autoPublish = false;
  cfg.projects = { '1': { hidden: false }, '2': { title: 'No approval yet' }, '3': { hidden: true } };
  assert.deepEqual(selectRepositories([repository(1), repository(2), repository(3), repository(4)], cfg, { owner: 'allexxex' }).map(repo => repo.id), [1]);
});

test('deleted or newly private repositories disappear after a complete successful scan', async () => {
  const cfg = config({ projects: {
    '1': { hidden: false, title: 'Deleted repository title', featured: true },
    '2': { hidden: false, title: 'Private repository title', featured: true },
    '3': { hidden: true, title: 'Hidden repository title' }
  } });
  const data = await createSiteData(cfg, { fetchImpl: async () => response([repository(2, { private: true, visibility: 'private' }), repository(3), repository(4)]) });
  assert.deepEqual(data.projects.map(project => project.id), [4]);
  const exported = JSON.stringify(data);
  assert.equal(exported.includes('Deleted repository title'), false);
  assert.equal(exported.includes('Private repository title'), false);
  assert.equal(exported.includes('Hidden repository title'), false);
  assert.equal(cfg.projects['1'].title, 'Deleted repository title');
});

test('manual text and tie ordering survive repository renames and remote changes', async () => {
  const cfg = config({ projects: { '7': { title: 'Curated title', description: 'Curated copy', featured: true, order: 2, hidden: false, category: 'VR' }, '8': { featured: true, order: 1 } } });
  const originalConfig = structuredClone(cfg);
  const data = await createSiteData(cfg, { now: '2026-12-13T00:00:00Z', fetchImpl: async () => response([repository(7, { name: 'renamed', description: 'New upstream copy', stargazers_count: 9 }), repository(8)]) });
  assert.deepEqual(data.projects.map(project => project.id), [8, 7]);
  assert.equal(data.projects[1].title, 'Curated title');
  assert.equal(data.projects[1].description, 'Curated copy');
  assert.equal(data.projects[1].url, 'https://github.com/allexxex/renamed');
  assert.equal(data.projects[1].stars, 9);
  assert.deepEqual(cfg, originalConfig);
});

test('new repositories precede older featured or recently updated repositories', async () => {
  const cfg = config({ projects: { '1': { featured: true, order: 0 }, '2': { order: 1000 } } });
  const data = await createSiteData(cfg, { fetchImpl: async () => response([
    repository(1, { created_at: '2025-01-01T00:00:00Z', pushed_at: '2026-12-13T00:00:00Z' }),
    repository(2, { created_at: '2026-12-12T00:00:00Z', pushed_at: '2026-12-12T00:00:00Z' }),
    repository(3, { created_at: null })
  ]) });
  assert.deepEqual(data.projects.map(project => project.id), [2, 1, 3]);
  assert.equal(data.projects[0].createdAt, '2026-12-12T00:00:00.000Z');
});

test('missing and unavailable releases are distinct without erasing public projects', async () => {
  const cfg = config(); cfg.sync.includeReleases = true;
  const data = await createSiteData(cfg, { fetchImpl: async url => {
    if (url.includes('/users/')) return response([repository(1), repository(2), repository(3)]);
    if (url.includes('/project-1/')) return response({}, 404);
    if (url.includes('/project-2/')) return response({}, 503);
    return response({ tag_name: 'v1.2.0', name: 'Version 1.2.0', draft: false, prerelease: false, published_at: '2026-12-12T00:00:00Z', html_url: 'https://github.com/allexxex/project-3/releases/tag/v1.2.0' });
  } });
  assert.equal(data.projects.length, 3);
  assert.equal(data.projects.find(project => project.id === 1).releaseStatus, 'none');
  assert.equal(data.projects.find(project => project.id === 2).releaseStatus, 'unknown');
  assert.equal(data.projects.find(project => project.id === 3).release.name, 'Version 1.2.0');
  assert.equal(data.syncStatus, 'partial');
});

test('request failure never includes token or upstream response body in errors', async () => {
  const get = createGitHubClient({ token: 'sensitive-token', fetchImpl: async () => { throw new Error('sensitive-token'); } });
  await assert.rejects(get('/users/allexxex/repos'), error => error instanceof SyncError && !error.message.includes('sensitive-token'));
});

async function temporarySite(t) {
  const testRoot = path.resolve(fileURLToPath(new URL('../../../work/pipeline-tests/', import.meta.url)));
  await mkdir(testRoot, { recursive: true });
  const root = await mkdtemp(path.join(testRoot, 'site-'));
  t.after(async () => {
    const relative = path.relative(testRoot, root);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, 'web'), { recursive: true });
  await mkdir(path.join(root, 'content'), { recursive: true });
  await writeFile(path.join(root, 'web', 'index.html'), '<!doctype html><title>Site fixture</title>');
  await writeFile(path.join(root, 'content', 'site.json'), JSON.stringify(config()));
  return root;
}

const audioBytes = Buffer.from([255, 251, 0, 10, 13, 128, 254]);
const coverBytes = Buffer.from([137, 80, 78, 71, 0, 255]);
const audioKey = `${createHash('sha256').update(audioBytes).digest('hex')}.mp3`;
const coverKey = `${createHash('sha256').update(coverBytes).digest('hex')}.png`;
const unusedKey = `${'c'.repeat(64)}.wav`;
function localPlaylist(siteUrl = 'https://allexxex.github.io/') {
  return { enabled: true, mode: 'list', showLyrics: true, volume: 30, first: 'local', tracks: [
    { id: 'local', title: 'Local song', artist: 'Artist', audioUrl: `${siteUrl}media/${audioKey}`,
      coverUrl: `${siteUrl}media/${coverKey}`, lyrics: '[00:01.00]One line\nPlain second line', duration: 12, offset: 0 },
  ] };
}
async function writePlaylist(root, music) {
  await writeFile(path.join(root, 'content', 'site.json'), JSON.stringify(config({ music })));
}
const offlineBuild = (root, options = {}) => buildSite({ root, commitSha: 'a'.repeat(40), fetchImpl: async () => response([]), ...options });

test('the public playlist snapshot safely round-trips literal markup and skips large payloads', async t => {
  const root = await temporarySite(t);
  await writeFile(path.join(root, 'web', 'index.html'), '<body><!--site-snapshot--></body>');
  const music = localPlaylist('https://other.example/');
  music.tracks[0].lyrics = '[00:02] </script><img src=x> $&';
  await writePlaylist(root, music);
  await offlineBuild(root);
  const file = path.join(root, 'dist', 'index.html');
  const html = await readFile(file, 'utf8');
  assert.ok(!html.includes('<img'));
  assert.deepEqual(JSON.parse(html.match(/id="site-snapshot">([^<]+)<\/script>/)[1]),
    JSON.parse(await readFile(path.join(root, 'dist', 'data', 'site.json'), 'utf8')));
  music.tracks[0].lyrics = '音'.repeat(25000);
  await writePlaylist(root, music);
  await offlineBuild(root);
  assert.ok(!(await readFile(file, 'utf8')).includes('id="site-snapshot"'));
});

test('build copies only enabled referenced repository media as exact binary files', async t => {
  const root = await temporarySite(t);
  await mkdir(path.join(root, 'media'));
  await mkdir(path.join(root, 'web', 'media'));
  await writeFile(path.join(root, 'media', audioKey), audioBytes);
  await writeFile(path.join(root, 'media', coverKey), coverBytes);
  await writeFile(path.join(root, 'media', unusedKey), 'not referenced');
  await writeFile(path.join(root, 'media', 'private-notes.txt'), 'never publish');
  await writeFile(path.join(root, 'web', 'media', 'old-copy.txt'), 'never publish web/media');
  const music = localPlaylist();
  music.tracks.push({ ...music.tracks[0], id: 'repeat', coverUrl: '' });
  await writePlaylist(root, music);
  await offlineBuild(root);
  assert.deepEqual((await readdir(path.join(root, 'dist', 'media'))).sort(), [audioKey, coverKey].sort());
  assert.deepEqual(await readFile(path.join(root, 'dist', 'media', audioKey)), audioBytes);
  assert.deepEqual(await readFile(path.join(root, 'dist', 'media', coverKey)), coverBytes);
  const output = JSON.parse(await readFile(path.join(root, 'dist', 'data', 'site.json'), 'utf8'));
  assert.deepEqual(output.music, music);
});

async function setupAudioBuild(t) {
  const root = await temporarySite(t);
  const siteUrl = 'https://allexxex.github.io/portfolio/';
  const original = Buffer.alloc(512 * 1024, 42);
  const hash = createHash('sha256').update(original).digest('hex');
  const key = hash + '.mp3', lite = hash + '.128.mp3';
  await mkdir(path.join(root, 'media'));
  await writeFile(path.join(root, 'media', key), original);
  const music = localPlaylist(siteUrl);
  const track = { ...music.tracks[0], audioUrl: siteUrl + 'media/' + key, coverUrl: '' };
  music.tracks = [track, { ...track, id: 'repeat' }, { ...track, id: 'other', audioUrl: 'https://external.example/music.mp3' }];
  await writePlaylist(root, music);
  const build = async runEncoder => {
    await offlineBuild(root, { siteUrl, runEncoder });
    return JSON.parse(await readFile(path.join(root, 'dist/data/site.json'), 'utf8')).music;
  };
  return { root, siteUrl, original, key, lite, music, build, output: path.join(root, 'dist/media') };
}

test('lighter audio uses one offline conversion per verified source and preserves original tracks', async t => {
  const { root, siteUrl, original, key, lite, music, build, output } = await setupAudioBuild(t);
  const calls = [];
  const published = await build(async (binary, args, options) => {
    calls.push({ binary, args, options });
    await writeFile(args.at(-1), 'smaller file');
  });
  assert.equal(calls.length, 1);
  const [{ args, options }] = calls;
  const option = name => args[args.indexOf(name) + 1];
  assert.equal(option('-protocol_whitelist'), 'file');
  assert.equal(option('-f'), 'mp3');
  assert.equal(path.basename(option('-i')), key);
  assert.equal(option('-b:a'), '128k');
  assert.equal(option('-ar'), '44100');
  assert.equal(option('-ac'), '2');
  assert.equal(option('-map_metadata'), '-1');
  assert.equal(option('-write_xing'), '1');
  assert.ok(options.timeout > 0 && options.timeout <= 60_000);
  assert.equal(options.env.GITHUB_TOKEN, undefined);
  const expected = structuredClone(music);
  expected.tracks[0].streamUrl = expected.tracks[1].streamUrl = siteUrl + 'media/' + lite;
  assert.deepEqual(published, expected);
  assert.deepEqual(await readFile(path.join(output, key)), original);
  assert.equal(await readFile(path.join(output, lite), 'utf8'), 'smaller file');
  assert.deepEqual(await readdir(path.join(root, 'media')), [key]);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, 'content/site.json'), 'utf8')).music, music);
});

test('failed, empty or larger stream outputs are discarded without interrupting publication', async t => {
  const { key, music, build, output, original } = await setupAudioBuild(t);
  for (const result of ['failed', 'empty', 'larger']) {
    const published = await build(async (_, args) => {
      await writeFile(args.at(-1), result === 'larger' ? Buffer.alloc(original.length + 1) : result === 'failed' ? 'partial' : '');
      if (result === 'failed') throw new Error('encoder timed out');
    });
    assert.deepEqual(published, music);
    assert.deepEqual(await readdir(output), [key]);
  }
});

test('disabled playlists and external media links do not copy repository media or require local files', async t => {
  const root = await temporarySite(t);
  await writePlaylist(root, { ...localPlaylist(), enabled: false });
  await offlineBuild(root);
  await assert.rejects(readdir(path.join(root, 'dist', 'media')), { code: 'ENOENT' });
  const music = localPlaylist('https://old-media.example/');
  await writePlaylist(root, music);
  await offlineBuild(root);
  await assert.rejects(readdir(path.join(root, 'dist', 'media')), { code: 'ENOENT' });
  const output = JSON.parse(await readFile(path.join(root, 'dist', 'data', 'site.json'), 'utf8'));
  assert.equal(output.music.tracks[0].audioUrl, music.tracks[0].audioUrl);
});

test('referenced local media missing from the repository fails without replacing prior output', async t => {
  const root = await temporarySite(t);
  await mkdir(path.join(root, 'dist'));
  await writeFile(path.join(root, 'dist', 'index.html'), 'previous site');
  await writePlaylist(root, localPlaylist());
  await assert.rejects(offlineBuild(root), /media directory is missing/);
  await mkdir(path.join(root, 'media'));
  await writeFile(path.join(root, 'media', audioKey), audioBytes);
  await assert.rejects(offlineBuild(root), new RegExp(`missing.*${coverKey}`));
  assert.equal(await readFile(path.join(root, 'dist', 'index.html'), 'utf8'), 'previous site');
});

test('local media URL names cannot escape the allowlist through traversal or encoded paths', async t => {
  const root = await temporarySite(t);
  for (const suffix of [
    '../private.txt', `%2e%2e/private.txt`, `%2f${audioKey}`, `nested/${audioKey}`, `${'A'.repeat(64)}.mp3`,
    `${'a'.repeat(63)}.mp3`, `${'a'.repeat(64)}.html`, `${audioKey}?copy=1`, `${audioKey}#part`, `..\\private.txt`,
  ]) {
    const music = localPlaylist();
    music.tracks[0].audioUrl = `https://allexxex.github.io/media/${suffix}`;
    await writePlaylist(root, music);
    await assert.rejects(offlineBuild(root), /Invalid local music media URL/, suffix);
  }
});

test('local media URL resolution respects the configured Pages subdirectory', async t => {
  const root = await temporarySite(t);
  const siteUrl = 'https://allexxex.github.io/portfolio/';
  await mkdir(path.join(root, 'media'));
  await writeFile(path.join(root, 'media', audioKey), audioBytes);
  await writeFile(path.join(root, 'media', coverKey), coverBytes);
  await writePlaylist(root, localPlaylist(siteUrl));
  await offlineBuild(root, { siteUrl });
  assert.deepEqual((await readdir(path.join(root, 'dist', 'media'))).sort(), [audioKey, coverKey].sort());
});

test('a media hash mismatch fails publication and retains the previous site', async t => {
  const root = await temporarySite(t);
  await mkdir(path.join(root, 'media'));
  await mkdir(path.join(root, 'dist'));
  await writeFile(path.join(root, 'dist', 'index.html'), 'previous site');
  await writeFile(path.join(root, 'media', audioKey), 'different audio contents');
  await writeFile(path.join(root, 'media', coverKey), coverBytes);
  await writePlaylist(root, localPlaylist());
  await assert.rejects(offlineBuild(root), /SHA-256 does not match its filename/);
  assert.equal(await readFile(path.join(root, 'dist', 'index.html'), 'utf8'), 'previous site');
  assert.equal((await readdir(root)).some(name => name.startsWith('.build-stage-')), false);
});

test('a symlinked media directory cannot expose files elsewhere in the checkout', async t => {
  const root = await temporarySite(t);
  const target = path.join(root, 'unpublished');
  await mkdir(target);
  await writeFile(path.join(target, audioKey), 'private audio');
  await symlink(target, path.join(root, 'media'), process.platform === 'win32' ? 'junction' : 'dir');
  await writePlaylist(root, localPlaylist());
  await assert.rejects(offlineBuild(root), /regular directory, not a symbolic link/);
});

test('a symlinked media file cannot expose an unrelated file', async t => {
  const root = await temporarySite(t);
  await mkdir(path.join(root, 'media'));
  const target = path.join(root, 'unpublished.txt');
  await writeFile(target, 'private contents');
  try { await symlink(target, path.join(root, 'media', audioKey), 'file'); }
  catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) { t.skip('Creating file symlinks requires Windows developer mode; the directory junction test still runs.'); return; }
    throw error;
  }
  await writePlaylist(root, localPlaylist());
  await assert.rejects(offlineBuild(root), /regular file, not a symbolic link/);
});

test('incomplete pagination fails build and preserves prior output', async t => {
  const root = await temporarySite(t);
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist', 'index.html'), 'previous published content');
  await assert.rejects(buildSite({ root, fetchImpl: async url => url.endsWith('page=1') ? response(Array.from({ length: 100 }, (_, i) => repository(i + 1))) : response({}, 503) }), /HTTP 503/);
  assert.equal(await readFile(path.join(root, 'dist', 'index.html'), 'utf8'), 'previous published content');
});

test('successful build emits only public display data, sitemap and no secret', async t => {
  const root = await temporarySite(t);
  const result = await buildSite({ root, token: 'secret-fixture-token', adminUrl: 'https://admin.example.workers.dev', now: '2026-12-13T00:00:00Z', commitSha: 'a'.repeat(40), fetchImpl: async () => response([repository(1)]) });
  assert.equal(result.projectCount, 1);
  const raw = await readFile(path.join(root, 'dist', 'data', 'site.json'), 'utf8');
  assert.equal(raw.includes('secret-fixture-token'), false);
  const data = JSON.parse(raw);
  assert.equal(data.adminUrl, 'https://admin.example.workers.dev/');
  assert.equal(data.syncedAt, '2026-12-13T00:00:00.000Z');
  assert.equal(data.profile.links.length, 1);
  assert.match(await readFile(path.join(root, 'dist', 'sitemap.xml'), 'utf8'), /https:\/\/allexxex.github.io\//);
  assert.equal(await readFile(path.join(root, 'dist', '.nojekyll'), 'utf8'), '');
  const deployment = JSON.parse(await readFile(path.join(root, 'dist', 'deployment.json'), 'utf8'));
  assert.deepEqual(deployment, { commitSha: 'a'.repeat(40), builtAt: '2026-12-13T00:00:00.000Z', syncedAt: data.syncedAt });
  assert.match(await readFile(path.join(root, 'dist', 'index.html'), 'utf8'), /Site fixture/);
});
