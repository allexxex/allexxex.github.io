/* Uses the same config, revision checks and save bar as the other workspace sections. */
'use strict';
window.createMusicEditor = function createMusicEditor({ api, changed }) {
  function parseTimedLines(text) {
    if (typeof text !== 'string' || !text.trim()) return [];

    // In LRC, a positive offset advances the displayed lyrics.
    let offset = 0;
    for (const match of text.matchAll(/\[offset\s*:\s*([+-]?[0-9]+)\s*\]/gi)) {
      const value = Number(match[1]);
      if (Number.isFinite(value)) offset = value / 1000;
    }

    const lines = [];
    const stamp = /^\s*\[([0-9]+):([0-9]{1,2})(?:[.]([0-9]+))?\]/;
    for (const raw of text.split(String.fromCharCode(10))) {
      let rest = raw.trim();
      const times = [];
      let match;
      while ((match = stamp.exec(rest))) {
        const minutes = Number(match[1]);
        const seconds = Number(match[2]);
        const fraction = match[3] ? Number('0.' + match[3]) : 0;
        const at = minutes * 60 + seconds + fraction - offset;
        if (seconds < 60 && Number.isFinite(at)) times.push(Math.max(0, at));
        rest = rest.slice(match[0].length);
      }
      const content = rest.trim();
      if (!content) continue;
      for (const at of times) lines.push({ at, text: content });
    }
    return lines.sort((a, b) => a.at - b.at);
  }
  const $ = id => document.getElementById(id);
  const limit = 200, pageSize = 8;
  const types = {mp3:'audio/mpeg', m4a:'audio/mp4', wav:'audio/wav', ogg:'audio/ogg', flac:'audio/flac', aac:'audio/aac', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp'};
  const staged = new Map(), uploadedPreviews = new Map(), retainedUrls = new Set();
  const mediaPath = /^\/media\/([a-f0-9]{64}\.(?:mp3|m4a|wav|ogg|flac|aac|jpg|png|webp))$/;
  let cfg, storage, preview, publicOrigin = '', provider = '', storageIssue = '', active, page = 0, reading = false;
  const node = (tag, cls, text) => {
    const n = document.createElement(tag); n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const button = (text, onClick, cls = 'text-button', label = '') => {
    const b = node('button', cls, text); b.type = 'button'; b.onclick = onClick;
    if (label) b.setAttribute('aria-label',label);
    return b;
  };
  const pad = n => String(n).padStart(2, '0');
  const duration = t => t ? Math.floor(t / 60) + ':' + pad(Math.floor(t % 60)) : '—';
  function message(text, bad = false) {
    const p = $('music-status'); p.hidden = !text; p.textContent = text; p.classList.toggle('bad',bad);
  }
  function stage(file, cover = false) {
    const ext = file.name.split('.').pop().toLowerCase(), type = types[ext];
    if (!type?.startsWith(cover ? 'image/' : 'audio/')) throw Error('暂不支持此格式：' + file.name);
    if (!file.size || file.size > (cover ? 4 : 30)*1024*1024) throw Error(file.name + ' 为空或超出大小限制。');
    const key = 'pending:' + crypto.randomUUID();
    staged.set(key, {file, type, url:URL.createObjectURL(file)});
    return key;
  }
  function release(key) {
    if (staged.has(key)) { URL.revokeObjectURL(staged.get(key).url); staged.delete(key); }
  }
  function source(value) {
    if (!value) return '';
    if (staged.has(value)) return staged.get(value).url;
    if (uploadedPreviews.has(value)) return uploadedPreviews.get(value);
    try {
      const u = new URL(value);
      if (u.username || u.password) return '';
      if (u.protocol === 'https:') {
        const match = mediaPath.exec(u.pathname);
        if (!preview && provider === 'github' && u.origin === publicOrigin && match && !u.search && !u.hash) {
          // The Worker can read the committed file before the next Pages release.
          return new URL('/media/' + match[1], location.origin).href;
        }
        return u.href;
      }
      if (preview && location.hostname === '127.0.0.1' && u.protocol === 'http:' && u.origin === location.origin && mediaPath.test(u.pathname) && !u.search && !u.hash) return u.href;
    } catch {}
    return '';
  }
  function uploadedUrl(result) {
    try {
      if (!result || typeof result.url !== 'string' || result.url !== result.url.trim()) throw Error();
      const u = new URL(result.url), match = mediaPath.exec(u.pathname);
      const expectedOrigin = preview ? location.origin : publicOrigin;
      const expectedProtocol = preview ? 'http:' : 'https:';
      if (!storage || !expectedOrigin || u.protocol !== expectedProtocol || u.origin !== expectedOrigin || u.username || u.password || u.search || u.hash || !match || result.key !== match[1]) throw Error();
      return u.href;
    } catch { throw Error('无法确认上传的文件地址。请刷新后台后重新选择文件并保存。'); }
  }
  function art(value) {
    const box = node('span','song-art'), url = source(value);
    box.setAttribute('aria-hidden','true');
    if (url) {
      const img = new Image(); img.alt = ''; img.referrerPolicy='no-referrer'; img.loading='lazy';
      img.onerror = () => { box.textContent = '♫'; }; img.src = url; box.append(img);
    } else box.textContent = '♫';
    return box;
  }
  function info(title, artist) {
    const box = node('span','song-info');
    box.append(node('strong','',title),node('small','',artist || '未知歌手')); return box;
  }
  function pages(id, count, current, go) {
    const total = Math.ceil(count / pageSize);
    const box = $(id); box.replaceChildren(); box.hidden = total <= 1;
    if (box.hidden) return;
    const prev = button('上一页',()=>go(current-1)), next = button('下一页',()=>go(current+1));
    prev.disabled = current <= 0; next.disabled = current + 1 >= total;
    box.append(prev,node('span','',(current+1)+' / '+total),next);
  }
  const stem = name => name.replace(/\.[^.]+$/, '').trim().normalize('NFC').toLowerCase();
  function lyricType(text) {
    if (!text?.trim()) return '暂无歌词';
    return parseTimedLines(text).length ? '同步歌词' : '文本歌词';
  }
  async function readLyrics(file) {
    if (!/\.(lrc|txt)$/i.test(file.name)) throw Error('歌词文件需为 LRC 或 TXT。');
    if (file.size > 120000) throw Error('歌词文件过大。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    let text;
    try { text = new TextDecoder(encoding, {fatal:true}).decode(bytes); }
    catch {
      try { text = new TextDecoder('gb18030', {fatal:true}).decode(bytes); }
      catch { throw Error('无法解码歌词，请将文件另存为 UTF-8。'); }
    }
    text = text.replace(/\r\n?/g, '\n').trim();
    if (!text || text.length > 30000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
      throw Error('歌词应为 1 至 30000 字的纯文本。');
    }
    return text;
  }
  async function addFiles(files) {
    if (reading || !files.length || $('editor-fields').disabled) return;
    const added = [], issues = [], lyrics = [], names = new Map();
    const previous = cfg;
    let matched = 0;
    reading = true;
    $('audio-files').disabled = true;
    try {
      for (const file of files) {
        if (/\.(lrc|txt)$/i.test(file.name)) { lyrics.push(file); continue; }
        if (cfg.tracks.length + added.length >= limit) { issues.push('歌单上限为 200 首。'); continue; }
        try {
          const audioUrl = stage(file);
          const fields = file.name.replace(/\.[^.]+$/, '').split(' - ');
          const artist = fields.length > 1 ? fields.shift() : '';
          const track = {id:'l'+crypto.randomUUID(), title:fields.join(' - ').slice(0,200)||'本地音乐',
            artist:artist.slice(0,240), audioUrl, coverUrl:'', duration:0, lyrics:'', offset:0};
          added.push(track);
          const name = stem(file.name);
          names.set(name, names.has(name) ? null : track);
        } catch (err) { issues.push(err.message); }
      }
      // A timed file wins when both versions of the same song are supplied.
      lyrics.sort((a,b) => Number(/\.txt$/i.test(a.name)) - Number(/\.txt$/i.test(b.name)));
      for (const file of lyrics.slice(0, limit * 2)) {
        const key = stem(file.name);
        let track = names.get(key);
        if (!names.has(key)) {
          const existing = cfg.tracks.filter(t => {
            const fileName = staged.get(t.audioUrl)?.file.name;
            return (fileName && stem(fileName) === key) || stem(t.title + '.mp3') === key ||
              stem(t.artist + ' - ' + t.title + '.mp3') === key;
          });
          if (existing.length === 1) track = existing[0];
        }
        if (!track || track.lyrics.trim()) {
          issues.push(file.name + (track ? ' 已有歌词，未覆盖。' : ' 未找到唯一匹配的歌曲，请在“编辑”中导入。'));
          continue;
        }
        try {
          const text = await readLyrics(file);
          if (cfg !== previous) return;
          if (track.lyrics.trim() || (!added.includes(track) && !cfg.tracks.includes(track))) continue;
          track.lyrics = text;
          matched++;
        } catch (err) { issues.push(file.name + ' ' + err.message); }
      }
      if (added.length) {
        page = Math.floor(cfg.tracks.length / pageSize);
        if (!cfg.tracks.length) { cfg.first = added[0].id; cfg.enabled = true; $('music-enabled').checked = true; }
        cfg.tracks.push(...added);
        active = '';
      }
      if (added.length || matched) { changed(); render(); }
      const done = [added.length && '已添加 ' + added.length + ' 首', matched && '已匹配 ' + matched + ' 份歌词'].filter(Boolean).join('，');
      message([done, ...issues.slice(0, 3)].filter(Boolean).join(' · '), Boolean(issues.length));
    } finally {
      reading = false;
      $('audio-files').disabled = false;
    }
  }
  $('audio-files').onchange = e => { addFiles(Array.from(e.target.files)); e.target.value = ''; };
  const drop=$('music-drop');
  drop.ondragover=e=>{e.preventDefault();drop.classList.add('dragging');};
  drop.ondragleave=()=>drop.classList.remove('dragging');
  drop.ondrop=e=>{e.preventDefault();drop.classList.remove('dragging');if(!$('editor-fields').disabled)addFiles(Array.from(e.dataTransfer.files));};
  function trackEditor(t) {
    const form=node('div','song-form'), cols=node('div','form-grid');
    const field=(name,input)=>{const label=node('label','field',name);label.append(input);return label;};
    for(const [key,title,size] of [['title','歌名',200],['artist','歌手',240]]){
      const input=node('input','');input.type='text';input.maxLength=size;input.value=t[key];
      input.oninput=()=>{t[key]=input.value;changed();};cols.append(field(title,input));
    }
    form.append(cols);
    const local=node('div','music-selector'), error=node('p','inline-error');
    error.setAttribute('role','alert');
    function picker(label,accept,apply) {
      const input=node('input','');input.type='file';input.accept=accept;
      input.onchange=async()=>{
        const file=input.files[0];input.value='';if(!file)return;
        error.textContent='';try{await apply(file);}catch(e){error.textContent=e.message;}
      };
      local.append(field(label,input));
    }
    for(const [key,label,accept] of [['audioUrl','关联本地音频','.mp3,.m4a,.ogg,.wav,.aac,.flac'],['coverUrl','更换封面','.jpg,.jpeg,.png,.webp']]){
      picker(label,accept,file=>{
        const value=stage(file,key==='coverUrl');release(t[key]);t[key]=value;
        if(key==='audioUrl')t.duration=0;
        changed();render();
      });
    }
    const lyric=node('textarea','');lyric.rows=4;lyric.maxLength=30000;lyric.value=t.lyrics;
    lyric.placeholder='[00:12.00] 在这里粘贴带时间戳的歌词';
    const offset=node('input','');offset.type='number';offset.min='-60';offset.max='60';offset.step='0.001';offset.value=String(t.offset/1000);
    const line=node('p','song-line');
    let parsed=[];
    const kind = node('p', 'hint');
    function previewLine() {
      if (parsed.length) line.textContent = parsed.findLast(l => l.at <= (audio?.currentTime || 0) - t.offset / 1000)?.text || '';
      else line.textContent = t.lyrics.trim();
    }
    let audio;
    function parse() {
      parsed = parseTimedLines(t.lyrics);
      offset.disabled = !parsed.length;
      line.classList.toggle('lyrics-preview', !parsed.length);
      kind.textContent = parsed.length ? '已识别 ' + parsed.length + ' 行同步歌词，可在下方试听并调整时间。' :
        t.lyrics.trim() ? '文本歌词会保留换行。添加时间戳后可同步高亮。' : '可导入文件，或直接粘贴歌词。';
      previewLine();
    }
    parse();
    picker('导入歌词（LRC / TXT）','.lrc,.txt',async file=>{
      const raw = await readLyrics(file);
      if (!form.isConnected || $('editor-fields').disabled) return;
      lyric.value = raw;
      lyric.oninput();
    });
    local.append(field('歌词延时（秒，负值提前）',offset));
    form.append(local,field('歌词',lyric),kind,error);
    lyric.oninput=()=>{t.lyrics=lyric.value;parse();changed();};
    offset.oninput=()=>{t.offset=Math.round(Number(offset.value)*1000);previewLine();changed();};
    const url=source(t.audioUrl);
    if(url){
      audio=node('audio','');audio.controls=true;audio.preload='metadata';audio.src=url;
      audio.onloadedmetadata=()=>{if(Number.isFinite(audio.duration)&&staged.has(t.audioUrl)&&form.isConnected&&!$('editor-fields').disabled){t.duration=Math.round(audio.duration);changed();}};
      audio.ontimeupdate=previewLine;
      audio.onerror=()=>{error.textContent='当前浏览器无法播放该音频，请检查文件或改用 MP3。';};
      form.append(audio);
    }
    const actions=node('div','music-between');
    actions.append(button('从歌单移除',()=>{
      if(!confirm('从首页歌单移除《'+t.title+'》？'+(preview?'保存后才会应用到本机歌单，已保存的本机文件会保留。':'点击「保存配置」后，GitHub 仓库当前版本会删除对应歌词和不再使用的音频、封面。共享文件和 Git 历史会保留。')))return;
      release(t.audioUrl);release(t.coverUrl);cfg.tracks=cfg.tracks.filter(row=>row!==t);
      if(cfg.first===t.id)cfg.first=cfg.tracks[0]?.id||'';
      active='';changed();render();
    },'text-button song-delete'));
    form.append(line,actions);return form;
  }
  function rowFor(t,i) {
    const box=node('div','song-row'), row=node('div','music-track'), controls=node('div','song-actions');
    const desc=info(t.title,t.artist);
    const status=node('small',source(t.audioUrl)?'song-status':'',source(t.audioUrl)?
      [t.duration ? duration(t.duration) : '本地音频', lyricType(t.lyrics)].join(' · ') : '请重新选择音频');
    desc.append(status);
    row.append(node('span','song-index',pad(i+1)),art(t.coverUrl),desc);
    const pin=button(t.id===cfg.first?'首播':'设为首播',()=>{cfg.first=t.id;changed();render();});
    pin.setAttribute('aria-pressed',String(t.id===cfg.first));controls.append(pin);
    for(const n of [-1,1]){
      const move=button(n<0?'↑':'↓',()=>{
        const j=i+n;[cfg.tracks[i],cfg.tracks[j]]=[cfg.tracks[j],cfg.tracks[i]];
        page=Math.floor(j/pageSize);changed();render();
      },'icon-button',(n<0?'上移':'下移')+t.title);
      move.disabled=!cfg.tracks[i+n];controls.append(move);
    }
    const edit=button(active===t.id?'收起':'编辑',()=>{active=active===t.id?'':t.id;render();});
    edit.setAttribute('aria-expanded',String(active===t.id));controls.append(edit);row.append(controls);box.append(row);
    if(active===t.id)box.append(trackEditor(t));return box;
  }
  function render() {
    const count=cfg.tracks.length;
    $('music-count').textContent=count;
    $('music-summary').textContent=count+' 首本地音乐 · '+cfg.tracks.filter(t=>t.lyrics?.trim()).length+' 首有歌词';
    const box=$('music-tracks');
    box.querySelector('audio')?.pause(); box.replaceChildren();
    if(!count)box.append(node('div','music-empty','还没有歌曲。选择本地音乐后，在这里设置首播和顺序。'));
    page=Math.max(0,Math.min(page,Math.ceil(count/pageSize)-1));
    cfg.tracks.slice(page*pageSize,(page+1)*pageSize).forEach((t,i)=>box.append(rowFor(t,page*pageSize+i)));
    pages('music-pages',count,page,p=>{page=p;active='';render();box.scrollIntoView({block:'start'});});
  }
  function mount(config, hasStore, isPreview, details = {}) {
    for (const key of staged.keys()) release(key);
    for (const url of retainedUrls) URL.revokeObjectURL(url);
    retainedUrls.clear(); uploadedPreviews.clear();
    page=0;active='';preview=isPreview === true && location.hostname === '127.0.0.1';
    provider=details.provider || ''; publicOrigin='';
    try { const url=new URL(details.publicSiteUrl); if(url.protocol==='https:'&&!url.username&&!url.password)publicOrigin=url.origin; } catch {}
    storageIssue=preview ? (hasStore?'':'本机文件保存服务暂不可用，请重新打开本机预览。') :
      provider!=='github' ? '后台音乐保存接口已更新，请刷新后台后重试。' :
      !publicOrigin ? '后台尚未返回公开主页地址，请刷新后台后重试。' :
      !hasStore ? 'GitHub 音乐文件保存暂不可用，请刷新后台后重试。' : '';
    storage=Boolean(hasStore)&&!storageIssue;
    cfg=config.music??={enabled:false,mode:'list',showLyrics:true,volume:30,first:'',tracks:[]};
    $('music-caption').textContent=preview?'本机预览 · 歌单与音频只保留在本机预览服务内，不会写入 GitHub 或发布到线上。':'保存时，音频与封面写入公开 GitHub 仓库，歌词保存在配置中。发布完成后，访客可播放歌单。';
    $('storage-hint').textContent=storageIssue || (preview?'仅在本机试听，保存后可在本机主页查看。':'请只上传可公开分享的文件。移除或替换后保存，会清理仓库中不再使用的音频和封面。共享文件和 Git 历史会保留。');
    for (const [id,key] of [['music-enabled','enabled'],['music-lyrics','showLyrics'],['music-volume','volume'],['music-mode','mode']]) {
      const input=$(id),toggle=input.type==='checkbox';
      if(toggle)input.checked=cfg[key];else input.value=cfg[key];
      input.oninput=()=>{cfg[key]=toggle?input.checked:key==='volume'?Number(input.value):input.value;$('music-volume-value').value=cfg.volume+'%';changed();};
    }
    $('music-volume-value').value=cfg.volume+'%';render();
  }
  function validate() {
    if (reading) return '正在匹配歌词，请稍后再保存。';
    for(const t of cfg.tracks){
      if(!source(t.audioUrl))return '《'+t.title+'》的本地音频已失效，请重新选择。';
      if(!t.title.trim())return '请填写每首歌的歌名。';
      if(!Number.isInteger(t.offset)||Math.abs(t.offset)>60000)return '《'+t.title+'》的歌词延时范围为正负 60 秒。';
      for(const key of [t.audioUrl,t.coverUrl]){
        if(key&&!source(key))return '《'+t.title+'》的本地文件已失效，请重新选择。';
        if(staged.has(key)&&!storage)return storageIssue;
      }
    }
    return '';
  }
  async function upload(){
    for(const t of cfg.tracks)for(const prop of ['audioUrl','coverUrl']){
      const key=t[prop],item=staged.get(key);if(!item)continue;
      if(!storage)throw Error(storageIssue);
      message('正在保存《'+t.title+'》…');
      try{
        const result=await api('/api/music/files',{method:'PUT',body:item.file,headers:{'Content-Type':item.type}});
        const url=uploadedUrl(result);
        t[prop]=url;
        // Keep this tab's selected file playable while the public release is pending.
        staged.delete(key); uploadedPreviews.set(url,item.url); retainedUrls.add(item.url);
        changed();
      } catch(err){message(err.message,true);throw err;}
    }
  }
  return {mount,validate,upload,saved(){message(preview?'已更新本机预览。':'歌单已保存到 GitHub，请等待主页发布。');render();}};
};
