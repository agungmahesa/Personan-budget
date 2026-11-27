/* BudgetFlow v2 — app logic
   Data lives in the user's Google Sheet (via Apps Script) or, in demo mode, in this browser. */
'use strict';

// ───────────────────────── utils ─────────────────────────
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const js = s => esc(JSON.stringify(String(s ?? "")));
const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  json(k, d = null) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (e) { return d; } }
};
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const thisMonth = () => today().slice(0, 7);
const parseYMD = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const addMonths = (m, n) => { const d = parseYMD(m + '-01'); d.setMonth(d.getMonth() + n); return ymd(d).slice(0, 7); };
const daysBetween = (a, b) => Math.round((parseYMD(b) - parseYMD(a)) / 864e5);
const daysInMonth = m => { const d = parseYMD(m + '-01'); return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); };
const DATE_LOCALE = 'en-GB';
const monthName = (m, short) => parseYMD(m + '-01').toLocaleDateString(DATE_LOCALE, { month: short ? 'short' : 'long', year: 'numeric' });
const monthOnly = m => parseYMD(m + '-01').toLocaleDateString(DATE_LOCALE, { month: 'long' });
const dayLabel = s => parseYMD(s).toLocaleDateString(DATE_LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
const shortDate = s => s ? parseYMD(s).toLocaleDateString(DATE_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const sum = (arr, f) => arr.reduce((s, x) => s + (f ? f(x) : x), 0);
const icon = (id, cls = 'i') => `<svg class="${cls}"><use href="#i-${id}"/></svg>`;

// ───────────────────────── state ─────────────────────────
const SCHEMA = {
  tx:      { sheet: 'Transactions', key: 'transactions', cols: ['id', 'date', 'type', 'amount', 'category', 'desc'], noun: 'Transaction' },
  budget:  { sheet: 'Budgets',      key: 'budgets',      cols: ['id', 'month', 'category', 'amount', 'spent'], noun: 'Budget' },
  savings: { sheet: 'Savings',      key: 'savings',      cols: ['id', 'name', 'target', 'current', 'deadline'], noun: 'Goal' },
  debt:    { sheet: 'Debts',        key: 'debts',        cols: ['id', 'name', 'type', 'amount', 'paid', 'dueDate'], noun: 'Record' },
  asset:   { sheet: 'Assets',       key: 'assets',       cols: ['id', 'name', 'value'], noun: 'Asset' }
};
const NUM_FIELDS = new Set(['amount', 'spent', 'target', 'current', 'paid', 'value']);
const DATE_FIELDS = new Set(['date', 'deadline', 'dueDate']);

const STATE = {
  mode: store.get('bf_mode') || (store.get('bf_appscript_url') ? 'sheet' : null), // 'sheet' | 'demo' | null
  url: store.get('bf_appscript_url', ''),
  key: store.get('bf_api_key', ''),
  username: store.get('bf_username', ''),
  currency: store.get('bf_currency', 'IDR'),
  theme: store.get('bf_theme', 'system'),
  month: thisMonth(),
  page: 'dash',
  loaded: false,
  syncedAt: 0,
  backendVersion: 0,
  data: { transactions: [], budgets: [], savings: [], debts: [], assets: [] },
  catColors: {}
};

const EXP_DEFAULT = ['Food & dining', 'Groceries', 'Transport', 'Housing', 'Bills & utilities', 'Shopping', 'Health', 'Entertainment', 'Education', 'Family'];
const INC_DEFAULT = ['Salary', 'Bonus', 'Freelance', 'Investment', 'Gift', 'Other income'];
const PALETTE = ['#2f6fde', '#d9822b', '#8b5cf6', '#db2777', '#0e7490', '#65a30d', '#b45309', '#5b6b8c'];
const OTHER_COLOR = '#94a3a0';

// ───────────────────────── money formatting ─────────────────────────
const CURRENCY_LOCALE = { IDR: 'id-ID', USD: 'en-US', EUR: 'de-DE', SGD: 'en-SG', MYR: 'ms-MY', GBP: 'en-GB', JPY: 'ja-JP', AUD: 'en-AU' };
const ZERO_DEC = new Set(['IDR', 'JPY']);
let F = {};
function buildFormatters() {
  const loc = CURRENCY_LOCALE[STATE.currency] || 'en-US';
  const maxF = ZERO_DEC.has(STATE.currency) ? 0 : 2;
  F.money = new Intl.NumberFormat(loc, { style: 'currency', currency: STATE.currency, minimumFractionDigits: 0, maximumFractionDigits: maxF });
  try { F.short = new Intl.NumberFormat(loc, { style: 'currency', currency: STATE.currency, notation: 'compact', maximumFractionDigits: 1 }); } catch (e) { F.short = F.money; }
  F.num = new Intl.NumberFormat(loc, { maximumFractionDigits: maxF });
  const parts = new Intl.NumberFormat(loc).formatToParts(12345.6);
  F.group = (parts.find(p => p.type === 'group') || { value: ',' }).value;
  F.decimal = (parts.find(p => p.type === 'decimal') || { value: '.' }).value;
  F.symbol = (F.money.formatToParts(0).find(p => p.type === 'currency') || { value: STATE.currency }).value;
  F.allowDec = maxF > 0;
}
const fmt = n => F.money.format(Math.round((Number(n) || 0) * 100) / 100);
const fmtShort = n => F.short.format(Number(n) || 0);
const fmtSigned = (n, type) => (type === 'income' ? '+' : '−') + fmt(Math.abs(n));

function onAmountInput(el) {
  let s = el.value;
  const dec = F.allowDec ? F.decimal : null;
  // Accept "." as decimal too when the locale uses "," (mobile keypads often only offer ".")
  if (dec === ',' && s.includes('.') && !s.includes(',') && /\.\d{1,2}$/.test(s) && (s.match(/\./g) || []).length === 1) s = s.replace('.', ',');
  let intPart = s, decPart = null;
  if (dec && s.includes(dec)) { const i = s.indexOf(dec); intPart = s.slice(0, i); decPart = s.slice(i + 1).replace(/\D/g, '').slice(0, 2); }
  intPart = intPart.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  el.value = (intPart ? F.num.format(Number(intPart)) : (decPart !== null ? '0' : '')) + (decPart !== null ? dec + decPart : '');
}
function parseAmount(s) {
  if (s == null) return 0;
  const n = Number(String(s).split(F.group).join('').replace(F.decimal, '.').replace(/[^\d.-]/g, ''));
  return isFinite(n) ? n : 0;
}
const amountForInput = n => (n ? F.num.format(n) : '');

// ───────────────────────── data normalising ─────────────────────────
function toDate(v) {
  if (v === '' || v == null) return '';
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return isNaN(d) ? s.slice(0, 10) : ymd(d); // local parts: correct when browser and sheet share a timezone (v1 backend)
}
function toMonth(v) {
  const s = String(v ?? '').trim();
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.slice(0, 7);
  const d = new Date(s);
  return isNaN(d) ? s.slice(0, 7) : ymd(d).slice(0, 7);
}
function fromRow(kind, row) {
  const o = {};
  SCHEMA[kind].cols.forEach((c, i) => {
    const v = row[i];
    if (NUM_FIELDS.has(c)) o[c] = Number(v) || 0;
    else if (DATE_FIELDS.has(c)) o[c] = toDate(v);
    else if (c === 'month') o[c] = toMonth(v);
    else o[c] = String(v ?? '').trim();
  });
  if (kind === 'tx') o.type = o.type.toLowerCase() === 'income' ? 'income' : 'expense';
  if (kind === 'debt') o.type = /loan|receiv|piutang/i.test(o.type) ? 'Loan' : 'Debt';
  return o;
}
const toRow = (kind, o) => SCHEMA[kind].cols.map(c => o[c] ?? '');
function sortTx() {
  STATE.data.transactions.sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.id).localeCompare(String(a.id)));
}
function normalise(raw) {
  const d = {};
  Object.entries(SCHEMA).forEach(([kind, s]) => { d[s.key] = (raw[s.key] || []).filter(r => r && String(r[0] ?? '').trim() !== '').map(r => fromRow(kind, r)); });
  return d;
}
function computeCatColors() {
  const totals = {};
  STATE.data.transactions.forEach(t => { if (t.type === 'expense') totals[t.category] = (totals[t.category] || 0) + t.amount; });
  const ranked = Object.keys(totals).sort((a, b) => totals[b] - totals[a]);
  STATE.catColors = {};
  ranked.forEach((c, i) => { STATE.catColors[c] = i < PALETTE.length ? PALETTE[i] : OTHER_COLOR; });
}
const catColor = c => STATE.catColors[c] || (INC_DEFAULT.includes(c) || isIncomeCat(c) ? 'var(--income)' : OTHER_COLOR);
const isIncomeCat = c => STATE.data.transactions.some(t => t.category === c && t.type === 'income');
const catBadge = (c, type) => {
  const col = type === 'income' ? 'var(--income)' : catColor(c);
  return `<span class="cat-dot" style="background:color-mix(in srgb,${col} 16%,transparent);color:${col}" aria-hidden="true">${esc((c || '?').trim().charAt(0).toUpperCase())}</span>`;
};

function suggestCats(type) {
  const freq = {};
  STATE.data.transactions.forEach(t => { if (t.type === type && t.category) freq[t.category] = (freq[t.category] || 0) + 1; });
  if (type === 'expense') STATE.data.budgets.forEach(b => { if (b.category) freq[b.category] = (freq[b.category] || 0) + 0.5; });
  const used = Object.keys(freq).sort((a, b) => freq[b] - freq[a]);
  const defs = (type === 'income' ? INC_DEFAULT : EXP_DEFAULT).filter(c => !used.some(u => u.toLowerCase() === c.toLowerCase()));
  return [...used, ...defs];
}

