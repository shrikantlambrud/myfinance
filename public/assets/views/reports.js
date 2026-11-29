// Report Centre: pick a report, pick the period (or customer), see it, download it as Excel or PDF.
import { get, download, ApiError } from '../api.js';
import { h, mount, inr, fmtDate, todayLocal, icon, on, toast } from '../ui.js';
import { state } from '../state.js';

function range(kind) {
  const t = todayLocal();
  const [y, m] = t.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  if (kind === 'month') return { from: `${y}-${pad(m)}-01`, to: t };
  if (kind === 'last') {
    const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
    const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    return { from: `${py}-${pad(pm)}-01`, to: `${py}-${pad(pm)}-${last}` };
  }
  if (kind === 'fy') return { from: `${m >= 4 ? y : y - 1}-04-01`, to: t };
  return { from: '2000-01-01', to: t };
}
const PRESETS = [['month', 'This month'], ['last', 'Last month'], ['fy', 'This financial year'], ['all', 'All time']];

// what the owner picked (kept while moving around the app)
const pick = { id: 'profit-loss', kind: 'month', ...range('month'), asof: null, party: '' };
let catalogCache = null;
let customersCache = null;

const query = (def) => {
  const q = new URLSearchParams({ id: def.id });
  if (def.params === 'range') { q.set('from', pick.from); q.set('to', pick.to); }
  if (def.params === 'asof') q.set('to', pick.asof || todayLocal());
  if (def.params === 'party' && pick.party) q.set('party_id', pick.party);
  return q;
};

function cell(col, v) {
  if (v === null || v === undefined || v === '') return '';
  if (col.type === 'money') return inr(v);
  if (col.type === 'date') return fmtDate(v);
  if (col.type === 'percent') return `${Number(v).toFixed(1)}%`;
  if (col.type === 'int') return Number(v).toLocaleString('en-IN');
  return String(v);
}

function table(doc) {
  const num = (c) => c.type !== 'text';
  const n = doc.columns.length;
  return h`<div class="tbl-wrap"><table class="tbl"><thead><tr>${doc.columns.map((c) => h`<th class="${num(c) ? 'r' : ''}">${c.label}</th>`)}</tr></thead>
    <tbody>${doc.rows.map((row) => (row._style === 'head'
      ? h`<tr class="rc-head"><td colspan="${n}">${row[doc.columns[0].key]}</td></tr>`
      : h`<tr class="${row._style ? 'rc-' + row._style : ''}">${doc.columns.map((c, i) => h`<td class="${num(c) ? 'r num' : (i === 0 ? 'first name' : '')} ${c.type === 'money' && Number(row[c.key]) < 0 ? 'neg' : ''}">${cell(c, row[c.key])}</td>`)}</tr>`))}</tbody>
    ${doc.totals ? h`<tfoot class="rc-foot"><tr>${doc.columns.map((c, i) => h`<td class="${num(c) ? 'r num' : ''}">${cell(c, doc.totals[c.key] === undefined && i === 0 ? 'Total' : doc.totals[c.key])}</td>`)}</tr></tfoot>` : ''}</table></div>`;
}

