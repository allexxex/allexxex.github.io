import { validateMusic } from '../worker/src/music.js';
const API_ORIGIN = 'https://api.github.com';
const PAGE_SIZE = 100;
const MAX_PAGES = 100;

export class SyncError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = 'SyncError';
    this.status = status;
  }
}

function safeText(value, fallback = '', maximum = 2000) {
  return typeof value === 'string' ? value.trim().slice(0, maximum) : fallback;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function httpsUrl(value, fallback = '') {
  if (!value) return fallback;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : fallback;
  } catch {
    return fallback;
  }
}

export function validateConfig(config) {
  if (!isRecord(config) || config.version !== 1 || !isRecord(config.profile) || !isRecord(config.sync) || !isRecord(config.projects)) {
    throw new SyncError('Invalid content/site.json structure.');
  }
  if (!safeText(config.profile.name) || !Array.isArray(config.profile.links)) {
    throw new SyncError('Profile name and links are required.');
  }
  if (config.appearance !== undefined && (!isRecord(config.appearance)
    || Object.keys(config.appearance).some(key => !['accent', 'recentRows', 'featuredRows'].includes(key)))) {
    throw new SyncError('Invalid appearance settings.');
  }
  for (const key of ['recentRows', 'featuredRows']) {
    if (!Object.hasOwn(config.appearance || {}, key)) continue;
    const value = config.appearance[key];
    if (value !== 'all' && !(Number.isInteger(value) && value >= 0 && value <= 6)) {
      throw new SyncError(`Invalid appearance setting: ${key} must be an integer from 0 to 6 or all.`);
    }
  }
  if (![30, 60, 360].includes(config.sync.minutes)) throw new SyncError('Unsupported sync interval.');
  for (const key of ['autoPublish', 'includeReleases', 'excludeForks', 'excludeArchived']) {
    if (typeof config.sync[key] !== 'boolean') throw new SyncError(`Invalid sync setting: ${key}.`);
  }
  if (!Array.isArray(config.sync.excludedNames) || config.sync.excludedNames.some(name => typeof name !== 'string')) {
    throw new SyncError('Invalid excluded repository list.');
  }
  for (const [id, project] of Object.entries(config.projects)) {
    if (!/^\d+$/.test(id) || !isRecord(project)) throw new SyncError('Project overrides must use numeric repository IDs.');
    for (const key of ['featured', 'hidden']) {
      if (key in project && typeof project[key] !== 'boolean') throw new SyncError(`Invalid project setting: ${key}.`);
    }
    if ('order' in project && !Number.isFinite(project.order)) throw new SyncError('Invalid project order.');
  }
  return config;
}

export function createGitHubClient({ token = '', fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new SyncError('A fetch implementation is required.');
  return async function get(path, { allow404 = false } = {}) {
    if (!path.startsWith('/') || path.startsWith('//')) throw new SyncError('Invalid GitHub API path.');
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'allexxex-personal-site-sync'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetchImpl(`${API_ORIGIN}${path}`, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(25000)
      });
    } catch {
      throw new SyncError('GitHub request failed; the existing published site must be retained.');
    }
    if (response.status === 404 && allow404) return null;
    if (!response.ok) throw new SyncError(`GitHub returned HTTP ${response.status}; synchronization was not completed.`, response.status);
    try {
      return await response.json();
    } catch {
      throw new SyncError('GitHub returned invalid JSON; synchronization was not completed.');
    }
  };
}

export async function listPublicRepositories(owner, get) {
  if (!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(owner)) throw new SyncError('Invalid repository owner.');
  const repositories = [];
  const seen = new Set();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const items = await get(`/users/${encodeURIComponent(owner)}/repos?type=owner&sort=full_name&direction=asc&per_page=${PAGE_SIZE}&page=${page}`);
    if (!Array.isArray(items)) throw new SyncError('GitHub repository response was not a list.');
    for (const repository of items) {
      if (!isRecord(repository) || !Number.isSafeInteger(repository.id) || repository.id <= 0 || !/^[a-z\d_.-]+$/i.test(repository.name || '')) {
        throw new SyncError('GitHub returned an invalid repository record.');
      }
      // Reject changing/overlapping pages instead of publishing a potentially incomplete list.
      if (seen.has(repository.id)) throw new SyncError('Repository pagination changed during synchronization; retry is required.');
      seen.add(repository.id);
      if (repository.private !== false || (repository.visibility && repository.visibility !== 'public')) continue;
      if (repository.owner?.login?.toLowerCase() !== owner.toLowerCase()) continue;
      repositories.push(repository);
    }
    if (items.length < PAGE_SIZE) return repositories;
  }
  throw new SyncError('Repository pagination limit reached; refusing to publish a partial list.');
}