// ───────────────────────── persistence ─────────────────────────
function persist() {
  if (STATE.mode === 'demo') store.set('bf_demo_data', JSON.stringify(STATE.data));
  else if (STATE.mode === 'sheet') store.set('bf_cache_v2', JSON.stringify({ at: STATE.syncedAt, data: STATE.data }));
}

function setSync(state, text) {
  const el = $('#sync'); if (!el) return;
  el.dataset.state = state;
  $('#sync-text').textContent = text;
}
function syncedText() {
  if (STATE.mode === 'demo') return 'Sample data · this browser';
  if (!STATE.syncedAt) return 'Not synced yet';
  const mins = Math.round((Date.now() - STATE.syncedAt) / 60000);
  return mins < 1 ? 'Synced just now' : mins < 60 ? `Synced ${mins} min ago` : `Synced ${Math.round(mins / 60)} h ago`;
}
setInterval(() => { const el = $('#sync'); if (el && el.dataset.state === 'ok') setSync('ok', syncedText()); }, 60000);

function friendlyError(e) {
  const m = String(e && e.message || e);
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Can't reach your sheet. Check your connection, and that the Web App access is set to “Anyone”.";
  if (/sign-in page/i.test(m)) return 'Google returned a sign-in page. Redeploy the Web App with access set to “Anyone”.';
  return m;
}

async function fetchSheet(url, key) {
  const u = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now() + (key ? '&key=' + encodeURIComponent(key) : '');
  const res = await fetch(u, { cache: 'no-store' });
  const text = await res.text();
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new Error(/<html/i.test(text) ? 'Google returned a sign-in page instead of data.' : 'The URL did not return BudgetFlow data. Is this the right Web App?'); }
  if (raw.success === false) throw new Error(raw.error || 'The sheet returned an error.');
  if (!raw.transactions) throw new Error('The URL did not return BudgetFlow data. Is this the right Web App?');
  return raw;
}

async function loadData({ silent = false } = {}) {
  if (STATE.mode === 'demo') { setSync('demo', syncedText()); if (!silent) toast('Sample data is stored in this browser only.'); return; }
  if (STATE.mode !== 'sheet') return;
  setSync('busy', 'Syncing…');
  try {
    const raw = await fetchSheet(STATE.url, STATE.key);
    STATE.backendVersion = raw.version || 1;
    STATE.data = normalise(raw);
    sortTx(); computeCatColors();
    STATE.loaded = true; STATE.syncedAt = Date.now();
    persist(); render();
    setSync('ok', syncedText());
  } catch (e) {
    console.error(e);
    setSync('error', 'Sync failed · retry');
    if (!silent) toast(friendlyError(e), { type: 'error', action: { label: 'Retry', fn: () => loadData() } });
  }
}

