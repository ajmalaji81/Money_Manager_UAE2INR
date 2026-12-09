'use strict';
/* ============ Money Manager AED ⇄ INR ============
   RATE RULES (the heart of this app)
   - rate = how many INR for 1 AED.
   - EXPENSE : rate is saved with the entry the day you add it and NEVER changes.
   - INCOME  : follows today's live rate (value in the other currency updates daily).
   - LOAN/DEBT: follow today's live rate until settled, then freeze at the settle-day rate.
*/
const KEY = 'mm_uae_inr_v1';
const $ = s => document.querySelector(s);
// default category tree: [name, emoji, [children…]] – children can have children too
const SEED = {
  expense: [
    ['Food & Drink','🍔',[['Groceries','🛒'],['Restaurants','🍽️'],['Snacks & Tea','☕']]],
    ['Shopping','🛍️',[['Clothes','👗',[['Women','👚'],['Men','👔'],['Kids','🧸']]],['Footwear','👟'],['Beauty','💄'],['Electronics','📱']]],
    ['Transport','🚗',[['Fuel','⛽'],['Taxi / Metro','🚕'],['Parking','🅿️']]],
    ['Bills & Utilities','💡',[['Electricity & Water','💧'],['Phone & Internet','📶']]],
    ['Rent / Home','🏠',[['Rent','🔑'],['Maintenance','🛠️']]],
    ['Health','💊'],['Entertainment','🎬'],['Education','🎓'],['Travel','✈️'],['Family & Friends','👪'],
    ['Remittance','💸',[['To family','👪'],['Savings','🏦']]],['Other','📦']],
  income: [['Salary','💼'],['Business','🏪'],['Bonus','🎁'],['Interest','🏦'],['Gift','🎀'],['Other','📥']]
};
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const pad = n => String(n).padStart(2, '0');
const dstr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => dstr(new Date());
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ---------- state ---------- */
const defaults = () => ({
  view: 'INR',
  curs: ['AED', 'INR'],                               // currencies you use
  pairs: [['AED', 'INR']], pairIdx: 0,               // exchange pairs for the top switch
  fx: { hist: {} },                                  // history of all rates by date
  theme: { mode: 'auto', accent: '#2fb44a' },
  rateSource: 'wise',
  carry: true,
  live: { rate: 24.5, date: null, manual: false },   // today's rate
  rates: {},                                         // history: { 'YYYY-MM-DD': rate }
  wallets: [{ id: 'w1', name: 'Cash (AED)', cur: 'AED', initial: 0 }, { id: 'w2', name: 'Bank (INR)', cur: 'INR', initial: 0 }],
  tx: [], cats: [], myIcons: [], people: [], loans: [], pays: [], transfers: [], ledger: [], skipped: [], debts: []
});
/* ---------- account + cloud save ---------- */
let AUTH = (() => { try { return JSON.parse(localStorage.getItem('mm_auth') || 'null') || {}; } catch (e) { return {}; } })();
// every account has its own copy in this browser; the bare key holds data entered without logging in
const storeKey = () => AUTH.email ? KEY + ':' + AUTH.email : KEY;
const loadStore = () => { try { return Object.assign(defaults(), JSON.parse(localStorage.getItem(storeKey()) || '{}')); } catch (e) { return defaults(); } };
// older versions kept a logged-in user's data under the bare key: move it to that account once
try {
  if (AUTH.email && localStorage.getItem(storeKey()) === null && localStorage.getItem(KEY) !== null) {
    localStorage.setItem(storeKey(), localStorage.getItem(KEY)); localStorage.removeItem(KEY);
  }
} catch (e) {}
let S = loadStore();
const saveAuth = () => { try { localStorage.setItem('mm_auth', JSON.stringify(AUTH)); } catch (e) {} };
let syncState = 'ok', syncTimer = null, syncBusy = false, syncAgain = false, booting = true;
const cloudOn = () => window.MM_API !== '';
// on the web version nothing is shown until someone is logged in
const locked = () => cloudOn() && !AUTH.token;
async function api(action, body = {}) {
  let r, j;
  try { r = await fetch(window.MM_API || 'api/index.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, token: AUTH.token, ...body }) }); j = await r.json(); }
  catch (e) { const er = new Error("Can't reach the server. Check your internet connection."); er.status = 0; throw er; }
  if (!r.ok) { const er = new Error(j.error || 'Something went wrong'); er.status = r.status; er.data = j; throw er; }
  return j;
}
function setSync(s) { syncState = s; const el = document.getElementById('sync'); if (el) renderSync(el); }
function renderSync(el) {
  if (!cloudOn()) { el.hidden = true; return; } el.hidden = false;
  const m = !AUTH.token ? ['👤', 'Log in'] : ({ ok: ['☁️', 'Saved'], busy: ['☁️', 'Saving…'], wait: ['☁️', 'Unsaved'], off: ['⚠️', 'Offline'], conflict: ['⚠️', 'Conflict'] }[syncState] || ['☁️', 'Saved']);
  el.innerHTML = `${m[0]} <span>${m[1]}</span>`;
}
function scheduleSync() {
  if (!AUTH.token || booting) return;
  AUTH.dirty = true; saveAuth(); setSync('wait');
  clearTimeout(syncTimer); syncTimer = setTimeout(() => pushNow(), 1500);
}
const saveLocal = () => { try { localStorage.setItem(storeKey(), JSON.stringify(S)); } catch (e) {} };
const save = () => { saveLocal(); scheduleSync(); };
// migrate old single-entry debts into the person ledger
function migrateDebts() {
  if (!(S.debts && S.debts.length)) return;
  S.debts.forEach(d => {
    let p = S.people.find(x => x.name.toLowerCase() === d.person.toLowerCase());
    if (!p) { p = { id: uid(), name: d.person, phone: '' }; S.people.push(p); }
    const base = { personId: p.id, amount: d.amount, cur: d.cur, date: d.date, due: d.due || '', note: d.note || '', ts: Date.now() };
    S.ledger.push({ ...base, id: uid(), kind: d.kind === 'debt' ? 'borrowed' : 'lent' });
    if (d.paid) S.ledger.push({ ...base, id: uid(), kind: d.kind === 'debt' ? 'paid' : 'got', note: 'Settled', due: '' });
  });
  S.debts = []; save();
}
migrateDebts();
// older data → multi-currency: keep every saved number, add the new fields
function migrateFx() {
  if (!S.fx || typeof S.fx !== 'object') S.fx = { hist: {} };
  if (!S.fx.hist) S.fx.hist = {};
  if (!Array.isArray(S.pairs) || !S.pairs.length) S.pairs = [['AED', 'INR']];
  if (!(S.pairIdx >= 0 && S.pairIdx < S.pairs.length)) S.pairIdx = 0;
  S.curs = [...new Set([...(Array.isArray(S.curs) ? S.curs : []), ...S.wallets.map(w => w.cur), ...S.pairs.flat(), 'AED', 'INR'])];
  if (!S.pairs[S.pairIdx].includes(S.view)) S.view = S.pairs[S.pairIdx][1];
}
migrateFx();
let tab = 'tx', ym = today().slice(0, 7), txWallet = '';

/* ---------- money maths ---------- */
/* ---------- currencies ---------- */
const CURS = [['AED','UAE Dirham','🇦🇪'],['INR','Indian Rupee','🇮🇳'],['USD','US Dollar','🇺🇸'],['EUR','Euro','🇪🇺'],['GBP','British Pound','🇬🇧'],['SAR','Saudi Riyal','🇸🇦'],['QAR','Qatari Riyal','🇶🇦'],['KWD','Kuwaiti Dinar','🇰🇼'],['BHD','Bahraini Dinar','🇧🇭'],['OMR','Omani Rial','🇴🇲'],['JOD','Jordanian Dinar','🇯🇴'],['CAD','Canadian Dollar','🇨🇦'],['AUD','Australian Dollar','🇦🇺'],['NZD','New Zealand Dollar','🇳🇿'],['SGD','Singapore Dollar','🇸🇬'],['HKD','Hong Kong Dollar','🇭🇰'],['JPY','Japanese Yen','🇯🇵'],['CNY','Chinese Yuan','🇨🇳'],['CHF','Swiss Franc','🇨🇭'],['SEK','Swedish Krona','🇸🇪'],['NOK','Norwegian Krone','🇳🇴'],['DKK','Danish Krone','🇩🇰'],['PLN','Polish Zloty','🇵🇱'],['CZK','Czech Koruna','🇨🇿'],['HUF','Hungarian Forint','🇭🇺'],['RON','Romanian Leu','🇷🇴'],['TRY','Turkish Lira','🇹🇷'],['ZAR','South African Rand','🇿🇦'],['EGP','Egyptian Pound','🇪🇬'],['PKR','Pakistani Rupee','🇵🇰'],['BDT','Bangladeshi Taka','🇧🇩'],['LKR','Sri Lankan Rupee','🇱🇰'],['NPR','Nepalese Rupee','🇳🇵'],['PHP','Philippine Peso','🇵🇭'],['IDR','Indonesian Rupiah','🇮🇩'],['MYR','Malaysian Ringgit','🇲🇾'],['THB','Thai Baht','🇹🇭'],['KRW','South Korean Won','🇰🇷'],['MXN','Mexican Peso','🇲🇽'],['BRL','Brazilian Real','🇧🇷'],['KES','Kenyan Shilling','🇰🇪'],['NGN','Nigerian Naira','🇳🇬']];
const curInfo = c => CURS.find(x => x[0] === c) || [c, c, '💱'];
const pairNow = () => S.pairs[S.pairIdx] || S.pairs[0] || ['AED', 'INR'];
// the other currency of the active pair (what the top switch compares with)
const otherCur = c => { const p = pairNow(); return p.includes(c) ? (p[0] === c ? p[1] : p[0]) : (S.view !== c ? S.view : p[0]); };
const curOpts = sel => { const l = [...new Set([...S.curs, sel].filter(Boolean))]; return l.map(c => [c, c]); };

/* ---------- money maths ----------
   A rate table T holds "units of each currency per 1 USD". Any pair is T[to] / T[from], so every
   currency agrees with every other one (EUR→INR = USD→INR ÷ USD→EUR).
   Old records keep a number `rate` = INR per 1 AED; it is turned into a table when needed. */
const PEG = 3.6725;
const legacyT = r => ({ USD: 1, AED: PEG, INR: PEG * r });
function liveT() {
  const l = S.live;
  if (l.per && l.per.USD) {
    if (l.per.AED && l.per.INR && l.rate > 0 && Math.abs(l.per.INR / l.per.AED - l.rate) > 0.0005) l.per.INR = l.per.AED * l.rate;
    return l.per;
  }
  return legacyT(l.rate || 24.5);
}
const live = liveT;
const legacyRate = T => T.AED && T.INR ? +(T.INR / T.AED).toFixed(4) : null;
function conv(a, from, to, r) {
  if (from === to) return a;
  const T = typeof r === 'number' ? legacyT(r) : (r || liveT()), L = liveT();
  const f = T[from] || L[from], t = T[to] || L[to];
  return f && t ? a * t / f : a;
}
// table for a past date (what was known then, else the nearest earlier day, else today's)
function histT(date) {
  if (!date || date >= today()) return liveT();
  const H = S.fx.hist; let k = date;
  if (!H[k] && !S.rates[k]) { const ks = [...new Set([...Object.keys(H), ...Object.keys(S.rates)])].filter(x => x <= date).sort(); k = ks[ks.length - 1]; }
  let T = k && (H[k] || (S.rates[k] ? legacyT(S.rates[k]) : null)) || liveT();
  if (k && S.rates[k] > 0 && T.AED) T = { ...T, INR: T.AED * S.rates[k] };
  return T;
}
// the table a saved record uses: a snapshot if it has one, else its date's table (with its own AED/INR rate)
function recT(r) { if (r.snap) return r.snap; const T = { ...histT(r.date) }; if (r.rate > 0 && T.AED) T.INR = T.AED * r.rate; return T; }
const isFrozen = t => t.type === 'expense' || t.locked;
const txRate = t => isFrozen(t) ? recT(t) : liveT();
const txVal = t => conv(t.amount, t.cur, S.view, txRate(t));
const nfs = {};
const fmt = (n, cur = S.view) => {
  let f = nfs[cur];
  if (!f) { try { f = nfs[cur] = new Intl.NumberFormat(cur === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol' }); } catch (e) { f = nfs[cur] = { format: v => cur + ' ' + v.toFixed(2) }; } }
  return f.format(Number(n)).replace(/ /g, ' ');
};
const symOf = c => fmt(0, c).replace(/[\d.,\s-]/g, '') || c;
const r2 = n => (Math.round(n * 100) / 100).toFixed(2);
const fmtN = x => String(+Number(x).toFixed(x >= 1 ? 4 : 6));            // a rate as typed in a field
const fmtRate = x => x >= 100 ? x.toFixed(2) : x >= 1 ? x.toFixed(4) : x.toFixed(6);
const pairRate = (from, to, date) => from === to ? 1 : conv(1, from, to, histT(date));
// table in which 1 `from` = r `to` on a date (what the user typed in a rate field)
function prT(from, to, r, date) { const T = { ...histT(date) }; if (from !== to && r > 0) T[to] = (T[from] || liveT()[from]) * r; return T; }
const isAI = (a, b) => (a === 'AED' && b === 'INR') || (a === 'INR' && b === 'AED');
const histHas = (d, a, b) => { const H = S.fx.hist[d]; return d >= today() || (H && H[a] && H[b]) || (S.rates[d] && isAI(a, b)); };
// put today's/that day's rate on a record. A typed rate that differs from the known one is kept with the record.
function stamp(rec, from, to, r, extra = []) {
  const T0 = histT(rec.date);
  if (rec.date < today() && !S.fx.hist[rec.date] && !S.rates[rec.date]) S.fx.hist[rec.date] = { ...T0 };
  const T = { ...T0 }, base = from === to ? 1 : conv(1, from, to, T0);
  if (from !== to && r > 0 && fmtN(r) !== fmtN(base)) T[to] = (T[from] || liveT()[from]) * r;
  rec.rate = legacyRate(T) || undefined;
  if ([from, to, ...extra].some(c => c !== 'AED' && c !== 'INR')) {
    const keep = new Set(['USD', 'AED', 'INR', from, to, ...extra, ...S.pairs.flat()]); rec.snap = {};
    keep.forEach(c => { const v = T[c] || liveT()[c]; if (v) rec.snap[c] = +Number(v).toPrecision(9); });
  } else delete rec.snap;
  return rec;
}
function rateFor(date) { return legacyRate(histT(date)) || S.live.rate; }   // INR per 1 AED, kept for older data

/* ---------- rate for a past date ---------- */
const wanted = () => [...new Set(['AED', 'INR', ...S.curs, ...S.pairs.flat(), ...S.wallets.map(w => w.cur)])];
// all currencies for one past day in a single call; returns 1 `from` in `to`, or null
async function fetchRateForDate(date, from = 'AED', to = 'INR') {
  if (!histHas(date, from, to)) {
    const srcs = [`https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/usd.json`, `https://${date}.currency-api.pages.dev/v1/currencies/usd.json`];
    for (const u of srcs) {
      try {
        const j = (await (await fetch(u)).json()).usd, per = { USD: 1 };
        CURS.forEach(([c]) => { const v = Number(j[c.toLowerCase()]); if (v > 0) per[c] = v; });
        if (per.AED && per.INR) { S.fx.hist[date] = { ...(S.fx.hist[date] || {}), ...per }; saveLocal(); break; }
      } catch (e) {}
    }
  }
  return histHas(date, from, to) ? pairRate(from, to, date) : null;
}

/* ---------- live rate ---------- */
async function fetchRate(force, fill) {
  const covered = () => wanted().every(c => liveT()[c]);
  if (S.live.manual && S.live.date === today() && !force && covered()) { S.rates[today()] = S.live.rate; saveLocal(); return; }
  // offline: keep using the last known rate without asking
  if (!navigator.onLine) { if (force) toast('You are offline. Using the last known rate.'); render(); return false; }
  const fresh = S.live.date === today() && S.live.ts && Date.now() - S.live.ts < 30 * 60 * 1000;
  if (!force && fresh && !S.live.manual && covered()) return;
  const done = (got, source) => {
    // adding a currency must not overwrite a rate you typed today: only the new ones are filled in
    const keep = fill && S.live.manual && S.live.date === today();
    const per = keep ? { ...got, ...liveT(), USD: 1 } : { ...(S.live.per || {}), ...got, USD: 1 };
    S.live = keep ? { ...S.live, per } : { per, rate: legacyRate(per) || S.live.rate, date: today(), manual: false, source, ts: Date.now() };
    S.fx.hist[today()] = { ...per }; if (S.live.rate) S.rates[today()] = S.live.rate; saveLocal(); render(); return true;
  };
  const wantWise = cloudOn() && (S.rateSource || 'wise') === 'wise';
  if (wantWise) {
    try {
      const j = await api('rates', { curs: wanted(), pairs: S.pairs });
      if (j.per && Object.keys(j.per).length > 2) {
        const per = { ...j.per };
        // the exact Wise rate of each pair you chose wins over the cross rate
        S.pairs.forEach(([a, b]) => { const d = j.direct && j.direct[a + '>' + b]; if (d > 0 && per[a]) per[b] = per[a] * d; });
        return done(per, 'Wise');
      }
    } catch (e) {}
  }
  const srcs = [
    ['https://open.er-api.com/v6/latest/USD', j => j.rates],
    ['https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json', j => Object.fromEntries(Object.entries(j.usd).map(([k, v]) => [k.toUpperCase(), v]))]
  ];
  for (const [u, pick] of srcs) {
    try {
      const rates = pick(await (await fetch(u)).json()), per = { USD: 1 };
      wanted().forEach(c => { if (Number(rates[c]) > 0) per[c] = Number(rates[c]); });
      if (per.AED && per.INR) { if (wantWise) toast('Wise rate is unavailable right now. Using the market rate.'); return done(per, 'Market'); }
    } catch (e) {}
  }
  S.rates[today()] = S.rates[today()] || S.live.rate; saveLocal();
  render(); rateSheet(); return false;
}

// set one pair by hand for today (the other currencies keep their last rates)
function setManualRate(from, to, r) {
  const per = { ...liveT() }; per[to] = per[from] * r;
  S.live = { per, rate: legacyRate(per) || S.live.rate, date: today(), manual: true, source: 'Manual', ts: Date.now() };
  S.fx.hist[today()] = { ...per }; if (S.live.rate) S.rates[today()] = S.live.rate;
}

let rateAsked = false;
function rateSheet() {
  if (locked() || rateAsked || !$('#modal').hidden) return; rateAsked = true;
  const [a, b] = pairNow(), cur = conv(1, a, b, liveT());
  sheet(`<h3>Set today's ${a} → ${b} rate</h3><div class="hint" style="margin:0">This version cannot look the rate up by itself. Open Wise, read the rate, and type it here. It takes a few seconds and applies to today only; old expenses never change.</div>
    <a class="btn" style="display:block;text-align:center;text-decoration:none;margin-top:12px" href="https://wise.com/in/currency-converter/${a.toLowerCase()}-to-${b.toLowerCase()}-rate" target="_blank" rel="noopener">Open the Wise rate page ↗</a>
    <label>1 ${a} = ? ${b}</label><input id="rs_v" type="number" step="any" inputmode="decimal" value="${fmtN(cur)}">
    <div class="btns"><button class="btn" data-x="later">Later</button><button class="btn p" data-x="ok">Save rate</button></div>`);
  const sh = $('#sheet'); sh.oninput = null;
  sh.onclick = e => {
    const x = e.target.dataset.x; if (!x) return;
    if (x === 'later') return closeSheet();
    const r = parseFloat($('#rs_v').value); if (!(r > 0)) return toast('Enter a valid rate');
    setManualRate(a, b, r); save(); closeSheet(); render(); toast("Today's rate saved");
  };
  sh.onkeydown = e => { if (e.key === 'Enter') sh.querySelector('[data-x=ok]').click(); };
}

/* ---------- helpers ---------- */
function ask(b) {
  if (b.dataset.armed) return true;
  b.dataset.armed = '1'; const t = b.textContent; b.textContent = 'Tap again to confirm';
  setTimeout(() => { delete b.dataset.armed; b.textContent = t; }, 4000); return false;
}
function toast(m) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 3200); }
function monthLabel(s) { const [y, m] = s.split('-'); return new Date(y, m - 1, 1).toLocaleString('en', { month: 'long', year: 'numeric' }); }
function shiftMonth(s, d) { const [y, m] = s.split('-').map(Number); const x = new Date(y, m - 1 + d, 1); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; }
const monthTx = m => S.tx.filter(t => t.date.startsWith(m)).sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);
const sumBy = (list, type) => list.filter(t => t.type === type).reduce((a, t) => a + txVal(t), 0);
const walletName = id => (S.wallets.find(w => w.id === id) || { name: '—' }).name;

/* ---------- theme ---------- */
const ACCENTS = ['#2fb44a', '#2b7de9', '#7c4dff', '#e5484d', '#f59e0b', '#14b8a6', '#ec4899', '#0ea5e9', '#f97316', '#64748b', '#111827', '#84cc16'];
function lum(hex) {
  const n = parseInt(hex.slice(1), 16), c = [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); });
  return .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
}
function applyTheme() {
  const t = S.theme || { mode: 'auto', accent: '#2fb44a' }, r = document.documentElement;
  if (t.mode === 'auto') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', t.mode);
  const on = lum(t.accent) > .38 ? '#111' : '#fff';
  r.style.setProperty('--accent', t.accent); r.style.setProperty('--on-accent', on);
  try { localStorage.setItem('mm_theme', JSON.stringify({ mode: t.mode, accent: t.accent, on })); } catch (e) {}
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t.accent;
  const b = $('#themeBtn'); if (b) b.textContent = { auto: '🌓', light: '☀️', dark: '🌙' }[t.mode];
}

