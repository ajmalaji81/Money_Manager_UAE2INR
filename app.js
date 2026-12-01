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
const CATS = {
  expense: [['Food & Drink','🍔'],['Shopping','🛍️'],['Transport','🚗'],['Bills & Utilities','💡'],['Rent / Home','🏠'],['Health','💊'],['Entertainment','🎬'],['Education','🎓'],['Travel','✈️'],['Family & Friends','👪'],['Remittance','💸'],['Other','📦']],
  income: [['Salary','💼'],['Business','🏪'],['Bonus','🎁'],['Interest','🏦'],['Gift','🎀'],['Other','📥']]
};
const icon = (type, name) => (CATS[type].find(c => c[0] === name) || [0, '📦'])[1];
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const pad = n => String(n).padStart(2, '0');
const dstr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => dstr(new Date());
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ---------- state ---------- */
const defaults = () => ({
  view: 'INR',
  live: { rate: 24.5, date: null, manual: false },   // today's rate
  rates: {},                                         // history: { 'YYYY-MM-DD': rate }
  wallets: [{ id: 'w1', name: 'Cash (AED)', cur: 'AED', initial: 0 }, { id: 'w2', name: 'Bank (INR)', cur: 'INR', initial: 0 }],
  tx: [], people: [], ledger: [], debts: []
});
let S;
try { S = Object.assign(defaults(), JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { S = defaults(); }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };
// migrate old single-entry debts into the person ledger
if (S.debts && S.debts.length) {
  S.debts.forEach(d => {
    let p = S.people.find(x => x.name.toLowerCase() === d.person.toLowerCase());
    if (!p) { p = { id: uid(), name: d.person, phone: '' }; S.people.push(p); }
    const base = { personId: p.id, amount: d.amount, cur: d.cur, date: d.date, due: d.due || '', note: d.note || '', ts: Date.now() };
    S.ledger.push({ ...base, id: uid(), kind: d.kind === 'debt' ? 'borrowed' : 'lent' });
    if (d.paid) S.ledger.push({ ...base, id: uid(), kind: d.kind === 'debt' ? 'paid' : 'got', note: 'Settled', due: '' });
  });
  S.debts = []; save();
}
let tab = 'tx', ym = today().slice(0, 7);

/* ---------- money maths ---------- */
const conv = (a, from, to, r) => from === to ? a : from === 'AED' ? a * r : a / r;
const live = () => S.live.rate;
// the rate a transaction uses: expenses -> their own frozen rate, income -> live rate
const isFrozen = t => t.type === 'expense' || t.locked;
const txRate = t => isFrozen(t) ? t.rate : live();
const txVal = t => conv(t.amount, t.cur, S.view, txRate(t));
const fmt = (n, cur = S.view) => (cur === 'INR' ? '₹' : 'AED ') + Number(n).toLocaleString(cur === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = n => (Math.round(n * 100) / 100).toFixed(2);
// best known rate for a given date (used for a new expense)
function rateFor(date) {
  if (date >= today()) return live();
  if (S.rates[date]) return S.rates[date];
  const ks = Object.keys(S.rates).filter(k => k <= date).sort();
  return ks.length ? S.rates[ks[ks.length - 1]] : live();
}

/* ---------- rate for a past date ---------- */
async function fetchRateForDate(date) {
  if (S.rates[date]) return S.rates[date];
  const srcs = [`https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/aed.json`,
                `https://${date}.currency-api.pages.dev/v1/currencies/aed.json`];
  for (const u of srcs) {
    try { const r = Number((await (await fetch(u)).json()).aed.inr); if (r > 0) { S.rates[date] = +r.toFixed(4); save(); return S.rates[date]; } } catch (e) {}
  }
  return null;
}

/* ---------- live rate ---------- */
async function fetchRate(force) {
  if (S.live.manual && !force) { S.rates[today()] = S.live.rate; save(); return; }
  if (!force && S.live.date === today() && !S.live.manual) return;
  const srcs = [
    ['https://open.er-api.com/v6/latest/AED', j => j.rates.INR],
    ['https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/aed.json', j => j.aed.inr]
  ];
  for (const [u, pick] of srcs) {
    try {
      const j = await (await fetch(u)).json(), r = Number(pick(j));
      if (r > 0) {
        S.live = { rate: +r.toFixed(4), date: today(), manual: false };
        S.rates[today()] = S.live.rate; save(); render(); return true;
      }
    } catch (e) {}
  }
  S.rates[today()] = S.rates[today()] || S.live.rate; save();
  toast("Couldn't fetch the rate. Set today's rate in Settings.");
  render(); return false;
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

/* ---------- header ---------- */
function renderTop() {
  const l = S.live;
  const stale = l.date !== today();
  $('#rateChip').innerHTML = stale ? `⚠ Rate <b>₹${l.rate.toFixed(2)}</b> is old · tap to set today's` : `1 AED = <b>₹${l.rate.toFixed(2)}</b> · today${l.manual ? ' (manual)' : ''}`;
  document.querySelectorAll('#viewSwitch button').forEach(b => b.classList.toggle('on', b.dataset.cur === S.view));
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('#fab').style.display = ['tx', 'debts', 'wallets'].includes(tab) ? '' : 'none';
}

/* ---------- views ---------- */
function monthNav() {
  return `<div class="mnav"><button data-a="pm">‹</button><b>${monthLabel(ym)}</b><button data-a="nm">›</button></div>`;
}
function vTx() {
  const list = monthTx(ym), inc = sumBy(list, 'income'), exp = sumBy(list, 'expense');
  let h = monthNav() + `<div class="card sum">
    <div><small>Income</small><b class="inc">${fmt(inc)}</b></div>
    <div><small>Expense</small><b class="exp">${fmt(exp)}</b></div>
    <div><small>Balance</small><b>${fmt(inc - exp)}</b></div></div>`;
  if (!list.length) return h + `<div class="card empty">No transactions this month.<br>Tap ＋ to add your first one.</div>`;
  let cur = '', body = '';
  const flush = () => { if (body) h += `<div class="card">${body}</div>`; body = ''; };
  list.forEach(t => {
    if (t.date !== cur) {
      cur = t.date;
      const dayTotal = list.filter(x => x.date === cur).reduce((a, x) => a + (x.type === 'income' ? 1 : -1) * txVal(x), 0);
      body += `<div class="day"><span>${new Date(cur + 'T00:00').toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' })}</span><span>${fmt(dayTotal)}</span></div>`;
    }
    const sign = t.type === 'income' ? '+' : '−';
    const sub = t.cur === S.view ? '' :
      isFrozen(t) ? `${fmt(t.amount, t.cur)} @ ${t.rate.toFixed(2)}` : `${fmt(t.amount, t.cur)} @ live ${live().toFixed(2)}`;
    body += `<div class="row" data-a="edit" data-id="${t.id}">
      <div class="ico">${icon(t.type, t.cat)}</div>
      <div class="m"><div>${esc(t.cat)}<span class="tag ${isFrozen(t) ? 'lock' : 'live'}">${isFrozen(t) ? '🔒 locked' : '↻ live'}</span></div><small>${esc(t.note || walletName(t.wallet))}</small></div>
      <div class="a"><b class="${t.type === 'income' ? 'inc' : 'exp'}">${sign}${fmt(txVal(t))}</b>${sub ? `<small>${sub}</small>` : ''}</div></div>`;
  });
  flush();
  // day headers sit inside one card per month for compactness
  return h;
}
function walletBal(w) {
  // balance in wallet's own currency
  let b = +w.initial || 0;
  S.tx.filter(t => t.wallet === w.id).forEach(t => b += (t.type === 'income' ? 1 : -1) * conv(t.amount, t.cur, w.cur, txRate(t)));
  return b;
}
function vWallets() {
  let total = 0, rows = '';
  S.wallets.forEach(w => {
    const b = walletBal(w), inView = conv(b, w.cur, S.view, live()); total += inView;
    rows += `<div class="row" data-a="editw" data-id="${w.id}"><div class="ico">${w.cur === 'AED' ? '🇦🇪' : '🇮🇳'}</div>
      <div class="m"><div>${esc(w.name)}</div><small>${w.cur} wallet</small></div>
      <div class="a"><b>${fmt(b, w.cur)}</b>${w.cur !== S.view ? `<small>≈ ${fmt(inView)}</small>` : ''}</div></div>`;
  });
  return `<h2>Wallets</h2><div class="card sum" style="grid-template-columns:1fr"><div><small>Total (today's rate)</small><b>${fmt(total)}</b></div></div><div class="card">${rows}</div>`;
}
const KIND = { lent: ['📤', 'I lent money', -1], borrowed: ['📥', 'I borrowed money', 1], got: ['✅', 'They paid me back', 1], paid: ['💸', 'I paid them back', -1] };
let dFilter = 'all', dQuery = '';
function pStats(p) {
  const o = { AED: 0, INR: 0 }, w = { AED: 0, INR: 0 };
  S.ledger.filter(e => e.personId === p.id).forEach(e => {
    if (e.kind === 'lent') o[e.cur] += e.amount; else if (e.kind === 'got') o[e.cur] -= e.amount;
    else if (e.kind === 'borrowed') w[e.cur] += e.amount; else w[e.cur] -= e.amount;
  });
  const v = x => Math.max(0, conv(x.AED, 'AED', S.view, live()) + conv(x.INR, 'INR', S.view, live()));
  return { o, w, ov: v(o), wv: v(w) };
}
const parts = (x, all) => ['AED', 'INR'].filter(c => x[c] > 0.005).map(c => fmt(x[c], c)).join(' + ');
const foreign = x => ['AED', 'INR'].some(c => c !== S.view && x[c] > 0.005);
function plist() {
  const q = dQuery.trim().toLowerCase();
  let ps = S.people.map(p => ({ p, ...pStats(p) })).filter(x => !q || x.p.name.toLowerCase().includes(q));
  if (dFilter === 'owed') ps = ps.filter(x => x.ov > 0.005); else if (dFilter === 'owe') ps = ps.filter(x => x.wv > 0.005);
  ps.sort((a, b) => Math.max(b.ov, b.wv) - Math.max(a.ov, a.wv) || a.p.name.localeCompare(b.p.name));
  if (!ps.length) return `<div class="empty">${S.people.length ? 'No one matches.' : 'No people yet.<br>Tap ＋ to add a loan or debt for someone.'}</div>`;
  return ps.map(({ p, o, w, ov, wv }) => {
    const lines = (ov > 0.005 ? `<b class="inc">Owes you ${fmt(ov)}</b>${foreign(o) ? `<small>${parts(o)}</small>` : ''}` : '')
      + (wv > 0.005 ? `<b class="exp">You owe ${fmt(wv)}</b>${foreign(w) ? `<small>${parts(w)}</small>` : ''}` : '')
      || '<span class="tag live">settled</span>';
    return `<div class="row" data-a="person" data-id="${p.id}"><div class="av">${esc(p.name.trim().charAt(0).toUpperCase())}</div>
      <div class="m"><div>${esc(p.name)}</div><small>${S.ledger.filter(e => e.personId === p.id).length} entries${p.phone ? ' · ' + esc(p.phone) : ''}</small></div>
      <div class="a">${lines}</div></div>`;
  }).join('');
}
function vDebts() {
  const st = S.people.map(pStats), owed = st.reduce((a, x) => a + x.ov, 0), owe = st.reduce((a, x) => a + x.wv, 0);
  const chip = (f, l) => `<button data-a="dfilter" data-f="${f}" class="${dFilter === f ? 'on' : ''}">${l}</button>`;
  return `<h2>Loans &amp; Debts</h2>
  <div class="card sum"><div><small>They owe me</small><b class="inc">${fmt(owed)}</b></div><div><small>I owe</small><b class="exp">${fmt(owe)}</b></div><div><small>Net</small><b>${fmt(owed - owe)}</b></div></div>
  <div class="chips">${chip('all', 'Everyone')}${chip('owed', '📤 They owe me')}${chip('owe', '📥 I owe')}<button data-a="newperson">＋ Person</button></div>
  <input id="dq" placeholder="Search person…" value="${esc(dQuery)}" style="margin-bottom:12px">
  <div class="card" id="plist">${plist()}</div>`;
}
function vReports() {
  const list = monthTx(ym);
  const by = type => {
    const m = {}; list.filter(t => t.type === type).forEach(t => m[t.cat] = (m[t.cat] || 0) + txVal(t));
    const tot = Object.values(m).reduce((a, b) => a + b, 0);
    return !tot ? '<div class="empty">No data.</div>' : Object.entries(m).sort((a, b) => b[1] - a[1]).map(([c, v]) =>
      `<div class="cat"><div><span>${icon(type, c)} ${esc(c)}</span><b>${fmt(v)} · ${(v / tot * 100).toFixed(0)}%</b></div><div class="bar"><i style="width:${v / tot * 100}%;background:var(--${type === 'expense' ? 'red' : 'green'})"></i></div></div>`).join('');
  };
  let trend = '', mx = 1; const ms = [];
  for (let i = 5; i >= 0; i--) { const m = shiftMonth(ym, -i), l = monthTx(m), a = sumBy(l, 'income'), e = sumBy(l, 'expense'); ms.push([m, a, e]); mx = Math.max(mx, a, e); }
  trend = ms.map(([m, a, e]) => `<div class="cat"><div><span>${monthLabel(m)}</span><span class="inc">${fmt(a)}</span> <span class="exp">${fmt(e)}</span></div>
    <div class="bar"><i style="width:${a / mx * 100}%;background:var(--green)"></i></div><div class="bar"><i style="width:${e / mx * 100}%"></i></div></div>`).join('');
  return monthNav() + `<div class="card"><h3>Expenses by category</h3>${by('expense')}</div><div class="card"><h3>Income by category</h3>${by('income')}</div><div class="card"><h3>Last 6 months (income / expense)</h3>${trend}</div>`;
}
function vSettings() {
  const hist = Object.keys(S.rates).sort().reverse().slice(0, 10).map(k => `<div class="row" style="cursor:default"><div class="m">${k}</div><div class="a">1 AED = ₹ <input data-rd="${k}" type="number" step="any" value="${S.rates[k]}" style="width:100px;padding:6px;text-align:right"></div></div>`).join('');
  return `<h2>Settings</h2>
  <div class="card"><h3>Today's AED → INR rate</h3>
    <div class="two"><input id="s_rate" type="number" step="any" value="${live()}"><button class="btn p" data-a="setrate">Save manual rate</button></div>
    <div class="btns"><button class="btn" data-a="refresh">↻ Fetch live rate now</button></div>
    <div class="hint">Rate is fetched automatically once a day. Saving a manual rate changes <b>today's</b> rate only — old expenses never change.</div></div>
  <div class="card"><h3>Rate by date (edit any)</h3><div class="hint" style="margin:0 0 8px">Used when you add an entry with that date. Entries already saved keep their own rate.</div>${hist || '<div class="empty">Nothing yet.</div>'}</div>
  <div class="card"><h3>How the rates work</h3><div class="how">
   <b>🔒 Expenses</b> save the rate on the day you add them. They never change, even if the rate moves tomorrow.<br>
   <b>↻ Income</b> always shows the value at <b>today's</b> live rate.<br>
   <b>🤝 Loans &amp; debts</b> stay in the currency you gave or borrowed (AED 100 stays AED 100); their value in the other currency follows today's rate.<br>
   Example: spend AED 1 on 29 Nov at 24.50 → stays ₹24.50 forever. On 1 Dec the rate is 26 → a new AED 1 expense is ₹26.00.</div></div>
  <div class="card"><h3>Backup</h3><div class="btns"><button class="btn" data-a="export">⬇ Export</button><button class="btn" data-a="import">⬆ Import</button><button class="btn d" data-a="reset">Reset</button></div>
  <div class="hint">Data is stored on this device only. Export regularly.</div></div>`;
}

function render() {
  renderTop();
  $('#view').innerHTML = { tx: vTx, wallets: vWallets, debts: vDebts, reports: vReports, settings: vSettings }[tab]();
}

/* ---------- sheets (forms) ---------- */
function sheet(html) { $('#sheet').innerHTML = html; $('#modal').hidden = false; }
function closeSheet() { $('#modal').hidden = true; }
const opts = (arr, sel) => arr.map(([v, l]) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(l)}</option>`).join('');

function txSheet(id) {
  const t = S.tx.find(x => x.id === id);
  const f = t ? { ...t } : { type: 'expense', amount: '', cur: S.wallets[0].cur, date: today(), cat: CATS.expense[0][0], note: '', wallet: S.wallets[0].id, rate: null, locked: false };
  const rateTouched = { v: false };
  const needRate = () => f.type === 'expense' || f.locked;
  const draw = () => {
    sheet(`<div class="seg"><button class="e ${f.type === 'expense' ? 'on' : ''}" data-t="expense">Expense</button><button class="i ${f.type === 'income' ? 'on' : ''}" data-t="income">Income</button></div>
    <label>Amount</label><div class="amt"><input id="f_amt" type="number" inputmode="decimal" step="any" value="${f.amount}" placeholder="0.00"><select id="f_cur">${opts([['AED', 'AED'], ['INR', 'INR']], f.cur)}</select></div>
    <div class="hint" id="f_hint"></div>
    <div class="two"><div><label>Category</label><select id="f_cat">${opts(CATS[f.type].map(c => [c[0], c[1] + ' ' + c[0]]), f.cat)}</select></div>
    <div><label>Date</label><input id="f_date" type="date" value="${f.date}"></div></div>
    <label>Wallet</label><select id="f_wal">${opts(S.wallets.map(w => [w.id, w.name]), f.wallet)}</select>
    <label>Note</label><input id="f_note" value="${esc(f.note)}" placeholder="Optional">
    ${f.type === 'income' ? `<label class="chk"><input type="checkbox" id="f_live" ${f.locked ? '' : 'checked'}> Follow today's live rate (updates every day)</label>` : ''}
    ${needRate() ? `<label>🔒 Rate for ${esc(f.date)} (1 AED = ? INR) – edit if your provider gave a different rate</label><input id="f_rate" type="number" step="any" value="${f.rate ?? rateFor(f.date)}">` : ''}
    <div class="btns">${t ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
    hint();
  };
  const read = () => {
    f.amount = $('#f_amt').value; f.cur = $('#f_cur').value; f.cat = $('#f_cat').value; f.date = $('#f_date').value || today();
    f.wallet = $('#f_wal').value; f.note = $('#f_note').value; if ($('#f_rate')) f.rate = parseFloat($('#f_rate').value) || null;
    if ($('#f_live')) f.locked = !$('#f_live').checked;
  };
  const hint = () => {
    const a = parseFloat($('#f_amt').value) || 0, r = needRate() ? (parseFloat($('#f_rate')?.value) || rateFor(f.date)) : live();
    const other = f.cur === 'AED' ? 'INR' : 'AED', v = conv(a, f.cur, other, r);
    $('#f_hint').innerHTML = needRate()
      ? `≈ <b>${fmt(v, other)}</b> at ${r.toFixed(2)} · 🔒 this value is locked and will not change later.${f.date < today() ? ' (rate of ' + f.date + ')' : ' (live rate)'}`
      : `≈ <b>${fmt(v, other)}</b> at today's ${r.toFixed(2)} · ↻ will follow the live rate.`;
  };
  let tk = 0;
  const applyDateRate = async () => {
    const el = $('#f_rate'); if (!el || rateTouched.v) return;
    const d = f.date, my = ++tk;
    if (d >= today()) { el.value = live(); return hint(); }
    if (S.rates[d]) { el.value = S.rates[d]; return hint(); }
    $('#f_hint').textContent = `Fetching the rate for ${d}…`;
    const r = await fetchRateForDate(d);
    if (my !== tk || rateTouched.v || !$('#f_rate')) return;
    if (r) $('#f_rate').value = r; else { $('#f_rate').value = rateFor(d); toast('No rate found for that date. Using the nearest known rate – you can edit it.'); }
    hint();
  };
  draw();
  const sh = $('#sheet');
  sh.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.t) { read(); f.type = b.dataset.t; f.cat = CATS[f.type][0][0]; draw(); }
    else if (b.dataset.x === 'close') closeSheet();
    else if (b.dataset.x === 'del') { if (ask(b)) { S.tx = S.tx.filter(x => x.id !== id); save(); closeSheet(); render(); } }
    else if (b.dataset.x === 'ok') {
      read(); const a = parseFloat(f.amount);
      if (!(a > 0)) return toast('Enter an amount greater than 0');
      if (needRate() && !rateTouched.v && f.date < today() && !S.rates[f.date]) { const r = await fetchRateForDate(f.date); if (r) f.rate = r; }
      const rec = { id: t ? t.id : uid(), ts: t ? t.ts : Date.now(), type: f.type, amount: a, cur: f.cur, cat: f.cat, date: f.date, wallet: f.wallet, note: f.note.trim(),
        rate: needRate() ? (f.rate || rateFor(f.date)) : rateFor(f.date), locked: f.type === 'income' && f.locked };
      S.tx = t ? S.tx.map(x => x.id === id ? rec : x) : [...S.tx, rec];
      ym = rec.date.slice(0, 7); save(); closeSheet(); render();
    }
  };
  sh.oninput = e => {
    if (e.target.id === 'f_rate') rateTouched.v = true;
    if (e.target.id === 'f_live') { read(); draw(); if (f.locked) applyDateRate(); return; }
    if (e.target.id === 'f_date') { f.date = e.target.value || today(); applyDateRate(); }
    if (e.target.id === 'f_wal') { const w = S.wallets.find(x => x.id === e.target.value); if (w) $('#f_cur').value = w.cur; }
    f.cur = $('#f_cur').value; f.date = $('#f_date').value || today(); hint();
  };
}