// ───────────────────────── writes ─────────────────────────
async function post(payload) {
  const res = await fetch(STATE.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'data=' + encodeURIComponent(JSON.stringify({ ...payload, key: STATE.key || undefined }))
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch (e) { throw new Error('Unexpected response from Google. Try again in a moment.'); }
  if (!data.success) throw new Error(data.error || 'The sheet rejected the change.');
  return data;
}
async function runOps(ops) {
  if (!ops.length) return;
  if (ops.length === 1) return post(ops[0]);
  try { return await post({ action: 'batch', ops }); }
  catch (e) {
    if (!/unknown action/i.test(e.message)) throw e;
    for (const op of ops) await post(op); // v1 backend: no batch support
  }
}
const coll = kind => STATE.data[SCHEMA[kind].key];
const findRec = (kind, id) => coll(kind).find(x => x.id === id);

/** changes: [{kind, op:'upsert'|'delete', rec}] — sends to sheet, then applies locally. */
async function commit(changes) {
  const ops = changes.map(({ kind, op, rec }) => {
    const sheet = SCHEMA[kind].sheet;
    if (op === 'delete') return { action: 'delete', sheet, id: rec.id };
    if (findRec(kind, rec.id)) {
      const updates = {}; SCHEMA[kind].cols.forEach((c, i) => { if (i > 0) updates[i] = rec[c] ?? ''; });
      return { action: 'update', sheet, id: rec.id, updates };
    }
    return { action: 'append', sheet, values: toRow(kind, rec) };
  });
  if (STATE.mode === 'sheet') {
    setSync('busy', 'Saving…');
    try { await runOps(ops); }
    catch (e) { setSync('error', 'Save failed'); throw new Error(friendlyError(e)); }
  }
  changes.forEach(({ kind, op, rec }) => {
    const list = coll(kind);
    const i = list.findIndex(x => x.id === rec.id);
    if (op === 'delete') { if (i > -1) list.splice(i, 1); }
    else if (i > -1) list[i] = { ...rec }; else list.unshift({ ...rec });
  });
  sortTx(); computeCatColors();
  if (STATE.mode === 'sheet') STATE.syncedAt = Date.now();
  persist(); render();
  setSync(STATE.mode === 'demo' ? 'demo' : 'ok', syncedText());
}

async function removeRecord(kind, id) {
  const rec = findRec(kind, id); if (!rec) return;
  try {
    await commit([{ kind, op: 'delete', rec }]);
    toast(`${SCHEMA[kind].noun} deleted`, { action: { label: 'Undo', fn: () => commit([{ kind, op: 'upsert', rec }]).then(() => toast(`${SCHEMA[kind].noun} restored`)).catch(e => toast(e.message, { type: 'error' })) } });
  } catch (e) { toast(e.message, { type: 'error' }); }
}

// ───────────────────────── derived numbers ─────────────────────────
const txIn = m => STATE.data.transactions.filter(t => t.date.startsWith(m));
function monthTotals(m) {
  const list = txIn(m);
  const income = sum(list.filter(t => t.type === 'income'), t => t.amount);
  const expense = sum(list.filter(t => t.type === 'expense'), t => t.amount);
  return { list, income, expense, net: income - expense, rate: income > 0 ? Math.round(((income - expense) / income) * 100) : null };
}
function byCategory(list) {
  const o = {};
  list.forEach(t => { if (t.type === 'expense') o[t.category || 'Uncategorised'] = (o[t.category || 'Uncategorised'] || 0) + t.amount; });
  return Object.entries(o).sort((a, b) => b[1] - a[1]);
}
const spentOn = (cat, m) => sum(STATE.data.transactions.filter(t => t.type === 'expense' && t.category === cat && t.date.startsWith(m)), t => t.amount);
const budgetsIn = m => STATE.data.budgets.filter(b => b.month === m).map(b => {
  const spent = spentOn(b.category, m);
  return { ...b, spent, pct: b.amount > 0 ? (spent / b.amount) * 100 : 0, left: b.amount - spent };
});

// ───────────────────────── routing ─────────────────────────
const PAGES = {
  dash:     { title: 'Overview', month: true, action: ['Add transaction', () => openModal('tx')] },
  tx:       { title: 'Transactions', month: true, action: ['Add transaction', () => openModal('tx')] },
  budget:   { title: 'Budgets', month: true, action: ['Add budget', () => openModal('budget')] },
  savings:  { title: 'Savings goals', action: ['New goal', () => openModal('savings')] },
  debts:    { title: 'Debts & receivables', action: ['Add record', () => openModal('debt')] },
  assets:   { title: 'Net worth', action: ['Add asset', () => openModal('asset')] },
  reports:  { title: 'Reports' },
  settings: { title: 'Settings' }
};
function route() {
  const id = (location.hash.replace(/^#\/?/, '') || 'dash').split('?')[0];
  STATE.page = PAGES[id] ? id : 'dash';
  const cfg = PAGES[STATE.page];
  $$('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + STATE.page));
  $$('.nav-item[data-page]').forEach(n => n.dataset.page === STATE.page ? n.setAttribute('aria-current', 'page') : n.removeAttribute('aria-current'));
  $('#page-title').textContent = cfg.title;
  document.title = cfg.title + ' · BudgetFlow';
  $('#month-switch').classList.toggle('hidden', !cfg.month);
  const btn = $('#header-action');
  if (cfg.action) { btn.classList.remove('hidden'); btn.querySelector('span').textContent = cfg.action[0]; btn.onclick = cfg.action[1]; }
  else btn.classList.add('hidden');
  $('#fab').classList.toggle('hidden', STATE.page === 'settings');
  toggleNav(false);
  render();
  window.scrollTo(0, 0);
}
function toggleNav(open) { document.body.classList.toggle('nav-open', !!open); }
function shiftMonth(n) { STATE.month = n === 0 ? thisMonth() : addMonths(STATE.month, n); render(); }

function render() {
  const name = STATE.username || 'You';
  $('#user-name').textContent = name;
  $('#user-avatar').textContent = name.charAt(0).toUpperCase();
  $('#month-label').textContent = monthName(STATE.month);
  ({ dash: renderDash, tx: renderTransactions, budget: renderBudgets, savings: renderSavings, debts: renderDebts, assets: renderNetWorth, reports: renderReports, settings: renderSettings })[STATE.page]();
}

// ───────────────────────── overview ─────────────────────────
function renderDash() {
  const m = STATE.month;
  const hero = $('#hero');
  if (!STATE.loaded) {
    hero.innerHTML = `<div class="hero-label skel" style="width:140px">.</div><div class="hero-net skel" style="width:260px;margin-top:.5rem">.</div><div class="flow"><div class="flow-bar skel"></div></div>`;
    ['#dash-recent', '#dash-due'].forEach(s => $(s).innerHTML = '<li class="row"><div class="grow"><div class="skel" style="height:14px;width:60%"></div></div></li>'.repeat(3));
    $('#dash-budgets').innerHTML = '';
    return;
  }
  const cur = monthTotals(m), prev = monthTotals(addMonths(m, -1));
  const isNow = m === thisMonth();

  if (!cur.list.length) {
    hero.innerHTML = `<div class="empty" style="padding:1.5rem 0"><strong>Nothing recorded in ${esc(monthName(m))}</strong>${isNow ? 'Add your first income or expense to see where your money goes.' : 'Pick another month or add a past transaction.'}<br><button class="btn btn-primary" onclick="openModal('tx')">${icon('plus')}Add transaction</button></div>`;
  } else {
    const over = cur.net < 0;
    let delta = '';
    if (prev.expense > 0) {
      const ch = Math.round(((cur.expense - prev.expense) / prev.expense) * 100);
      const pm = monthOnly(addMonths(m, -1));
      delta = ch === 0 ? `Spending is the same as ${pm}` : `Spending is <strong class="${ch > 0 ? 't-expense' : 't-income'}">${Math.abs(ch)}% ${ch > 0 ? 'higher' : 'lower'}</strong> than ${pm}${isNow ? ' so far' : ''}`;
    }
    const cats = byCategory(cur.list);
    const top = cats.slice(0, 5), rest = sum(cats.slice(5), c => c[1]);
    const segs = top.map(([c, v]) => ({ label: c, v, color: catColor(c) }));
    if (rest > 0) segs.push({ label: 'Other', v: rest, color: OTHER_COLOR });
    let tail = '';
    if (cur.income > cur.expense) tail = `<div class="flow-seg saved" style="flex-grow:${cur.income - cur.expense}" title="Left over ${esc(fmt(cur.net))}"></div>`;
    hero.innerHTML = `
      <div class="hero-top">
        <div>
          <div class="hero-label">${over ? 'Overspent' : 'Left over'} in ${esc(monthName(m))}</div>
          <div class="hero-net num ${over ? 't-expense' : ''}">${over ? '−' : ''}${esc(fmt(Math.abs(cur.net)))}</div>
          ${delta ? `<div class="hero-delta">${delta}</div>` : ''}
        </div>
        <div class="hero-figs">
          <div class="fig"><div class="k">Income</div><div class="v num t-income">${esc(fmt(cur.income))}</div></div>
          <div class="fig"><div class="k">Spent</div><div class="v num">${esc(fmt(cur.expense))}</div></div>
          <div class="fig"><div class="k">Saved rate</div><div class="v num">${cur.rate === null ? '—' : cur.rate + '%'}</div></div>
        </div>
      </div>
      <div class="flow" aria-label="Where this month's income went">
        <div class="flow-bar">${segs.map(s => `<div class="flow-seg" style="flex-grow:${s.v};background:${s.color}" title="${esc(s.label)} ${esc(fmt(s.v))}"></div>`).join('')}${tail}</div>
        <div class="flow-legend">${segs.map(s => `<span><i style="background:${s.color}"></i>${esc(s.label)} <b class="num">${esc(fmtShort(s.v))}</b></span>`).join('')}${tail ? `<span><i style="background:var(--brand)"></i>Left over <b class="num">${esc(fmtShort(cur.net))}</b></span>` : ''}</div>
        ${over ? `<div class="flow-note">You spent ${esc(fmt(-cur.net))} more than you earned this month.</div>` : ''}
      </div>`;
  }

  // trend
  const months = Array.from({ length: 6 }, (_, i) => addMonths(m, i - 5));
  const t = months.map(monthTotals);
  barChart('chart-trend', months.map(x => parseYMD(x + '-01').toLocaleDateString(DATE_LOCALE, { month: 'short' })), t.map(x => x.income), t.map(x => x.expense));

  // recent
  const recent = cur.list.slice(0, 6);
  $('#dash-recent').innerHTML = recent.length ? recent.map(txRow).join('') : `<li class="empty">No transactions in ${esc(monthOnly(m))}.</li>`;

  // budgets
  const bs = budgetsIn(m).sort((a, b) => b.pct - a.pct);
  const prevB = STATE.data.budgets.filter(b => b.month === addMonths(m, -1));
  $('#dash-budgets').innerHTML = bs.length
    ? bs.slice(0, 5).map(budgetLine).join('') + (bs.length > 5 ? `<div class="budget-line muted" style="font-size:.8rem">+${bs.length - 5} more</div>` : '')
    : `<div class="empty"><strong>No budgets for ${esc(monthOnly(m))}</strong>Set a limit for the categories you want to watch.<br>
       ${prevB.length ? `<button class="btn btn-secondary btn-sm" onclick="copyBudgets()">Copy ${prevB.length} from ${esc(monthOnly(addMonths(m, -1)))}</button>` : `<button class="btn btn-secondary btn-sm" onclick="openModal('budget')">Add budget</button>`}</div>`;

  // due
  const t0 = today();
  const due = STATE.data.debts.filter(d => d.type === 'Debt' && d.amount - d.paid > 0 && d.dueDate && daysBetween(t0, d.dueDate) <= 45).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  $('#dash-due').innerHTML = due.length ? due.slice(0, 5).map(d => {
    const n = daysBetween(t0, d.dueDate);
    return `<li><button class="row" onclick="openModal('paydebt',${js(d.id)})">${catBadge(d.name)}<div class="grow"><div class="title">${esc(d.name)}</div><div class="meta">${dueTag(n)}</div></div><div class="amt num">${esc(fmt(d.amount - d.paid))}</div></button></li>`;
  }).join('') : '<li class="empty">Nothing due in the next 45 days.</li>';
}
function dueTag(n) {
  if (n < 0) return `<span class="tag bad">Overdue ${-n} day${n === -1 ? '' : 's'}</span>`;
  if (n === 0) return `<span class="tag bad">Due today</span>`;
  if (n <= 7) return `<span class="tag warn">Due in ${n} day${n === 1 ? '' : 's'}</span>`;
  return `<span class="tag">Due in ${n} days</span>`;
}
function txRow(t) {
  return `<li><button class="row" onclick="openModal('tx',${js(t.id)})">${catBadge(t.category, t.type)}<div class="grow"><div class="title">${esc(t.desc || t.category || 'Untitled')}</div><div class="meta">${esc(t.category || 'Uncategorised')} · ${esc(dayLabel(t.date))}</div></div><div class="amt num ${t.type === 'income' ? 't-income' : ''}">${esc(fmtSigned(t.amount, t.type))}</div></button></li>`;
}
function budgetLine(b) {
  const cls = b.pct > 100 ? 'over' : b.pct >= 80 ? 'warn' : '';
  return `<div class="budget-line"><div class="top"><span class="name">${esc(b.category)}</span><span class="num muted" style="font-size:.82rem"><b style="color:var(--ink)">${esc(fmt(b.spent))}</b> of ${esc(fmt(b.amount))}</span></div>
    <div class="meter ${cls}" role="progressbar" aria-valuenow="${Math.round(b.pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(b.category)} budget used"><div style="width:${Math.min(100, b.pct)}%"></div></div>
    <div class="foot"><span>${Math.round(b.pct)}% used</span><span class="${b.left < 0 ? 't-expense' : ''}">${b.left < 0 ? esc(fmt(-b.left)) + ' over' : esc(fmt(b.left)) + ' left'}</span></div></div>`;
}

// ───────────────────────── transactions ─────────────────────────
let txType = '';
function txFiltered() {
  const q = $('#tx-search').value.trim().toLowerCase();
  const cat = $('#tx-cat').value;
  return {
    q,
    list: STATE.data.transactions.filter(t =>
      (q ? true : t.date.startsWith(STATE.month)) &&
      (!txType || t.type === txType) && (!cat || t.category === cat) &&
      (!q || (t.desc + ' ' + t.category).toLowerCase().includes(q)))
  };
}
function renderTransactions() {
  const catSel = $('#tx-cat'), curCat = catSel.value;
  const cats = [...new Set(STATE.data.transactions.map(t => t.category).filter(Boolean))].sort();
  catSel.innerHTML = '<option value="">All categories</option>' + cats.map(c => `<option ${c === curCat ? 'selected' : ''}>${esc(c)}</option>`).join('');
  $$('#tx-type button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === txType)));

  const { q, list } = txFiltered();
  const inc = sum(list.filter(t => t.type === 'income'), t => t.amount), exp = sum(list.filter(t => t.type === 'expense'), t => t.amount);
  $('#tx-summary').innerHTML = `
    <div><div class="k">Income</div><div class="v num t-income">${esc(fmt(inc))}</div></div>
    <div><div class="k">Expenses</div><div class="v num">${esc(fmt(exp))}</div></div>
    <div><div class="k">Net</div><div class="v num ${inc - exp < 0 ? 't-expense' : ''}">${inc - exp < 0 ? '−' : ''}${esc(fmt(Math.abs(inc - exp)))}</div></div>
    <div><div class="k">${q ? 'Matches in all months' : 'Transactions'}</div><div class="v num">${list.length}</div></div>`;

  const box = $('#tx-list');
  if (!STATE.loaded) { box.innerHTML = '<div class="row"><div class="skel" style="height:14px;width:50%"></div></div>'.repeat(5); return; }
  if (!STATE.data.transactions.length) {
    box.innerHTML = `<div class="empty"><strong>No transactions yet</strong>Record income and expenses to see your monthly picture.<br><button class="btn btn-primary" onclick="openModal('tx')">${icon('plus')}Add transaction</button></div>`; return;
  }
  if (!list.length) {
    box.innerHTML = `<div class="empty"><strong>No matches</strong>${q || txType || $('#tx-cat').value ? 'Try a different search or clear the filters.' : `Nothing recorded in ${esc(monthName(STATE.month))}.`}<br><button class="btn btn-secondary btn-sm" onclick="clearTxFilters()">Clear filters</button></div>`; return;
  }
  const groups = {};
  list.forEach(t => (groups[t.date] = groups[t.date] || []).push(t));
  box.innerHTML = Object.entries(groups).map(([d, items]) => {
    const net = sum(items, t => t.type === 'income' ? t.amount : -t.amount);
    return `<div class="date-head"><span>${esc(dayLabel(d))}${q ? ' ' + parseYMD(d).getFullYear() : ''}</span><span class="num">${net >= 0 ? '+' : '−'}${esc(fmt(Math.abs(net)))}</span></div><ul class="list">${items.map(txRow).join('')}</ul>`;
  }).join('');
}
function clearTxFilters() { $('#tx-search').value = ''; $('#tx-cat').value = ''; txType = ''; renderTransactions(); }

function exportCSV(scope) {
  const list = scope === 'all' ? STATE.data.transactions : txFiltered().list;
  if (!list.length) return toast('Nothing to export.');
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Date', 'Type', 'Category', 'Description', 'Amount', 'Currency'].join(',')]
    .concat(list.map(t => [t.date, t.type, q(t.category), q(t.desc), t.amount, STATE.currency].join(',')));
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `budgetflow-${scope === 'all' ? 'all' : STATE.month}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Exported ${list.length} transactions`);
}

// ───────────────────────── budgets ─────────────────────────
function renderBudgets() {
  const m = STATE.month, bs = budgetsIn(m).sort((a, b) => b.pct - a.pct);
  const prevM = addMonths(m, -1), prevB = STATE.data.budgets.filter(b => b.month === prevM);
  const totalB = sum(bs, b => b.amount), spentB = sum(bs, b => b.spent);
  const budgeted = new Set(bs.map(b => b.category));
  const unbudgeted = byCategory(txIn(m)).filter(([c]) => !budgeted.has(c));
  const isNow = m === thisMonth();
  const daysLeft = isNow ? daysInMonth(m) - new Date().getDate() + 1 : 0;

  $('#budget-summary').innerHTML = `
    <div><div class="k">Budgeted</div><div class="v num">${esc(fmt(totalB))}</div></div>
    <div><div class="k">Spent in budgeted categories</div><div class="v num">${esc(fmt(spentB))}</div></div>
    <div><div class="k">${totalB - spentB < 0 ? 'Over budget' : 'Remaining'}</div><div class="v num ${totalB - spentB < 0 ? 't-expense' : 't-income'}">${esc(fmt(Math.abs(totalB - spentB)))}</div>${isNow && totalB - spentB > 0 ? `<div class="muted" style="font-size:.76rem">≈ ${esc(fmt((totalB - spentB) / daysLeft))} a day for ${daysLeft} days</div>` : ''}</div>
    <div><div class="k">Spent without a budget</div><div class="v num">${esc(fmt(sum(unbudgeted, c => c[1])))}</div></div>`;

  let hints = '';
  if (!bs.length && prevB.length) hints += `<div class="hint-bar">You had ${prevB.length} budgets in ${esc(monthOnly(prevM))}. <button class="btn btn-primary btn-sm" onclick="copyBudgets()">Copy them to ${esc(monthOnly(m))}</button></div>`;
  if (unbudgeted.length) hints += `<div class="hint-bar"><span>Spending without a budget:</span><span class="chips">${unbudgeted.slice(0, 6).map(([c, v]) => `<button class="chip" onclick="openModal('budget',null,{category:${esc(JSON.stringify(c))}})">${icon('plus')}${esc(c)} <span class="muted num">${esc(fmtShort(v))}</span></button>`).join('')}</span></div>`;
  $('#budget-hints').innerHTML = hints;

  $('#budget-list').innerHTML = bs.length
    ? bs.map(b => `<div style="display:flex;align-items:center;gap:.25rem;padding-right:.75rem"><div style="flex:1;min-width:0">${budgetLine(b).replace('class="budget-line"', 'class="budget-line" style="border-top:0"')}</div><button class="icon-btn" aria-label="Edit ${esc(b.category)} budget" onclick="openModal('budget',${js(b.id)})">${icon('edit')}</button></div>`).join('<div style="border-top:1px solid var(--line)"></div>')
    : `<div class="empty"><strong>No budgets for ${esc(monthName(m))}</strong>A budget is a monthly limit for one category. BudgetFlow tracks spending against it automatically.<br><button class="btn btn-primary" onclick="openModal('budget')">${icon('plus')}Add budget</button></div>`;
}
async function copyBudgets() {
  const m = STATE.month, prev = STATE.data.budgets.filter(b => b.month === addMonths(m, -1));
  const have = new Set(STATE.data.budgets.filter(b => b.month === m).map(b => b.category));
  const changes = prev.filter(b => !have.has(b.category)).map(b => ({ kind: 'budget', op: 'upsert', rec: { id: newId(), month: m, category: b.category, amount: b.amount, spent: 0 } }));
  if (!changes.length) return toast('Those budgets already exist this month.');
  try { await commit(changes); toast(`Copied ${changes.length} budgets to ${monthOnly(m)}`); } catch (e) { toast(e.message, { type: 'error' }); }
}

// ───────────────────────── savings ─────────────────────────
function renderSavings() {
  const t0 = today();
  const cards = STATE.data.savings.map(s => {
    const pct = s.target > 0 ? Math.min(100, (s.current / s.target) * 100) : 0;
    const C = 2 * Math.PI * 40, left = s.target - s.current;
    let status = '';
    if (left <= 0) status = '<span class="tag good">Goal reached</span>';
    else if (s.deadline) {
      const days = daysBetween(t0, s.deadline);
      if (days < 0) status = `<span class="tag bad">Past deadline · ${esc(fmt(left))} to go</span>`;
      else { const months = Math.max(1, Math.ceil(days / 30.4)); status = `<span class="muted">Save <b style="color:var(--ink)" class="num">${esc(fmt(left / months))}</b>/month to reach it by ${esc(shortDate(s.deadline))}</span>`; }
    } else status = `<span class="muted">${esc(fmt(left))} to go · no deadline</span>`;
    return `<article class="card">
      <div class="card-top"><div class="goal-head">
        <div class="ring" role="img" aria-label="${Math.round(pct)}% saved"><svg viewBox="0 0 100 100"><circle class="bg" cx="50" cy="50" r="40"/><circle class="fg" cx="50" cy="50" r="40" style="stroke-dasharray:${C};stroke-dashoffset:${C - (C * pct) / 100}"/></svg><div class="pct num">${Math.round(pct)}%</div></div>
        <div><div class="card-title">${esc(s.name)}</div><div class="num" style="font-weight:700;margin-top:.15rem">${esc(fmt(s.current))}<span class="muted" style="font-weight:500"> of ${esc(fmt(s.target))}</span></div></div>
      </div><button class="icon-btn" aria-label="Edit ${esc(s.name)}" onclick="openModal('savings',${js(s.id)})">${icon('edit')}</button></div>
      <div style="font-size:.82rem">${status}</div>
      <button class="btn btn-secondary btn-sm" onclick="openModal('topup',${js(s.id)})">Add money</button>
    </article>`;
  });
  cards.push(`<button class="card" style="border-style:dashed;align-items:center;justify-content:center;min-height:170px;color:var(--muted)" onclick="openModal('savings')">${icon('plus')}<span style="font-weight:600">${STATE.data.savings.length ? 'New goal' : 'Create your first savings goal'}</span><span style="font-size:.8rem">An emergency fund, a trip, a laptop…</span></button>`);
  $('#goals-grid').innerHTML = cards.join('');
}

// ───────────────────────── debts ─────────────────────────
function renderDebts() {
  const t0 = today();
  const card = d => {
    const left = d.amount - d.paid, pct = d.amount > 0 ? Math.min(100, (d.paid / d.amount) * 100) : 0;
    const n = d.dueDate ? daysBetween(t0, d.dueDate) : null;
    return `<article class="card">
      <div class="card-top"><div><div class="card-title">${esc(d.name)}</div><div style="margin-top:.25rem">${left <= 0 ? '<span class="tag good">Settled</span>' : n !== null ? dueTag(n) : '<span class="tag">No due date</span>'}</div></div>
      <button class="icon-btn" aria-label="Edit ${esc(d.name)}" onclick="openModal('debt',${js(d.id)})">${icon('edit')}</button></div>
      <div><div class="muted" style="font-size:.78rem">${d.type === 'Debt' ? 'Left to pay' : 'Still owed to you'}</div><div class="card-big num ${d.type === 'Debt' && left > 0 ? 't-expense' : ''}">${esc(fmt(Math.max(0, left)))}</div></div>
      <div class="meter" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="Repaid"><div style="width:${pct}%"></div></div>
      <div class="card-foot"><span>${esc(fmt(d.paid))} of ${esc(fmt(d.amount))} repaid · ${Math.round(pct)}%</span></div>
      ${left > 0 ? `<button class="btn btn-secondary btn-sm" onclick="openModal('paydebt',${js(d.id)})">${d.type === 'Debt' ? 'Record payment' : 'Record repayment'}</button>` : ''}
    </article>`;
  };
  const owe = STATE.data.debts.filter(d => d.type === 'Debt'), owed = STATE.data.debts.filter(d => d.type === 'Loan');
  const rem = l => sum(l, d => Math.max(0, d.amount - d.paid));
  const section = (title, list, emptyMsg, type) => `
    <div class="panel-head" style="padding:1.5rem 0 .75rem"><h2>${title}</h2><span class="sub num">${list.length ? esc(fmt(rem(list))) + ' outstanding' : ''}</span></div>
    ${list.length ? `<div class="cards">${list.sort((a, b) => (a.amount - a.paid <= 0) - (b.amount - b.paid <= 0) || (a.dueDate || '9').localeCompare(b.dueDate || '9')).map(card).join('')}</div>`
      : `<div class="panel empty">${emptyMsg}<br><button class="btn btn-secondary btn-sm" onclick="openModal('debt',null,{type:'${type}'})">Add record</button></div>`}`;
  $('#debts-wrap').innerHTML = `
    <div class="panel summary-strip" style="margin-bottom:0">
      <div><div class="k">You owe</div><div class="v num t-expense">${esc(fmt(rem(owe)))}</div></div>
      <div><div class="k">Owed to you</div><div class="v num t-income">${esc(fmt(rem(owed)))}</div></div>
      <div><div class="k">Repaid so far</div><div class="v num">${esc(fmt(sum(STATE.data.debts, d => d.paid)))}</div></div>
    </div>
    ${section('You owe', owe, 'Loans, instalments and credit cards you are paying off.', 'Debt')}
    ${section('Owed to you', owed, 'Money you lent to someone and expect back.', 'Loan')}`;
}

// ───────────────────────── net worth ─────────────────────────
function renderNetWorth() {
  const assets = STATE.data.assets;
  const recv = STATE.data.debts.filter(d => d.type === 'Loan' && d.amount - d.paid > 0);
  const liabs = STATE.data.debts.filter(d => d.type === 'Debt' && d.amount - d.paid > 0);
  const totA = sum(assets, a => a.value) + sum(recv, d => d.amount - d.paid);
  const totL = sum(liabs, d => d.amount - d.paid);
  $('#nw-summary').innerHTML = `
    <div><div class="k">Assets</div><div class="v num t-income">${esc(fmt(totA))}</div></div>
    <div><div class="k">Liabilities</div><div class="v num t-expense">${esc(fmt(totL))}</div></div>
    <div><div class="k">Net worth</div><div class="v num">${totA - totL < 0 ? '−' : ''}${esc(fmt(Math.abs(totA - totL)))}</div></div>`;
  $('#nw-assets').innerHTML = (assets.map(a => `<li><button class="row" onclick="openModal('asset',${js(a.id)})">${catBadge(a.name, 'income')}<div class="grow"><div class="title">${esc(a.name)}</div></div><div class="amt num">${esc(fmt(a.value))}</div></button></li>`).join('') +
    recv.map(d => `<li><a class="row" href="#/debts" style="text-decoration:none;color:inherit">${catBadge(d.name, 'income')}<div class="grow"><div class="title">${esc(d.name)}</div><div class="meta">Owed to you</div></div><div class="amt num">${esc(fmt(d.amount - d.paid))}</div></a></li>`).join(''))
    || `<li class="empty"><strong>No assets yet</strong>Add bank balances, gold, investments or property.<br><button class="btn btn-secondary btn-sm" onclick="openModal('asset')">Add asset</button></li>`;
  $('#nw-liabs').innerHTML = liabs.map(d => `<li><button class="row" onclick="openModal('debt',${js(d.id)})">${catBadge(d.name)}<div class="grow"><div class="title">${esc(d.name)}</div>${d.dueDate ? `<div class="meta">Due ${esc(shortDate(d.dueDate))}</div>` : ''}</div><div class="amt num t-expense">${esc(fmt(d.amount - d.paid))}</div></button></li>`).join('')
    || '<li class="empty">No outstanding debts.</li>';
}

// ───────────────────────── reports ─────────────────────────
function renderReports() {
  const sel = $('#report-year');
  const years = [...new Set(STATE.data.transactions.map(t => t.date.slice(0, 4)).filter(y => /^\d{4}$/.test(y)).concat(STATE.month.slice(0, 4)))].sort().reverse();
  const y = years.includes(sel.value) ? sel.value : STATE.month.slice(0, 4);
  sel.innerHTML = years.map(v => `<option ${v === y ? 'selected' : ''}>${v}</option>`).join('');
  const months = Array.from({ length: 12 }, (_, i) => `${y}-${pad(i + 1)}`);
  const t = months.map(monthTotals);
  const inc = sum(t, x => x.income), exp = sum(t, x => x.expense);
  const active = t.filter(x => x.list.length).length || 1;
  $('#report-summary').innerHTML = `
    <div><div class="k">Income ${y}</div><div class="v num t-income">${esc(fmt(inc))}</div></div>
    <div><div class="k">Expenses ${y}</div><div class="v num">${esc(fmt(exp))}</div></div>
    <div><div class="k">Net</div><div class="v num ${inc - exp < 0 ? 't-expense' : ''}">${inc - exp < 0 ? '−' : ''}${esc(fmt(Math.abs(inc - exp)))}</div></div>
    <div><div class="k">Average monthly spend</div><div class="v num">${esc(fmt(exp / active))}</div></div>
    <div><div class="k">Saved rate</div><div class="v num">${inc > 0 ? Math.round(((inc - exp) / inc) * 100) + '%' : '—'}</div></div>`;
  barChart('chart-yearly', months.map(m => parseYMD(m + '-01').toLocaleDateString(DATE_LOCALE, { month: 'short' })), t.map(x => x.income), t.map(x => x.expense));

  const cats = byCategory(STATE.data.transactions.filter(x => x.date.startsWith(y)));
  const top = cats.slice(0, 7), rest = sum(cats.slice(7), c => c[1]);
  const items = top.map(([c, v]) => ({ c, v, col: catColor(c) })); if (rest) items.push({ c: 'Other', v: rest, col: OTHER_COLOR });
  doughnut('chart-breakdown', items);
  $('#breakdown-legend').innerHTML = items.length ? items.map(it => `<div class="row"><i style="width:10px;height:10px;border-radius:3px;background:${it.col}"></i><div class="grow">${esc(it.c)}</div><span class="muted num" style="font-size:.8rem">${Math.round((it.v / exp) * 100)}%</span><b class="num">${esc(fmt(it.v))}</b></div>`).join('') : '<div class="empty">No expenses this year.</div>';

  const rows = months.map((m, i) => ({ m, ...t[i] })).filter(r => r.list.length).reverse();
  $('#report-body').innerHTML = rows.length ? rows.map(r => `<tr><td>${esc(monthName(r.m))}</td><td class="r num t-income">${esc(fmt(r.income))}</td><td class="r num">${esc(fmt(r.expense))}</td><td class="r num ${r.net < 0 ? 't-expense' : ''}" style="font-weight:700">${r.net < 0 ? '−' : '+'}${esc(fmt(Math.abs(r.net)))}</td><td class="r num hide-sm">${r.rate === null ? '—' : r.rate + '%'}</td></tr>`).join('')
    + `<tr style="font-weight:700"><td>Total</td><td class="r num t-income">${esc(fmt(inc))}</td><td class="r num">${esc(fmt(exp))}</td><td class="r num ${inc - exp < 0 ? 't-expense' : ''}">${inc - exp < 0 ? '−' : '+'}${esc(fmt(Math.abs(inc - exp)))}</td><td class="r num hide-sm">${inc > 0 ? Math.round(((inc - exp) / inc) * 100) + '%' : '—'}</td></tr>`
    : `<tr><td colspan="5" class="empty">No transactions in ${y}.</td></tr>`;
}

// ───────────────────────── charts ─────────────────────────
const charts = {};
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
function chartBase() {
  if (!window.Chart) return null;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.color = cssVar('--muted');
  return { grid: cssVar('--line'), income: cssVar('--income'), expense: cssVar('--expense'), surface: cssVar('--surface') };
}
function barChart(id, labels, inc, exp) {
  const c = chartBase(), el = document.getElementById(id); if (!c || !el) return;
  charts[id]?.destroy();
  const hasData = inc.concat(exp).some(v => v > 0);
  charts[id] = new Chart(el, {
    type: 'bar',
    data: { labels, datasets: [
      { label: 'Income', data: inc, backgroundColor: c.income, borderRadius: 5, maxBarThickness: 20 },
      { label: 'Expenses', data: exp, backgroundColor: c.expense, borderRadius: 5, maxBarThickness: 20 }] },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'bottom', align: 'start', labels: { boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 3 } },
        tooltip: { callbacks: { label: x => ` ${x.dataset.label}: ${fmt(x.raw)}` } } },
      scales: { x: { grid: { display: false }, border: { display: false } },
        y: { grid: { color: c.grid }, border: { display: false }, ticks: { display: hasData, callback: v => fmtShort(v), maxTicksLimit: 5 }, suggestedMax: hasData ? undefined : 1 } }
    }
  });
}
function doughnut(id, items) {
  const c = chartBase(), el = document.getElementById(id); if (!c || !el) return;
  charts[id]?.destroy();
  if (!items.length) return;
  charts[id] = new Chart(el, {
    type: 'doughnut',
    data: { labels: items.map(i => i.c), datasets: [{ data: items.map(i => i.v), backgroundColor: items.map(i => i.col), borderColor: c.surface, borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: '68%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: x => ` ${x.label}: ${fmt(x.raw)}` } } } }
  });
}

// ───────────────────────── modal framework ─────────────────────────
let modalCtx = null, lastFocus = null;
function showModal({ title, body, foot, submit, init }) {
  lastFocus = document.activeElement;
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = body;
  $('#modal-foot').innerHTML = foot;
  modalCtx = { submit };
  $('#overlay').classList.add('open');
  init && init();
  setTimeout(() => { const f = $('#modal-body [data-autofocus]') || $('#modal-body input:not([type=hidden]),#modal-body select'); f && f.focus(); }, 60);
}
function closeModal() {
  $('#overlay').classList.remove('open');
  modalCtx = null;
  lastFocus && lastFocus.focus && lastFocus.focus();
}
$('#modal-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!modalCtx) return;
  $$('#modal-body .field.invalid').forEach(f => f.classList.remove('invalid'));
  const btn = $('#modal-foot [type=submit]');
  const label = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Saving…';
  try {
    const ok = await modalCtx.submit();
    if (ok !== false) closeModal();
  } catch (err) { toast(err.message || String(err), { type: 'error' }); }
  finally { btn.disabled = false; btn.innerHTML = label; }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if ($('#overlay').classList.contains('open')) closeModal(); else toggleNav(false); }
  if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !$('#overlay').classList.contains('open') && $('#setup').classList.contains('hidden')) { e.preventDefault(); openModal('tx'); }
});
function invalid(id, msg) {
  const f = document.getElementById(id).closest('.field');
  f.classList.add('invalid');
  const err = f.querySelector('.err'); if (err && msg) err.textContent = msg;
  document.getElementById(id).focus();
  return false;
}
function confirmDialog({ title, body, confirm, danger }) {
  return new Promise(resolve => {
    showModal({ title, body: `<p style="color:var(--ink-2);margin-bottom:.5rem">${body}</p>`,
      foot: `<div class="spacer"></div><button type="button" class="btn btn-quiet" id="cf-no">Cancel</button><button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" style="${danger ? 'border:1px solid currentColor' : ''}">${esc(confirm)}</button>`,
      submit: () => { resolve(true); },
      init: () => { $('#cf-no').onclick = () => { closeModal(); resolve(false); }; } });
  });
}

// field builders
const fld = (id, label, inner, extra = '') => `<div class="field">${label ? `<label for="${id}">${label}</label>` : ''}${inner}<span class="err">Required</span>${extra}</div>`;
const textIn = (id, label, val, ph = '', attrs = '') => fld(id, label, `<input class="input" id="${id}" value="${esc(val)}" placeholder="${esc(ph)}" autocomplete="off" ${attrs}>`);
const amountIn = (id, label, val, attrs = '') => fld(id, label, `<div class="amount-input"><span class="cur">${esc(F.symbol)}</span><input class="input num" id="${id}" inputmode="${F.allowDec ? 'decimal' : 'numeric'}" value="${esc(amountForInput(val))}" placeholder="0" oninput="onAmountInput(this)" autocomplete="off" ${attrs}></div>`);
const dateIn = (id, label, val, type = 'date') => fld(id, label, `<input class="input" type="${type}" id="${id}" value="${esc(val)}">`);
const seg = (id, opts, val) => `<div class="segmented" role="group" id="${id}" style="width:100%;display:flex">${opts.map(([v, l]) => `<button type="button" style="flex:1" data-v="${v}" aria-pressed="${v === val}">${l}</button>`).join('')}</div>`;
const segVal = id => ($(`#${id} [aria-pressed="true"]`) || {}).dataset?.v;
function bindSeg(id, onChange) {
  $$(`#${id} button`).forEach(b => b.onclick = () => { $$(`#${id} button`).forEach(x => x.setAttribute('aria-pressed', String(x === b))); onChange && onChange(b.dataset.v); });
}
function catPicker(id, val, type) {
  return fld(id, 'Category', `<div class="chips" id="${id}-chips" style="margin-bottom:.45rem"></div><input class="input" id="${id}" list="${id}-list" value="${esc(val)}" placeholder="Pick one above or type a new category" autocomplete="off"><datalist id="${id}-list"></datalist>`);
}
function fillCatPicker(id, type) {
  const all = suggestCats(type), input = document.getElementById(id);
  $(`#${id}-list`).innerHTML = all.map(c => `<option value="${esc(c)}">`).join('');
  const chips = $(`#${id}-chips`);
  chips.innerHTML = all.slice(0, 7).map(c => `<button type="button" class="chip" aria-pressed="${c === input.value}">${esc(c)}</button>`).join('');
  $$('button', chips).forEach(b => b.onclick = () => { input.value = b.textContent; syncChips(id); input.closest('.field').classList.remove('invalid'); });
  input.oninput = () => syncChips(id);
}
const syncChips = id => $$(`#${id}-chips button`).forEach(b => b.setAttribute('aria-pressed', String(b.textContent === $('#' + id).value)));
const footer = (editing, kind, id, saveLabel = 'Save') =>
  `${editing ? `<button type="button" class="btn btn-danger" onclick="closeModal();removeRecord('${kind}',${js(id)})">Delete</button>` : ''}<div class="spacer"></div><button type="button" class="btn btn-quiet" onclick="closeModal()">Cancel</button><button type="submit" class="btn btn-primary">${saveLabel}</button>`;
const val = id => document.getElementById(id).value.trim();
const amt = id => parseAmount(document.getElementById(id).value);

// ───────────────────────── modals ─────────────────────────
function openModal(type, id, preset = {}) {
  if (!STATE.mode) return;
  const m = STATE.month;
  const defDate = m === thisMonth() ? today() : `${m}-01`;
  const M = {
    tx() {
      const d = findRec('tx', id) || { date: defDate, type: 'expense', amount: 0, category: '', desc: '', ...preset };
      showModal({
        title: id ? 'Edit transaction' : 'Add transaction',
        body: seg('m-type', [['expense', 'Expense'], ['income', 'Income']], d.type) + '<div style="height:1rem"></div>' +
          amountIn('m-amount', 'Amount', d.amount, 'data-autofocus') + catPicker('m-cat', d.category, d.type) +
          `<div class="row2">${textIn('m-desc', 'Note <span class="muted" style="font-weight:400">(optional)</span>', d.desc, 'e.g. Lunch with team')}${dateIn('m-date', 'Date', d.date)}</div>`,
        foot: footer(!!id, 'tx', id, id ? 'Save changes' : 'Add transaction'),
        init: () => { fillCatPicker('m-cat', d.type); bindSeg('m-type', t => fillCatPicker('m-cat', t)); },
        submit: async () => {
          const rec = { id: id || newId(), date: val('m-date'), type: segVal('m-type'), amount: amt('m-amount'), category: val('m-cat'), desc: val('m-desc') };
          if (!(rec.amount > 0)) return invalid('m-amount', 'Enter an amount above zero');
          if (!rec.category) return invalid('m-cat', 'Pick or type a category');
          if (!rec.date) return invalid('m-date', 'Pick a date');
          await commit([{ kind: 'tx', op: 'upsert', rec }]);
          if (!rec.date.startsWith(STATE.month) && STATE.page !== 'tx') STATE.month = rec.date.slice(0, 7), render();
          toast(id ? 'Transaction updated' : 'Transaction added', id ? {} : { action: { label: 'Add another', fn: () => openModal('tx', null, { type: rec.type, date: rec.date }) } });
        }
      });
    },
    budget() {
      const d = findRec('budget', id) || { month: m, category: '', amount: 0, ...preset };
      const avg = c => { const ms = [1, 2, 3].map(i => spentOn(c, addMonths(d.month, -i))); return sum(ms) / 3; };
      showModal({
        title: id ? 'Edit budget' : 'Add budget',
        body: catPicker('m-bcat', d.category, 'expense') + amountIn('m-bamount', 'Monthly limit', d.amount, d.category ? 'data-autofocus' : '') + '<div class="help muted" id="m-bavg" style="font-size:.78rem;margin:-.6rem 0 1rem"></div>' + dateIn('m-bmonth', 'Month', d.month, 'month'),
        foot: footer(!!id, 'budget', id, id ? 'Save changes' : 'Add budget'),
        init: () => {
          fillCatPicker('m-bcat', 'expense');
          const upd = () => { const c = val('m-bcat'), a = c ? avg(c) : 0; $('#m-bavg').innerHTML = a > 0 ? `You spent about <b>${esc(fmt(a))}</b> a month on ${esc(c)} recently. <button type="button" class="link-btn" id="m-useavg">Use this</button>` : ''; const u = $('#m-useavg'); if (u) u.onclick = () => { $('#m-bamount').value = amountForInput(Math.round(a)); }; };
          $('#m-bcat').addEventListener('input', upd); $$('#m-bcat-chips button').forEach(b => b.addEventListener('click', upd)); upd();
        },
        submit: async () => {
          const rec = { id: id || newId(), month: val('m-bmonth'), category: val('m-bcat'), amount: amt('m-bamount'), spent: 0 };
          if (!rec.category) return invalid('m-bcat', 'Pick or type a category');
          if (!(rec.amount > 0)) return invalid('m-bamount', 'Enter a limit above zero');
          if (!rec.month) return invalid('m-bmonth', 'Pick a month');
          if (STATE.data.budgets.some(b => b.id !== rec.id && b.month === rec.month && b.category.toLowerCase() === rec.category.toLowerCase())) return invalid('m-bcat', `There is already a ${rec.category} budget for ${monthName(rec.month)}`);
          await commit([{ kind: 'budget', op: 'upsert', rec }]);
          toast(id ? 'Budget updated' : 'Budget added');
        }
      });
    },
    savings() {
      const d = findRec('savings', id) || { name: '', target: 0, current: 0, deadline: '' };
      showModal({
        title: id ? 'Edit goal' : 'New savings goal',
        body: textIn('m-sname', 'What are you saving for?', d.name, 'e.g. Emergency fund', 'data-autofocus') +
          `<div class="row2">${amountIn('m-starget', 'Target', d.target)}${amountIn('m-scurrent', id ? 'Saved so far' : 'Already saved', d.current)}</div>` +
          dateIn('m-sdeadline', 'Target date <span class="muted" style="font-weight:400">(optional)</span>', d.deadline),
        foot: footer(!!id, 'savings', id, id ? 'Save changes' : 'Create goal'),
        submit: async () => {
          const rec = { id: id || newId(), name: val('m-sname'), target: amt('m-starget'), current: amt('m-scurrent'), deadline: val('m-sdeadline') };
          if (!rec.name) return invalid('m-sname', 'Give the goal a name');
          if (!(rec.target > 0)) return invalid('m-starget', 'Enter a target above zero');
          await commit([{ kind: 'savings', op: 'upsert', rec }]);
          toast(id ? 'Goal updated' : 'Goal created');
        }
      });
    },
    topup() {
      const goals = STATE.data.savings; if (!goals.length) return openModal('savings');
      showModal({
        title: 'Update savings',
        body: seg('m-tdir', [['add', 'Add money'], ['take', 'Withdraw']], 'add') + '<div style="height:1rem"></div>' +
          fld('m-tgoal', 'Goal', `<select class="select" id="m-tgoal">${goals.map(s => `<option value="${esc(s.id)}" ${s.id === id ? 'selected' : ''}>${esc(s.name)} — ${esc(fmt(s.current))}</option>`).join('')}</select>`) +
          amountIn('m-tamount', 'Amount', 0, 'data-autofocus') +
          `<label class="check"><input type="checkbox" id="m-tlog"> <span>Also record it in Transactions<br><span class="muted" style="font-size:.78rem">Adds an expense (or income, for a withdrawal) in the “Savings” category.</span></span></label>`,
        foot: `<div class="spacer"></div><button type="button" class="btn btn-quiet" onclick="closeModal()">Cancel</button><button type="submit" class="btn btn-primary">Save</button>`,
        init: () => bindSeg('m-tdir'),
        submit: async () => {
          const g = findRec('savings', val('m-tgoal')), a = amt('m-tamount'), take = segVal('m-tdir') === 'take';
          if (!(a > 0)) return invalid('m-tamount', 'Enter an amount above zero');
          if (take && a > g.current) return invalid('m-tamount', `You only have ${fmt(g.current)} in this goal`);
          const changes = [{ kind: 'savings', op: 'upsert', rec: { ...g, current: g.current + (take ? -a : a) } }];
          if ($('#m-tlog').checked) changes.push({ kind: 'tx', op: 'upsert', rec: { id: newId(), date: today(), type: take ? 'income' : 'expense', amount: a, category: 'Savings', desc: (take ? 'Withdrawn from ' : 'Saved to ') + g.name } });
          await commit(changes);
          const after = g.current + (take ? -a : a);
          toast(!take && after >= g.target && g.current < g.target ? `${g.name}: goal reached!` : `${g.name} is now ${fmt(after)}`);
        }
      });
    },
    debt() {
      const d = findRec('debt', id) || { name: '', type: 'Debt', amount: 0, paid: 0, dueDate: '', ...preset };
      const nameLabel = t => t === 'Debt' ? 'Who do you owe?' : 'Who owes you?';
      showModal({
        title: id ? 'Edit record' : 'Add debt or receivable',
        body: seg('m-dtype', [['Debt', 'I owe money'], ['Loan', 'Someone owes me']], d.type) + '<div style="height:1rem"></div>' +
          textIn('m-dname', nameLabel(d.type), d.name, 'e.g. Bank BCA, motorbike instalment, Dimas', 'data-autofocus') +
          `<div class="row2">${amountIn('m-damount', 'Total amount', d.amount)}${amountIn('m-dpaid', 'Already repaid', d.paid)}</div>` +
          dateIn('m-ddue', 'Next due date <span class="muted" style="font-weight:400">(optional)</span>', d.dueDate),
        foot: footer(!!id, 'debt', id, id ? 'Save changes' : 'Add record'),
        init: () => bindSeg('m-dtype', t => { $('label[for="m-dname"]').textContent = nameLabel(t); }),
        submit: async () => {
          const rec = { id: id || newId(), name: val('m-dname'), type: segVal('m-dtype'), amount: amt('m-damount'), paid: amt('m-dpaid'), dueDate: val('m-ddue') };
          if (!rec.name) return invalid('m-dname', 'Enter a name');
          if (!(rec.amount > 0)) return invalid('m-damount', 'Enter an amount above zero');
          if (rec.paid > rec.amount) return invalid('m-dpaid', 'Repaid can’t be more than the total');
          await commit([{ kind: 'debt', op: 'upsert', rec }]);
          toast(id ? 'Record updated' : 'Record added');
        }
      });
    },
    paydebt() {
      const open = STATE.data.debts.filter(d => d.amount - d.paid > 0); if (!open.length) return toast('Nothing left to repay.');
      const first = findRec('debt', id) || open[0];
      showModal({
        title: first.type === 'Debt' ? 'Record payment' : 'Record repayment',
        body: fld('m-pdebt', 'Record', `<select class="select" id="m-pdebt">${open.map(d => `<option value="${esc(d.id)}" ${d.id === first.id ? 'selected' : ''}>${esc(d.name)} — ${esc(fmt(d.amount - d.paid))} left</option>`).join('')}</select>`) +
          amountIn('m-pamount', 'Amount', 0, 'data-autofocus') +
          `<div class="chips" style="margin:-.5rem 0 1rem"><button type="button" class="chip" id="m-pfull">Pay remaining balance</button></div>` +
          `<label class="check"><input type="checkbox" id="m-plog" checked> <span id="m-ploglabel"></span></label>`,
        foot: `<div class="spacer"></div><button type="button" class="btn btn-quiet" onclick="closeModal()">Cancel</button><button type="submit" class="btn btn-primary">Save payment</button>`,
        init: () => {
          const upd = () => { const d = findRec('debt', val('m-pdebt')); $('#m-ploglabel').innerHTML = `Also record it in Transactions<br><span class="muted" style="font-size:.78rem">${d.type === 'Debt' ? 'Adds an expense in “Debt payment”.' : 'Adds income in “Loan repayment”.'}</span>`; };
          $('#m-pdebt').onchange = upd; upd();
          $('#m-pfull').onclick = () => { const d = findRec('debt', val('m-pdebt')); $('#m-pamount').value = amountForInput(d.amount - d.paid); };
        },
        submit: async () => {
          const d = findRec('debt', val('m-pdebt')), a = amt('m-pamount');
          if (!(a > 0)) return invalid('m-pamount', 'Enter an amount above zero');
          if (a > d.amount - d.paid + 0.001) return invalid('m-pamount', `Only ${fmt(d.amount - d.paid)} is left`);
          const changes = [{ kind: 'debt', op: 'upsert', rec: { ...d, paid: d.paid + a } }];
          if ($('#m-plog').checked) changes.push({ kind: 'tx', op: 'upsert', rec: { id: newId(), date: today(), type: d.type === 'Debt' ? 'expense' : 'income', amount: a, category: d.type === 'Debt' ? 'Debt payment' : 'Loan repayment', desc: d.name } });
          await commit(changes);
          toast(d.paid + a >= d.amount ? `${d.name} is fully settled` : `Payment saved · ${fmt(d.amount - d.paid - a)} left`);
        }
      });
    },
    asset() {
      const d = findRec('asset', id) || { name: '', value: 0 };
      showModal({
        title: id ? 'Edit asset' : 'Add asset',
        body: textIn('m-aname', 'Name', d.name, 'e.g. BCA savings, gold, mutual funds', 'data-autofocus') + amountIn('m-avalue', 'Current value', d.value),
        foot: footer(!!id, 'asset', id, id ? 'Save changes' : 'Add asset'),
        submit: async () => {
          const rec = { id: id || newId(), name: val('m-aname'), value: amt('m-avalue') };
          if (!rec.name) return invalid('m-aname', 'Enter a name');
          await commit([{ kind: 'asset', op: 'upsert', rec }]);
          toast(id ? 'Asset updated' : 'Asset added');
        }
      });
    }
  };
  (M[type] || (() => {}))();
}

// ───────────────────────── settings ─────────────────────────
function renderSettings() {
  $('#s-name').value = STATE.username;
  $('#s-currency').value = STATE.currency;
  $('#s-url').value = STATE.mode === 'sheet' ? STATE.url : '';
  $('#s-key').value = STATE.key;
  $$('#s-theme button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === STATE.theme)));
  const st = $('#s-conn-state');
  if (STATE.mode === 'demo') st.innerHTML = 'You’re exploring <b>sample data</b> stored in this browser. Connect a sheet to start tracking for real — sample data will be set aside.';
  else if (STATE.backendVersion === 1) st.innerHTML = '<span class="tag warn">Update available</span> Your sheet runs the old backend. Copy the new code, paste it into Apps Script, then <b>Deploy › Manage deployments › Edit › New version</b>. The URL stays the same.';
  else st.textContent = STATE.mode === 'sheet' ? `Connected. ${syncedText()}.` : 'Not connected.';
}
function saveSettings() {
  STATE.username = val('s-name'); STATE.currency = $('#s-currency').value;
  store.set('bf_username', STATE.username); store.set('bf_currency', STATE.currency);
  buildFormatters(); render();
  toast('Preferences saved');
}
function applyTheme(t) {
  STATE.theme = t; store.set('bf_theme', t);
  if (t === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  render();
}
bindSeg('s-theme', applyTheme);
window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => STATE.theme === 'system' && render());

const validUrl = u => /^https:\/\/script\.google(usercontent)?\.com\/.+\/exec(\?.*)?$/.test(u);
async function saveConnection() {
  const url = val('s-url'), key = val('s-key');
  if (!validUrl(url)) return invalid('s-url', 'Paste the Web App URL that starts with https://script.google.com and ends with /exec');
  const btn = $('#page-settings form:nth-child(2) [type=submit]'); btn.disabled = true; btn.textContent = 'Testing…';
  try {
    await fetchSheet(url, key);
    connectTo(url, key);
    toast('Connected to your sheet');
  } catch (e) { toast(friendlyError(e), { type: 'error' }); }
  finally { btn.disabled = false; btn.textContent = 'Test and save'; }
}
function connectTo(url, key) {
  if (STATE.mode === 'demo') store.del('bf_demo_data');
  STATE.mode = 'sheet'; STATE.url = url; STATE.key = key || '';
  store.set('bf_mode', 'sheet'); store.set('bf_appscript_url', url); store.set('bf_api_key', STATE.key);
  STATE.loaded = false; STATE.data = { transactions: [], budgets: [], savings: [], debts: [], assets: [] };
  showApp(); loadData();
}
async function disconnect() {
  const ok = await confirmDialog({ title: 'Disconnect this device?', body: STATE.mode === 'demo' ? 'Sample data in this browser will be removed.' : 'Your data stays safe in your Google Sheet. This only removes the connection and cached data from this browser.', confirm: 'Disconnect', danger: true });
  if (!ok) return;
  ['bf_mode', 'bf_appscript_url', 'bf_api_key', 'bf_cache_v2', 'bf_demo_data'].forEach(store.del);
  STATE.mode = null; STATE.url = ''; STATE.key = ''; STATE.loaded = false;
  showSetup();
}

async function copyBackendCode() {
  const code = $('#embedded-code').textContent.replace('/*CODE_GS_START*/', '').replace('/*CODE_GS_END*/', '').trim();
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(code);
    else {
      const ta = Object.assign(document.createElement('textarea'), { value: code });
      ta.style.cssText = 'position:fixed;left:-9999px'; document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove(); if (!ok) throw new Error();
    }
    toast('Backend code copied. Paste it into Apps Script.');
  } catch (e) { toast('Couldn’t copy automatically. Open assets/Code.gs and copy it from there.', { type: 'error' }); }
}

// ───────────────────────── setup & boot ─────────────────────────
function showSetup() { $('#setup').classList.remove('hidden'); $('#app').setAttribute('aria-hidden', 'true'); $('#fab').classList.add('hidden'); setTimeout(() => $('#inp-url').focus(), 50); }
function showApp() { $('#setup').classList.add('hidden'); $('#app').removeAttribute('aria-hidden'); route(); }
async function connectFromSetup() {
  const url = val('inp-url'), f = $('#f-setup-url'), btn = $('#setup-btn');
  f.classList.remove('invalid');
  if (!validUrl(url)) { $('#setup-err').textContent = 'Paste the Web App URL that starts with https://script.google.com and ends with /exec.'; f.classList.add('invalid'); return; }
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Connecting…';
  try { await fetchSheet(url, ''); connectTo(url, ''); toast('Connected to your sheet'); }
  catch (e) { $('#setup-err').textContent = friendlyError(e); f.classList.add('invalid'); }
  finally { btn.disabled = false; btn.textContent = 'Connect sheet'; }
}
function startDemo() {
  STATE.mode = 'demo'; store.set('bf_mode', 'demo');
  STATE.data = makeDemoData(); sortTx(); computeCatColors(); STATE.loaded = true;
  persist(); showApp(); setSync('demo', syncedText());
  toast('Sample data loaded. Try adding a transaction.');
}

function makeDemoData() {
  const RATE = { IDR: 1, USD: 16000, EUR: 17500, SGD: 12000, MYR: 3500, GBP: 20500, JPY: 105, AUD: 10500 }[STATE.currency] || 16000;
  const c = n => STATE.currency === 'IDR' ? Math.round(n / 1000) * 1000 : Math.round((n / RATE) * (F.allowDec ? 100 : 1)) / (F.allowDec ? 100 : 1);
  let seed = 42; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = a => a[Math.floor(rnd() * a.length)];
  const range = (a, b) => a + rnd() * (b - a);
  const tx = [], t0 = today(), cur = thisMonth();
  const add = (date, type, amount, category, desc) => { if (date <= t0) tx.push({ id: newId() + tx.length, date, type, amount: c(amount), category, desc }); };
  for (let k = -5; k <= 0; k++) {
    const m = addMonths(cur, k), dim = daysInMonth(m), d = n => `${m}-${pad(Math.min(n, dim))}`;
    add(d(1), 'income', 15000000, 'Salary', 'Monthly salary');
    if (rnd() > .5) add(d(Math.ceil(range(5, 20))), 'income', range(1500000, 4000000), 'Freelance', pick(['Logo design project', 'Website revision', 'Photography gig']));
    add(d(1), 'expense', 4000000, 'Housing', 'Rent');
    add(d(5), 'expense', range(650000, 950000), 'Bills & utilities', 'Electricity & internet');
    for (let w = 0; w < 4; w++) add(d(3 + w * 7), 'expense', range(550000, 900000), 'Groceries', pick(['Superindo', 'Weekly groceries', 'Pasar & Indomaret']));
    for (let i = 0; i < 12; i++) add(d(Math.ceil(range(1, dim))), 'expense', range(35000, 180000), 'Food & dining', pick(['Lunch at warung', 'Coffee', 'Dinner with friends', 'Nasi padang', 'Bakso']));
    for (let i = 0; i < 14; i++) add(d(Math.ceil(range(1, dim))), 'expense', range(12000, 60000), 'Transport', pick(['Ride to office', 'Fuel', 'Commuter train', 'Parking']));
    for (let i = 0; i < 2; i++) add(d(Math.ceil(range(1, dim))), 'expense', range(200000, 900000), 'Shopping', pick(['Shoes', 'Clothes', 'Home supplies', 'Phone case']));
    for (let i = 0; i < 2; i++) add(d(Math.ceil(range(1, dim))), 'expense', range(60000, 300000), 'Entertainment', pick(['Cinema', 'Streaming subscription', 'Concert ticket']));
    if (rnd() > .6) add(d(Math.ceil(range(1, dim))), 'expense', range(150000, 600000), 'Health', pick(['Pharmacy', 'Clinic visit']));
  }
  const budgets = [];
  [addMonths(cur, -1), cur].forEach(m => [['Food & dining', 1600000], ['Groceries', 3000000], ['Transport', 700000], ['Shopping', 900000], ['Entertainment', 400000], ['Bills & utilities', 1000000]]
    .forEach(([cat, a]) => budgets.push({ id: newId() + budgets.length, month: m, category: cat, amount: c(a), spent: 0 })));
  const inDays = n => { const x = new Date(); x.setDate(x.getDate() + n); return ymd(x); };
  return {
    transactions: tx, budgets,
    savings: [
      { id: 's1', name: 'Emergency fund', target: c(45000000), current: c(18500000), deadline: inDays(300) },
      { id: 's2', name: 'Trip to Japan', target: c(25000000), current: c(19600000), deadline: inDays(100) },
      { id: 's3', name: 'New laptop', target: c(20000000), current: c(4000000), deadline: '' }
    ],
    debts: [
      { id: 'd1', name: 'Motorbike instalment', type: 'Debt', amount: c(24000000), paid: c(14000000), dueDate: inDays(6) },
      { id: 'd2', name: 'Credit card', type: 'Debt', amount: c(3200000), paid: 0, dueDate: inDays(12) },
      { id: 'd3', name: 'Dimas', type: 'Loan', amount: c(1500000), paid: c(500000), dueDate: inDays(30) }
    ],
    assets: [
      { id: 'a1', name: 'Bank savings', value: c(22000000) },
      { id: 'a2', name: 'Gold (12 g)', value: c(16800000) },
      { id: 'a3', name: 'Mutual funds', value: c(9500000) }
    ]
  };
}

// tx type filter
bindSeg('tx-type', v => { txType = v; renderTransactions(); });
window.addEventListener('hashchange', route);

(function boot() {
  buildFormatters();
  if (STATE.mode === 'demo') {
    STATE.data = store.json('bf_demo_data') || makeDemoData();
    sortTx(); computeCatColors(); STATE.loaded = true;
    showApp(); setSync('demo', syncedText());
  } else if (STATE.mode === 'sheet' && STATE.url) {
    const cache = store.json('bf_cache_v2');
    if (cache && cache.data) { STATE.data = cache.data; STATE.syncedAt = cache.at || 0; STATE.loaded = true; sortTx(); computeCatColors(); }
    showApp();
    if (STATE.loaded) setSync('ok', syncedText());
    loadData({ silent: STATE.loaded });
  } else {
    showSetup();
  }
})();

// ───────────────────────── toast ─────────────────────────
function toast(msg, { type = 'info', action = null, timeout } = {}) {
  const box = $('#toasts');
  while (box.children.length > 2) box.firstChild.remove();
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) {
    const b = document.createElement('button'); b.textContent = action.label;
    b.onclick = () => { el.remove(); action.fn(); };
    el.appendChild(b);
  }
  box.appendChild(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = 0; setTimeout(() => el.remove(), 300); }, timeout || (type === 'error' ? 7000 : action ? 6000 : 3200));
}
