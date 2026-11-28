'use strict';

const COUNTRIES = {
  th: '🇹🇭 Thailand', us: '🇺🇸 United States', jp: '🇯🇵 Japan', gb: '🇬🇧 United Kingdom',
  sg: '🇸🇬 Singapore', my: '🇲🇾 Malaysia', vn: '🇻🇳 Vietnam', id: '🇮🇩 Indonesia',
  ph: '🇵🇭 Philippines', kr: '🇰🇷 South Korea', hk: '🇭🇰 Hong Kong', tw: '🇹🇼 Taiwan',
  cn: '🇨🇳 China', au: '🇦🇺 Australia', in: '🇮🇳 India', de: '🇩🇪 Germany',
  fr: '🇫🇷 France', ca: '🇨🇦 Canada',
};
const ITUNES = 'https://itunes.apple.com';

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const keyOf = a => `${a.country}:${a.id}`;

const state = { apps: [], prices: {}, meta: {}, appsSha: null, results: [], resultsCountry: 'th', chart: null, token: null, cfg: loadCfg() };

/* ---------- config ---------- */
function loadCfg() {
  let owner = '', repo = '';
  const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
  if (m) {
    owner = m[1];
    const seg = location.pathname.split('/').filter(Boolean)[0];
    repo = seg && !seg.includes('.') ? seg : location.hostname;
  }
  const { token, ...saved } = JSON.parse(localStorage.getItem('pw-cfg') || '{}'); // drop old plain-text token
  return { owner, repo, branch: 'main', country: 'th', tokenBox: null, ...saved };
}
const saveCfg = () => localStorage.setItem('pw-cfg', JSON.stringify(state.cfg));
const canWrite = () => !!(state.cfg.owner && state.cfg.repo && state.token);

function needAuth() {
  state.cfg.tokenBox ? $('#dlgUnlock').showModal() : openSettings();
  return new Error('Unlock with your PIN (🔒) or add a token in ⚙️ Settings first');
}

/* ---------- token encryption (AES-GCM + PBKDF2) ---------- */
const toB64 = u8 => btoa(String.fromCharCode(...u8));
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function pinKey(pin, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function lockToken(token, pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await pinKey(pin, salt), new TextEncoder().encode(token));
  return { salt: toB64(salt), iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
}
async function unlockToken(box, pin) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, await pinKey(pin, fromB64(box.salt)), fromB64(box.ct));
  return new TextDecoder().decode(pt);
}
function updateLockBtn() {
  const b = $('#btnLock');
  b.classList.toggle('hidden', !state.cfg.tokenBox);
  b.textContent = state.token ? '🔓' : '🔒';
  b.title = state.token ? 'Lock now' : 'Unlock';
}

/* ---------- helpers ---------- */
let toastTimer;
function toast(msg, type = 'ok') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), 3500);
}

function fmt(price, currency) {
  if (price == null || isNaN(price)) return '—';
  if (Number(price) === 0) return 'Free';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', currencyDisplay: 'narrowSymbol' }).format(price);
  } catch { return `${price} ${currency || ''}`; }
}

function timeAgo(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  for (const [sec, name] of [[86400, 'day'], [3600, 'hour'], [60, 'minute']]) {
    if (s >= sec) { const n = Math.floor(s / sec); return `${n} ${name}${n > 1 ? 's' : ''} ago`; }
  }
}

const b64encode = str => { let bin = ''; new TextEncoder().encode(str).forEach(b => (bin += String.fromCharCode(b))); return btoa(bin); };
const b64decode = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, '')), c => c.charCodeAt(0)));

/* ---------- App Store (JSONP, no CORS issues) ---------- */
function jsonp(url, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const cb = 'itcb_' + Math.random().toString(36).slice(2);
    const s = document.createElement('script');
    const cleanup = () => { window[cb] = () => {}; s.remove(); clearTimeout(timer); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('App Store request timed out')); }, timeout);
    window[cb] = data => { cleanup(); resolve(data); };
    s.onerror = () => { cleanup(); reject(new Error('Could not reach the App Store')); };
    s.src = `${url}${url.includes('?') ? '&' : '?'}callback=${cb}`;
    document.head.appendChild(s);
  });
}
const itunesSearch = (term, country) =>
  jsonp(`${ITUNES}/search?term=${encodeURIComponent(term)}&country=${country}&entity=software&limit=20`).then(d => d.results || []);
const itunesLookup = (id, country) =>
  jsonp(`${ITUNES}/lookup?id=${id}&country=${country}`).then(d => d.results?.[0] || null);

