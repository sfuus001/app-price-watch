import fs from 'node:fs/promises';
import nodemailer from 'nodemailer';

const APPS_FILE = 'data/apps.json';
const PRICES_FILE = 'data/prices.json';
const TZ = 'Asia/Bangkok';
const MAX_EMAILS_PER_DAY = Number(process.env.MAX_EMAILS_PER_DAY || 2);

const keyOf = a => `${a.country}:${a.id}`;
const dayOf = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const appUrl = a => a.url || `https://apps.apple.com/${a.country}/app/id${a.id}`;

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}

function fmt(price, currency) {
  if (Number(price) === 0) return 'Free';
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(price); }
  catch { return `${price} ${currency}`; }
}

function dealInfo(app, current) {
  const normal = Number(app.normalPrice);
  const target = app.targetPrice == null || app.targetPrice === '' ? null : Number(app.targetPrice);
  const dropped = normal > 0 && current < normal;
  const hitTarget = target !== null && current <= target;
  if (!dropped && !hitTarget) return null;
  return { dropped, hitTarget, percent: dropped ? Math.round((1 - current / normal) * 100) : 0 };
}

async function lookup(country, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const url = `https://itunes.apple.com/lookup?id=${ids.slice(i, i + 100).join(',')}&country=${country}`;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        for (const r of json.results || []) out.set(String(r.trackId), r);
        break;
      } catch (e) {
        if (attempt >= 3) throw e;
        await sleep(3000 * attempt);
      }
    }
  }
  return out;
}

function buildEmail(items) {
  const rows = items.map(({ a, p, deal }) => `
    <tr>
      <td style="padding:10px;border-bottom:1px solid #eee;width:56px"><img src="${esc(p.icon || a.icon)}" width="48" height="48" style="border-radius:10px;display:block"></td>
      <td style="padding:10px;border-bottom:1px solid #eee">
        <a href="${esc(appUrl(a))}" style="font-weight:600;color:#2563eb;text-decoration:none">${esc(a.name)}</a>
        <div style="color:#666;font-size:13px">${a.country.toUpperCase()} store${deal.hitTarget ? ' · 🎯 target reached' : ''}</div>
        ${a.note ? `<div style="color:#888;font-size:12px;font-style:italic">${esc(a.note)}</div>` : ''}
      </td>
      <td style="padding:10px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">
        <div style="font-weight:700;color:#dc2626;font-size:16px">${fmt(p.currentPrice, p.currency)}</div>
        ${deal.dropped ? `<div style="color:#999;font-size:13px"><s>${fmt(a.normalPrice, p.currency)}</s> −${deal.percent}%</div>` : ''}
      </td>
    </tr>`).join('');
  const site = process.env.SITE_URL ? `<p><a href="${esc(process.env.SITE_URL)}">Open App Price Watch →</a></p>` : '';
  return `<div style="font-family:system-ui,sans-serif;max-width:600px;margin:auto">
    <h2 style="margin-bottom:4px">🔥 ${items.length} app${items.length > 1 ? 's are' : ' is'} on sale</h2>
    <p style="color:#666;margin-top:0">Sales can end anytime — grab them soon.</p>
    <table style="width:100%;border-collapse:collapse">${rows}</table>
    ${site}
    <p style="color:#aaa;font-size:12px">Sent by App Price Watch (max ${MAX_EMAILS_PER_DAY} emails/day).</p>
  </div>`;
}

async function sendEmail(items) {
  const user = process.env.SMTP_USER, pass = process.env.SMTP_PASS;
  if (!user || !pass) { console.warn('⚠️ SMTP_USER / SMTP_PASS not set — skipping email'); return false; }
  const port = Number(process.env.SMTP_PORT || 465);
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465, auth: { user, pass },
  });
  const names = items.map(i => i.a.name).join(', ');
  await transporter.sendMail({
    from: `"App Price Watch" <${user}>`,
    to: process.env.MAIL_TO || user,
    subject: `🔥 ${items.length} app${items.length > 1 ? 's' : ''} on sale: ${names.length > 80 ? names.slice(0, 77) + '…' : names}`,
    html: buildEmail(items),
  });
  return true;
}

async function main() {
  const { apps = [] } = await readJson(APPS_FILE, { apps: [] });
  const data = await readJson(PRICES_FILE, {});
  data.meta ??= {};
  data.prices ??= {};
  const now = new Date().toISOString();

  // 1) Fetch prices, grouped by country
  const groups = {};
  for (const a of apps) (groups[a.country] ??= new Set()).add(String(a.id));
  for (const [country, idSet] of Object.entries(groups)) {
    const ids = [...idSet];
    let results;
    try { results = await lookup(country, ids); }
    catch (e) { console.error(`❌ Lookup failed for ${country}: ${e.message}`); continue; }
    for (const id of ids) {
      const p = (data.prices[`${country}:${id}`] ??= { history: [] });
      const r = results.get(id);
      p.lastChecked = now;
      if (!r) { p.available = false; continue; }
      const price = Number(r.price ?? 0);
      Object.assign(p, { available: true, name: r.trackName, icon: r.artworkUrl100, currency: r.currency });
      if (p.currentPrice !== price) {
        p.history.push({ date: now, price });
        if (p.history.length > 500) p.history = p.history.slice(-500);
      }
      p.currentPrice = price;
      p.lowestPrice = Math.min(p.lowestPrice ?? price, price);
    }
  }

  // 2) Drop data for apps you no longer track
  const tracked = new Set(apps.map(keyOf));
  for (const k of Object.keys(data.prices)) if (!tracked.has(k)) delete data.prices[k];

  // 3) Find new deals (not emailed yet, or dropped even further)
  const pending = [];
  for (const a of apps) {
    const p = data.prices[keyOf(a)];
    if (!p?.available) continue;
    const deal = dealInfo(a, p.currentPrice);
    if (!deal) { delete p.notifiedPrice; continue; }
    if (p.notifiedPrice == null || p.currentPrice < p.notifiedPrice) pending.push({ a, p, deal });
  }
  pending.sort((x, y) => y.deal.percent - x.deal.percent);

  // 4) Email with daily limit
  data.meta.emailLog = (data.meta.emailLog || []).slice(-20);
  const sentToday = data.meta.emailLog.filter(t => dayOf(t) === dayOf(now)).length;
  if (pending.length && sentToday < MAX_EMAILS_PER_DAY) {
    try {
      if (await sendEmail(pending)) {
        pending.forEach(({ p }) => (p.notifiedPrice = p.currentPrice));
        data.meta.emailLog.push(now);
        console.log(`📧 Emailed ${pending.length} deal(s)`);
      }
    } catch (e) { console.error('❌ Email failed:', e.message); }
  } else if (pending.length) {
    console.log(`⏸ ${pending.length} deal(s) waiting — daily email limit reached`);
  }

  data.meta.lastRun = now;
  await fs.writeFile(PRICES_FILE, JSON.stringify(data, null, 2) + '\n');
  console.log(`✅ Checked ${apps.length} app(s)`);
}

main().catch(e => { console.error(e); process.exit(1); });