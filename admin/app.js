(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const DRAFT_KEY = 'allexxex-workspace-draft-v1';
  const state = { config: null, sha: '', csrfToken: '', user: null, repositories: [], dirty: false, busy: false, loading: false, statusLoading: false, pollTimer: null, actionAt: 0 };
  const projectNodes = new Map();
  const music = window.createMusicEditor({ api, changed });
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const text = (value) => typeof value === 'string' ? value : '';
  const el = (tag, className, content) => { const node = document.createElement(tag); if (className) node.className = className; if (content !== undefined) node.textContent = content; return node; };
  const safeUrl = (value) => { try { if (typeof value !== 'string' || value !== value.trim() || value.length > 2048) return null; const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; } catch { return null; } };
  const formatDate = (value) => { const date = new Date(value); if (!value || !Number.isFinite(date.getTime())) return '暂无记录'; return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date) + ' 北京时间'; };

  function notify(message, kind = '') { $('feedback').hidden = !message; $('feedback').className = 'notice' + (kind ? ' ' + kind : ''); $('feedback').textContent = message; }
  function showLogin(message = '') { clearTimeout(state.pollTimer); $('boot').hidden = true; $('workspace').hidden = true; $('login').hidden = false; $('login-message').textContent = message; }
  function updateButtons() {
    $('save').disabled = state.busy || !state.dirty;
    $('sync-now').disabled = state.busy || state.dirty;
    $('sync-now').title = state.dirty ? '请先保存当前草稿再同步。' : '';
    $('editor-fields').disabled = state.busy;
    $('logout').disabled = state.busy;
    $('discard-draft').disabled = state.busy;
    $('save-indicator').classList.toggle('dirty', state.dirty);
    $('save-label').textContent = state.busy ? '正在提交，请稍候…' : state.dirty ? '有未保存的更改' : '配置已载入';
    $('save-hint').textContent = state.dirty ? '草稿保留在当前浏览器，保存后才会应用。' : '线上内容以发布任务完成后的结果为准。';
    if (state.config) $('sync-frequency').textContent = state.config.sync.minutes === 30 ? '30 分钟' : state.config.sync.minutes === 60 ? '1 小时' : '6 小时';
    if (state.preview) {
      $('sync-now').hidden = true;
      $('logout').hidden = true;
      $('save').textContent = '保存到本机预览';
      $('save-hint').textContent = '只更新本机预览，不会发布或上传到云端。';
    }
  }
  function persistDraft() {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ config: state.config, sha: state.sha, userLogin: state.user?.login, updatedAt: new Date().toISOString() })); }
    catch { notify('浏览器未能保存本地草稿。请尽快保存配置，或下载草稿备份。', 'warning'); $('draft-notice').hidden = false; $('draft-message').textContent = '当前浏览器无法持久保留草稿。'; }
  }
  function changed() { state.dirty = true; persistDraft(); updateButtons(); }
  function clearDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch {} $('draft-notice').hidden = true; }
  function readDraft() { try { const value = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); return value?.config?.profile && value?.config?.sync && value?.config?.projects && value.userLogin === state.user?.login ? value : null; } catch { return null; } }
  async function api(path, options = {}) {
    const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), options.body instanceof Blob ? 180000 : 40000);
    try {
      const headers = { Accept: 'application/json', ...options.headers };
      if (options.method && options.method !== 'GET') { headers['Content-Type'] ||= 'application/json'; headers['X-CSRF-Token'] = state.csrfToken; }
      const response = await fetch(path, { ...options, headers, credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
      const raw = await response.text(); let result;
      try { result = raw ? JSON.parse(raw) : {}; } catch { const error = new Error('接口未返回有效数据。请检查后台服务是否已正确部署。'); error.status = response.status; throw error; }
      if (!response.ok) { const error = new Error(result?.error?.message || (typeof result.error === 'string' && result.error) || '请求失败（HTTP ' + response.status + '）。'); error.status = response.status; error.code = result?.error?.code; throw error; }
      return result;
    } catch (error) { if (error.name === 'AbortError') throw new Error('请求超时，结果暂未确认。请刷新状态；当前草稿仍保留。'); if (error instanceof TypeError) throw new Error('无法连接后台服务，请检查网络后重试。'); throw error; }
    finally { clearTimeout(timeout); }
  }
  function handleError(error) { if (error.status === 401) { if (state.dirty) persistDraft(); showLogin('登录已过期，请重新登录。未保存的草稿保留在当前浏览器。'); } else notify(error.message || '操作未能完成，请重试。', 'error'); }
  function setExternalLink(node, url) { const safe = safeUrl(url); node.hidden = !safe; if (safe) node.href = safe; else node.removeAttribute('href'); }

  async function loadState(discard = false) {
    if (state.loading) return;
    state.loading = true; $('boot-retry').hidden = true;
    if (!state.config) { $('boot').hidden = false; $('boot-message').textContent = '正在检查登录状态与配置…'; }
    try {
      const result = await api('/api/state');
      state.preview = result.localPreview === true && location.hostname === '127.0.0.1';
      state.musicStorage = Boolean(result.musicStorage);
      state.musicStorageProvider = text(result.musicStorageProvider);
      state.publicSiteUrl = safeUrl(result.publicSiteUrl) || '';
      if (state.preview) {
        document.querySelector('.private-pill').textContent = '● 本机预览';
        document.querySelector('.admin-footer').textContent = '本机预览 · 不连接 GitHub 写入和云端存储';
        $('public-site').textContent = '打开本机主页 ↗';
      }
      if (!result.config?.profile || !result.config?.sync || !result.config?.projects || !result.sha || !result.csrfToken || !Array.isArray(result.repositories)) throw new Error('后台返回的配置不完整，请检查服务与配置文件。');
      state.user = result.user; state.repositories = result.repositories; state.csrfToken = result.csrfToken; state.sha = result.sha; state.config = clone(result.config); state.config.appearance ||= { accent: '#72dfbf' }; state.config.profile.links ||= []; state.dirty = false;
      if (discard) clearDraft();
      const draft = !discard && readDraft();
      if (draft) { state.config = clone(draft.config); state.sha = draft.sha || result.sha; state.dirty = true; $('draft-message').textContent = '已恢复 ' + formatDate(draft.updatedAt) + ' 的本地未保存草稿。'; $('draft-notice').hidden = false; }
      $('account-name').textContent = text(result.user?.login) || '已登录';
      if (safeUrl(result.user?.avatarUrl)) { $('account-avatar').src = safeUrl(result.user.avatarUrl); $('account-avatar').hidden = false; $('account-avatar').addEventListener('error', () => { $('account-avatar').hidden = true; }, { once: true }); }
      $('repo-count').textContent = state.repositories.length; $('project-count').textContent = state.repositories.length;
      renderForm(); $('boot').hidden = true; $('login').hidden = true; $('workspace').hidden = false;
      const section = $(location.hash.slice(1));
      if (section?.classList.contains('panel')) requestAnimationFrame(() => section.scrollIntoView({block:'start',behavior:'instant'}));
      if (discard) notify('已重新载入远端配置。');
      updateButtons(); refreshStatus();
    } catch (error) { if (error.status === 401) showLogin(); else if (state.config) handleError(error); else { $('boot-message').textContent = error.message; $('boot-retry').hidden = false; } }
    finally { state.loading = false; }
  }

  function renderForm() {
    const config = state.config;
    $('profile-name').value = text(config.profile.name); $('profile-tagline').value = text(config.profile.tagline); $('profile-bio').value = text(config.profile.bio); $('profile-avatar').value = text(config.profile.avatarUrl);
    $('accent-text').value = text(config.appearance?.accent) || '#72dfbf'; updateAccent($('accent-text').value);
    for (const [id, field, fallback] of [['recent-rows', 'recentRows', 1], ['featured-rows', 'featuredRows', 'all']]) {
      const select = $(id);
      const options = [0, 1, 2, 3, 4, 5, 6, 'all'];
      select.replaceChildren(...options.map(value => new Option(
        value === 'all' ? '显示全部' : value === 0 ? '隐藏此栏' : value + ' 行', String(value)
      )));
      select.value = String(config.appearance[field] ?? fallback);
      select.onchange = () => {
        config.appearance[field] = select.value === 'all' ? 'all' : Number(select.value);
        changed();
      };
    }
    $('sync-minutes').value = String(config.sync.minutes || 60); $('auto-publish').checked = Boolean(config.sync.autoPublish); $('include-releases').checked = Boolean(config.sync.includeReleases); $('exclude-forks').checked = Boolean(config.sync.excludeForks); $('exclude-archived').checked = Boolean(config.sync.excludeArchived);
    $('excluded-names').value = Array.isArray(config.sync.excludedNames) ? config.sync.excludedNames.join('\n') : '';
    renderLinks(); renderRepositories();
    music.mount(config, state.musicStorage, state.preview, { provider: state.musicStorageProvider, publicSiteUrl: state.publicSiteUrl });
  }
  function updateAccent(value) { if (!/^#[0-9a-f]{6}$/i.test(value)) return; $('accent-picker').value = value; $('accent-preview').style.color = value; $('accent-preview').style.borderColor = value + '45'; $('accent-preview').style.background = value + '18'; }
  function renderLinks() {
    $('links-editor').replaceChildren(...state.config.profile.links.map((link, index) => {
      const row = el('div', 'link-row');
      const label = el('input'); label.type = 'text'; label.value = text(link.label); label.maxLength = 40; label.setAttribute('aria-label', '链接 ' + (index + 1) + ' 的名称'); label.placeholder = '链接名称'; label.addEventListener('input', () => { link.label = label.value; changed(); });
      const url = el('input'); url.type = 'url'; url.value = text(link.url); url.maxLength = 2048; url.setAttribute('aria-label', '链接 ' + (index + 1) + ' 的网址'); url.placeholder = 'https://'; url.addEventListener('input', () => { link.url = url.value; changed(); });
      const remove = el('button', 'icon-button', '×'); remove.type = 'button'; remove.setAttribute('aria-label', '删除链接 ' + (index + 1)); remove.addEventListener('click', () => { state.config.profile.links.splice(index, 1); changed(); renderLinks(); }); row.append(label, url, remove); return row;
    }));
    $('add-link').disabled = state.config.profile.links.length >= 12;
    $('add-link').title = state.config.profile.links.length >= 12 ? '最多允许 12 个个人链接。' : '';
  }
  function projectOverride(id) { return state.config.projects[id] || {}; }
  function editProject(id, key, value) { state.config.projects[id] ||= {}; if (value === undefined) delete state.config.projects[id][key]; else state.config.projects[id][key] = value; if (!Object.keys(state.config.projects[id]).length) delete state.config.projects[id]; updateRepoSummary(id); changed(); }
  function projectField(id, property, labelText, options = {}) {
    const label = el('label', 'field', labelText); const input = el(options.multiline ? 'textarea' : 'input'); if (!options.multiline) input.type = options.type || 'text'; else input.rows = 2;
    input.value = property === 'order' && projectOverride(id)[property] === undefined ? '' : String(projectOverride(id)[property] ?? '');
    if (options.placeholder) input.placeholder = options.placeholder; if (options.maxLength) input.maxLength = options.maxLength; if (options.type === 'number') { input.min = '0'; input.max = '100000'; input.step = '1'; }
    input.addEventListener('input', () => editProject(id, property, options.type === 'number' ? (input.value === '' ? undefined : Number(input.value)) : input.value)); label.append(input); return label;
  }
  function renderRepositories() {
    projectNodes.clear();
    const nodes = state.repositories.map((repo) => {
      const id = String(repo.id); const details = el('details', 'repo-editor'); details.dataset.repoId = id;
      const summary = el('summary'); const title = el('div', 'repo-title'); title.append(el('strong', '', repo.name), el('small', '', [repo.language, '更新于 ' + formatDate(repo.updated_at)].filter(Boolean).join(' · ')));
      const badges = el('div', 'repo-badges'); summary.append(el('span', 'repo-symbol', '</>'), title, badges); details.append(summary);
      const fields = el('div', 'repo-fields'); const meta = el('div', 'repo-meta'); meta.append(el('span', '', repo.full_name || repo.name)); if (safeUrl(repo.html_url)) { const link = el('a', 'text-link', '查看仓库 ↗'); link.href = safeUrl(repo.html_url); link.target = '_blank'; link.rel = 'noopener noreferrer'; meta.append(link); } fields.append(meta);
      if (repo.description) fields.append(el('p', 'repo-original', repo.description));
      const titleRow = el('div', 'form-grid'); titleRow.append(projectField(id, 'title', '展示标题', { placeholder: repo.name, maxLength: 120 }), projectField(id, 'category', '分类', { placeholder: '留空不分类', maxLength: 60 })); fields.append(titleRow);
      fields.append(projectField(id, 'description', '展示介绍', { multiline: true, placeholder: '留空使用 GitHub 仓库介绍', maxLength: 1000 }), projectField(id, 'coverUrl', '封面图片地址', { type: 'url', placeholder: '可选，公开可访问的 HTTPS 图片', maxLength: 2048 }));
      const settings = el('div', 'three-columns'); const visibleLabel = el('label', 'field', '展示方式'); const visible = el('select'); for (const [value, name] of [['auto', '跟随自动规则'], ['show', '显示'], ['hide', '隐藏']]) { const option = el('option', '', name); option.value = value; visible.append(option); } visible.value = projectOverride(id).hidden === true ? 'hide' : projectOverride(id).hidden === false ? 'show' : 'auto'; visible.addEventListener('change', () => editProject(id, 'hidden', visible.value === 'auto' ? undefined : visible.value === 'hide')); visibleLabel.append(visible);
      const featured = el('label', 'inline-checkbox'); const check = el('input'); check.type = 'checkbox'; check.checked = Boolean(projectOverride(id).featured); check.addEventListener('change', () => editProject(id, 'featured', check.checked)); featured.append(check, document.createTextNode('设为精选项目'));
      settings.append(visibleLabel, projectField(id, 'order', '同时间排序', { type: 'number', placeholder: '默认' }), featured); fields.append(settings); details.append(fields);
      projectNodes.set(id, { repo, details, badges }); return details;
    });
    $('repositories').replaceChildren(...nodes); for (const id of projectNodes.keys()) updateRepoSummary(id); filterRepositories();
  }
  function updateRepoSummary(id) {
    const record = projectNodes.get(id); if (!record) return;
    const override = projectOverride(id); const badges = [];
    if (override.featured) badges.push(el('span', 'badge accent', '精选'));
    badges.push(el('span', 'badge' + (override.hidden === true ? ' warning' : ''), override.hidden === true ? '隐藏' : override.hidden === false ? '显示' : '自动'));
    if (record.repo.fork) badges.push(el('span', 'badge', 'Fork'));
    if (record.repo.archived) badges.push(el('span', 'badge', 'Archived'));
    record.badges.replaceChildren(...badges);
  }
  function filterRepositories() { const query = $('repo-search').value.trim().toLowerCase(); let count = 0; for (const [id, record] of projectNodes) { const matching = !query || [record.repo.name, record.repo.description, projectOverride(id).title, projectOverride(id).category].filter(Boolean).join(' ').toLowerCase().includes(query); record.details.hidden = !matching; if (matching) count++; } $('repo-empty').hidden = count > 0; }
  function validateConfig() {
    const c = state.config;
    if (!/^#[0-9a-f]{6}$/i.test(c.appearance.accent)) return '主题强调色需要使用 #RRGGBB 格式，例如 #72dfbf。';
    if (c.profile.avatarUrl && !safeUrl(c.profile.avatarUrl)) return '头像地址必须是完整的 HTTPS 网址，且不包含账号或密码。';
    if (c.profile.links.length > 12) return '最多允许 12 个个人链接。';
    for (let i = 0; i < c.profile.links.length; i++) { const link = c.profile.links[i]; if (!text(link.label).trim() || text(link.label).length > 40 || !safeUrl(link.url)) return '请完善第 ' + (i + 1) + ' 个链接：名称不超过 40 字符，网址须为 HTTPS。'; }
    if (c.profile.name.length > 80 || c.profile.tagline.length > 160 || c.profile.bio.length > 1200) return '主页信息超出长度限制，请缩短名称、介绍或简介。';
    if (c.sync.excludedNames.length > 200 || c.sync.excludedNames.some((name) => name.length > 100 || !/^[A-Za-z0-9_.-]+$/.test(name))) return '排除列表最多 200 个仓库；名称限 100 字符，只能使用字母、数字、点、下划线或短横线。';
    if (Object.keys(c.projects).length > 500) return '项目自定义配置最多允许 500 项。';
    for (const [id, project] of Object.entries(c.projects)) { if (project.coverUrl && !safeUrl(project.coverUrl)) return '项目 ' + (project.title || state.repositories.find((repo) => String(repo.id) === id)?.name || id) + ' 的封面地址无效。'; if (text(project.title).length > 120 || text(project.description).length > 1000 || text(project.category).length > 60) return '项目标题、介绍或分类过长，请缩短后保存。'; if (project.order !== undefined && (!Number.isInteger(project.order) || project.order < 0 || project.order > 100000)) return '项目排序需要是 0 至 100000 的整数。'; }
    const invalidMusic = music.validate();
    if (invalidMusic) return invalidMusic;
    // Estimate the formatted GitHub file with final media addresses before uploading.
    const projected = JSON.stringify(c, (key, value) => {
      if ((key === 'audioUrl' || key === 'coverUrl') && typeof value === 'string' && value.startsWith('pending:')) {
        return (state.preview || !state.publicSiteUrl ? location.origin : new URL(state.publicSiteUrl).origin) + '/media/' + '0'.repeat(64) + '.flac';
      }
      return value;
    }, 2);
    if (new TextEncoder().encode(projected + '\n').length > 256 * 1024) return '配置超过 256 KiB，请精简歌词或减少曲目后再保存。';
    return '';
  }

  async function saveConfig(event) {
    event.preventDefault(); if (state.busy || !state.dirty) return;
    const validation = validateConfig(); if (validation) { notify(validation, 'error'); $('feedback').scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
    state.busy = true; updateButtons(); notify('正在写入配置…');
    try {
      await music.upload();
      const result = await api('/api/config', { method: 'POST', body: JSON.stringify({ config: state.config, sha: state.sha }) });
      if (!result.ok || !result.sha) throw new Error('保存结果不完整，暂未确认是否写入。草稿已保留，请读取远端配置核对。');
      state.sha = result.sha; state.dirty = false; clearDraft(); state.actionAt = Date.now(); $('queued-note').hidden = false;
      music.saved();
      const removed = result.removedFiles ? '已清理 ' + result.removedFiles + ' 个不再使用的媒体文件。' : '';
      notify(state.preview ? '配置已保存到本机预览。' : '配置已写入 GitHub。' + removed + '发布完成后主页会自动更新。');
      refreshStatus();
    } catch (error) {
      if (error.status === 409 || error.code === 'CONFIG_CONFLICT') { persistDraft(); $('draft-notice').hidden = false; $('draft-message').textContent = '远端配置已更新，本次没有覆盖远端。你的草稿仍保留；可先下载草稿，再读取远端配置并重新应用更改。'; notify(error.message || '配置版本冲突，请核对远端内容。', 'warning'); }
      else handleError(error);
    } finally { state.busy = false; updateButtons(); }
  }
  async function syncNow() {
    if (state.busy || state.dirty) return;
    state.busy = true; updateButtons(); notify('正在提交同步请求…');
    try { const result = await api('/api/sync', { method: 'POST', body: '{}' }); if (!result.ok || result.status !== 'queued') throw new Error('同步请求的返回结果无法确认，请查看最近任务状态。'); state.actionAt = Date.now(); $('queued-note').hidden = false; notify('同步请求已排队。任务启动与发布需要时间，请留意最近一次任务状态。'); refreshStatus(); }
    catch (error) { handleError(error); }
    finally { state.busy = false; updateButtons(); }
  }
  async function refreshStatus() {
    if (state.statusLoading || $('workspace').hidden) return;
    clearTimeout(state.pollTimer); state.statusLoading = true; $('refresh-status').disabled = true;
    let delay = 60000;
    try {
      const result = await api('/api/status'); $('status-error').hidden = true; $('published-at').textContent = formatDate(result.lastPublishedAt); setExternalLink($('public-site'), result.publicSiteUrl);
      if (state.preview) {
        $('public-site').href = '/site/'; $('public-site').hidden = false;
        $('run-status').textContent = '本机预览'; $('run-detail').textContent = '更改仅在本机预览服务运行期间保留。';
        $('queued-note').hidden = true; return;
      }
      const run = result.run; const statusNode = $('run-status');
      if (!run) { statusNode.replaceChildren(el('span', 'status-dot'), document.createTextNode('暂无工作流运行记录')); $('run-detail').textContent = '保存配置或点击立即同步后，在这里查看进度。'; $('run-link').hidden = true; }
      else {
        const conclusionNames = { success: '已完成', failure: '失败', cancelled: '已取消', timed_out: '超时', action_required: '需要处理', skipped: '已跳过', neutral: '已结束（无结果）', stale: '已过期' };
        const statusNames = { queued: '排队中', in_progress: '运行中', requested: '已请求', waiting: '等待中', pending: '等待中' };
        const completed = run.status === 'completed'; const label = completed ? (conclusionNames[run.conclusion] || '已结束') : (statusNames[run.status] || '处理中');
        const dotClass = completed ? run.conclusion === 'success' ? 'success' : ['failure', 'timed_out', 'action_required'].includes(run.conclusion) ? 'failed' : '' : 'running';
        statusNode.replaceChildren(el('span', 'status-dot ' + dotClass), document.createTextNode(label));
        $('run-detail').textContent = '任务 #' + run.id + ' · 更新于 ' + formatDate(run.updatedAt || run.createdAt);
        setExternalLink($('run-link'), run.url);
        if (state.actionAt && new Date(run.createdAt).getTime() >= state.actionAt - 5000) { state.actionAt = 0; $('queued-note').hidden = true; }
        if (!completed) delay = 6000;
      }
      if (state.actionAt) { delay = 6000; $('queued-note').textContent = Date.now() - state.actionAt > 120000 ? '请求已提交，但尚未确认新的任务。可打开运行日志或稍后刷新查看。' : '请求已提交，最新任务可能需要片刻才会出现。'; }
    } catch (error) { if (error.status === 401) handleError(error); else { $('status-error').hidden = false; $('status-error').textContent = '状态暂时无法更新：' + error.message; } }
    finally { state.statusLoading = false; $('refresh-status').disabled = false; if (!$('workspace').hidden) state.pollTimer = setTimeout(refreshStatus, delay); }
  }

  for (const [id, field] of [['profile-name', 'name'], ['profile-tagline', 'tagline'], ['profile-bio', 'bio'], ['profile-avatar', 'avatarUrl']]) $(id).addEventListener('input', () => { state.config.profile[field] = $(id).value; changed(); });
  $('accent-text').addEventListener('input', () => { state.config.appearance.accent = $('accent-text').value; updateAccent($('accent-text').value); changed(); });
  $('accent-picker').addEventListener('input', () => { const value = $('accent-picker').value; $('accent-text').value = value; state.config.appearance.accent = value; updateAccent(value); changed(); });
  $('add-link').addEventListener('click', () => { if (state.config.profile.links.length >= 12) return; state.config.profile.links.push({ label: '', url: '' }); renderLinks(); changed(); $('links-editor').lastElementChild?.querySelector('input')?.focus(); });
  $('sync-minutes').addEventListener('change', () => { state.config.sync.minutes = Number($('sync-minutes').value); changed(); });
  for (const [id, field] of [['auto-publish', 'autoPublish'], ['include-releases', 'includeReleases'], ['exclude-forks', 'excludeForks'], ['exclude-archived', 'excludeArchived']]) $(id).addEventListener('change', () => { state.config.sync[field] = $(id).checked; changed(); });
  $('excluded-names').addEventListener('input', () => { state.config.sync.excludedNames = [...new Set($('excluded-names').value.split(/\r?\n/).map((name) => name.trim()).filter(Boolean))]; changed(); });
  $('repo-search').addEventListener('input', filterRepositories);
  $('config-form').addEventListener('submit', saveConfig);
  $('sync-now').addEventListener('click', syncNow);
  $('refresh-status').addEventListener('click', refreshStatus);
  $('boot-retry').addEventListener('click', () => loadState());
  $('discard-draft').addEventListener('click', () => { if (state.dirty && !window.confirm('放弃当前本地草稿并读取远端配置？建议先下载草稿备份。')) return; loadState(true); });
  $('download-draft').addEventListener('click', () => { if (!state.config) return; const blob = new Blob([JSON.stringify(state.config, null, 2) + '\n'], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = el('a'); a.href = url; a.download = 'site-config-draft.json'; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); });
  $('logout').addEventListener('click', async () => { if (state.busy) return; if (state.dirty) persistDraft(); state.busy = true; updateButtons(); try { await api('/auth/logout', { method: 'POST', body: '{}' }); state.csrfToken = ''; showLogin(state.dirty ? '已退出。未保存的草稿保留在当前浏览器。' : '已退出登录。'); } catch (error) { handleError(error); } finally { state.busy = false; updateButtons(); } });
  window.addEventListener('beforeunload', (event) => { if (state.dirty) { event.preventDefault(); event.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('workspace').hidden) refreshStatus(); });
  loadState();
})();