/* ---------- animated numbers & charts ---------- */
const lastVals = {};
function cnt(key, v, tag = 'b') { return `<${tag} class="cnt" data-k="${key}" data-v="${v}">${fmt(v)}</${tag}>`; }
function animateCounts() {
  const rm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.querySelectorAll('.cnt').forEach(el => {
    const to = +el.dataset.v, k = el.dataset.k + '|' + S.view, from = lastVals[k] ?? 0; lastVals[k] = to;
    if (rm || from === to) return;
    const t0 = performance.now(), D = 700;
    const step = t => { const p = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - p, 3); el.textContent = fmt(from + (to - from) * e); if (p < 1 && el.isConnected) requestAnimationFrame(step); else el.textContent = fmt(to); };
    requestAnimationFrame(step);
  });
}
function hero(label, key, val, a, b, extra = '') {
  return `<div class="hero"><small>${label}</small><span class="big">${cnt(key, val, 'span')}</span>${extra}${a ? `<div class="pair"><div class="pl"><small>${a[0]}</small>${cnt(key + 'a', a[1])}</div><div class="pl"><small>${b[0]}</small>${cnt(key + 'b', b[1])}</div></div>` : ''}</div>`;
}
const PAL = ['#5b8cff', '#ff6b70', '#f5a524', '#34c38f', '#a66cff', '#14b8a6', '#ec4899', '#8a94a6'];
function donut(items, total, label) {
  const R = 54, C = 2 * Math.PI * R; let off = 0;
  const segs = items.map(it => { const len = it.value / total * C; const c = `<circle class="seg" r="${R}" cx="70" cy="70" fill="none" stroke="${it.color}" stroke-width="18" data-len="${len}" data-c="${C}" stroke-dasharray="0 ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"><title>${esc(it.name)}: ${fmt(it.value)}</title></circle>`; off += len; return c; }).join('');
  return `<svg viewBox="0 0 140 140" class="donut" role="img" aria-label="${esc(label)}"><circle r="${R}" cx="70" cy="70" fill="none" stroke="var(--line)" stroke-width="18"/>${segs}<text x="70" y="66" text-anchor="middle" class="dt1">${esc(label)}</text><text x="70" y="83" text-anchor="middle" class="dt2">${fmt(total)}</text></svg>`;
}
function animateDonuts() {
  const go = () => document.querySelectorAll('.donut .seg').forEach(c => { const l = +c.dataset.len, C = +c.dataset.c, gap = l > 6 ? 2 : 0; c.setAttribute('stroke-dasharray', `${Math.max(0, l - gap)} ${C - l + gap}`); });
  requestAnimationFrame(() => requestAnimationFrame(go));
}
const ILLU = '<svg viewBox="0 0 120 90" fill="none"><rect x="14" y="26" width="92" height="52" rx="12" fill="var(--card2)" stroke="var(--line)" stroke-width="2"/><path d="M14 40h92" stroke="var(--line)" stroke-width="2"/><rect x="72" y="50" width="34" height="19" rx="9.5" fill="var(--accent)"/><circle cx="83" cy="59.5" r="3" fill="var(--on-accent)"/><circle cx="36" cy="14" r="8" fill="var(--amber)"/><circle cx="60" cy="9" r="5" fill="var(--accent)" opacity=".55"/></svg>';

/* ---------- icons ---------- */
function ico(str) {
  str = str || 'e:📦';
  if (str.startsWith('i:')) return `<img src="${esc(str.slice(2))}" alt="">`;
  if (str.startsWith('b:')) { const b = BANKS.find(x => x[0] === str.slice(2)); if (b) return `<span class="bk${b[1].length > 3 ? ' s' : ''}" style="background:${b[3]};color:${b[4]}">${esc(b[1])}</span>`; }
  return esc(str.replace(/^e:/, ''));
}
function importImage(file, cb) {
  const fr = new FileReader();
  fr.onload = () => {
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = 96; const x = c.getContext('2d'), m = Math.min(im.width, im.height) || 1;
      x.drawImage(im, (im.width - m) / 2, (im.height - m) / 2, m, m, 0, 0, 96, 96); cb('i:' + c.toDataURL('image/png'));
    };
    im.onerror = () => toast('Could not read that image');
    im.src = fr.result;
  };
  fr.readAsDataURL(file);
}

/* ---------- category tree ---------- */
const catById = id => S.cats.find(c => c.id === id);
const kids = (pid, kind) => S.cats.filter(c => (c.parentId || null) === (pid || null) && (!kind || c.kind === kind));
function catPath(id) { const out = []; let c = catById(id), n = 0; while (c && n++ < 30) { out.unshift(c.name); c = catById(c.parentId); } return out; }
const catPathStr = id => catPath(id).join(' › ') || 'Choose category';
function descIds(id) { return [id].concat(...kids(id).map(k => descIds(k.id))); }
function ensureRoot(kind) {
  if (!kids(null, kind).length) S.cats.push({ id: uid(), parentId: null, kind, name: 'Other', icon: 'e:📦' });
  return kids(null, kind).find(c => c.name === 'Other') || kids(null, kind)[0];
}
function seedCats() {
  const add = (kind, list, pid) => list.forEach(([name, em, ch]) => { const id = uid(); S.cats.push({ id, parentId: pid, kind, name, icon: 'e:' + em }); if (ch) add(kind, ch, id); });
  add('expense', SEED.expense, null); add('income', SEED.income, null);
}
function migrateCats() {
  if (!S.cats.length) seedCats();
  S.tx.forEach(t => {
    if (t.catId && catById(t.catId)) return;
    let c = S.cats.find(x => x.kind === t.type && !x.parentId && x.name === t.cat);
    if (!c) { c = { id: uid(), parentId: null, kind: t.type, name: t.cat || 'Other', icon: 'e:📦' }; S.cats.push(c); }
    t.catId = c.id;
  });
  ensureRoot('expense'); ensureRoot('income'); save();
}
const txCat = t => catById(t.catId) || { name: t.cat || 'Other', icon: 'e:📦' };

/* ---------- header ---------- */
function renderTop() {
  const l = S.live, [pa, pb] = pairNow();
  if (!pairNow().includes(S.view)) S.view = pb;
  const stale = l.date !== today(), r = conv(1, pa, pb, liveT());
  $('#rateChip').innerHTML = stale ? `⚠ Rate <b>${symOf(pb)}${fmtRate(r)}</b> is old · tap to set today's` : `1 ${pa} = <b>${symOf(pb)}${fmtRate(r)}</b> · ${l.manual ? (l.source && l.source !== 'Manual' ? l.source : 'manual') : (l.source || 'today')}`;
  const vs = $('#viewSwitch'), sig = pa + pb + S.pairs.length;
  if (vs.dataset.sig !== sig) {
    vs.dataset.sig = sig;
    vs.innerHTML = `<i class="pill"></i><button data-cur="${pa}">${pa}</button><button data-cur="${pb}">${pb}</button>`;
    const ps = $('#pairSel'); ps.hidden = S.pairs.length < 2;
    ps.innerHTML = S.pairs.map((p, i) => `<option value="${i}"${i === S.pairIdx ? ' selected' : ''}>${p[0]} / ${p[1]}</option>`).join('');
  }
  vs.dataset.side = S.view === pb ? 'b' : 'a';
  document.querySelectorAll('#viewSwitch button').forEach(b => b.classList.toggle('on', b.dataset.cur === S.view));
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  { const sy = $('#sync'); if (sy) renderSync(sy); }
  $('#fab').style.display = ['tx', 'debts', 'wallets', 'cats'].includes(tab) ? '' : 'none';
}