function openPerson(id) {
  const p = S.people.find(x => x.id === id); if (!p) return closeSheet();
  const { o, w, ov, wv } = pStats(p);
  const es = S.ledger.filter(e => e.personId === id).sort((a, b) => b.date.localeCompare(a.date) || b.ts - a.ts);
  sheet(`<div style="display:flex;align-items:center;gap:12px;margin-bottom:12px"><div class="av" style="width:46px;height:46px;font-size:20px">${esc(p.name.trim().charAt(0).toUpperCase())}</div>
    <div style="flex:1"><h3 style="margin:0">${esc(p.name)}</h3><small style="color:var(--mut)">${esc(p.phone || '')} ${esc(p.note || '')}</small></div><button class="btn" style="flex:none;padding:8px 12px" data-x="editp">Edit</button></div>
   <div class="card sum" style="grid-template-columns:1fr 1fr"><div><small>Owes you</small><b class="inc">${fmt(ov)}</b><small>${parts(o) || '—'}</small></div><div><small>You owe</small><b class="exp">${fmt(wv)}</b><small>${parts(w) || '—'}</small></div></div>
   <div class="seg g4">${Object.entries(KIND).map(([k, v]) => `<button data-k="${k}">${v[0]} ${v[1]}</button>`).join('')}</div>
   <h3 style="margin-top:14px">History</h3>
   ${es.length ? es.map(e => { const K = KIND[e.kind]; return `<div class="row" data-e="${e.id}"><div class="ico">${K[0]}</div><div class="m"><div>${K[1]}</div><small>${e.date}${e.due ? ' · due ' + e.due : ''}${e.note ? ' · ' + esc(e.note) : ''}</small></div><div class="a"><b class="${K[2] > 0 ? 'inc' : 'exp'}">${K[2] > 0 ? '+' : '−'}${fmt(e.amount, e.cur)}</b></div></div>`; }).join('') : '<div class="empty">No entries yet.</div>'}
   <div class="btns"><button class="btn" data-x="close">Close</button></div>`);
  $('#sheet').oninput = null;
  $('#sheet').onclick = e => {
    const b = e.target.closest('button'), r = e.target.closest('[data-e]');
    if (b && b.dataset.k) return entrySheet(null, id, b.dataset.k);
    if (b && b.dataset.x === 'close') return closeSheet();
    if (b && b.dataset.x === 'editp') return personSheet(id);
    if (r) entrySheet(r.dataset.e, id);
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
    if (x === 'del') { if (!ask(b)) return; S.people = S.people.filter(z => z.id !== id); S.ledger = S.ledger.filter(z => z.personId !== id); save(); closeSheet(); return render(); }
    const name = $('#p_n').value.trim(); if (!name) return toast('Enter a name');
    if (S.people.some(z => z.id !== id && z.name.toLowerCase() === name.toLowerCase())) return toast('This person is already in your list');
    const rec = { id: id || uid(), name, phone: $('#p_p').value.trim(), note: $('#p_o').value.trim() };
    S.people = id ? S.people.map(z => z.id === id ? rec : z) : [...S.people, rec];
    save(); render(); id ? openPerson(id) : closeSheet();
  };
}
function entrySheet(id, personId, kind) {
  const old = S.ledger.find(x => x.id === id);
  const f = old ? { ...old } : { personId: personId || (S.people[0] || {}).id || '__new', kind: kind || 'lent', amount: '', cur: 'AED', date: today(), due: '', note: '' };
  const draw = () => {
    sheet(`<div class="seg g4">${Object.entries(KIND).map(([k, v]) => `<button data-k="${k}" class="${k === 'lent' || k === 'got' ? 'i' : 'e'} ${f.kind === k ? 'on' : ''}">${v[0]} ${v[1]}</button>`).join('')}</div>
    <label>Person</label><select id="e_p">${S.people.map(p => `<option value="${p.id}"${p.id === f.personId ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="__new"${f.personId === '__new' ? ' selected' : ''}>＋ New person…</option></select>
    <input id="e_new" placeholder="New person's name" style="margin-top:8px" ${f.personId === '__new' ? '' : 'hidden'}>
    <label>Amount</label><div class="amt"><input id="e_a" type="number" inputmode="decimal" step="any" value="${f.amount}" placeholder="0.00"><select id="e_c">${opts([['AED', 'AED'], ['INR', 'INR']], f.cur)}</select></div>
    <div class="two"><div><label>Date</label><input id="e_d" type="date" value="${f.date}"></div><div><label>Due date (optional)</label><input id="e_due" type="date" value="${f.due || ''}"></div></div>
    <label>Note</label><input id="e_n" value="${esc(f.note || '')}" placeholder="Optional">
    <div class="hint">Balances follow today's live rate, so AED 100 owed stays AED 100 and its ₹ value moves daily.</div>
    <div class="btns">${old ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
  };
  const read = () => { f.personId = $('#e_p').value; f.amount = $('#e_a').value; f.cur = $('#e_c').value; f.date = $('#e_d').value || today(); f.due = $('#e_due').value; f.note = $('#e_n').value; };
  draw();
  const back = pid => pid && S.people.some(p => p.id === pid) ? openPerson(pid) : closeSheet();
  $('#sheet').oninput = e => { if (e.target.id === 'e_p') $('#e_new').hidden = e.target.value !== '__new'; };
  $('#sheet').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.k) { read(); f.kind = b.dataset.k; const nn = $('#e_new').value; draw(); $('#e_new').value = nn; return; }
    const x = b.dataset.x; if (!x) return;
    if (x === 'close') return back(personId);
    if (x === 'del') { if (!ask(b)) return; S.ledger = S.ledger.filter(z => z.id !== id); save(); render(); return back(personId); }
    read(); const a = parseFloat(f.amount); if (!(a > 0)) return toast('Enter an amount greater than 0');
    let pid = f.personId;
    if (pid === '__new') {
      const name = $('#e_new').value.trim(); if (!name) return toast("Enter the new person's name");
      let p = S.people.find(z => z.name.toLowerCase() === name.toLowerCase());
      if (!p) { p = { id: uid(), name, phone: '', note: '' }; S.people.push(p); }
      pid = p.id;
    }
    const rec = { id: old ? old.id : uid(), ts: old ? old.ts : Date.now(), personId: pid, kind: f.kind, amount: a, cur: f.cur, date: f.date, due: f.due, note: f.note.trim() };
    S.ledger = old ? S.ledger.map(z => z.id === id ? rec : z) : [...S.ledger, rec];
    save(); render(); back(personId);
  };
}

function walletSheet(id) {
  const w = S.wallets.find(x => x.id === id) || { name: '', cur: 'AED', initial: 0 };
  sheet(`<h3>${id ? 'Edit' : 'New'} wallet</h3><label>Name</label><input id="w_n" value="${esc(w.name)}">
   <div class="two"><div><label>Currency</label><select id="w_c" ${id ? 'disabled' : ''}>${opts([['AED', 'AED'], ['INR', 'INR']], w.cur)}</select></div><div><label>Starting balance</label><input id="w_i" type="number" step="any" value="${w.initial}"></div></div>
   <div class="btns">${id && S.wallets.length > 1 ? '<button class="btn d" data-x="del">Delete</button>' : ''}<button class="btn" data-x="close">Cancel</button><button class="btn p" data-x="ok">Save</button></div>`);
  $('#sheet').oninput = null;
  $('#sheet').onclick = e => {
    const x = e.target.dataset.x; if (!x) return;
    if (x === 'close') return closeSheet();
    if (x === 'del') { if (!ask(e.target)) return; S.wallets = S.wallets.filter(z => z.id !== id); S.tx = S.tx.filter(t => t.wallet !== id); }
    else {
      const name = $('#w_n').value.trim(); if (!name) return toast('Enter a name');
      const rec = { id: id || uid(), name, cur: $('#w_c').value, initial: parseFloat($('#w_i').value) || 0 };
      S.wallets = id ? S.wallets.map(z => z.id === id ? rec : z) : [...S.wallets, rec];
    }
    save(); closeSheet(); render();
  };
}

/* ---------- events ---------- */
document.addEventListener('input', e => { if (e.target.id === 'dq') { dQuery = e.target.value; $('#plist').innerHTML = plist(); } });
document.addEventListener('change', e => {
  const k = e.target.dataset && e.target.dataset.rd; if (!k) return;
  const r = parseFloat(e.target.value); if (r > 0) { S.rates[k] = r; if (k === today()) S.live.rate = r; save(); render(); toast('Rate saved for ' + k); }
});
document.addEventListener('click', e => {
  if (e.target.id === 'modal') return closeSheet();
  if (e.target.closest('#rateChip')) { tab = 'settings'; return render(); }
  const cur = e.target.closest('#viewSwitch button');
  if (cur) { S.view = cur.dataset.cur; save(); return render(); }
  const nav = e.target.closest('#nav button');
  if (nav) { tab = nav.dataset.tab; return render(); }
  if (e.target.closest('#fab')) return tab === 'debts' ? entrySheet() : tab === 'wallets' ? walletSheet() : txSheet();
  const el = e.target.closest('[data-a]'); if (!el) return;
  const a = el.dataset.a, id = el.dataset.id;
  if (a === 'pm') { ym = shiftMonth(ym, -1); render(); }
  else if (a === 'nm') { ym = shiftMonth(ym, 1); render(); }
  else if (a === 'edit') txSheet(id);
  else if (a === 'person') openPerson(id);
  else if (a === 'newperson') personSheet();
  else if (a === 'dfilter') { dFilter = el.dataset.f; render(); }
  else if (a === 'editw') walletSheet(id);
  else if (a === 'refresh') fetchRate(true).then(ok => ok && toast('Live rate updated'));
  else if (a === 'setrate') {
    const r = parseFloat($('#s_rate').value); if (!(r > 0)) return toast('Enter a valid rate');
    S.live = { rate: r, date: today(), manual: true }; S.rates[today()] = r; save(); render(); toast('Today\'s rate saved');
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

render();
fetchRate();
if (false && 'serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