export function selectRepositories(repositories, config, { owner, siteRepository = `${owner}.github.io` }) {
  const excludedNames = new Set(config.sync.excludedNames.map(name => name.toLowerCase()));
  excludedNames.add(siteRepository.toLowerCase());
  return repositories.filter(repository => {
    if (repository.private !== false || (repository.visibility && repository.visibility !== 'public')) return false;
    if (repository.owner?.login?.toLowerCase() !== owner.toLowerCase()) return false;
    if (excludedNames.has(repository.name.toLowerCase())) return false;
    if (config.sync.excludeForks && repository.fork) return false;
    if (config.sync.excludeArchived && repository.archived) return false;
    const hasOverride = Object.hasOwn(config.projects, String(repository.id));
    const override = hasOverride ? config.projects[String(repository.id)] : {};
    if (override.hidden === true) return false;
    if (!config.sync.autoPublish && (!hasOverride || override.hidden !== false)) return false;
    return true;
  });
}

export async function latestRelease(repository, owner, get) {
  try {
    const release = await get(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository.name)}/releases/latest`, { allow404: true });
    if (release === null || release.draft === true || release.prerelease === true) return { release: null, releaseStatus: 'none' };
    if (!isRecord(release) || !safeText(release.tag_name) || !Number.isFinite(Date.parse(release.published_at))) {
      return { release: null, releaseStatus: 'unknown' };
    }
    const url = httpsUrl(release.html_url);
    const expectedPrefix = `https://github.com/${owner}/${repository.name}/releases/`;
    if (!url.toLowerCase().startsWith(expectedPrefix.toLowerCase())) return { release: null, releaseStatus: 'unknown' };
    return {
      release: {
        name: safeText(release.name, '', 240) || safeText(release.tag_name, '', 240),
        url,
        publishedAt: new Date(release.published_at).toISOString()
      },
      releaseStatus: 'ok'
    };
  } catch {
    // Release lookup is supplementary. An unavailable release is not treated as a missing repository.
    return { release: null, releaseStatus: 'unknown' };
  }
}

export function projectFromRepository(repository, config, owner, releaseState = { release: null, releaseStatus: 'disabled' }) {
  const override = config.projects[String(repository.id)] || {};
  const timestamp = repository.pushed_at || repository.updated_at;
  return {
    id: repository.id,
    name: repository.name,
    title: safeText(override.title, '', 160) || repository.name,
    description: safeText(override.description, '', 2000) || safeText(repository.description, '', 2000) || '查看仓库中的源码和项目说明。',
    url: `https://github.com/${owner}/${encodeURIComponent(repository.name)}`,
    coverUrl: httpsUrl(override.coverUrl),
    category: safeText(override.category, '', 60),
    featured: override.featured === true,
    order: Number.isFinite(override.order) ? override.order : 1000,
    language: safeText(repository.language, '', 80),
    stars: Number.isSafeInteger(repository.stargazers_count) && repository.stargazers_count >= 0 ? repository.stargazers_count : 0,
    createdAt: Number.isFinite(Date.parse(repository.created_at)) ? new Date(repository.created_at).toISOString() : null,
    updatedAt: Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp).toISOString() : null,
    ...releaseState
  };
}

export async function createSiteData(config, {
  owner = 'allexxex',
  siteRepository = `${owner}.github.io`,
  adminUrl = '',
  token = '',
  fetchImpl = globalThis.fetch,
  now = new Date()
} = {}) {
  validateConfig(config);
  const get = createGitHubClient({ token, fetchImpl });
  const repositories = await listPublicRepositories(owner, get);
  const selected = selectRepositories(repositories, config, { owner, siteRepository });
  const projects = [];
  // Small sequential lookups avoid issuing a burst of API requests for new accounts.
  for (const repository of selected) {
    const release = config.sync.includeReleases ? await latestRelease(repository, owner, get) : undefined;
    projects.push(projectFromRepository(repository, config, owner, release));
  }
  projects.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || a.order - b.order || a.name.localeCompare(b.name));
  const accent = /^#[0-9a-f]{6}$/i.test(config.appearance?.accent || '') ? config.appearance.accent : '#91d6ab';
  return {
    schemaVersion: 1,
    profile: {
      name: safeText(config.profile.name, 'AllExxex', 80),
      tagline: safeText(config.profile.tagline, '', 180),
      bio: safeText(config.profile.bio, '', 2000),
      avatarUrl: httpsUrl(config.profile.avatarUrl),
      links: config.profile.links.filter(link => isRecord(link) && safeText(link.label) && httpsUrl(link.url)).map(link => ({ label: safeText(link.label, '', 60), url: httpsUrl(link.url) }))
    },
    appearance: {
      accent,
      ...Object.fromEntries(['recentRows', 'featuredRows']
        .filter(key => Object.hasOwn(config.appearance || {}, key))
        .map(key => [key, config.appearance[key]]))
    },
    ...(config.music?.enabled ? { music: validateMusic(config.music) } : {}),
    projects,
    syncedAt: new Date(now).toISOString(),
    adminUrl: httpsUrl(adminUrl),
    syncStatus: projects.some(project => project.releaseStatus === 'unknown') ? 'partial' : 'ok'
  };
}