/* ---------- views ---------- */
function monthNav() {
  return `<div class="mnav"><button data-a="pm">‹</button><b>${monthLabel(ym)}</b><button data-a="nm">›</button></div>`;
}
// cash balance at the start of month m: wallet starting balances + everything dated before it
// "cash" = any wallet that is not a credit card. Card spending leaves a cash wallet only when the bill is paid.
const walletOf = id => S.wallets.find(w => w.id === id);
const isCashId = id => { const w = walletOf(id); return !!w && !isCard(w); };
const onCard = t => isCard(walletOf(t.wallet));
// card bill payments taken from cash wallets, in the viewed currency
const billsPaid = list => list.filter(x => isCashId(x.from)).reduce((a, x) => a + conv(conv(x.amount, x.cur, walletOf(x.from).cur, recT(x)), walletOf(x.from).cur, S.view, live()), 0);
function openingBalance(m) {
  const start = m + '-01', r = live(); let b = S.wallets.filter(w => !isCard(w)).reduce((a, w) => a + conv(+w.initial || 0, w.cur, S.view, r), 0);
  S.tx.filter(t => t.date < start && !onCard(t)).forEach(t => b += (t.type === 'income' ? 1 : -1) * txVal(t));
  S.loans.filter(l => isCashId(l.wallet) && l.date < start).forEach(l => b += (l.kind === 'lent' ? -1 : 1) * conv(l.amount, l.cur, S.view, r));
  S.pays.filter(y => isCashId(y.wallet) && y.date < start).forEach(y => { const l = S.loans.find(x => x.id === y.loanId); b += (l && l.kind === 'lent' ? 1 : -1) * conv(y.amount, y.cur, S.view, r); });
  return b - billsPaid(S.transfers.filter(x => x.date < start));
}
// credit cards for one month, shown separately from the wallets balance
function cardMonth(m) {
  const cards = S.wallets.filter(isCard); if (!cards.length) return null;
  const view = (v, w) => conv(v, w.cur, S.view, live());
  let open = 0, close = 0, paid = 0;
  cards.forEach(w => {
    open += view(-walletBal(w, m + '-00'), w); close += view(-walletBal(w, m + '-31'), w);
    S.transfers.filter(x => x.to === w.id && x.date.startsWith(m)).forEach(x => paid += view(conv(x.amount, x.cur, w.cur, recT(x)), w));
  });
  // starting amounts are undated, so they are part of the opening figure
  return { open, close, paid, spent: close - open + paid };
}
function cardMonthBox(m) {
  const c = cardMonth(m); if (!c) return '';
  return `<div class="card cardsum"><h3 style="margin:0 0 6px">💳 Credit card closing balance</h3>
    <div class="srow"><span>Owed at start of month</span><b>${fmt(c.open)}</b></div>
    <div class="srow"><span>＋ Spent on cards</span><b>${fmt(c.spent)}</b></div>
    <div class="srow"><span>− Bills paid</span><b>${fmt(c.paid)}</b></div>
    <div class="srow" style="border-top:1px solid var(--line);margin-top:4px;padding-top:8px"><span><b>${c.close < -0.005 ? 'In credit' : 'Closing owed'}</b></span><b class="${c.close > 0.005 ? 'exp' : 'inc'}">${fmt(Math.abs(c.close))}</b></div></div>`;
}
function monthLoanItems(m) {
  const pn = id => (S.people.find(p => p.id === id) || { name: '?' }).name;
  const items = [];
  S.loans.filter(l => l.date.startsWith(m)).forEach(l => items.push({ k: 'loan', id: l.id, wallet: l.wallet, date: l.date, ts: l.ts || 0, personId: l.personId, flow: l.kind === 'lent' ? -1 : 1,
    amount: l.amount, cur: l.cur, icon: l.kind === 'lent' ? '📤' : '📥', title: (l.kind === 'lent' ? 'Loan given · ' : 'Debt taken · ') + pn(l.personId), sub: [l.title, l.wallet && walletName(l.wallet), l.note].filter(Boolean).join(' · ') }));
  S.pays.filter(y => y.date.startsWith(m)).forEach(y => {
    const l = S.loans.find(x => x.id === y.loanId); if (!l) return; const lent = l.kind === 'lent';
    items.push({ k: 'pay', id: y.id, wallet: y.wallet, date: y.date, ts: y.ts || 0, personId: l.personId, flow: lent ? 1 : -1, amount: y.amount, cur: y.cur, icon: lent ? '✅' : '💸',
      title: (lent ? 'Received from ' : 'Paid to ') + pn(l.personId), sub: [loanName(l), y.wallet && walletName(y.wallet), y.note].filter(Boolean).join(' · ') });
  });
  return items;
}
function walletChips() {
  if (S.wallets.length < 2) return '';
  return `<div class="chips tabs"><button data-a="wf" data-id="" class="${txWallet ? '' : 'on'}">All wallets</button>`
    + S.wallets.map(w => `<button data-a="wf" data-id="${w.id}" class="${txWallet === w.id ? 'on' : ''}">${isCard(w) ? '💳 ' : ''}${esc(w.name)}</button>`).join('') + '</div>';
}
function vTxWallet(w) {
  const inW = x => x.wallet === w.id, list = monthTx(ym).filter(inW), inc = sumBy(list, 'income'), exp = sumBy(list, 'expense');
  const li = monthLoanItems(ym).filter(inW), liv = x => conv(x.amount, x.cur, S.view, live());
  const moves = S.transfers.filter(x => x.date.startsWith(ym) && (x.from === w.id || x.to === w.id));
  const v = b => conv(b, w.cur, S.view, live());
  const open = v(walletBal(w, ym + '-00')), close = v(walletBal(w, ym + '-31'));
  const note = `<div class="carry">↩ Opening <b>${fmt(open)}</b> · wallet currency ${w.cur}</div>`;
  let h = dueBanner() + monthNav() + walletChips() + hero(isCard(w) ? 'Card balance (negative = owed)' : esc(w.name) + ' closing balance', 'tb', close, ['Income ↑', inc], ['Expense ↓', exp], note);
  const items = [...list.map(t => ({ k: 'tx', t, date: t.date, ts: t.ts || 0 })), ...li, ...moves.map(x => ({ k: 'xfer', x, date: x.date, ts: x.ts || 0 }))].sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);
  if (!items.length) return h + `<div class="card empty">${ILLU}<br>No transactions in ${esc(w.name)} this month.</div>`;
  let cur = '', body = '';
  items.forEach(it => {
    if (it.date !== cur) { cur = it.date; body += `<div class="day"><span>${new Date(cur + 'T00:00').toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' })}</span><span></span></div>`; }
    if (it.k === 'xfer') {
      const x = it.x, inn = x.to === w.id, val = conv(x.amount, x.cur, S.view, recT(x));
      body += `<div class="row" data-a="xfer" data-id="${x.id}"><div class="ico">💳</div><div class="m"><div><span class="nm">Card payment · ${esc(walletName(x.to))}</span></div><small>${esc([walletName(x.from) + ' → ' + walletName(x.to), x.note].filter(Boolean).join(' · '))}</small></div>
        <div class="a"><b class="${inn ? 'inc' : 'exp'}">${inn ? '+' : '−'}${fmt(val)}</b></div></div>`;
    } else if (it.k !== 'tx') {
      body += `<div class="row" data-a="${it.k === 'loan' ? 'ploan' : 'ppay'}" data-id="${it.id}" data-pid="${it.personId}"><div class="ico">${it.icon}</div><div class="m"><div><span class="nm">${esc(it.title)}</span></div><small>${esc(it.sub)}</small></div>
        <div class="a"><b class="${it.flow > 0 ? 'inc' : 'exp'}">${it.flow > 0 ? '+' : '−'}${fmt(liv(it))}</b></div></div>`;
    } else {
      const t = it.t;
      body += `<div class="row" data-a="edit" data-id="${t.id}"><div class="ico">${ico(txCat(t).icon)}</div><div class="m"><div><span class="nm">${esc(txCat(t).name)}</span></div><small>${esc([catPath(t.catId).slice(0, -1).join(' › '), t.note].filter(Boolean).join(' · '))}</small></div>
        <div class="a"><b class="${t.type === 'income' ? 'inc' : 'exp'}">${t.type === 'income' ? '+' : '−'}${fmt(txVal(t))}</b></div></div>`;
    }
  });
  return h + `<div class="card">${body}</div>`;
}
function vTx() {
  if (txWallet) { const w = walletOf(txWallet); if (w) return vTxWallet(w); txWallet = ''; }
  const list = monthTx(ym), inc = sumBy(list, 'income'), exp = sumBy(list, 'expense');
  const li = monthLoanItems(ym), liv = x => conv(x.amount, x.cur, S.view, live());
  const out = li.filter(x => x.flow < 0).reduce((a, x) => a + liv(x), 0), inn = li.filter(x => x.flow > 0).reduce((a, x) => a + liv(x), 0);
  const carry = S.carry !== false, open = carry ? openingBalance(ym) : 0, loanNet = li.filter(x => isCashId(x.wallet)).reduce((a, x) => a + x.flow * liv(x), 0);
  const cashList = list.filter(t => !onCard(t)), cardExp = sumBy(list.filter(onCard), 'expense'), bills = billsPaid(S.transfers.filter(x => x.date.startsWith(ym)));
  const closing = open + sumBy(cashList, 'income') - sumBy(cashList, 'expense') + loanNet - bills;
  const hasCards = S.wallets.some(isCard);
  const note = (carry ? `<div class="carry">↩ Brought forward <b class="cnt" data-k="to" data-v="${open}">${fmt(open)}</b></div>` : '')
    + (cardExp > 0.005 ? `<div class="carry">💳 Expense on cards ${fmt(cardExp)} · not taken from wallets</div>` : '')
    + (bills > 0.005 ? `<div class="carry">💳 Card bills paid from wallets −${fmt(bills)}</div>` : '');
  const label = hasCards ? (carry ? 'Wallets closing balance' : 'Wallets balance this month') : (carry ? 'Closing balance' : 'Balance this month');
  let h = dueBanner() + monthNav() + walletChips() + hero(label, 'tb', closing, ['Income ↑', inc], ['Expense ↓', exp], note) + cardMonthBox(ym)
    + (li.length ? `<div class="hint" style="margin:-4px 0 14px">🤝 Loans &amp; debts this month: money out <b>${fmt(out)}</b> · money in <b>${fmt(inn)}</b> (not income or expense; included in the balance when a wallet is chosen)</div>` : '');
  const moves = S.transfers.filter(x => x.date.startsWith(ym)).map(x => ({ k: 'xfer', x, date: x.date, ts: x.ts || 0 }));
  const items = [...list.map(t => ({ k: 'tx', t, date: t.date, ts: t.ts || 0 })), ...li, ...moves].sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);
  if (!items.length) return h + `<div class="card empty">${ILLU}<br>No transactions this month.<br>Tap ＋ to add your first one.</div>`;
  let cur = '', body = '';
  items.forEach(it => {
    if (it.date !== cur) {
      cur = it.date;
      const day = list.filter(x => x.date === cur);
      body += `<div class="day"><span>${new Date(cur + 'T00:00').toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' })}</span><span>${day.length ? fmt(day.reduce((a, x) => a + (x.type === 'income' ? 1 : -1) * txVal(x), 0)) : ''}</span></div>`;
    }
    if (it.k === 'xfer') {
      const x = it.x;
      body += `<div class="row" data-a="xfer" data-id="${x.id}"><div class="ico">💳</div><div class="m"><div><span class="nm">Card payment · ${esc(walletName(x.to))}</span></div><small>${esc([walletName(x.from) + ' → ' + walletName(x.to), x.note].filter(Boolean).join(' · '))}</small></div>
        <div class="a"><b>${fmt(x.amount, x.cur)}</b></div></div>`;
      return;
    }
    if (it.k !== 'tx') {
      const v = liv(it), sub = it.cur === S.view ? '' : fmt(it.amount, it.cur);
      body += `<div class="row" data-a="${it.k === 'loan' ? 'ploan' : 'ppay'}" data-id="${it.id}" data-pid="${it.personId}">
        <div class="ico">${it.icon}</div><div class="m"><div><span class="nm">${esc(it.title)}</span><span class="tag lock" style="background:#2b7de922;color:var(--blue)">🤝 ${it.k === 'loan' ? 'loan' : 'payment'}</span></div><small>${esc(it.sub)}</small></div>
        <div class="a"><b class="${it.flow > 0 ? 'inc' : 'exp'}">${it.flow > 0 ? '+' : '−'}${fmt(v)}</b>${sub ? `<small>${sub}</small>` : ''}</div></div>`;
      return;
    }
    const t = it.t, sign = t.type === 'income' ? '+' : '−';
    const sub = t.cur === S.view ? '' :
      isFrozen(t) ? `${fmt(t.amount, t.cur)} @ ${fmtRate(conv(1, t.cur, S.view, recT(t)))}` : `${fmt(t.amount, t.cur)} @ live ${fmtRate(conv(1, t.cur, S.view, liveT()))}`;
    body += `<div class="row" data-a="edit" data-id="${t.id}">
      <div class="ico">${ico(txCat(t).icon)}</div>
      <div class="m"><div><span class="nm">${esc(txCat(t).name)}</span><span class="tag ${isFrozen(t) ? 'lock' : 'live'}">${isFrozen(t) ? '🔒 locked' : '↻ live'}</span></div><small>${esc([catPath(t.catId).slice(0, -1).join(' › '), t.note || walletName(t.wallet)].filter(Boolean).join(' · '))}</small></div>
      <div class="a"><b class="${t.type === 'income' ? 'inc' : 'exp'}">${sign}${fmt(txVal(t))}</b>${sub ? `<small>${sub}</small>` : ''}</div></div>`;
  });
  return h + `<div class="card">${body}</div>`;
}
function walletBal(w, upTo) {
  // balance in wallet's own currency, optionally as it stood at the end of a date
  let b = +w.initial || 0;
  const by = x => !upTo || x.date <= upTo;
  S.tx.filter(t => t.wallet === w.id && by(t)).forEach(t => b += (t.type === 'income' ? 1 : -1) * conv(t.amount, t.cur, w.cur, txRate(t)));
  S.loans.filter(l => l.wallet === w.id && by(l)).forEach(l => b += (l.kind === 'lent' ? -1 : 1) * conv(l.amount, l.cur, w.cur, recT(l)));
  S.pays.filter(p => p.wallet === w.id && by(p)).forEach(p => { const l = S.loans.find(x => x.id === p.loanId); b += (l && l.kind === 'lent' ? 1 : -1) * conv(p.amount, p.cur, w.cur, recT(p)); });
  // card bill payments move money between two wallets; they are neither income nor expense
  S.transfers.filter(by).forEach(x => { const v = conv(x.amount, x.cur, w.cur, recT(x)); if (x.from === w.id) b -= v; if (x.to === w.id) b += v; });
  return b;
}
/* ---------- credit cards ---------- */
// a card's balance is negative while money is owed on it
const isCard = w => !!w && w.kind === 'card';
function cardInfo(w, bal = walletBal(w)) {
  const limit = +w.limit || 0, owed = Math.max(0, -bal), available = limit + bal;
  const used = limit ? owed / limit : 0;
  return { limit, owed, available, used, over: owed > limit + 0.005, color: owed > limit + 0.005 ? 'red' : used >= 0.8 ? 'amber' : 'green' };
}
// card balance if this expense were saved (editing: the old version of the entry is taken out first)
function cardAfter(w, rec, oldTx) {
  const effect = t => (t.type === 'income' ? 1 : -1) * conv(t.amount, t.cur, w.cur, t.snap || (t.rate ? recT(t) : liveT()));
  let b = walletBal(w); if (oldTx && oldTx.wallet === w.id) b -= (oldTx.type === 'income' ? 1 : -1) * conv(oldTx.amount, oldTx.cur, w.cur, txRate(oldTx));
  return cardInfo(w, b + effect(rec));
}
/* ---------- card due date reminder ---------- */
// the due date in a given month; day 31 means the last day of shorter months
function dueOn(y, m, day) { const first = new Date(y, m - 1, 1), len = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate(); return `${first.getFullYear()}-${pad(first.getMonth() + 1)}-${pad(Math.min(day, len))}`; }
function nextDue(day, now) { const [y, m] = now.split('-').map(Number), d = dueOn(y, m, day); return d >= now ? d : dueOn(y, m + 1, day); }
function prevDue(day, now) { const [y, m] = now.split('-').map(Number), d = dueOn(y, m, day); return d < now ? d : dueOn(y, m - 1, day); }
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
// the latest bill: it includes everything dated up to and on the bill day
function cardBill(w, now = today()) {
  const bd = +w.billDay; if (!isCard(w) || !bd) return null;
  const [y, m] = now.split('-').map(Number), thisMonth = dueOn(y, m, bd);
  const last = thisMonth <= now ? thisMonth : dueOn(y, m - 1, bd), [ly, lm] = last.split('-').map(Number);
  const amount = cardInfo(w, walletBal(w, last)).owed;
  const paidSince = S.transfers.filter(x => x.to === w.id && x.date > last && x.date <= now).reduce((a, x) => a + conv(x.amount, x.cur, w.cur, recT(x)), 0)
    + S.tx.filter(t => t.wallet === w.id && t.type === 'income' && t.date > last && t.date <= now).reduce((a, t) => a + conv(t.amount, t.cur, w.cur, txRate(t)), 0);
  const remaining = Math.max(0, r2n(amount - paidSince)), unbilled = Math.max(0, r2n(cardInfo(w, walletBal(w, now)).owed - remaining));
  let due = null;
  if (+w.dueDay) { due = dueOn(ly, lm, +w.dueDay); if (due <= last) due = dueOn(ly, lm + 1, +w.dueDay); }
  return { last, next: dueOn(ly, lm + 1, bd), amount, remaining, unbilled, due };
}
function cardDue(w, now = today()) {
  const day = +w.dueDay; if (!isCard(w) || !day) return null;
  const bill = cardBill(w, now);
  if (bill) {
    const days = daysBetween(now, bill.due), late = days < 0;
    const show = bill.remaining > 0.005 && w.doneFor !== bill.due && (late ? days >= -7 && (w.dueSince || '') <= bill.due : days <= (w.remindDays ?? 3));
    return { next: bill.due, days, paid: bill.remaining <= 0.005, alert: show ? { late, date: bill.due, owed: bill.remaining, billed: true } : null };
  }
  const next = nextDue(day, now), prev = prevDue(day, now), owed = cardInfo(w).owed;
  const paidAfter = d => S.transfers.some(x => x.to === w.id && x.date > d && x.date <= now);
  const info = { next, days: daysBetween(now, next), paid: paidAfter(prev), alert: null };
  // missed: shown for a week, only if money was already owed on that date and no payment was recorded
  if (daysBetween(prev, now) <= 7 && (w.dueSince || '') <= prev && w.doneFor !== prev && owed > 0.005
      && cardInfo(w, walletBal(w, prev)).owed > 0.005 && !paidAfter(prevDue(day, prev))) info.alert = { late: true, date: prev, owed };
  else if (owed > 0.005 && info.days <= (w.remindDays ?? 3) && !info.paid && w.doneFor !== next) info.alert = { late: false, date: next, owed };
  return info;
}
const inDays = n => n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`;
function dueBanner() {
  return S.wallets.map(w => {
    const d = cardDue(w), a = d && d.alert; if (!a) return '';
    return `<div class="card due" style="border:2px solid var(--${a.late ? 'red' : 'amber'})"><h3 style="margin:0 0 4px">${a.late ? '⚠' : '⏰'} ${esc(w.name)}: ${a.late ? 'payment was due ' + fd(a.date) : 'payment due ' + inDays(d.days)}</h3>
      <div class="hint" style="margin:0">Due date <b>${fd(a.date)}</b> · ${a.billed ? 'left to pay on the bill' : 'owed now'} <b>${fmt(a.owed, w.cur)}</b></div>
      <div class="btns"><button class="btn" data-a="duedone" data-id="${w.id}" data-d="${a.date}">Done for this month</button><button class="btn p" data-a="paycard" data-id="${w.id}">Pay now</button></div></div>`;
  }).join('');
}
function dueLine(w) {
  const b = cardBill(w);
  if (b) return `<div class="billbox"><div class="srow"><span>🧾 Bill of ${fd(b.last)}</span><b>${fmt(b.amount, w.cur)}</b></div>
    <div class="srow"><span>Left to pay${b.due ? ' · due ' + fd(b.due) : ''}</span><b class="${b.remaining > 0.005 ? 'exp' : 'inc'}">${b.remaining > 0.005 ? fmt(b.remaining, w.cur) : 'Paid ✓'}</b></div>
    <div class="srow"><span>Unbilled (next bill ${fd(b.next)})</span><b>${fmt(b.unbilled, w.cur)}</b></div></div>`;
  const d = cardDue(w); if (!d) return '';
  return `<small style="display:block;color:var(--mut)">📅 Next due ${fd(d.next)} · ${inDays(d.days)}${d.paid ? ' · payment recorded' : ''}</small>`;
}
function paySheetCard(cardId, id) {
  const old = S.transfers.find(x => x.id === id), card = S.wallets.find(w => w.id === (old ? old.to : cardId));
  const sources = S.wallets.filter(w => !isCard(w));
  if (old && (!card || !sources.some(w => w.id === old.from))) {
    sheet(`<h3>Card payment</h3><div class="hint" style="margin:0">One of the wallets for this payment was deleted. You can delete the payment.</div><div class="btns"><button class="btn d" data-x="del">Delete</button><button class="btn" data-x="close">Close</button></div>`);
    $('#sheet').oninput = null;
    $('#sheet').onclick = e => { const x = e.target.dataset.x; if (x === 'close') return closeSheet(); if (x === 'del' && ask(e.target)) { S.transfers = S.transfers.filter(z => z.id !== id); save(); closeSheet(); render(); } };
    return;
  }
  if (!sources.length) return toast('Add a cash or bank wallet to pay from first.');
  const bill = cardBill(card), suggest = bill && bill.remaining > 0.005 ? bill.remaining : r2n(cardInfo(card).owed);
  const f = old ? { ...old } : { from: (sources.find(w => w.cur === card.cur) || sources[0]).id, amount: suggest || '', date: today(), note: '' };
  const from = () => S.wallets.find(w => w.id === $('#cp_f').value);
  const needRate = () => from().cur !== card.cur;
  const dt = () => $('#cp_d').value || today();
  const rate = () => parseFloat($('#cp_r').value) || pairRate(card.cur, from().cur, dt());
  const rateInit = () => fmtN(old && from().id === old.from ? conv(1, card.cur, from().cur, recT(old)) : pairRate(card.cur, from().cur, f.date));
  sheet(`<h3>💳 Pay ${esc(card.name)}</h3><div class="hint" style="margin:0">Owed now: <b>${fmt(cardInfo(card).owed, card.cur)}</b>${bill ? ' · left on the last bill: <b>' + fmt(bill.remaining, card.cur) + '</b>' : ''}</div>
    <label>Amount paid (${card.cur})</label><input id="cp_a" type="number" inputmode="decimal" step="any" value="${f.amount}" placeholder="0.00">
    <label>Paid from</label><select id="cp_f">${opts(sources.map(w => [w.id, `${w.name} (${w.cur})`]), f.from)}</select>
    <label>Date</label><input id="cp_d" type="date" value="${f.date}">
    <div id="cp_rw"><label id="cp_rl">Exchange rate used</label><input id="cp_r" type="number" step="any" value="${rateInit()}"></div>
    <div class="hint" id="cp_h"></div>
    <label>Note</label><input id="cp_n" value="${esc(f.note || '')}" placeholder="Optional">
    <div class="btns">${old ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
  const hint = () => {
    $('#cp_rw').hidden = !needRate();
    const a = parseFloat($('#cp_a').value) || 0, w = from();
    $('#cp_rl').textContent = `Exchange rate used (1 ${card.cur} = ? ${w.cur})`;
    $('#cp_h').innerHTML = `Taken from <b>${esc(w.name)}</b>: ${fmt(conv(a, card.cur, w.cur, needRate() ? prT(card.cur, w.cur, rate(), dt()) : null), w.cur)}. This is not counted as income or expense.`;
  };
  hint();
  const sh = $('#sheet'); let touched = !!old;
  sh.oninput = e => {
    if (e.target.id === 'cp_r') touched = true;
    if (e.target.id === 'cp_f') { touched = false; $('#cp_r').value = fmtN(pairRate(card.cur, from().cur, dt())); }
    if ((e.target.id === 'cp_d' || e.target.id === 'cp_f') && !touched) { const d = dt(), to = from().cur; autoRate(d, card.cur, to, r => { if ($('#cp_d') && dt() === d && from().cur === to && !touched) { $('#cp_r').value = fmtN(r); hint(); } }); }
    hint();
  };
  sh.onclick = e => {
    const x = e.target.dataset.x; if (!x) return;
    if (x === 'close') return closeSheet();
    if (x === 'del') { if (!ask(e.target)) return; S.transfers = S.transfers.filter(z => z.id !== id); save(); closeSheet(); return render(); }
    const a = parseFloat($('#cp_a').value); if (!(a > 0)) return toast('Enter an amount greater than 0');
    const date = $('#cp_d').value || today();
    const rec = { id: old ? old.id : uid(), ts: old ? old.ts : Date.now(), from: from().id, to: card.id, amount: a, cur: card.cur, date, note: $('#cp_n').value.trim() };
    stamp(rec, card.cur, from().cur, needRate() ? rate() : null);
    S.transfers = old ? S.transfers.map(z => z.id === id ? rec : z) : [...S.transfers, rec];
    ym = date.slice(0, 7); save(); closeSheet(); render(); toast('Card payment saved');
  };
}
function vWallets() {
  let total = 0, rows = '', owed = 0, avail = 0;
  S.wallets.forEach(w => {
    const b = walletBal(w), inView = conv(b, w.cur, S.view, live()); if (!isCard(w)) total += inView;
    if (isCard(w)) {
      const c = cardInfo(w, b); owed += conv(-b, w.cur, S.view, live()); avail += conv(c.available, w.cur, S.view, live());
      rows += `<div class="loan"><div class="row" data-a="editw" data-id="${w.id}"><div class="ico">${ico(w.icon || 'e:💳')}</div>
        <div class="m"><div>${esc(w.name)}</div><small>${w.cur} card</small></div>
        <div class="a"><b class="${c.owed > 0.005 ? 'exp' : ''}">Owed ${fmt(c.owed, w.cur)}</b><small>${c.over ? '⚠ Over limit by ' + fmt(-c.available, w.cur) : 'Available ' + fmt(c.available, w.cur)}</small></div></div>
        <div class="bar"><i style="width:${Math.min(100, c.used * 100)}%;background:var(--${c.color})"></i></div>
        <small style="color:var(--mut)">${Math.round(c.used * 100)}% of ${fmt(c.limit, w.cur)} limit used${c.color === 'amber' ? ' · ⚠ close to the limit' : ''}</small>${dueLine(w)}
        <button class="btn" style="margin-top:8px;width:100%" data-a="paycard" data-id="${w.id}">💳 Pay card bill</button></div>`;
      return;
    }
    rows += `<div class="row" data-a="editw" data-id="${w.id}"><div class="ico">${ico(w.icon || 'e:' + curInfo(w.cur)[2])}</div>
      <div class="m"><div>${esc(w.name)}</div><small>${w.cur} wallet</small></div>
      <div class="a"><b>${fmt(b, w.cur)}</b>${w.cur !== S.view ? `<small>≈ ${fmt(inView)}</small>` : ''}</div></div>`;
  });
  const cards = S.wallets.some(isCard) ? `<div class="card cardsum"><h3 style="margin:0 0 6px">💳 Credit cards</h3>
    <div class="srow"><span>${owed < -0.005 ? 'In credit' : 'Total owed'}</span><b class="${owed > 0.005 ? 'exp' : 'inc'}">${fmt(Math.abs(owed))}</b></div><div class="srow"><span>Available credit</span><b>${fmt(avail)}</b></div></div>` : '';
  return `<h2>Wallets</h2>${dueBanner()}${hero(cards ? "Wallets balance · without credit cards" : "Total balance · today's rate", 'wt', total)}${cards}<div class="card">${rows}</div>`;
}
const loanName = l => l.title || (l.kind === 'lent' ? 'Loan given' : 'Debt taken');
const r2n = n => Math.round(n * 100) / 100;
function outstanding(id, exclude) {
  const l = S.loans.find(x => x.id === id); if (!l) return 0;
  return Math.max(0, r2n(l.amount - S.pays.filter(p => p.loanId === id && p.id !== exclude).reduce((a, p) => a + p.applied, 0)));
}
let dFilter = 'all', dQuery = '';
function pStats(p) {
  const o = {}, w = {}; let open = 0;
  S.loans.filter(l => l.personId === p.id).forEach(l => {
    const pend = outstanding(l.id); if (pend < 0.005) return; open++;
    (l.kind === 'lent' ? o : w)[l.cur] = ((l.kind === 'lent' ? o : w)[l.cur] || 0) + pend;
  });
  const v = x => Object.keys(x).reduce((a, c) => a + conv(x[c], c, S.view, live()), 0);
  return { o, w, ov: v(o), wv: v(w), open };
}
const parts = x => Object.keys(x).filter(c => x[c] > 0.005).map(c => fmt(x[c], c)).join(' + ');
const foreign = x => Object.keys(x).some(c => c !== S.view && x[c] > 0.005);
function plist() {
  const q = dQuery.trim().toLowerCase();
  let ps = S.people.map(p => ({ p, ...pStats(p) })).filter(x => !q || x.p.name.toLowerCase().includes(q));
  if (dFilter === 'owed') ps = ps.filter(x => x.ov > 0.005); else if (dFilter === 'owe') ps = ps.filter(x => x.wv > 0.005);
  ps.sort((a, b) => Math.max(b.ov, b.wv) - Math.max(a.ov, a.wv) || a.p.name.localeCompare(b.p.name));
  if (!ps.length) return `<div class="empty">${S.people.length ? 'No one matches.' : 'No people yet.<br>Tap ＋ to add a loan or debt for someone.'}</div>`;
  return ps.map(({ p, o, w, ov, wv, open }) => {
    const lines = (ov > 0.005 ? `<b class="inc">Owes you ${fmt(ov)}</b>${foreign(o) ? `<small>${parts(o)}</small>` : ''}` : '')
      + (wv > 0.005 ? `<b class="exp">You owe ${fmt(wv)}</b>${foreign(w) ? `<small>${parts(w)}</small>` : ''}` : '')
      || '<span class="tag live">settled</span>';
    return `<div class="row" data-a="person" data-id="${p.id}"><div class="av">${esc(p.name.trim().charAt(0).toUpperCase())}</div>
      <div class="m"><div>${esc(p.name)}</div><small>${open} pending · ${S.loans.filter(l => l.personId === p.id).length} total${p.phone ? ' · ' + esc(p.phone) : ''}</small></div>
      <div class="a">${lines}</div></div>`;
  }).join('');
}
function vDebts() {
  const st = S.people.map(pStats), owed = st.reduce((a, x) => a + x.ov, 0), owe = st.reduce((a, x) => a + x.wv, 0);
  const chip = (f, l) => `<button data-a="dfilter" data-f="${f}" class="${dFilter === f ? 'on' : ''}">${l}</button>`;
  const sk = (S.skipped || []).length ? `<div class="card"><h3>⚠ Old payments to check</h3><div class="hint" style="margin:0 0 8px">These payments from an older version did not match any loan, so they were not applied. If they were real, add them again under the right loan.</div>
    ${S.skipped.map(e => `<div class="row" style="cursor:default"><div class="m"><div>${esc((S.people.find(p => p.id === e.personId) || { name: '?' }).name)}</div><small>${e.kind === 'got' ? 'They paid me' : 'I paid them'} · ${e.date}</small></div><div class="a"><b>${fmt(e.amount, e.cur)}</b></div></div>`).join('')}
    <div class="btns"><button class="btn" data-a="dismissSkipped">Dismiss</button></div></div>` : '';
  return `<h2>Loans &amp; Debts</h2>
  ${hero('Net position', 'dn', owed - owe, ['They owe me', owed], ['I owe', owe])}${sk}
  <div class="chips">${chip('all', 'Everyone')}${chip('owed', '📤 They owe me')}${chip('owe', '📥 I owe')}<button data-a="newperson">＋ Person</button></div>
  <input id="dq" placeholder="Search person…" value="${esc(dQuery)}" style="margin-bottom:12px">
  <div class="card" id="plist">${plist()}</div>`;
}
let rWallet = '', rRange = '1', rYm = today().slice(0, 7), rFrom = today().slice(0, 7) + '-01', rTo = today();
const fd = d => new Date(d + 'T00:00').toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' });
const mshort = m => new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1).toLocaleString('en', { month: 'short', year: 'numeric' });
function rangeInfo() {
  if (rRange === 'custom') { const f = rFrom <= rTo ? rFrom : rTo, t = rFrom <= rTo ? rTo : rFrom; return { from: f, to: t, label: `${fd(f)} – ${fd(t)}` }; }
  const n = +rRange, startM = shiftMonth(rYm, -(n - 1)), [y, m] = rYm.split('-').map(Number);
  return { from: startM + '-01', to: `${rYm}-${pad(new Date(y, m, 0).getDate())}`, label: n === 1 ? monthLabel(rYm) : `${mshort(startM)} – ${mshort(rYm)}` };
}
function rangeBar(R) {
  const chips = [['1', '1 month'], ['3', '3 months'], ['6', '6 months'], ['12', '12 months'], ['custom', 'Custom']].map(([k, l]) => `<button data-a="rrange" data-r="${k}" class="${rRange === k ? 'on' : ''}">${l}</button>`).join('');
  const custom = `<div class="card" style="margin-bottom:12px"><div class="two"><div><label style="margin-top:0">From</label><input type="date" id="r_from" value="${R.from}"></div><div><label style="margin-top:0">To</label><input type="date" id="r_to" value="${R.to}"></div></div>
    <div class="chips" style="margin:12px 0 0"><button data-a="rquick" data-q="7">Last 7 days</button><button data-a="rquick" data-q="30">Last 30 days</button><button data-a="rquick" data-q="year">This year</button></div></div>`;
  return `<div class="chips rng">${chips}</div>` + (rRange === 'custom' ? custom : `<div class="mnav"><button data-a="rprev" aria-label="Earlier">‹</button><b>${R.label}</b><button data-a="rnext" aria-label="Later">›</button></div>`);
}
function vReports() {
  const R = rangeInfo(), list = S.tx.filter(t => t.date >= R.from && t.date <= R.to && (!rWallet || t.wallet === rWallet));
  if (rWallet && !walletOf(rWallet)) rWallet = '';
  const by = type => {
    const tot = {}; let unk = 0;
    list.filter(t => t.type === type).forEach(t => {
      const v = txVal(t); let c = catById(t.catId), n = 0; if (!c) { unk += v; return; }
      while (c && n++ < 30) { tot[c.id] = (tot[c.id] || 0) + v; c = catById(c.parentId); }
    });
    const roots = kids(null, type).filter(c => tot[c.id]).sort((a, b) => tot[b.id] - tot[a.id]);
    const all = roots.reduce((a, c) => a + tot[c.id], 0) + unk;
    if (!all) return '<div class="empty">No data.</div>';
    const sub = (pid, d) => kids(pid, type).filter(c => tot[c.id]).sort((a, b) => tot[b.id] - tot[a.id]).map(c => `<div class="srow" style="padding-left:${d * 16}px"><span><span class="ico xs">${ico(c.icon)}</span>${esc(c.name)}</span><b>${fmt(tot[c.id])}</b></div>${sub(c.id, d + 1)}`).join('');
    const col = type === 'expense' ? 'red' : 'green';
    return roots.map(c => `<div class="cat"><div><span><span class="ico xs">${ico(c.icon)}</span>${esc(c.name)}</span><b>${fmt(tot[c.id])} · ${(tot[c.id] / all * 100).toFixed(0)}%</b></div><div class="bar"><i style="width:${tot[c.id] / all * 100}%;background:var(--${col})"></i></div>${sub(c.id, 1)}</div>`).join('')
      + (unk ? `<div class="cat"><div><span>Uncategorised</span><b>${fmt(unk)}</b></div></div>` : '');
  };
  const days = Math.round((new Date(R.to + 'T00:00') - new Date(R.from + 'T00:00')) / 864e5) + 1, bk = [];
  if (days <= 31) {
    for (let i = 0; i < days; i++) { const d = new Date(R.from + 'T00:00'); d.setDate(d.getDate() + i); const ds = dstr(d), l = list.filter(t => t.date === ds); bk.push([d.getDate() === 1 || d.getDate() % 5 === 0 ? String(d.getDate()) : '', sumBy(l, 'income'), sumBy(l, 'expense'), fd(ds)]); }
  } else {
    let cur = R.from.slice(0, 7), g = 0; const end = R.to.slice(0, 7);
    while (cur <= end && g++ < 60) { const l = list.filter(t => t.date.startsWith(cur)); bk.push([new Date(+cur.slice(0, 4), +cur.slice(5, 7) - 1, 1).toLocaleString('en', { month: 'short' }), sumBy(l, 'income'), sumBy(l, 'expense'), mshort(cur)]); cur = shiftMonth(cur, 1); }
  }
  const mx = Math.max(1, ...bk.map(x => Math.max(x[1], x[2])));
  const cols = bk.map(([l, a, e, full], i) => `<div class="vb"><div class="vbars" style="--i:${Math.min(i, 24)}"><i class="up" style="height:${a / mx * 100}%" title="${esc(full)} · Income ${fmt(a)}"></i><i class="dn" style="height:${e / mx * 100}%" title="${esc(full)} · Expense ${fmt(e)}"></i></div><small>${l}</small></div>`).join('');
  const inc = sumBy(list, 'income'), exp = sumBy(list, 'expense');
  const rt = {}; list.filter(t => t.type === 'expense').forEach(t => { let c = catById(t.catId), n = 0, r = null; while (c && n++ < 30) { r = c; c = catById(c.parentId); } const k = r ? r.id : '?'; rt[k] = (rt[k] || 0) + txVal(t); });
  let items = Object.entries(rt).map(([id, v]) => ({ name: id === '?' ? 'Uncategorised' : catById(id).name, value: v })).sort((a, b) => b.value - a.value);
  if (items.length > 6) { const rest = items.slice(5).reduce((a, x) => a + x.value, 0); items = items.slice(0, 5).concat({ name: 'Other', value: rest }); }
  items.forEach((x, i) => x.color = PAL[i % PAL.length]);
  const tot = items.reduce((a, x) => a + x.value, 0);
  const dn = tot ? `<div class="card"><h3>Where your money went</h3><div class="donutwrap">${donut(items, tot, 'Spent')}<div class="legend">${items.map(x => `<div><i style="background:${x.color}"></i><span>${esc(x.name)}</span><b>${(x.value / tot * 100).toFixed(0)}%</b></div>`).join('')}</div></div></div>` : '';
  const wchips = S.wallets.length < 2 ? '' : `<div class="chips tabs"><button data-a="rwf" data-id="" class="${rWallet ? '' : 'on'}">All wallets</button>` + S.wallets.map(w => `<button data-a="rwf" data-id="${w.id}" class="${rWallet === w.id ? 'on' : ''}">${isCard(w) ? '💳 ' : ''}${esc(w.name)}</button>`).join('') + '</div>';
  return rangeBar(R) + wchips + hero('Net · ' + R.label + (rWallet ? ' · ' + walletName(rWallet) : ''), 'rn', inc - exp, ['Income ↑', inc], ['Expense ↓', exp]) + `<div class="hint" style="margin:-6px 0 14px">${list.length} transactions · average spend <b>${fmt(exp / days)}</b> per day</div>` + dn + `<div class="card"><h3>Expenses by category</h3>${by('expense')}</div><div class="card"><h3>Income by category</h3>${by('income')}</div><div class="card"><h3>${days <= 31 ? 'Daily' : 'Monthly'} income vs expense</h3><div class="vb-wrap${bk.length > 12 ? ' dense' : ''}">${cols}</div><div class="lg2"><span><i style="background:var(--green)"></i>Income</span><span><i style="background:var(--red)"></i>Expense</span></div></div>`;
}
function vSettings() {
  const [pa, pb] = pairNow();
  const hist = [...new Set([...Object.keys(S.rates), ...Object.keys(S.fx.hist)])].filter(k => histHas(k, pa, pb)).sort().reverse().slice(0, 10).map(k => `<div class="row" style="cursor:default"><div class="m">${k}</div><div class="a">1 ${pa} = ${symOf(pb)} <input data-rd="${k}" type="number" step="any" value="${fmtN(pairRate(pa, pb, k))}" style="width:110px;padding:6px;text-align:right"></div></div>`).join('');
  const used = new Set([...S.wallets.map(w => w.cur), ...S.pairs.flat()]);
  const curOptsAll = sel => CURS.map(([c, n]) => `<option value="${c}"${c === sel ? ' selected' : ''}>${c} · ${n}</option>`).join('');
  const money = `<div class="card"><h3>Currencies</h3><div class="hint" style="margin:0 0 8px">Tick the currencies you use. They appear in the amount, wallet and loan menus. Rates for all of them are read from ${cloudOn() && (S.rateSource || 'wise') === 'wise' ? 'Wise' : 'the market'}. A currency used by a wallet or a pair can't be removed.</div>
    <div class="chips">${CURS.map(([c, n, fl]) => `<button class="${S.curs.includes(c) ? 'on' : ''}" data-a="curtog" data-c="${c}" title="${esc(n)}">${fl} ${c}</button>`).join('')}</div>
    <label>Exchange pairs for the top switch</label>
    ${S.pairs.map((p, i) => `<div class="row" style="cursor:default"><div class="m"><div>${p[0]} ⇄ ${p[1]}${i === S.pairIdx ? ' <span class="tag live">in use</span>' : ''}</div><small>1 ${p[0]} = ${fmtRate(conv(1, p[0], p[1], liveT()))} ${p[1]}</small></div>
      <div class="a">${i === S.pairIdx ? '' : `<button class="btn" data-a="usepair" data-id="${i}">Use</button> `}${S.pairs.length > 1 ? `<button class="btn d" data-a="rmpair" data-id="${i}">Remove</button>` : ''}</div></div>`).join('')}
    <div class="two" style="margin-top:10px"><select id="np_a">${curOptsAll(pa)}</select><select id="np_b">${curOptsAll(pb === pa ? 'USD' : 'EUR' === pa ? 'USD' : 'EUR')}</select></div>
    <div class="btns"><button class="btn p" data-a="addpair">＋ Add pair</button></div></div>`;
  const st = { ok: 'All changes saved', busy: 'Saving…', wait: 'Changes not saved yet…', off: 'Offline. Will retry automatically.', conflict: 'Needs your decision' }[syncState] || '';
  const acct = !cloudOn() ? '' : AUTH.token
    ? `<div class="card"><h3>Account</h3><div class="row" style="cursor:default"><div class="ico">☁️</div><div class="m"><div>${esc(AUTH.email)}</div><small>${st}</small></div></div>
       <div class="btns"><button class="btn" data-a="syncnow">↻ Save now</button><button class="btn" data-a="logout">Log out</button></div>
       <div class="btns"><button class="btn d" data-a="logoutwipe">Log out and erase data on this device</button></div>
       <div class="hint">Your data is saved to your account automatically after every change.</div></div>`
    : `<div class="card"><h3>Account</h3><div class="hint" style="margin:0 0 8px">Not logged in. Your data is saved only in this browser.</div><div class="btns"><button class="btn p" data-a="login">Log in</button><button class="btn" data-a="register">Create account</button></div></div>`;
  const th = S.theme || {};
  const look = `<div class="card"><h3>Appearance</h3><label>Mode</label><div class="seg">${[['auto', '🌓 Auto'], ['light', '☀️ Light'], ['dark', '🌙 Dark']].map(([m, l]) => `<button class="${th.mode === m ? 'on a' : ''}" data-a="tmode" data-m="${m}">${l}</button>`).join('')}</div>
    <label>Accent colour</label><div class="swatches">${ACCENTS.map(c => `<button class="sw${th.accent === c ? ' on' : ''}" data-a="taccent" data-c="${c}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('')}<div class="sw custom" title="Pick any colour"><input type="color" id="t_custom" value="${th.accent || '#2fb44a'}"></div></div>
    <div class="hint">Auto follows your phone's light or dark setting. The accent colour changes buttons, highlights and cards everywhere.</div></div>`;
  const bal = `<div class="card"><h3>Monthly balance</h3><div class="seg"><button class="${S.carry !== false ? 'on a' : ''}" data-a="carry" data-v="1">Carry forward</button><button class="${S.carry === false ? 'on a' : ''}" data-a="carry" data-v="0">Start each month at 0</button></div>
    <div class="hint">Carry forward: each month opens with the balance left from all earlier months (wallet starting balances, income, expenses, and loans with a wallet). Credit card spending is kept separate and leaves a wallet only when you pay the card bill. The closing balance of one month is the opening balance of the next.</div></div>`;
  return `<h2>Settings</h2>${look}${bal}${money}${acct}${vGuest()}
  <div class="card"><h3>Today's ${pa} → ${pb} rate</h3>
    <div class="two"><input id="s_rate" type="number" step="any" value="${fmtN(conv(1, pa, pb, liveT()))}"><button class="btn p" data-a="setrate">Save manual rate</button></div>
    <div class="btns"><button class="btn" data-a="refresh">↻ Fetch live rate now</button></div>
    <label>Rate source</label><div class="seg"><button class="${(S.rateSource || 'wise') === 'wise' ? 'on a' : ''}" data-a="rsrc" data-s="wise">Wise</button><button class="${S.rateSource === 'market' ? 'on a' : ''}" data-a="rsrc" data-s="market">Market (free)</button></div>
    <div class="hint">Using now: <b>${S.live.manual ? 'Manual rate' : (S.live.source || '—')}</b>${S.live.ts ? ' · updated ' + new Date(S.live.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}.<br>${cloudOn() ? 'Wise is read by your Hostinger server. If it cannot be reached, the app uses the market rate.' : 'Wise needs your Hostinger server, so this version uses the market rate.'}<br>The rate refreshes while you use the app. Saving a manual rate changes <b>today's</b> rate only; old expenses never change.</div></div>
  <div class="card"><h3>Rate by date (edit any)</h3><div class="hint" style="margin:0 0 8px">Used when you add an entry with that date. Entries already saved keep their own rate.</div>${hist || '<div class="empty">Nothing yet.</div>'}</div>
  <div class="card"><h3>How the rates work</h3><div class="how">
   <b>🔒 Expenses</b> save the rate on the day you add them. They never change, even if the rate moves tomorrow.<br>
   <b>↻ Income</b> always shows the value at <b>today's</b> live rate.<br>
   <b>🤝 Loans &amp; debts</b> stay in the currency you gave or borrowed (AED 100 stays AED 100); their value in the other currency follows today's rate.<br>
   Any currency works the same way: EUR → INR, USD → INR, INR → EUR, KWD → EUR… Every rate comes from one table per day, so the pairs always agree with each other.<br>
   Example: spend AED 1 on 29 Nov at 24.50 → stays ₹24.50 forever. On 1 Dec the rate is 26 → a new AED 1 expense is ₹26.00.</div></div>
  <div class="card"><h3>Backup</h3><div class="btns"><button class="btn" data-a="export">⬇ Export</button><button class="btn" data-a="import">⬆ Import</button><button class="btn d" data-a="reset">Reset</button></div>
  <div class="hint">Reset erases this device and, if you are logged in, your saved account copy too.</div></div>`;
}