/* ---------- GitHub storage ---------- */
async function gh(path, opts = {}) {
  const { owner, repo } = state.cfg;
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}${path}`, {
    cache: 'no-store', ...opts,
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${state.token}`, ...(opts.headers || {}) },
  });
  if (!res.ok) {
    const err = new Error(`GitHub API ${res.status}: ${(await res.text()).slice(0, 150)}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

async function readJsonFile(path) {
  if (canWrite()) {
    try {
      const j = await gh(`/contents/${path}?ref=${encodeURIComponent(state.cfg.branch)}`);
      return { data: JSON.parse(b64decode(j.content)), sha: j.sha };
    } catch (e) {
      if (e.status === 404) return { data: null, sha: null };
      throw e;
    }
  }
  const res = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
  return { data: res.ok ? await res.json() : null, sha: null };
}

async function saveApps(message) {
  if (!canWrite()) throw needAuth();
  const body = { message, branch: state.cfg.branch, content: b64encode(JSON.stringify({ apps: state.apps }, null, 2) + '\n') };
  if (state.appsSha) body.sha = state.appsSha;
  try {
    const j = await gh('/contents/data/apps.json', { method: 'PUT', body: JSON.stringify(body) });
    state.appsSha = j.content.sha;
  } catch (e) {
    if (e.status === 409 || e.status === 422) throw new Error('Data changed elsewhere — reload the page and try again');
    throw e;
  }
}

async function mutate(change, message, okMsg) {
  const backup = structuredClone(state.apps);
  change();
  render();
  try { await saveApps(message); if (okMsg) toast(okMsg); }
  catch (e) { state.apps = backup; render(); toast(e.message, 'error'); }
}

async function load() {
  $('#grid').innerHTML = '<p class="muted">Loading…</p>';
  try {
    const [a, p] = await Promise.all([readJsonFile('data/apps.json'), readJsonFile('data/prices.json')]);
    state.apps = a.data?.apps || [];
    state.appsSha = a.sha;
    state.prices = p.data?.prices || {};
    state.meta = p.data?.meta || {};
  } catch (e) { toast(e.message, 'error'); }
  render();
}

/* ---------- price logic ---------- */
function view(a) {
  const p = state.prices[keyOf(a)] || {};
  const pending = p.currentPrice == null;
  const current = pending ? Number(a.normalPrice) : p.currentPrice;
  const normal = Number(a.normalPrice);
  const target = a.targetPrice == null || a.targetPrice === '' ? null : Number(a.targetPrice);
  const dropped = normal > 0 && current < normal;
  const hitTarget = target !== null && current <= target;
  return {
    p, pending, current, normal, target, dropped, hitTarget,
    onSale: dropped || hitTarget,
    percent: dropped ? Math.round((1 - current / normal) * 100) : 0,
    saving: dropped ? normal - current : 0,
    currency: p.currency || a.currency,
    available: p.available !== false,
    lowest: p.lowestPrice ?? current,
  };
}

/* ---------- rendering ---------- */
function renderStats(views) {
  const onSale = views.filter(v => v.onSale && v.available);
  const savings = {};
  onSale.forEach(v => { if (v.saving > 0) savings[v.currency] = (savings[v.currency] || 0) + v.saving; });
  const savingText = Object.entries(savings).map(([c, s]) => fmt(s, c)).join(' + ') || '—';
  $('#stats').innerHTML = [
    ['Tracking', views.length],
    ['On sale now', onSale.length],
    ['You could save', savingText],
    ['Last check', state.meta.lastRun ? timeAgo(state.meta.lastRun) : 'never'],
  ].map(([l, v]) => `<div class="stat"><span>${l}</span><strong>${esc(v)}</strong></div>`).join('');
}

function card(v) {
  const { a } = v;
  const badges = [
    v.dropped ? `<span class="badge sale">-${v.percent}%</span>` : '',
    v.hitTarget ? `<span class="badge target">🎯 Target hit</span>` : '',
    !v.available ? `<span class="badge off">Unavailable</span>` : '',
    v.pending ? `<span class="badge wait">Waiting for first check</span>` : '',
  ].join('');
  return `<article class="card ${v.onSale ? 'on-sale' : ''}" data-key="${esc(keyOf(a))}">
    <div class="card-head">
      <img src="${esc(a.icon)}" alt="" loading="lazy">
      <div class="meta">
        <h3 title="${esc(a.name)}">${esc(a.name)}</h3>
        <p>${esc(a.developer || '')}</p>
        <p class="muted">${esc(COUNTRIES[a.country] || a.country.toUpperCase())}</p>
      </div>
    </div>
    <div class="price-row">
      <span class="price">${fmt(v.current, v.currency)}</span>
      ${v.dropped ? `<s class="muted">${fmt(v.normal, v.currency)}</s>` : ''}
    </div>
    <div class="badges">${badges}</div>
    <dl class="facts">
      <div><dt>Normal</dt><dd>${fmt(v.normal, v.currency)}</dd></div>
      <div><dt>Target</dt><dd>${v.target == null ? '—' : fmt(v.target, v.currency)}</dd></div>
      <div><dt>Lowest</dt><dd>${fmt(v.lowest, v.currency)}</dd></div>
    </dl>
    ${a.note ? `<p class="note">${esc(a.note)}</p>` : ''}
    <div class="card-actions">
      <button class="btn sm" data-action="chart">📈 History</button>
      <button class="btn sm" data-action="edit">✏️ Edit</button>
      <a class="btn sm" href="${esc(a.url)}" target="_blank" rel="noopener">App Store ↗</a>
      <button class="btn sm danger" data-action="remove" title="Remove">🗑</button>
    </div>
  </article>`;
}

function render() {
  const views = state.apps.map(a => ({ a, ...view(a) }));
  renderStats(views);
  const q = $('#filterText').value.trim().toLowerCase();
  const saleOnly = $('#saleOnly').checked;
  const ratio = v => (v.target ? v.current / v.target : Infinity);
  const sorters = {
    discount: (x, y) => (y.onSale - x.onSale) || (y.percent - x.percent),
    target: (x, y) => ratio(x) - ratio(y),
    name: (x, y) => x.a.name.localeCompare(y.a.name),
    priceAsc: (x, y) => x.current - y.current,
    priceDesc: (x, y) => y.current - x.current,
    added: (x, y) => (y.a.addedAt || '').localeCompare(x.a.addedAt || ''),
  };
  const list = views
    .filter(v => (!saleOnly || v.onSale) && (!q || `${v.a.name} ${v.a.developer}`.toLowerCase().includes(q)))
    .sort(sorters[$('#sortBy').value]);
  $('#grid').innerHTML = list.length ? list.map(card).join('') : (state.apps.length ? '<p class="muted">No apps match.</p>' : '');
  $('#empty').classList.toggle('hidden', state.apps.length > 0);
}

function renderResults() {
  const country = state.resultsCountry;
  $('#results').innerHTML = state.results.map((r, i) => {
    const tracked = state.apps.some(a => a.id === String(r.trackId) && a.country === country);
    const free = !r.price;
    return `<div class="result">
      <img src="${esc(r.artworkUrl60 || r.artworkUrl100)}" alt="" loading="lazy">
      <div class="meta"><strong>${esc(r.trackName)}</strong><span class="muted">${esc(r.artistName)}</span></div>
      <span class="price">${fmt(r.price, r.currency)}</span>
      <button class="btn sm primary" data-add="${i}" ${tracked || free ? 'disabled' : ''}>${tracked ? 'Tracking' : free ? 'Free' : '+ Add'}</button>
    </div>`;
  }).join('') + (state.results.length ? '<button class="btn sm link" id="clearResults">Close results</button>' : '');
}

/* ---------- actions ---------- */
async function addApp(r, country) {
  if (!r) return;
  if (!r.price) return toast('This app is free — nothing to track', 'error');
  const app = {
    id: String(r.trackId), country, name: r.trackName, developer: r.artistName,
    icon: r.artworkUrl100, url: r.trackViewUrl, currency: r.currency,
    normalPrice: r.price, targetPrice: null, note: '', addedAt: new Date().toISOString(),
  };
  if (state.apps.some(a => keyOf(a) === keyOf(app))) return toast('Already tracking this app', 'error');
  await mutate(() => state.apps.push(app), `Add ${app.name} (${country.toUpperCase()})`);
  renderResults();
  if (state.apps.some(a => keyOf(a) === keyOf(app))) {
    toast('Added ✓ — set a target price if you like');
    openEdit(keyOf(app));
  }
}

async function addFromLink(input) {
  const text = input.trim();
  const id = text.match(/id(\d{5,})/)?.[1] || text.match(/^\d{5,}$/)?.[0];
  if (!id) throw new Error('Could not find an app ID in that link');
  const country = text.match(/apps\.apple\.com\/([a-z]{2})\//i)?.[1]?.toLowerCase() || $('#country').value;
  const r = await itunesLookup(id, country);
  if (!r) throw new Error(`App not found in the ${country.toUpperCase()} store`);
  await addApp(r, country);
}

function removeApp(key) {
  const a = state.apps.find(x => keyOf(x) === key);
  if (!a || !confirm(`Stop tracking "${a.name}"?`)) return;
  mutate(() => (state.apps = state.apps.filter(x => keyOf(x) !== key)), `Remove ${a.name}`, 'Removed');
}

function openEdit(key) {
  const a = state.apps.find(x => keyOf(x) === key);
  if (!a) return;
  const f = $('#formEdit');
  f.dataset.key = key;
  $('#editTitle').textContent = a.name;
  $('#editCurrency').textContent = a.currency;
  f.elements.normalPrice.value = a.normalPrice;
  f.elements.targetPrice.value = a.targetPrice ?? '';
  f.elements.note.value = a.note || '';
  $('#dlgEdit').showModal();
}

function openChart(key) {
  const a = state.apps.find(x => keyOf(x) === key);
  if (!a) return;
  const v = view(a);
  const hist = [...(v.p.history || [])];
  if (!hist.length) hist.push({ date: a.addedAt, price: Number(a.normalPrice) });
  hist.push({ date: new Date().toISOString(), price: v.current });

  $('#chartTitle').textContent = a.name;
  $('#chartInfo').innerHTML = `Lowest ever: <strong>${fmt(v.lowest, v.currency)}</strong> · ${v.p.history?.length || 0} price change(s) recorded`;
  $('#dlgChart').showModal();
  state.chart?.destroy();
  if (!window.Chart) return toast('Chart library failed to load — upload chart.umd.min.js to your repo', 'error');

  const css = getComputedStyle(document.documentElement);
  const accent = css.getPropertyValue('--accent').trim();
  const muted = css.getPropertyValue('--muted').trim();
  const prices = hist.map(h => h.price);
  const datasets = [
    { label: 'Price', data: prices, stepped: true, borderColor: accent, backgroundColor: accent + '33', fill: true, pointRadius: 3 },
    { label: 'Normal', data: prices.map(() => v.normal), borderDash: [6, 4], borderColor: muted, pointRadius: 0 },
  ];
  if (v.target != null) datasets.push({ label: 'Target', data: prices.map(() => v.target), borderDash: [2, 3], borderColor: '#16a34a', pointRadius: 0 });

  state.chart = new Chart($('#chartCanvas'), {
    type: 'line',
    data: { labels: hist.map(h => new Date(h.date).toLocaleDateString()), datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: { y: { beginAtZero: true, ticks: { color: muted } }, x: { ticks: { color: muted } } },
      plugins: {
        legend: { labels: { color: muted } },
        tooltip: { callbacks: { label: c => `${c.dataset.label}: ${fmt(c.parsed.y, v.currency)}` } },
      },
    },
  });
}

async function checkNow() {
  if (!canWrite()) return toast(needAuth().message, 'error');
  const btn = $('#btnCheck');
  btn.disabled = true;
  try {
    await gh('/actions/workflows/check-prices.yml/dispatches', { method: 'POST', body: JSON.stringify({ ref: state.cfg.branch }) });
    toast('Price check started — page refreshes in ~90 seconds');
    setTimeout(load, 90000);
  } catch (e) { toast(e.message, 'error'); }
  finally { setTimeout(() => (btn.disabled = false), 10000); }
}

function openSettings() {
  const f = $('#formSettings').elements;
  ['owner', 'repo', 'branch'].forEach(k => (f[k].value = state.cfg[k] || ''));
  f.token.value = f.pin.value = '';
  f.token.placeholder = state.cfg.tokenBox ? '(saved & encrypted — leave blank to keep)' : 'github_pat_…';
  $('#dlgSettings').showModal();
}

function exportBackup() {
  const blob = new Blob([JSON.stringify({ apps: state.apps, prices: state.prices, meta: state.meta }, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `app-price-watch-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  $('#btnTheme').textContent = t === 'dark' ? '☀️' : '🌙';
  localStorage.setItem('pw-theme', t);
}

/* ---------- init ---------- */
function init() {
  applyTheme(localStorage.getItem('pw-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

  $('#country').innerHTML = Object.entries(COUNTRIES).map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
  $('#country').value = state.cfg.country;
  $('#country').addEventListener('change', e => { state.cfg.country = e.target.value; saveCfg(); });

  document.querySelectorAll('.tab').forEach(tab => tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t === tab));
    $('#formSearch').classList.toggle('hidden', tab.dataset.tab !== 'search');
    $('#formLink').classList.toggle('hidden', tab.dataset.tab !== 'link');
  }));

  $('#formSearch').addEventListener('submit', async e => {
    e.preventDefault();
    const term = $('#searchTerm').value.trim();
    if (!term) return;
    state.resultsCountry = $('#country').value;
    $('#results').innerHTML = '<p class="muted">Searching…</p>';
    try {
      state.results = await itunesSearch(term, state.resultsCountry);
      renderResults();
      if (!state.results.length) $('#results').innerHTML = '<p class="muted">No apps found.</p>';
    } catch (err) { $('#results').innerHTML = ''; toast(err.message, 'error'); }
  });

  $('#formLink').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.submitter;
    btn.disabled = true;
    try { await addFromLink($('#linkInput').value); $('#linkInput').value = ''; }
    catch (err) { toast(err.message, 'error'); }
    finally { btn.disabled = false; }
  });

  $('#results').addEventListener('click', e => {
    if (e.target.id === 'clearResults') { state.results = []; renderResults(); return; }
    const i = e.target.closest('[data-add]')?.dataset.add;
    if (i != null) addApp(state.results[i], state.resultsCountry);
  });

  $('#grid').addEventListener('click', e => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const key = btn.closest('.card').dataset.key;
    ({ chart: openChart, edit: openEdit, remove: removeApp })[btn.dataset.action](key);
  });

  $('#formEdit').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target, key = f.dataset.key;
    const normal = parseFloat(f.elements.normalPrice.value);
    const targetRaw = f.elements.targetPrice.value.trim();
    if (!(normal >= 0)) return toast('Normal price is invalid', 'error');
    $('#dlgEdit').close();
    const a = state.apps.find(x => keyOf(x) === key);
    mutate(() => {
      a.normalPrice = normal;
      a.targetPrice = targetRaw === '' ? null : parseFloat(targetRaw);
      a.note = f.elements.note.value.trim();
    }, `Update ${a.name}`, 'Saved ✓');
  });

  $('#formSettings').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target.elements;
    const token = f.token.value.trim(), pin = f.pin.value;
    if (token && pin.length < 6) return toast('PIN must be at least 6 characters', 'error');
    ['owner', 'repo', 'branch'].forEach(k => (state.cfg[k] = f[k].value.trim()));
    state.cfg.branch ||= 'main';
    if (token) { state.cfg.tokenBox = await lockToken(token, pin); state.token = token; }
    f.token.value = f.pin.value = '';
    saveCfg();
    $('#dlgSettings').close();
    updateLockBtn();
    toast('Settings saved 🔒');
    load();
  });

  $('#btnForget').addEventListener('click', () => {
    if (!confirm('Delete the saved token from this browser?')) return;
    state.cfg.tokenBox = null; state.token = null; saveCfg();
    $('#dlgSettings').close(); updateLockBtn(); toast('Token removed'); load();
  });

  $('#btnLock').addEventListener('click', () => {
    if (state.token) { state.token = null; updateLockBtn(); toast('Locked 🔒'); load(); }
    else $('#dlgUnlock').showModal();
  });

  $('#formUnlock').addEventListener('submit', async e => {
    e.preventDefault();
    const input = e.target.elements.pin;
    try {
      state.token = await unlockToken(state.cfg.tokenBox, input.value);
      $('#dlgUnlock').close(); updateLockBtn(); toast('Unlocked 🔓'); load();
    } catch { toast('Wrong PIN', 'error'); }
    input.value = '';
  });

  document.addEventListener('click', e => { if (e.target.matches('[data-close]')) e.target.closest('dialog').close(); });
  $('#btnSettings').addEventListener('click', openSettings);
  $('#btnCheck').addEventListener('click', checkNow);
  $('#btnExport').addEventListener('click', exportBackup);
  $('#btnTheme').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  ['filterText', 'sortBy', 'saleOnly'].forEach(id => $('#' + id).addEventListener('input', render));

  saveCfg(); // removes any old plain-text token from storage
  updateLockBtn();
  load();
  if (state.cfg.tokenBox) $('#dlgUnlock').showModal();
  else toast('Read-only mode — add a GitHub token in ⚙️ Settings to make changes');
}
init();
