(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let projects = [], activeCategory = '', query = '';
  const compact = matchMedia('(max-width: 760px)');
  const tablet = matchMedia('(max-width: 1000px)');
  const highlights = [
    { id: 'recent', rows: 1, items: [], card: renderRecent },
    { id: 'featured', rows: 'all', items: [], card: (project) => renderCard(project, true) }
  ];
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const safeUrl = (value) => { try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; } catch { return null; } };
  function readableAccent(value) {
    let rgb = [1, 3, 5].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
    const luminance = (channels) => channels.map((channel) => { const s = channel / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
    while (luminance(rgb) < 0.35) rgb = rgb.map((channel) => Math.min(255, Math.ceil(channel + (255 - channel) * 0.12)));
    return '#' + rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('');
  }
  const formatDate = (value, detailed = false) => { const date = new Date(value); if (!value || !Number.isFinite(date.getTime())) return '—'; return new Intl.DateTimeFormat('zh-CN', detailed ? { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false } : { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date) + (detailed ? ' 北京时间' : ''); };
  const externalLink = (url, text, className = '') => { const node = el('a', className, text); node.href = safeUrl(url); node.target = '_blank'; node.rel = 'noopener noreferrer'; return node; };
  function renderCard(project, featured = false) {
    const card = el('article', 'project-card' + (featured ? ' featured' : ''));
    if (safeUrl(project.coverUrl)) { const img = el('img', 'project-cover'); img.src = safeUrl(project.coverUrl); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.addEventListener('error', () => img.remove(), { once: true }); card.append(img); }
    const top = el('div', 'card-topline'); top.append(el('span', 'project-icon', featured ? '~/' : '</>'), el('span', 'card-kind', project.category || 'PROJECT')); card.append(top);
    const heading = el('h3', 'project-title');
    if (safeUrl(project.url)) { const link = externalLink(project.url, project.title || project.name || '未命名项目'); heading.append(link); } else heading.textContent = project.title || project.name || '未命名项目';
    card.append(heading, el('p', 'project-description', project.description || '项目详情见仓库。'));
    const tags = el('div', 'project-tags');
    if (project.category) tags.append(el('span', 'tag', project.category));
    if (project.release && safeUrl(project.release.url)) tags.append(externalLink(project.release.url, '↳ ' + (project.release.name || 'Release'), 'tag tag-release'));
    if (project.releaseStatus === 'unknown') { const tag = el('span', 'tag', 'Release 暂未获取'); tag.title = '上次同步未能获取版本信息，以仓库为准。'; tags.append(tag); }
    card.append(tags);
    if (project.attribution) {
      const source = el('p', 'project-attribution');
      if (typeof project.attribution === 'string') source.textContent = project.attribution;
      else { source.append(document.createTextNode('来源：')); if (safeUrl(project.attribution.url)) source.append(externalLink(project.attribution.url, project.attribution.label || '上游项目')); else source.append(document.createTextNode(project.attribution.label || '详见仓库说明')); }
      card.append(source);
    }
    const footer = el('div', 'card-footer');
    footer.append(el('span', project.language ? 'language' : '', project.language || 'Repository'));
    if (Number.isFinite(project.stars)) footer.append(el('span', 'card-stat', '☆ ' + new Intl.NumberFormat('zh-CN', { notation: 'compact' }).format(project.stars)));
    const time = el('time', '', '创建 ' + formatDate(project.createdAt)); if (project.createdAt) { const date = new Date(project.createdAt); if (Number.isFinite(date.getTime())) time.dateTime = date.toISOString(); } time.title = '仓库创建时间（北京时间）'; footer.append(time); card.append(footer);
    return card;
  }
  function renderRecent(project) {
    const card = el('article', 'recent-card');
    const header = el('div', 'recent-meta');
    const time = el('time', '', formatDate(project.updatedAt));
    time.dateTime = new Date(project.updatedAt).toISOString();
    time.title = '最近更新于 ' + formatDate(project.updatedAt, true);
    header.append(time, el('span', 'recent-language', project.language || 'Repository'));
    const title = el('h3', 'project-title');
    const name = project.title || project.name || '未命名项目';
    if (safeUrl(project.url)) {
      const link = externalLink(project.url, name);
      const arrow = el('span', 'external-arrow', '↗');
      arrow.setAttribute('aria-hidden', 'true');
      link.append(arrow);
      title.append(link);
    } else title.textContent = name;
    card.append(header, title, el('p', 'recent-description', project.description || '项目详情见仓库。'));
    return card;
  }
  function updateHighlightVisibility() {
    let first = 'projects';
    for (const group of highlights) {
      const section = $(group.id + '-section');
      section.hidden = Boolean(query || activeCategory) || !$(group.id + '-grid').childElementCount;
      if (!section.hidden && first === 'projects') first = section.id;
    }
    $('browse-projects').hash = first;
  }
  function renderHighlights() {
    const columns = compact.matches ? 1 : tablet.matches ? 2 : 3;
    for (const { id, items, rows, card } of highlights) {
      const visible = rows === 'all' ? items : items.slice(0, rows * columns);
      const grid = $(id + '-grid');
      grid.classList.toggle('single', visible.length === 1);
      grid.style.gridTemplateColumns = 'repeat(' + Math.min(columns, visible.length || 1) + ', minmax(0, 1fr))';
      grid.replaceChildren(...visible.map(card));
    }
    updateHighlightVisibility();
  }
  function renderProjects() {
    const filtered = projects.filter((p) => (!activeCategory || p.category === activeCategory) && (!query || [p.title, p.name, p.description, p.language, p.category].filter(Boolean).join(' ').toLocaleLowerCase().includes(query)));
    $('project-grid').replaceChildren(...filtered.map((p) => renderCard(p)));
    $('empty-state').hidden = filtered.length > 0;
    $('empty-text').textContent = projects.length ? '调整搜索或分类，再试一次。' : '公开项目会在下一次同步完成后出现在这里。';
    $('clear-filters').hidden = !projects.length;
    $('search-result').textContent = filtered.length + ' 个项目';
    updateHighlightVisibility();
    document.querySelectorAll('.filter').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.category === activeCategory)));
  }
  function renderData(data) {
    if (!data || !data.profile || !Array.isArray(data.projects)) throw new Error('主页数据格式不完整，请在管理后台重新同步。');
    const profile = data.profile;
    const name = String(profile.name || 'Allexxex');
    projects = data.projects.filter((p) => p && typeof p === 'object');
    if (/^#[0-9a-f]{6}$/i.test(data.appearance?.accent || '')) { const accent = readableAccent(data.appearance.accent); document.documentElement.style.setProperty('--accent', accent); document.documentElement.style.setProperty('--accent-soft', accent + '16'); }
    document.title = name + ' · Workspace'; $('brand-name').textContent = name; $('hero-name').textContent = name;
    $('tagline').textContent = profile.tagline || ''; $('tagline').hidden = !profile.tagline;
    $('bio').textContent = profile.bio || ''; $('bio').hidden = !profile.bio;
    const avatar = $('avatar');
    avatar.hidden = true;
    if (safeUrl(profile.avatarUrl)) {
      avatar.onload = () => { avatar.hidden = false; };
      avatar.src = safeUrl(profile.avatarUrl);
    }
    const links = (Array.isArray(profile.links) ? profile.links : []).filter((link) => link && safeUrl(link.url));
    $('profile-links').replaceChildren(...links.map((link) => externalLink(link.url, link.label || new URL(link.url).hostname)));
    const github = links.find((link) => { try { return new URL(link.url).hostname === 'github.com'; } catch { return false; } });
    $('source-name').textContent = github ? new URL(github.url).pathname.split('/').filter(Boolean)[0] || 'allexxex' : 'allexxex';
    $('project-count').textContent = String(projects.length).padStart(2, '0');
    const featured = projects.filter((p) => p.featured); $('featured-count').textContent = String(featured.length).padStart(2, '0');
    $('terminal-updated').textContent = formatDate(data.syncedAt, true);
    $('terminal-focus').textContent = [...new Set(projects.map((p) => p.category).filter(Boolean))].slice(0, 3).join(' / ') || [...new Set(projects.map((p) => p.language).filter(Boolean))].slice(0, 3).join(' / ') || 'code & projects';
    $('directory-count').textContent = projects.length;
    $('footer-updated').textContent = data.syncedAt ? '同步于 ' + formatDate(data.syncedAt, true) : '';
    if (safeUrl(data.adminUrl)) { $('admin-link').href = safeUrl(data.adminUrl); $('admin-link').hidden = false; }
    const [recentGroup, featuredGroup] = highlights;
    recentGroup.items = projects.filter((p) => p.updatedAt && Number.isFinite(Date.parse(p.updatedAt)))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || String(a.name).localeCompare(String(b.name)));
    recentGroup.rows = data.appearance?.recentRows ?? 1;
    featuredGroup.items = featured;
    featuredGroup.rows = data.appearance?.featuredRows ?? 'all';
    renderHighlights();
    const categories = ['', ...new Set(projects.map((p) => p.category).filter(Boolean))];
    $('category-filters').replaceChildren(...categories.map((category) => { const button = el('button', 'filter', category || '全部'); button.type = 'button'; button.dataset.category = category; button.setAttribute('aria-pressed', String(!category)); button.addEventListener('click', () => { activeCategory = category; renderProjects(); }); return button; }));
    renderProjects(); $('content').hidden = false; $('load-state').hidden = true;
    globalThis.TerminalMusic?.mount($('hero-terminal'), data.music);
    if (['#recent-section', '#featured-section', '#projects'].includes(location.hash)) {
      const section = $(location.hash.slice(1));
      if (!section.hidden) section.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }
  async function load() {
    // Published small sites can mount the player without a second round trip.
    const snapshot = $('site-snapshot');
    if (snapshot) {
      snapshot.remove();
      try { renderData(JSON.parse(snapshot.textContent)); return; }
      catch { /* The standalone data file is also used by live previews. */ }
    }
    const state = $('load-state'); state.hidden = false; state.classList.remove('error'); state.replaceChildren(el('span', 'loading-dot'), el('span', '', '正在读取项目与主页信息…'));
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 15000);
    try { const response = await fetch('./data/site.json', { cache: 'no-cache', signal: controller.signal }); if (!response.ok) throw new Error('主页数据暂不可用（HTTP ' + response.status + '）。请稍后重试，或检查同步任务。'); const data = await response.json(); renderData(data); }
    catch (error) { state.classList.add('error'); const retry = el('button', 'button button-quiet', '重新加载'); retry.type = 'button'; retry.addEventListener('click', load); const text = error.name === 'AbortError' ? '读取主页数据超时，请检查网络后重试。' : error instanceof SyntaxError ? '主页数据无法解析，请检查同步任务。' : error.message; state.replaceChildren(el('span', '', text), retry); }
    finally { clearTimeout(timer); }
  }
  $('search').addEventListener('input', (event) => { query = event.target.value.trim().toLocaleLowerCase(); renderProjects(); });
  $('clear-filters').addEventListener('click', () => { activeCategory = ''; query = ''; $('search').value = ''; renderProjects(); });
  document.addEventListener('keydown', (event) => { const editing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable; if (!editing && (event.key === '/' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'))) { event.preventDefault(); if (!$('content').hidden) $('search').focus(); } });
  for (const breakpoint of [compact, tablet]) breakpoint.addEventListener('change', renderHighlights);
  load();
})();