function vLocked() {
  return `<div class="card empty">${ILLU}<h3>You are logged out</h3><div class="hint" style="margin:0 0 12px">Log in to see your money data.${navigator.onLine ? '' : ' Logging in needs an internet connection.'}</div>
    <div class="btns"><button class="btn p" data-a="login">Log in</button><button class="btn" data-a="register">Create account</button></div></div>`;
}
// entries made on this device without an account (or left over from an older version)
function guestData() {
  try { const g = JSON.parse(localStorage.getItem(KEY) || 'null'); return g && ((g.tx || []).length || (g.loans || []).length) ? g : null; } catch (e) { return null; }
}
function vGuest() {
  const g = cloudOn() && AUTH.token && guestData(); if (!g) return '';
  return `<div class="card"><h3>Entries saved without an account</h3><div class="hint" style="margin:0 0 8px">This device also holds ${(g.tx || []).length} transactions and ${(g.loans || []).length} loans/debts that are not part of your account. Export saves them to a file. Importing that file <b>replaces</b> your account data.</div>
    <div class="btns"><button class="btn" data-a="guestexport">⬇ Export them</button><button class="btn d" data-a="guestdelete">Delete from this device</button></div></div>`;
}

let enterNext = true;
function render() {
  renderTop();
  const v = $('#view');
  document.body.classList.toggle('locked', locked());
  if (locked()) { v.innerHTML = vLocked(); v.classList.remove('enter'); return; }
  v.innerHTML = { tx: vTx, wallets: vWallets, debts: vDebts, cats: vCats, reports: vReports, settings: vSettings }[tab]();
  v.classList.toggle('enter', enterNext);
  if (enterNext) { [...v.children].forEach((c, i) => c.style.setProperty('--n', i)); v.querySelectorAll('.row').forEach((r, i) => r.style.setProperty('--i', Math.min(i, 14))); enterNext = false; }
  animateCounts(); animateDonuts();
}