export async function reports(root) {
  if (!catalogCache) catalogCache = (await get('/api/report-center/catalog')).reports;
  const def = catalogCache.find((r) => r.id === pick.id) || catalogCache[0];
  pick.id = def.id;
  if (def.params === 'party' && !customersCache) customersCache = (await get('/api/parties?kind=customer')).parties;

  // run the report (a friendly message instead of a broken page when something is missing)
  let doc = null, problem = null;
  if (def.params === 'party' && !pick.party) problem = 'Choose a customer to see the statement.';
  else {
    try { doc = await get(`/api/report-center/run?${query(def)}`); } catch (err) { problem = err instanceof ApiError ? err.message : 'Could not load this report.'; }
  }

  const groups = [...new Set(catalogCache.map((r) => r.group))];
  const asof = pick.asof || todayLocal();
  mount(root, h`
    <div class="page-head"><div><h1>Reports</h1><div class="sub">Choose a report, set the period, then download it as Excel or PDF</div></div></div>
    <section class="section"><div class="section-body" style="padding-top:16px">
      ${groups.map((g) => h`<div class="rc-group"><h3>${g}</h3><div class="rc-grid">${catalogCache.filter((r) => r.group === g).map((r) => h`
        <button class="rc-card" data-action="rc-pick" data-id="${r.id}" aria-pressed="${String(r.id === def.id)}"><strong>${r.title}</strong><span>${r.description}</span></button>`)}</div></div>`)}
    </div></section>
    <div style="height:18px"></div>
    <section class="section">
      <div class="section-head"><div><h2>${doc ? doc.title : def.title}</h2><div class="sub faint" style="font-size:14px">${doc ? doc.subtitle : ''}</div></div>
        <div class="rc-actions">
          <button class="btn secondary small" data-action="rc-xlsx" ${doc ? '' : 'disabled'}>${icon.download || ''} Download Excel</button>
          <button class="btn small" data-action="rc-pdf" ${doc ? '' : 'disabled'}>Download PDF</button></div></div>
      <div class="section-body" style="padding-bottom:6px"><div class="rc-params">
        ${def.params === 'range' ? h`<div class="chips" id="rc-chips">${PRESETS.map(([k, l]) => h`<button class="chip" data-k="${k}" aria-pressed="${String(k === pick.kind)}">${l}</button>`)}</div>
          <div class="row wrap"><input type="date" id="rc-from" value="${pick.from}" aria-label="From date" style="width:auto"><span class="muted">to</span><input type="date" id="rc-to" value="${pick.to}" aria-label="To date" style="width:auto"></div>` : ''}
        ${def.params === 'asof' ? h`<label for="rc-asof">As on</label><input type="date" id="rc-asof" value="${asof}" max="${todayLocal()}" style="width:auto">` : ''}
        ${def.params === 'party' ? h`<label for="rc-party">Customer</label><select id="rc-party" style="width:auto;min-width:220px"><option value="">Choose…</option>${customersCache.map((c) => h`<option value="${c.id}" ${String(c.id) === String(pick.party) ? 'selected' : ''}>${c.name}${c.phone ? ' · ' + c.phone : ''}</option>`)}</select>` : ''}
        ${def.params === 'none' ? h`<span class="muted">This report covers all time.</span>` : ''}
      </div></div>
      ${problem ? h`<div class="empty">${problem}</div>`
        : doc.rows.length ? h`<div class="section-body flush">${table(doc)}</div><div class="section-body faint" style="padding-top:10px;font-size:14px">${doc.rows.filter((r) => !r._style).length} rows</div>`
        : h`<div class="empty"><strong>Nothing to show</strong>There is no data for this selection.</div>`}
    </section>`);

  const $ = (s) => root.querySelector(s);
  const again = () => state.rerender();
  const chips = $('#rc-chips');
  if (chips) chips.addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (!b) return; pick.kind = b.dataset.k; Object.assign(pick, range(b.dataset.k)); again(); });
  const setDates = () => { pick.from = $('#rc-from').value || pick.from; pick.to = $('#rc-to').value || pick.to; pick.kind = 'custom'; again(); };
  if ($('#rc-from')) { $('#rc-from').addEventListener('change', setDates); $('#rc-to').addEventListener('change', setDates); }
  if ($('#rc-asof')) $('#rc-asof').addEventListener('change', (e) => { pick.asof = e.target.value || null; again(); });
  if ($('#rc-party')) $('#rc-party').addEventListener('change', (e) => { pick.party = e.target.value; again(); });
}

const current = () => (catalogCache || []).find((r) => r.id === pick.id);

on('rc-pick', (el) => { pick.id = el.dataset.id; state.rerender(); });

on('rc-xlsx', async () => {
  const def = current();
  if (!def) return;
  try {
    const stamp = def.params === 'range' ? `${pick.from}_to_${pick.to}` : def.params === 'asof' ? (pick.asof || todayLocal()) : todayLocal();
    await download(`/api/report-center/export.xlsx?${query(def)}`, `${def.id}_${stamp}.xlsx`);
  } catch (err) { toast(err.message, 'error'); }
});

on('rc-pdf', () => {
  const def = current();
  if (!def) return;
  const q = query(def);
  q.set('autoprint', '1');
  const w = window.open(`/print.html?${q}`, '_blank');
  if (!w) window.location.href = `/print.html?${q}`; // pop-ups blocked: open in this tab (the page has a Close button)
});