/* ---------- sheets (forms) ---------- */
function sheet(html) { const el = $('#sheet'); el.onkeydown = null; el.innerHTML = html; $('#modal').hidden = false; }
function closeSheet() { $('#modal').hidden = true; }
const opts = (arr, sel) => arr.map(([v, l]) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(l)}</option>`).join('');

function txSheet(id) {
  const t = S.tx.find(x => x.id === id);
  const f = t ? { ...t } : { type: 'expense', amount: '', cur: S.wallets[0].cur, date: today(), catId: (kids(null, 'expense')[0] || {}).id, note: '', wallet: S.wallets[0].id, rate: null, locked: false };
  const rateTouched = { v: false };
  const needRate = () => f.type === 'expense' || f.locked;
  const draw = () => {
    sheet(`<div class="seg"><button class="e ${f.type === 'expense' ? 'on' : ''}" data-t="expense">Expense</button><button class="i ${f.type === 'income' ? 'on' : ''}" data-t="income">Income</button></div>
    <label>Amount</label><div class="amt"><input id="f_amt" type="number" inputmode="decimal" step="any" value="${f.amount}" placeholder="0.00"><select id="f_cur">${opts(curOpts(f.cur), f.cur)}</select></div>
    <div class="hint" id="f_hint"></div>
    <div class="two"><div style="min-width:0"><label>Category</label><button type="button" class="iconbtn" id="f_cat"><span class="ico sm">${ico((catById(f.catId) || {}).icon)}</span><span class="cp">${esc(catPathStr(f.catId))}</span></button></div>
    <div><label>Date</label><input id="f_date" type="date" value="${f.date}"></div></div>
    <label>Wallet</label><select id="f_wal">${opts(S.wallets.map(w => [w.id, w.name]), f.wallet)}</select>
    <label>Note</label><input id="f_note" value="${esc(f.note)}" placeholder="Optional">
    ${f.type === 'income' ? `<label class="chk"><input type="checkbox" id="f_live" ${f.locked ? '' : 'checked'}> Follow today's live rate (updates every day)</label>` : ''}
    ${needRate() ? `<label>🔒 Rate for ${esc(f.date)} (1 ${f.cur} = ? ${otherCur(f.cur)}) – edit if your provider gave a different rate</label><input id="f_rate" type="number" step="any" value="${f.rv ?? fmtN(f.id ? conv(1, f.cur, otherCur(f.cur), recT(f)) : pairRate(f.cur, otherCur(f.cur), f.date))}">` : ''}
    <div class="btns">${t ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
    hint();
  };
  const read = () => {
    f.amount = $('#f_amt').value; f.cur = $('#f_cur').value; f.date = $('#f_date').value || today();
    f.wallet = $('#f_wal').value; f.note = $('#f_note').value; if ($('#f_rate')) f.rv = parseFloat($('#f_rate').value) || null;
    if ($('#f_live')) f.locked = !$('#f_live').checked;
  };
  const hint = () => {
    const a = parseFloat($('#f_amt').value) || 0, other = otherCur(f.cur);
    const r = needRate() ? (parseFloat($('#f_rate')?.value) || pairRate(f.cur, other, f.date)) : conv(1, f.cur, other, liveT());
    const T = needRate() ? prT(f.cur, other, r, f.date) : liveT(), v = conv(a, f.cur, other, T);
    $('#f_hint').innerHTML = needRate()
      ? `≈ <b>${fmt(v, other)}</b> at ${fmtRate(r)} · 🔒 this value is locked and will not change later.${f.date < today() ? ' (rate of ' + f.date + ')' : ' (live rate)'}`
      : `≈ <b>${fmt(v, other)}</b> at today's ${fmtRate(r)} · ↻ will follow the live rate.`;
    const w = S.wallets.find(x => x.id === $('#f_wal').value);
    if (isCard(w)) {
      const c = cardAfter(w, { type: f.type, amount: a, cur: f.cur, snap: T }, t);
      $('#f_hint').innerHTML += `<br>💳 ${c.over ? `⚠ <b>Over the card limit by ${fmt(-c.available, w.cur)}</b>` : `Available after this: <b>${fmt(c.available, w.cur)}</b> of ${fmt(c.limit, w.cur)}${c.color === 'amber' ? ' · ⚠ close to the limit' : ''}`}`;
    }
  };
  let tk = 0;
  const applyDateRate = async () => {
    const el = $('#f_rate'); if (!el || rateTouched.v) return;
    const d = f.date, my = ++tk, from = f.cur, to = otherCur(f.cur);
    if (histHas(d, from, to)) { el.value = fmtN(pairRate(from, to, d)); return hint(); }
    $('#f_hint').textContent = `Fetching the rate for ${d}…`;
    const r = await fetchRateForDate(d, from, to);
    if (my !== tk || rateTouched.v || !$('#f_rate')) return;
    if (r) $('#f_rate').value = fmtN(r); else { $('#f_rate').value = fmtN(pairRate(from, to, d)); toast('No rate found for that date. Using the nearest known rate – you can edit it.'); }
    hint();
  };
  draw();
  const sh = $('#sheet');
  sh.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'f_cat') { pickCat(f.type, f.catId, cid => { f.catId = cid; $('#f_cat').innerHTML = `<span class="ico sm">${ico(catById(cid).icon)}</span><span class="cp">${esc(catPathStr(cid))}</span>`; }); }
    else if (b.dataset.t) { read(); f.type = b.dataset.t; f.catId = ensureRoot(f.type).id; draw(); }
    else if (b.dataset.x === 'close') closeSheet();
    else if (b.dataset.x === 'del') { if (ask(b)) { S.tx = S.tx.filter(x => x.id !== id); save(); closeSheet(); render(); } }
    else if (b.dataset.x === 'ok') {
      read(); const a = parseFloat(f.amount);
      if (!(a > 0)) return toast('Enter an amount greater than 0');
      const other = otherCur(f.cur), w = S.wallets.find(x => x.id === f.wallet);
      if (needRate() && !rateTouched.v && !histHas(f.date, f.cur, other)) { const r = await fetchRateForDate(f.date, f.cur, other); if (r) f.rv = r; }
      const rec = { id: t ? t.id : uid(), ts: t ? t.ts : Date.now(), type: f.type, amount: a, cur: f.cur, cat: txCat(f).name, catId: f.catId, date: f.date, wallet: f.wallet, note: f.note.trim(), locked: f.type === 'income' && f.locked };
      stamp(rec, f.cur, other, needRate() ? f.rv : null, w ? [w.cur] : []);
      // warn, but allow it: a real card can go over its limit
      if (isCard(w) && rec.type === 'expense' && cardAfter(w, rec, t).over && !b.dataset.armed) { ask(b); return toast('This goes over the card limit. Tap again to save anyway.'); }
      S.tx = t ? S.tx.map(x => x.id === id ? rec : x) : [...S.tx, rec];
      ym = rec.date.slice(0, 7); save(); closeSheet(); render();
    }
  };
  sh.oninput = e => {
    if (e.target.id === 'f_rate') rateTouched.v = true;
    if (e.target.id === 'f_cur') { read(); f.rv = null; rateTouched.v = false; draw(); applyDateRate(); return; }
    if (e.target.id === 'f_live') { read(); draw(); if (f.locked) applyDateRate(); return; }
    if (e.target.id === 'f_date') { f.date = e.target.value || today(); applyDateRate(); }
    f.cur = $('#f_cur').value; f.date = $('#f_date').value || today(); hint();
  };
}

const walletOpts = sel => `<option value="">Don't record in a wallet</option>` + S.wallets.map(w => `<option value="${w.id}"${w.id === sel ? ' selected' : ''}>${esc(w.name)} (${w.cur})</option>`).join('');
function autoRate(date, from, to, apply) {
  if (histHas(date, from, to)) return apply(pairRate(from, to, date));
  apply(pairRate(from, to, date));
  fetchRateForDate(date, from, to).then(r => { if (r) apply(r); });
}
function openPerson(id) {
  const p = S.people.find(x => x.id === id); if (!p) return closeSheet();
  const { o, w, ov, wv } = pStats(p);
  const loans = S.loans.filter(l => l.personId === id).sort((a, b) => (outstanding(a.id) > 0.005 ? 0 : 1) - (outstanding(b.id) > 0.005 ? 0 : 1) || b.date.localeCompare(a.date));
  const card = l => {
    const pend = outstanding(l.id), paid = r2n(l.amount - pend), pc = Math.min(100, paid / l.amount * 100);
    const pays = S.pays.filter(y => y.loanId === l.id).sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);
    const lent = l.kind === 'lent';
    return `<div class="loan"><div class="row" data-l="${l.id}"><div class="ico">${lent ? '📤' : '📥'}</div>
      <div class="m"><div><span class="nm">${esc(loanName(l))}</span><span class="tag ${lent ? 'live' : 'lock'}">${lent ? 'I lent' : 'I borrowed'}</span></div><small>${l.date}${l.due ? ' · due ' + l.due : ''}${l.wallet ? ' · ' + esc(walletName(l.wallet)) : ''}${l.note ? ' · ' + esc(l.note) : ''}</small></div>
      <div class="a"><b class="${pend > 0.005 ? (lent ? 'inc' : 'exp') : ''}">${pend > 0.005 ? 'Pending ' + fmt(pend, l.cur) : 'Settled ✅'}</b><small>of ${fmt(l.amount, l.cur)}</small></div></div>
      <div class="bar"><i style="width:${pc}%;background:var(--green)"></i></div>
      ${pays.map(y => `<div class="prow" data-pay="${y.id}"><span>${lent ? '✅ Received' : '💸 Paid'} · ${y.date}${y.wallet ? ' · ' + esc(walletName(y.wallet)) : ''}${y.note ? ' · ' + esc(y.note) : ''}</span><b>${fmt(y.amount, y.cur)}</b></div>`).join('')}
      ${pend > 0.005 ? `<button class="btn" style="margin-top:8px;width:100%" data-pl="${l.id}">${lent ? '💰 They paid me for this' : '💸 I paid for this'}</button>` : ''}</div>`;
  };
  sheet(`<div style="display:flex;align-items:center;gap:12px;margin-bottom:12px"><div class="av" style="width:46px;height:46px;font-size:20px">${esc(p.name.trim().charAt(0).toUpperCase())}</div>
    <div style="flex:1"><h3 style="margin:0">${esc(p.name)}</h3><small style="color:var(--mut)">${esc(p.phone || '')} ${esc(p.note || '')}</small></div><button class="btn" style="flex:none;padding:8px 12px" data-x="editp">Edit</button></div>
   <div class="card sum" style="grid-template-columns:1fr 1fr"><div><small>Still owes you</small><b class="inc">${fmt(ov)}</b><small>${parts(o) || '—'}</small></div><div><small>You still owe</small><b class="exp">${fmt(wv)}</b><small>${parts(w) || '—'}</small></div></div>
   <div class="seg g4"><button data-k="lent">📤 New: I lent money</button><button data-k="borrowed">📥 New: I borrowed money</button></div>
   <h3 style="margin-top:14px">Loans &amp; debts</h3>
   ${loans.length ? loans.map(card).join('') : '<div class="empty">Nothing yet. Add what you lent or borrowed.</div>'}
   <div class="btns"><button class="btn" data-x="close">Close</button></div>`);
  $('#sheet').oninput = null;
  $('#sheet').onclick = e => {
    const b = e.target.closest('button');
    if (b && b.dataset.k) return loanSheet(null, id, b.dataset.k);
    if (b && b.dataset.pl) return paySheet(null, id, b.dataset.pl);
    if (b && b.dataset.x === 'close') return closeSheet();
    if (b && b.dataset.x === 'editp') return personSheet(id);
    const y = e.target.closest('[data-pay]'); if (y) return paySheet(y.dataset.pay, id);
    const r = e.target.closest('[data-l]'); if (r) loanSheet(r.dataset.l, id);
  };
}
function personSheet(id) {
  const p = S.people.find(x => x.id === id) || { name: '', phone: '', note: '' };
  sheet(`<h3>${id ? 'Edit person' : 'New person'}</h3><label>Name</label><input id="p_n" value="${esc(p.name)}">
   <label>Phone (optional)</label><input id="p_p" value="${esc(p.phone)}"><label>Note (optional)</label><input id="p_o" value="${esc(p.note || '')}">
   <div class="btns">${id ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
  $('#sheet').oninput = null;
  $('#sheet').onclick = e => {
    const b = e.target.closest('button'); if (!b || !b.dataset.x) return; const x = b.dataset.x;
    if (x === 'close') return id ? openPerson(id) : closeSheet();
    if (x === 'del') {
      if (!ask(b)) return; const ids = S.loans.filter(l => l.personId === id).map(l => l.id);
      S.pays = S.pays.filter(y => !ids.includes(y.loanId)); S.loans = S.loans.filter(l => l.personId !== id); S.people = S.people.filter(z => z.id !== id);
      save(); closeSheet(); return render();
    }
    const name = $('#p_n').value.trim(); if (!name) return toast('Enter a name');
    if (S.people.some(z => z.id !== id && z.name.toLowerCase() === name.toLowerCase())) return toast('This person is already in your list');
    const rec = { id: id || uid(), name, phone: $('#p_p').value.trim(), note: $('#p_o').value.trim() };
    S.people = id ? S.people.map(z => z.id === id ? rec : z) : [...S.people, rec];
    save(); render(); id ? openPerson(id) : closeSheet();
  };
}
function loanSheet(id, personId, kind) {
  const old = S.loans.find(x => x.id === id);
  const hasPays = old && S.pays.some(y => y.loanId === id);
  const f = old ? { ...old } : { personId: personId || (S.people[0] || {}).id || '__new', kind: kind || 'lent', title: '', amount: '', cur: pairNow()[0], date: today(), due: '', note: '', wallet: (S.wallets.find(w => w.cur === pairNow()[0]) || S.wallets[0] || {}).id || '' };
  const touched = { v: !!old, w: !!old };
  const W = () => S.wallets.find(x => x.id === f.wallet);
  const needRate = () => !!W() && W().cur !== f.cur;
  const wc = () => (W() || {}).cur || f.cur;
  const rateVal = () => parseFloat($('#l_rate').value) || pairRate(f.cur, wc(), f.date);
  const hint = () => {
    const a = parseFloat($('#l_a').value) || 0, w = W(), out = f.kind === 'lent';
    if ($('#l_rl')) $('#l_rl').textContent = `Rate to wallet currency (1 ${f.cur} = ? ${wc()})`;
    $('#l_hint').innerHTML = w ? `${out ? 'Money goes out of' : 'Money comes into'} <b>${esc(w.name)}</b>: ${out ? '−' : '+'}${fmt(conv(a, f.cur, w.cur, needRate() ? prT(f.cur, w.cur, rateVal(), f.date) : null), w.cur)}` : 'Not recorded in any wallet.';
  };
  const rateInit = () => f.rv ?? fmtN(f.id && f.wallet === old.wallet && f.cur === old.cur ? conv(1, f.cur, wc(), recT(old)) : pairRate(f.cur, wc(), f.date));
  const draw = () => {
    sheet(`<div class="seg g4"><button data-k="lent" class="i ${f.kind === 'lent' ? 'on' : ''}">📤 I lent money</button><button data-k="borrowed" class="e ${f.kind === 'borrowed' ? 'on' : ''}">📥 I borrowed money</button></div>
    <label>Person</label><select id="l_p">${S.people.map(p => `<option value="${p.id}"${p.id === f.personId ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="__new"${f.personId === '__new' ? ' selected' : ''}>＋ New person…</option></select>
    <input id="l_new" placeholder="New person's name" style="margin-top:8px" ${f.personId === '__new' ? '' : 'hidden'}>
    <label>What is it for? (so payments can be matched)</label><input id="l_t" value="${esc(f.title)}" placeholder="e.g. Car, Bike, Rent">
    <label>Amount</label><div class="amt"><input id="l_a" type="number" inputmode="decimal" step="any" value="${f.amount}" placeholder="0.00"><select id="l_c" ${hasPays ? 'disabled' : ''}>${opts(curOpts(f.cur), f.cur)}</select></div>
    <div class="two"><div><label>Date</label><input id="l_d" type="date" value="${f.date}"></div><div><label>Due date (optional)</label><input id="l_due" type="date" value="${f.due || ''}"></div></div>
    <label>Wallet</label><select id="l_w">${walletOpts(f.wallet)}</select>
    <div id="l_rw" ${needRate() ? '' : 'hidden'}><label id="l_rl">Rate to wallet currency</label><input id="l_rate" type="number" step="any" value="${rateInit()}"></div>
    <div class="hint" id="l_hint"></div>
    <label>Note</label><input id="l_n" value="${esc(f.note || '')}" placeholder="Optional">
    <div class="btns">${old ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
    hint();
  };
  const read = () => { f.personId = $('#l_p').value; f.title = $('#l_t').value; f.amount = $('#l_a').value; f.cur = $('#l_c').value; f.date = $('#l_d').value || today(); f.due = $('#l_due').value; f.wallet = $('#l_w').value; f.rv = parseFloat($('#l_rate').value) || null; f.note = $('#l_n').value; };
  draw();
  const back = pid => pid && S.people.some(p => p.id === pid) ? openPerson(pid) : closeSheet();
  const sh = $('#sheet');
  sh.oninput = e => {
    const i = e.target.id; read();
    if (i === 'l_p') $('#l_new').hidden = e.target.value !== '__new';
    if (i === 'l_rate') touched.v = true;
    if (i === 'l_w') touched.w = true;
    if (i === 'l_c' && !touched.w) { const m = S.wallets.find(x => x.cur === f.cur); if (m) { f.wallet = m.id; $('#l_w').value = m.id; } }
    if (i === 'l_c' || i === 'l_w') { touched.v = false; f.rv = null; if ($('#l_rate')) $('#l_rate').value = fmtN(pairRate(f.cur, wc(), f.date)); }
    if ((i === 'l_d' || i === 'l_c' || i === 'l_w') && !touched.v) { const d = f.date, from = f.cur, to = wc(); autoRate(d, from, to, r => { if (f.date === d && f.cur === from && wc() === to && !touched.v && $('#l_rate')) { $('#l_rate').value = fmtN(r); hint(); } }); }
    $('#l_rw').hidden = !needRate(); hint();
  };
  sh.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.k) { read(); f.kind = b.dataset.k; const nn = $('#l_new').value; draw(); $('#l_new').value = nn; return; }
    const x = b.dataset.x; if (!x) return;
    if (x === 'close') return back(personId);
    if (x === 'del') { if (!ask(b)) return; S.pays = S.pays.filter(y => y.loanId !== id); S.loans = S.loans.filter(z => z.id !== id); save(); render(); return back(personId); }
    read(); const a = parseFloat(f.amount); if (!(a > 0)) return toast('Enter an amount greater than 0');
    if (old) { const paid = r2n(S.pays.filter(y => y.loanId === id).reduce((t, y) => t + y.applied, 0)); if (a < paid - 0.005) return toast(`Payments already recorded total ${fmt(paid, f.cur)}. The amount can't be lower than that.`); }
    let pid = f.personId;
    if (pid === '__new') {
      const name = $('#l_new').value.trim(); if (!name) return toast("Enter the new person's name");
      let p = S.people.find(z => z.name.toLowerCase() === name.toLowerCase());
      if (!p) { p = { id: uid(), name, phone: '', note: '' }; S.people.push(p); }
      pid = p.id;
    }
    const rec = { id: old ? old.id : uid(), ts: old ? old.ts : Date.now(), personId: pid, kind: f.kind, title: f.title.trim(), amount: a, cur: f.cur, date: f.date, due: f.due, note: f.note.trim(), wallet: f.wallet || null };
    stamp(rec, f.cur, wc(), needRate() ? f.rv : null);
    S.loans = old ? S.loans.map(z => z.id === id ? rec : z) : [...S.loans, rec];
    save(); render(); back(personId);
  };
}
function paySheet(id, personId, loanId) {
  const old = S.pays.find(x => x.id === id);
  if (old) loanId = old.loanId;
  personId = personId || (S.loans.find(l => l.id === loanId) || {}).personId;
  const openLoans = () => S.loans.filter(l => l.personId === personId && (outstanding(l.id, id) > 0.005 || l.id === loanId || (old && old.loanId === l.id)));
  if (!openLoans().length) return toast('This person has no pending loans or debts.');
  const first = S.loans.find(l => l.id === loanId) || openLoans()[0];
  const f = old ? { ...old } : { loanId: first.id, amount: '', cur: first.cur, date: today(), note: '', wallet: (S.wallets.find(w => w.cur === first.cur) || S.wallets[0] || {}).id || '' };
  const touched = { v: !!old, w: !!old };
  const L = () => S.loans.find(l => l.id === f.loanId);
  const W = () => S.wallets.find(x => x.id === f.wallet);
  const needRate = () => f.cur !== L().cur || (!!W() && W().cur !== f.cur);
  // one rate field: payment currency → the loan's currency (or the wallet's, when the loan's is the same)
  const rto = () => f.cur !== L().cur ? L().cur : ((W() || {}).cur || f.cur);
  const rateVal = () => parseFloat($('#y_rate').value) || pairRate(f.cur, rto(), f.date);
  const tbl = () => needRate() && rto() !== f.cur ? prT(f.cur, rto(), rateVal(), f.date) : null;
  const rateInit = () => f.rv ?? fmtN(f.id && f.cur === old.cur && f.wallet === old.wallet ? conv(1, f.cur, rto(), recT(old)) : pairRate(f.cur, rto(), f.date));
  const hint = () => {
    const a = parseFloat($('#y_a').value) || 0, l = L(), w = W(), lent = l.kind === 'lent';
    if ($('#y_rl')) $('#y_rl').textContent = `Exchange rate used (1 ${f.cur} = ? ${rto()})`;
    const applied = conv(a, f.cur, l.cur, tbl()), pend = outstanding(l.id, id), after = r2n(pend - applied);
    $('#y_hint').innerHTML = (after < -0.005 ? `⚠ <b>More than the pending ${fmt(pend, l.cur)}.</b> Check the amount and currency.` : `Pending after this payment: <b>${fmt(Math.max(0, after), l.cur)}</b>${after <= 0.005 ? ' · fully settled ✅' : ''}`)
      + `<br>${w ? `${lent ? 'Money comes into' : 'Money goes out of'} <b>${esc(w.name)}</b>: ${lent ? '+' : '−'}${fmt(conv(a, f.cur, w.cur, tbl()), w.cur)}` : 'Not recorded in any wallet.'}`;
  };
  const draw = () => {
    const l = L(), lent = l.kind === 'lent';
    sheet(`<h3>${lent ? '💰 They paid me' : '💸 I paid them'}</h3>
    <label>Which loan is this payment for?</label><select id="y_l">${openLoans().map(x => `<option value="${x.id}"${x.id === f.loanId ? ' selected' : ''}>${esc(loanName(x))} · pending ${fmt(outstanding(x.id, id), x.cur)} of ${fmt(x.amount, x.cur)}</option>`).join('')}</select>
    <label>Amount</label><div class="amt"><input id="y_a" type="number" inputmode="decimal" step="any" value="${f.amount}" placeholder="0.00"><select id="y_c">${opts(curOpts(f.cur), f.cur)}</select></div>
    <div class="hint" id="y_hint"></div><button class="btn" style="margin-top:8px;width:100%" data-x="full">Fill the full pending amount</button>
    <div class="two"><div><label>Date</label><input id="y_d" type="date" value="${f.date}"></div><div><label>Wallet</label><select id="y_w">${walletOpts(f.wallet)}</select></div></div>
    <div id="y_rw" ${needRate() ? '' : 'hidden'}><label id="y_rl">Exchange rate used</label><input id="y_rate" type="number" step="any" value="${rateInit()}"></div>
    <label>Note</label><input id="y_n" value="${esc(f.note || '')}" placeholder="Optional">
    <div class="btns">${old ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
    hint();
  };
  const read = () => { f.loanId = $('#y_l').value; f.amount = $('#y_a').value; f.cur = $('#y_c').value; f.date = $('#y_d').value || today(); f.wallet = $('#y_w').value; f.rv = parseFloat($('#y_rate').value) || null; f.note = $('#y_n').value; };
  draw();
  const back = () => personId && S.people.some(p => p.id === personId) ? openPerson(personId) : closeSheet();
  const sh = $('#sheet');
  sh.oninput = e => {
    const i = e.target.id; read();
    if (i === 'y_l') { f.cur = L().cur; const m = S.wallets.find(x => x.cur === f.cur); if (m && !touched.w) f.wallet = m.id; draw(); return; }
    if (i === 'y_rate') touched.v = true;
    if (i === 'y_w') touched.w = true;
    if (i === 'y_c' && !touched.w) { const m = S.wallets.find(x => x.cur === f.cur); if (m) { f.wallet = m.id; $('#y_w').value = m.id; } }
    if (i === 'y_c' || i === 'y_w') { touched.v = false; f.rv = null; if ($('#y_rate')) $('#y_rate').value = fmtN(pairRate(f.cur, rto(), f.date)); }
    if ((i === 'y_d' || i === 'y_c' || i === 'y_w') && !touched.v) { const d = f.date, from = f.cur, to = rto(); autoRate(d, from, to, r => { if (f.date === d && f.cur === from && rto() === to && !touched.v && $('#y_rate')) { $('#y_rate').value = fmtN(r); hint(); } }); }
    $('#y_rw').hidden = !needRate(); hint();
  };
  sh.onclick = e => {
    const b = e.target.closest('button'); if (!b || !b.dataset.x) return; const x = b.dataset.x;
    if (x === 'close') return back();
    if (x === 'full') { read(); f.cur = L().cur; f.amount = outstanding(f.loanId, id); return draw(); }
    if (x === 'del') { if (!ask(b)) return; S.pays = S.pays.filter(z => z.id !== id); save(); render(); return back(); }
    read(); const a = parseFloat(f.amount); if (!(a > 0)) return toast('Enter an amount greater than 0');
    const l = L(), applied = r2n(conv(a, f.cur, l.cur, tbl())), pend = outstanding(l.id, id);
    if (applied > pend + 0.005) return toast(`That is more than the pending ${fmt(pend, l.cur)} for "${loanName(l)}". Check the amount and currency.`);
    const rec = { id: old ? old.id : uid(), ts: old ? old.ts : Date.now(), loanId: f.loanId, amount: a, cur: f.cur, date: f.date, note: f.note.trim(), wallet: f.wallet || null, applied };
    stamp(rec, f.cur, rto(), needRate() ? f.rv : null, [l.cur, ...(W() ? [W().cur] : [])]);
    S.pays = old ? S.pays.map(z => z.id === id ? rec : z) : [...S.pays, rec];
    save(); render(); back();
  };
}

/* ---------- second-layer sheet (pickers) ---------- */
function sheet2(html) { $('#sheet2').innerHTML = html; $('#modal2').hidden = false; }
function closeSheet2() { $('#modal2').hidden = true; }

function pickIcon(cur, cb) {
  const bankTab = g => BANKS.filter(b => b[5] === g).map(b => 'b:' + b[0]);
  const tabs = [['Mine', () => S.myIcons], ['Indian banks', () => bankTab('in')], ['UAE banks', () => bankTab('ae')], ['Pay & transfer', () => bankTab('pay')], ...EMOJI_GROUPS.map(([n, l]) => [n, () => l.map(e => 'e:' + e)])];
  let cur_ = cur, tab_ = cur && cur.startsWith('i:') ? 0 : cur && cur.startsWith('b:') ? (BANKS.find(b => 'b:' + b[0] === cur) || [0, 0, 0, 0, 0, 'in'])[5] === 'ae' ? 2 : (BANKS.find(b => 'b:' + b[0] === cur) || [])[5] === 'pay' ? 3 : 1 : 4;
  if (tab_ === 0 && !S.myIcons.length) tab_ = 4;
  const grid = () => {
    const items = tabs[tab_][1](), bank = tab_ >= 1 && tab_ <= 3;
    return (bank ? '<div class="hint" style="margin:0 0 10px">Colour badges with the bank’s initials, not official logos. For a real logo, tap “Import image”.</div>' : '')
      + (items.length ? `<div class="tiles">${items.map(i => `<div class="tilew"><button type="button" class="tile${i === cur_ ? ' on' : ''}" data-ic="${esc(i)}" title="${esc(i.startsWith('b:') ? (BANKS.find(b => 'b:' + b[0] === i) || [0, 0, ''])[2] : '')}"><span class="ico">${ico(i)}</span></button>${tab_ === 0 ? `<span class="del" data-delic="${esc(i)}">×</span>` : ''}</div>`).join('')}</div>`
        : '<div class="empty">No imported images yet.<br>Tap “Import image” below.</div>');
  };
  const draw = () => {
    sheet2(`<h3>Choose an icon</h3>
    <div class="chips tabs">${tabs.map((t, i) => `<button type="button" data-tb="${i}" class="${i === tab_ ? 'on' : ''}">${esc(t[0])}</button>`).join('')}</div>
    <div id="ic_grid">${grid()}</div>
    <label>Or type / paste any emoji</label><div class="amt" style="grid-template-columns:1fr 90px"><input id="ic_t" placeholder="😀"><button type="button" class="btn p" data-x="use">Use</button></div>
    <div class="btns"><button type="button" class="btn" data-x="imp">📷 Import image</button><button type="button" class="btn" data-x="close">Close</button></div>`);
    const act = $('#sheet2 .chips .on'); if (act) act.scrollIntoView({ inline: 'center', block: 'nearest' });
  };
  draw();
  $('#sheet2').onclick = e => {
    const t = e.target.closest('[data-tb]'), i = e.target.closest('[data-ic]'), d = e.target.closest('[data-delic]'), b = e.target.closest('[data-x]');
    if (t) { tab_ = +t.dataset.tb; return draw(); }
    if (d) { S.myIcons = S.myIcons.filter(x => x !== d.dataset.delic); save(); $('#ic_grid').innerHTML = grid(); return; }
    if (i) { cb(i.dataset.ic); return closeSheet2(); }
    if (!b) return;
    if (b.dataset.x === 'close') return closeSheet2();
    if (b.dataset.x === 'use') { const v = $('#ic_t').value.trim(); if (!v) return toast('Type or paste an emoji first'); cb('e:' + v); return closeSheet2(); }
    if (b.dataset.x === 'imp') {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
      inp.onchange = () => inp.files[0] && importImage(inp.files[0], v => { S.myIcons = [v, ...S.myIcons.filter(x => x !== v)].slice(0, 60); save(); cb(v); closeSheet2(); toast('Image added to “Mine”'); });
      inp.click();
    }
  };
}

function pickCat(kind, curId, cb) {
  let q = '';
  const rows = () => {
    const out = [], ql = q.trim().toLowerCase();
    const walk = (pid, d) => kids(pid, kind).forEach(c => {
      const path = catPathStr(c.id);
      if (!ql || path.toLowerCase().includes(ql)) out.push(`<div class="trow pick${c.id === curId ? ' sel' : ''}" data-pc="${c.id}" style="padding-left:${(ql ? 0 : d) * 20 + 6}px"><div class="ico sm">${ico(c.icon)}</div><div class="m"><div>${esc(ql ? path : c.name)}</div></div></div>`);
      walk(c.id, d + 1);
    });
    walk(null, 0);
    return out.join('') || '<div class="empty">No category found.</div>';
  };
  sheet2(`<h3>Choose ${kind} category</h3><input id="pc_q" placeholder="Search…" style="margin-bottom:8px"><div id="pc_l">${rows()}</div>
    <div class="hint">Need a new one or a sub-category? Add it in the <b>Categories</b> tab.</div><div class="btns"><button type="button" class="btn" data-x="close">Close</button></div>`);
  $('#sheet2').oninput = e => { if (e.target.id === 'pc_q') { q = e.target.value; $('#pc_l').innerHTML = rows(); } };
  $('#sheet2').onclick = e => {
    const r = e.target.closest('[data-pc]'); if (r) { cb(r.dataset.pc); return closeSheet2(); }
    if (e.target.closest('[data-x=close]')) closeSheet2();
  };
}

let catKind = 'expense'; const catOpen = new Set();
function vCats() {
  const rec = (pid, d) => kids(pid, catKind).map(c => {
    const k = kids(c.id), open = catOpen.has(c.id), n = S.tx.filter(t => descIds(c.id).includes(t.catId)).length;
    return `<div class="trow" style="padding-left:${d * 20}px">${k.length ? `<button class="chev" data-a="tog" data-id="${c.id}">${open ? '▾' : '▸'}</button>` : '<span class="chev"></span>'}
      <div class="ico sm">${ico(c.icon)}</div><div class="m" data-a="editcat" data-id="${c.id}"><div>${esc(c.name)}</div><small>${n} ${n === 1 ? 'entry' : 'entries'}${k.length ? ` · ${k.length} sub` : ''}</small></div>
      <button class="plus" data-a="addsub" data-id="${c.id}" aria-label="Add sub-category">＋</button></div>${open ? rec(c.id, d + 1) : ''}`;
  }).join('');
  return `<h2>Categories</h2>
  <div class="chips"><button data-a="ckind" data-k="expense" class="${catKind === 'expense' ? 'on' : ''}">Expense</button><button data-a="ckind" data-k="income" class="${catKind === 'income' ? 'on' : ''}">Income</button>
  <button data-a="expandall">Expand all</button><button data-a="collapseall">Collapse all</button></div>
  <div class="card">${rec(null, 0)}</div>
  <div class="hint">Tap a row to edit or move it. Tap ＋ to add a sub-category inside it. You can go as deep as you like.</div>`;
}

function catSheet(id, parentId) {
  const c = catById(id);
  const f = c ? { ...c } : { parentId: parentId || null, kind: parentId ? catById(parentId).kind : catKind, name: '', icon: 'e:📁' };
  const bad = c ? descIds(id) : [];
  const draw = () => {
    const popts = ['<option value="">— Top level —</option>'];
    const walk = (pid, d) => kids(pid, f.kind).forEach(k => { if (bad.includes(k.id)) return; popts.push(`<option value="${k.id}"${k.id === f.parentId ? ' selected' : ''}>${'\u00A0\u00A0'.repeat(d)}${d ? '└ ' : ''}${esc(k.name)}</option>`); walk(k.id, d + 1); });
    walk(null, 0);
    sheet(`<h3>${c ? 'Edit' : 'New'} ${f.parentId ? 'sub-category' : 'category'}</h3>
    ${!c && !f.parentId ? `<div class="seg"><button class="e ${f.kind === 'expense' ? 'on' : ''}" data-kd="expense">Expense</button><button class="i ${f.kind === 'income' ? 'on' : ''}" data-kd="income">Income</button></div>` : ''}
    <label>Name</label><input id="c_n" value="${esc(f.name)}" placeholder="e.g. Groceries">
    <label>Icon</label><button type="button" class="iconbtn" id="c_ic"><span class="ico sm">${ico(f.icon)}</span><span class="cp">Choose icon (banks, shopping, emoji, your image)</span></button>
    <label>Inside</label><select id="c_p">${popts.join('')}</select>
    <div class="hint" id="c_h"></div>
    <div class="btns">${c ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
    hint();
  };
  const hint = () => { const p = f.parentId ? catPath(f.parentId).join(' › ') + ' › ' : ''; $('#c_h').innerHTML = `Will appear as: <b>${esc(p + (($('#c_n').value || f.name).trim() || '…'))}</b>${c ? '<br>Deleting moves its sub-categories and transactions up one level.' : ''}`; };
  const read = () => { f.name = $('#c_n').value; f.parentId = $('#c_p').value || null; };
  draw();
  const sh = $('#sheet');
  sh.oninput = e => { if (e.target.id === 'c_n' || e.target.id === 'c_p') { read(); hint(); } };
  sh.onclick = e => {
    if (e.target.closest('#c_ic')) return pickIcon(f.icon, v => { f.icon = v; $('#c_ic .ico').innerHTML = ico(v); });
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.kd) { read(); f.kind = b.dataset.kd; f.parentId = null; return draw(); }
    const x = b.dataset.x; if (!x) return;
    if (x === 'close') return closeSheet();
    if (x === 'del') {
      if (!ask(b)) return;
      const up = c.parentId || null, target = up || ensureRoot(c.kind).id;
      kids(id).forEach(k => k.parentId = up);
      S.tx.forEach(t => { if (t.catId === id) t.catId = target; });
      S.cats = S.cats.filter(z => z.id !== id); ensureRoot(c.kind); save(); closeSheet(); return render();
    }
    read(); const name = f.name.trim(); if (!name) return toast('Enter a name');
    if (kids(f.parentId, f.kind).some(k => k.id !== id && k.name.toLowerCase() === name.toLowerCase())) return toast('This name already exists here');
    if (c) S.cats = S.cats.map(z => z.id === id ? { ...z, name, icon: f.icon, parentId: f.parentId } : z);
    else { S.cats.push({ id: uid(), parentId: f.parentId, kind: f.kind, name, icon: f.icon }); if (f.parentId) catOpen.add(f.parentId); }
    catKind = f.kind; save(); closeSheet(); render();
  };
}

function walletSheet(id) {
  const w = S.wallets.find(x => x.id === id) || { name: '', cur: 'AED', initial: 0 };
  let wIc = w.icon || '';
  let kind = isCard(w) ? 'card' : 'normal';
  sheet(`<h3>${id ? 'Edit' : 'New'} wallet</h3><div class="seg"><button type="button" data-wk="normal" class="${kind === 'normal' ? 'on a' : ''}">👛 Cash / Bank</button><button type="button" data-wk="card" class="${kind === 'card' ? 'on a' : ''}">💳 Credit card</button></div><label>Name</label><input id="w_n" value="${esc(w.name)}">
   <label>Icon (bank logo, emoji or your own image)</label><button type="button" class="iconbtn" id="w_ic"><span class="ico sm">${ico(wIc || 'e:👛')}</span><span class="cp">Choose icon</span></button>
   <label>Currency</label><select id="w_c" ${id ? 'disabled' : ''}>${opts(curOpts(w.cur), w.cur)}</select>
   <div id="w_normal" ${kind === 'card' ? 'hidden' : ''}><label>Starting balance</label><input id="w_i" type="number" step="any" value="${isCard(w) ? 0 : w.initial}"></div>
   <div id="w_card" ${kind === 'card' ? '' : 'hidden'}><label>Credit limit</label><input id="w_l" type="number" inputmode="decimal" step="any" value="${w.limit || ''}" placeholder="e.g. 10000">
     <label>Starting amount owed (before the entries in this app)</label><input id="w_o" type="number" inputmode="decimal" step="any" value="${isCard(w) ? -w.initial || 0 : 0}">
     <label>Bill generation day of the month (1–31, optional)</label><input id="w_bd" type="number" inputmode="numeric" min="1" max="31" step="1" value="${w.billDay || ''}" placeholder="e.g. 20">
     <label>Payment due day of the month (1–31, optional)</label><input id="w_dd" type="number" inputmode="numeric" min="1" max="31" step="1" value="${w.dueDay || ''}" placeholder="e.g. 5">
     <label>Remind me this many days before</label><input id="w_rd" type="number" inputmode="numeric" min="0" max="25" step="1" value="${w.remindDays ?? 3}">
     <div class="hint">The reminder appears inside Money Manager when you open it. It does not send a notification while the app is closed.</div></div>
   <div class="btns">${id && S.wallets.length > 1 ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
  $('#sheet').oninput = null;
  $('#sheet').onclick = e => {
    const k = e.target.closest('[data-wk]');
    if (k) { kind = k.dataset.wk; $('#sheet').querySelectorAll('[data-wk]').forEach(b => b.className = b === k ? 'on a' : ''); $('#w_normal').hidden = kind === 'card'; $('#w_card').hidden = kind !== 'card'; return; }
    if (e.target.closest('#w_ic')) return pickIcon(wIc || 'e:👛', v => { wIc = v; $('#w_ic .ico').innerHTML = ico(v); });
    const x = e.target.dataset.x; if (!x) return;
    if (x === 'close') return closeSheet();
    if (x === 'del') { if (!ask(e.target)) return; S.wallets = S.wallets.filter(z => z.id !== id); S.tx = S.tx.filter(t => t.wallet !== id); S.loans.forEach(l => { if (l.wallet === id) l.wallet = null; }); S.pays.forEach(p => { if (p.wallet === id) p.wallet = null; });
      // keep card payments while the other wallet exists, so its balance stays right
      S.transfers = S.transfers.filter(t => S.wallets.some(z => z.id === t.from || z.id === t.to)); }
    else {
      const name = $('#w_n').value.trim(); if (!name) return toast('Enter a name');
      const rec = { id: id || uid(), name, cur: $('#w_c').value, initial: parseFloat($('#w_i').value) || 0, icon: wIc || undefined };
      if (kind === 'card') {
        const limit = parseFloat($('#w_l').value); if (!(limit > 0)) return toast('Enter the credit limit');
        const dd = $('#w_dd').value.trim(), dueDay = dd ? Number(dd) : null, rd = $('#w_rd').value.trim(), remindDays = rd ? Number(rd) : 3;
        if (dd && !(Number.isInteger(dueDay) && dueDay >= 1 && dueDay <= 31)) return toast('Due day must be a number from 1 to 31');
        const bd = $('#w_bd').value.trim(), billDay = bd ? Number(bd) : null;
        if (bd && !(Number.isInteger(billDay) && billDay >= 1 && billDay <= 31)) return toast('Bill day must be a number from 1 to 31');
        if (billDay && billDay === dueDay) return toast('Bill day and due day must be different');
        if (!(Number.isInteger(remindDays) && remindDays >= 0 && remindDays <= 25)) return toast('Remind days must be from 0 to 25');
        const same = w.dueDay === dueDay && (w.billDay || null) === billDay;
        Object.assign(rec, { kind: 'card', limit, initial: -(parseFloat($('#w_o').value) || 0), billDay, dueDay, remindDays, dueSince: same ? w.dueSince : today(), doneFor: same ? w.doneFor : undefined });
      }
      S.wallets = id ? S.wallets.map(z => z.id === id ? rec : z) : [...S.wallets, rec];
    }
    save(); closeSheet(); render();
  };
}

/* ---------- account screens ---------- */
// swap the data on screen when the logged-in account changes
function openStore(auth) {
  clearTimeout(syncTimer); AUTH = auth; saveAuth(); S = loadStore();
  booting = true; migrateDebts(); migrateLedger(); migrateCats(); booting = false;
  dQuery = ''; catOpen.clear(); applyTheme(); closeSheet(); closeSheet2(); setSync(AUTH.dirty ? 'wait' : 'ok'); render(); fetchRate();
}
// remember each account's sync position, so unsaved offline changes survive logging out
const metaKey = email => 'mm_meta:' + email;
function startSession(j) {
  let m = {}; try { m = JSON.parse(localStorage.getItem(metaKey(j.email)) || '{}'); } catch (e) {}
  openStore({ ...m, token: j.token, email: j.email }); reconcile();
}
function dropSession() {
  if (AUTH.email) { try { localStorage.setItem(metaKey(AUTH.email), JSON.stringify({ ver: AUTH.ver, dirty: AUTH.dirty })); } catch (e) {} }
  openStore({});
}
function eraseAccountHere() {
  const email = AUTH.email, key = storeKey();
  openStore({});
  if (email) { try { localStorage.removeItem(key); localStorage.removeItem(metaKey(email)); } catch (e) {} }
}
function adoptCloud(data, ver) {
  S = Object.assign(defaults(), JSON.parse(data)); AUTH.ver = ver; AUTH.dirty = false; saveAuth(); saveLocal();
  booting = true; migrateLedger(); migrateCats(); booting = false; saveLocal(); applyTheme(); setSync('ok'); closeSheet(); render();
}
async function pushNow(force) {
  if (!AUTH.token) return;
  if (syncBusy) { syncAgain = true; return; }
  syncBusy = true; setSync('busy');
  const who = AUTH.token, sent = JSON.stringify(S);
  try {
    const j = await api('put', { data: sent, base: AUTH.ver || 0, force: !!force });
    if (AUTH.token === who) { AUTH.ver = j.updated_at; AUTH.dirty = JSON.stringify(S) !== sent; saveAuth(); setSync(AUTH.dirty ? 'wait' : 'ok'); if (AUTH.dirty) syncAgain = true; }
  } catch (e) {
    if (AUTH.token !== who) {} // the account changed while this request was running
    else if (e.status === 409) { setSync('conflict'); chooseSheet(e.data); }
    else if (e.status === 401) { dropSession(); toast('Session expired. Please log in again.'); }
    else { setSync('off'); clearTimeout(syncTimer); syncTimer = setTimeout(() => pushNow(), 30000); }
  }
  syncBusy = false; if (syncAgain) { syncAgain = false; scheduleSync(); }
}
async function reconcile() {
  const who = AUTH.token;
  try {
    const j = await api('get');
    if (AUTH.token !== who) return;
    if (!j.data) { AUTH.ver = 0; return pushNow(); }
    if (j.updated_at === AUTH.ver) { if (AUTH.dirty) pushNow(); else setSync('ok'); return; }
    const empty = !(S.tx.length || S.loans.length || S.people.length);
    if (empty || (AUTH.ver && !AUTH.dirty)) return adoptCloud(j.data, j.updated_at);
    chooseSheet(j);
  } catch (e) { if (AUTH.token !== who) return; if (e.status === 401) { dropSession(); toast('Session expired. Please log in again.'); } else setSync('off'); }
}
function chooseSheet(j) {
  let c = {}; try { c = JSON.parse(j.data); } catch (e) {}
  const n = x => (x.tx || []).length + ' transactions · ' + (x.loans || []).length + ' loans/debts';
  sheet(`<h3>Which data do you want to keep?</h3><div class="hint">Your account already has saved data that is different from this device.<br><br>☁️ <b>Account:</b> ${n(c)}<br>📱 <b>This device:</b> ${n(S)}</div>
    <div class="btns"><button class="btn p" data-x="cloud">Use account data</button></div><div class="btns"><button class="btn" data-x="local">Replace account data with this device</button></div>`);
  $('#sheet').oninput = null;
  $('#sheet').onclick = e => {
    const x = e.target.dataset.x; if (!x) return;
    if (x === 'cloud') adoptCloud(j.data, j.updated_at);
    else { AUTH.ver = j.updated_at; closeSheet(); pushNow(true); }
  };
}
function authSheet(mode) {
  const reg = mode === 'register';
  sheet(`<h3>${reg ? 'Create account' : 'Log in'}</h3><div class="hint" style="margin:0 0 6px">Your data is saved to your account, so you can open it on any phone or computer.</div>
    <label>Email</label><input id="a_e" type="email" autocomplete="email" inputmode="email" autocapitalize="none">
    <label>Password${reg ? ' (at least 8 characters)' : ''}</label><input id="a_p" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}">
    ${reg ? '<label>Repeat password</label><input id="a_p2" type="password" autocomplete="new-password">' : ''}
    <div class="btns"><button class="btn p" data-x="go">${reg ? 'Create account' : 'Log in'}</button></div>
    <div class="btns"><button class="btn" data-x="sw">${reg ? 'I already have an account' : 'New here? Create account'}</button><button class="btn" data-x="skip">Close</button></div>
    ${reg ? '' : '<div class="btns"><button class="btn" data-x="forgot">Forgot password?</button></div>'}`);
  const sh = $('#sheet'); sh.oninput = null;
  const go = async () => {
    const email = $('#a_e').value.trim(), password = $('#a_p').value;
    if (!/^\S+@\S+\.\S+$/.test(email)) return toast('Enter a valid email address');
    if (password.length < (reg ? 8 : 1)) return toast(reg ? 'Password must be at least 8 characters' : 'Enter your password');
    if (reg && password !== $('#a_p2').value) return toast('The two passwords do not match');
    const btn = sh.querySelector('[data-x=go]'); btn.disabled = true; btn.textContent = 'Please wait…';
    try { startSession(await api(reg ? 'register' : 'login', { email, password, token: undefined })); }
    catch (e) { if (e.data && e.data.full) return accessSheet(email); toast(e.message); btn.disabled = false; btn.textContent = reg ? 'Create account' : 'Log in'; }
  };
  sh.onclick = e => { const x = e.target.dataset.x; if (x === 'go') go(); else if (x === 'forgot') forgotSheet($('#a_e').value.trim()); else if (x === 'sw') authSheet(reg ? 'login' : 'register'); else if (x === 'skip') closeSheet(); };
  sh.onkeydown = e => { if (e.key === 'Enter') go(); };
}

function forgotSheet(email) {
  sheet(`<h3>Forgot password</h3><div class="hint" style="margin:0 0 6px">Enter your account email. We will send you a link to set a new password.</div>
    <label>Email</label><input id="fp_e" type="email" autocomplete="email" inputmode="email" autocapitalize="none" value="${esc(email || '')}">
    <div class="btns"><button class="btn p" data-x="go">Email me the link</button></div><div class="btns"><button class="btn" data-x="back">Back to log in</button></div>`);
  const sh = $('#sheet'); sh.oninput = null;
  const go = async () => {
    const address = $('#fp_e').value.trim();
    if (!/^\S+@\S+\.\S+$/.test(address)) return toast('Enter a valid email address');
    const btn = sh.querySelector('[data-x=go]'); btn.disabled = true; btn.textContent = 'Please wait…';
    try {
      await api('forgot', { email: address, token: undefined });
      sheet(`<h3>Check your email</h3><div class="hint" style="margin:0">If an account exists for <b>${esc(address)}</b>, a link to set a new password is on its way. It works for 1 hour. Look in the spam folder too.</div><div class="btns"><button class="btn p" data-x="back">Back to log in</button></div>`);
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Email me the link'; }
  };
  sh.onclick = e => { const x = e.target.dataset.x; if (x === 'go') go(); else if (x === 'back') authSheet('login'); };
  sh.onkeydown = e => { if (e.key === 'Enter' && $('#fp_e')) go(); };
}
function resetSheet(resetToken) {
  sheet(`<h3>Set a new password</h3><label>New password (at least 8 characters)</label><input id="np_1" type="password" autocomplete="new-password">
    <label>Repeat new password</label><input id="np_2" type="password" autocomplete="new-password">
    <div class="btns"><button class="btn p" data-x="go">Save new password</button></div><div class="btns"><button class="btn" data-x="close">Cancel</button><button class="btn" data-x="again">Ask for a new link</button></div>`);
  const sh = $('#sheet'); sh.oninput = null;
  const go = async () => {
    const password = $('#np_1').value;
    if (password.length < 8) return toast('Password must be at least 8 characters');
    if (password !== $('#np_2').value) return toast('The two passwords do not match');
    const btn = sh.querySelector('[data-x=go]'); btn.disabled = true; btn.textContent = 'Please wait…';
    try {
      const j = await api('reset', { reset_token: resetToken, password, token: undefined });
      if (AUTH.token) dropSession();
      startSession(j); toast('Password changed. You are logged in.');
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Save new password'; }
  };
  sh.onclick = e => { const x = e.target.dataset.x; if (x === 'go') go(); else if (x === 'close') closeSheet(); else if (x === 'again') forgotSheet(''); };
  sh.onkeydown = e => { if (e.key === 'Enter') go(); };
}
function accessSheet(email) {
  sheet(`<h3>All account places are taken</h3><div class="hint" style="margin:0 0 6px">You can ask the owner to give you access.</div>
    <label>Your email</label><input id="rq_e" type="email" autocapitalize="none" value="${esc(email || '')}">
    <label>Message (optional)</label><input id="rq_n" maxlength="300" placeholder="Who you are">
    <div class="btns"><button class="btn p" data-x="go">Request access</button></div><div class="btns"><button class="btn" data-x="back">Back to log in</button></div>`);
  const sh = $('#sheet'); sh.oninput = null;
  const go = async () => {
    const address = $('#rq_e').value.trim();
    if (!/^\S+@\S+\.\S+$/.test(address)) return toast('Enter a valid email address');
    const btn = sh.querySelector('[data-x=go]'); btn.disabled = true; btn.textContent = 'Please wait…';
    try {
      await api('request_access', { email: address, note: $('#rq_n').value, token: undefined });
      sheet(`<h3>Request received</h3><div class="hint" style="margin:0">If the owner approves, you can create your account with <b>${esc(address)}</b>.</div><div class="btns"><button class="btn p" data-x="back">Back to log in</button></div>`);
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Request access'; }
  };
  sh.onclick = e => { const x = e.target.dataset.x; if (x === 'go') go(); else if (x === 'back') authSheet('login'); };
  sh.onkeydown = e => { if (e.key === 'Enter' && $('#rq_e')) go(); };
}
// owner's screen, reached from the emailed request
async function approveSheet(approveToken) {
  let who;
  try { who = await api('approve', { approve_token: approveToken, preview: true, token: undefined }); } catch (e) { return toast(e.message); }
  sheet(`<h3>Account request</h3><div class="hint" style="margin:0">Give access to <b>${esc(who.email)}</b>?${who.note ? '<br>Message: ' + esc(who.note) : ''}</div>
    <div class="btns"><button class="btn" data-x="close">Not now</button><button class="btn p" data-x="go">Approve</button></div>`);
  const sh = $('#sheet'); sh.oninput = null;
  sh.onclick = async e => {
    const x = e.target.dataset.x; if (x === 'close') return closeSheet(); if (x !== 'go') return;
    e.target.disabled = true;
    try { await api('approve', { approve_token: approveToken, token: undefined }); closeSheet(); toast('Approved ' + who.email); } catch (er) { toast(er.message); e.target.disabled = false; }
  };
}
// opens the right screen when the page was reached through an emailed link
function checkMailLink() {
  const m = location.hash.match(/^#(reset|approve)=([\w-]+)$/); if (!m || !cloudOn()) return false;
  history.replaceState(null, '', location.pathname + location.search); (m[1] === 'reset' ? resetSheet : approveSheet)(m[2]); return true;
}

/* ---------- events ---------- */
document.addEventListener('input', e => {
  if (e.target.id === 't_custom') { S.theme = { ...S.theme, accent: e.target.value }; applyTheme(); save(); document.querySelectorAll('.sw.on').forEach(x => x.classList.remove('on')); }
  if (e.target.id === 'dq') { dQuery = e.target.value; $('#plist').innerHTML = plist(); } });
document.addEventListener('change', e => {
  if (e.target.id === 'pairSel') { S.pairIdx = +e.target.value; if (!pairNow().includes(S.view)) S.view = pairNow()[1]; save(); render(); return; }
  if (e.target.id === 'r_from' || e.target.id === 'r_to') { if (e.target.value) { if (e.target.id === 'r_from') rFrom = e.target.value; else rTo = e.target.value; render(); } return; }
  const k = e.target.dataset && e.target.dataset.rd; if (!k) return;
  const r = parseFloat(e.target.value), [pa, pb] = pairNow();
  if (r > 0) {
    if (k === today()) setManualRate(pa, pb, r);
    else if (isAI(pa, pb)) S.rates[k] = pa === 'AED' ? r : 1 / r;
    else { const T = { ...histT(k) }; T[pb] = T[pa] * r; S.fx.hist[k] = T; }
    save(); render(); toast('Rate saved for ' + k);
  }
});
document.addEventListener('click', e => {
  if (e.target.id === 'modal') return closeSheet();
  if (e.target.id === 'modal2') return closeSheet2();
  if (e.target.closest('#rateChip')) { tab = 'settings'; return render(); }
  if (e.target.closest('#themeBtn')) { const order = ['auto', 'light', 'dark']; S.theme = { ...S.theme, mode: order[(order.indexOf(S.theme.mode) + 1) % 3] }; applyTheme(); save(); toast('Theme: ' + S.theme.mode); if (tab === 'settings') render(); return; }
  if (e.target.closest('#sync')) { if (AUTH.token) { tab = 'settings'; return render(); } return authSheet('login'); }
  const cur = e.target.closest('#viewSwitch button');
  if (cur) { S.view = cur.dataset.cur; save(); return render(); }
  const nav = e.target.closest('#nav button');
  if (nav) { tab = nav.dataset.tab; enterNext = true; return render(); }
  if (e.target.closest('#fab')) return tab === 'cats' ? catSheet() : tab === 'debts' ? loanSheet() : tab === 'wallets' ? walletSheet() : txSheet();
  const el = e.target.closest('[data-a]'); if (!el) return;
  const a = el.dataset.a, id = el.dataset.id;
  if (a === 'pm') { ym = shiftMonth(ym, -1); render(); }
  else if (a === 'nm') { ym = shiftMonth(ym, 1); render(); }
  else if (a === 'rwf') { rWallet = id || ''; render(); }
  else if (a === 'wf') { txWallet = id || ''; render(); }
  else if (a === 'edit') txSheet(id);
  else if (a === 'carry') { S.carry = el.dataset.v === '1'; save(); render(); }
  else if (a === 'rsrc') { S.rateSource = el.dataset.s; save(); fetchRate(true).then(() => render()); }
  else if (a === 'rrange') { rRange = el.dataset.r; render(); }
  else if (a === 'rprev' || a === 'rnext') { const n = +rRange || 1, nx = shiftMonth(rYm, a === 'rprev' ? -n : n); rYm = nx > today().slice(0, 7) ? today().slice(0, 7) : nx; render(); }
  else if (a === 'rquick') { const q = el.dataset.q, d = new Date(); rTo = today(); if (q === 'year') rFrom = d.getFullYear() + '-01-01'; else { d.setDate(d.getDate() - (+q - 1)); rFrom = dstr(d); } rRange = 'custom'; render(); }
  else if (a === 'tog') { catOpen.has(id) ? catOpen.delete(id) : catOpen.add(id); render(); }
  else if (a === 'editcat') catSheet(id);
  else if (a === 'addsub') catSheet(null, id);
  else if (a === 'ckind') { catKind = el.dataset.k; render(); }
  else if (a === 'expandall') { S.cats.forEach(c => catOpen.add(c.id)); render(); }
  else if (a === 'collapseall') { catOpen.clear(); render(); }
  else if (a === 'tmode') { S.theme = { ...S.theme, mode: el.dataset.m }; applyTheme(); save(); render(); }
  else if (a === 'taccent') { S.theme = { ...S.theme, accent: el.dataset.c }; applyTheme(); save(); render(); }
  else if (a === 'login') authSheet('login');
  else if (a === 'register') authSheet('register');
  else if (a === 'syncnow') pushNow();
  else if (a === 'logout') {
    if (!navigator.onLine && !el.dataset.armed) { ask(el); return toast('You are offline: logging in again needs internet.'); }
    api('logout').catch(() => {}); dropSession(); toast('Logged out.');
  }
  else if (a === 'guestexport') {
    const l = document.createElement('a'); l.href = URL.createObjectURL(new Blob([JSON.stringify(guestData(), null, 2)], { type: 'application/json' }));
    l.download = `money-manager-device-${today()}.json`; l.click();
  }
  else if (a === 'guestdelete') { if (!ask(el)) return; try { localStorage.removeItem(KEY); } catch (er) {} render(); toast('Deleted from this device'); }
  else if (a === 'logoutwipe') { if (!ask(el)) return; api('logout').catch(() => {}); eraseAccountHere(); toast('Logged out and erased from this device'); }
  else if (a === 'person') openPerson(id);
  else if (a === 'ploan') openPerson(el.dataset.pid);
  else if (a === 'ppay') paySheet(id, el.dataset.pid);
  else if (a === 'newperson') personSheet();
  else if (a === 'dismissSkipped') { S.skipped = []; save(); render(); }
  else if (a === 'dfilter') { dFilter = el.dataset.f; render(); }
  else if (a === 'editw') walletSheet(id);
  else if (a === 'paycard') paySheetCard(id);
  else if (a === 'duedone') { const w = S.wallets.find(x => x.id === id); if (w) { w.doneFor = el.dataset.d; save(); render(); toast('Reminder cleared for this month'); } }
  else if (a === 'xfer') paySheetCard(null, id);
  else if (a === 'refresh') fetchRate(true).then(ok => ok && toast('Live rate updated'));
  else if (a === 'setrate') {
    const r = parseFloat($('#s_rate').value); if (!(r > 0)) return toast('Enter a valid rate');
    setManualRate(pairNow()[0], pairNow()[1], r); save(); render(); toast('Today\'s rate saved');
  }
  else if (a === 'curtog') {
    const c = el.dataset.c, on = S.curs.includes(c);
    if (on) { if (S.wallets.some(w => w.cur === c) || S.pairs.some(p => p.includes(c))) return toast(c + ' is used by a wallet or a pair. Remove those first.'); S.curs = S.curs.filter(x => x !== c); save(); render(); }
    else { S.curs = [...S.curs, c]; save(); render(); fetchRate(false, true); }
  }
  else if (a === 'addpair') {
    const x = $('#np_a').value, y = $('#np_b').value;
    if (x === y) return toast('Choose two different currencies');
    if (S.pairs.some(p => p[0] === x && p[1] === y)) return toast('That pair is already there');
    S.pairs = [...S.pairs, [x, y]]; S.curs = [...new Set([...S.curs, x, y])]; S.pairIdx = S.pairs.length - 1; S.view = y;
    save(); render(); fetchRate(false, true); toast(`Added ${x} / ${y}`);
  }
  else if (a === 'usepair') { S.pairIdx = +id; if (!pairNow().includes(S.view)) S.view = pairNow()[1]; save(); render(); }
  else if (a === 'rmpair') {
    if (S.pairs.length < 2) return toast('Keep at least one pair');
    S.pairs = S.pairs.filter((_, i) => i !== +id); S.pairIdx = Math.min(S.pairIdx, S.pairs.length - 1); if (S.pairIdx < 0) S.pairIdx = 0;
    if (!pairNow().includes(S.view)) S.view = pairNow()[1]; save(); render();
  }
  else if (a === 'export') {
    const l = document.createElement('a'); l.href = URL.createObjectURL(new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' }));
    l.download = `money-manager-${today()}.json`; l.click();
  }
  else if (a === 'import') {
    const i = document.createElement('input'); i.type = 'file'; i.accept = '.json';
    i.onchange = () => i.files[0].text().then(t => { try { S = Object.assign(defaults(), JSON.parse(t)); save(); render(); toast('Imported'); } catch (x) { toast('Invalid file'); } });
    i.click();
  }
  else if (a === 'reset') { if (ask(el)) { S = defaults(); save(); fetchRate(true); render(); } }
});

// older versions kept one flat list of entries; turn them into loans + payments tied to a loan
function migrateLedger() {
  if (!(S.ledger && S.ledger.length)) return;
  const byDate = (a, b) => a.date.localeCompare(b.date) || (a.ts || 0) - (b.ts || 0), r = S.live.rate;
  S.skipped = S.skipped || [];
  S.ledger.slice().sort(byDate).forEach(e => {
    if (e.kind === 'lent' || e.kind === 'borrowed') {
      S.loans.push({ id: e.id, ts: e.ts || 0, personId: e.personId, kind: e.kind, title: e.note || '', amount: e.amount, cur: e.cur, date: e.date, due: e.due || '', note: '', wallet: null, rate: r });
      return;
    }
    let left = e.amount; const want = e.kind === 'got' ? 'lent' : 'borrowed';
    S.loans.filter(l => l.personId === e.personId && l.kind === want).sort(byDate).forEach(l => {
      const pend = outstanding(l.id); if (left < 0.005 || pend < 0.005) return;
      const use = Math.min(left, conv(pend, l.cur, e.cur, r));
      S.pays.push({ id: uid(), ts: e.ts || 0, loanId: l.id, amount: r2n(use), cur: e.cur, date: e.date, note: e.note || '', wallet: null, rate: r, applied: r2n(conv(use, e.cur, l.cur, r)) });
      left -= use;
    });
    if (left > 0.005) S.skipped.push({ ...e, amount: r2n(left) });
  });
  S.ledger = []; save();
}
migrateLedger();
migrateCats();
booting = false;
applyTheme();
if (window.MM_SEED && (S.live.date || '') < window.MM_SEED.date) { S.live = { rate: window.MM_SEED.rate, date: window.MM_SEED.date, manual: true, source: 'Wise (manual)', ts: Date.now() }; S.rates[window.MM_SEED.date] = window.MM_SEED.rate; saveLocal(); }
render();
fetchRate();
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); fetchRate(); } }); // the date may have changed
const fromMail = checkMailLink();
if (cloudOn()) { if (AUTH.token) reconcile(); else if (!fromMail && navigator.onLine) authSheet('login'); }
window.addEventListener('hashchange', checkMailLink);
// when the connection returns, send what was saved while offline and refresh the rate
window.addEventListener('online', () => { if (cloudOn() && AUTH.token) reconcile(); fetchRate(); });
window.addEventListener('offline', () => { if (AUTH.token) setSync('off'); else render(); });
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
